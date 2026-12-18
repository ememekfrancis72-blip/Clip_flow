import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb, now, uid } from "../db";
import { extractAudio, probe } from "../ffmpeg";
import { getWalletSummary, releaseReservation, settleReservation, reserveCredits } from "../credits";
import { ensureParent, exists, keys, resolveKey, workPath } from "../storage";
import { loadTranscriptPayload, normalizeLanguageCode, transcribe } from "../transcribe";
import { getVoiceoverConfig, languageLabel } from "./config";
import { resolveProvider, VoiceProviderError, type SpeechResult } from "./providers";
import type { VoiceoverMode, VoiceoverRow, VoiceoverSegmentRow, VoiceoverSettings } from "./core";
import { splitScriptIntoParagraphs, parseSettings, scriptStats, estimateCreditsForSeconds, VoiceError } from "./core";
import {
  audioDuration,
  concatAudio,
  mixOriginalWithVoice,
  placeSpeechSegments,
} from "./audio";
import { llmComplete, buildVideoContext } from "./core";

function updateVoiceover(id: string, patch: Record<string, string | number | null>) {
  const entries = Object.entries(patch);
  if (!entries.length) return;
  const sql = entries.map(([k]) => `${k} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE voiceovers SET ${sql}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, v]) => v), now(), id);
}

function updateSegment(id: string, patch: Record<string, string | number | null>) {
  const entries = Object.entries(patch);
  if (!entries.length) return;
  const sql = entries.map(([k]) => `${k} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE voiceover_segments SET ${sql}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, v]) => v), now(), id);
}

function updateJob(jobId: string, stage: string, progress: number) {
  getDb()
    .prepare("UPDATE processing_jobs SET stage = ?, progress = ?, updated_at = ? WHERE id = ?")
    .run(stage, progress, now(), jobId);
}

function getSegments(voiceoverId: string) {
  return getDb()
    .prepare("SELECT * FROM voiceover_segments WHERE voiceover_id = ? ORDER BY idx ASC")
    .all(voiceoverId) as VoiceoverSegmentRow[];
}

function fatalError(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message).slice(0, 400);
  return "Voice generation failed.";
}

/** Splits long text so each provider request stays inside a safe character limit. */
function providerChunks(text: string, maxChars = 2500): string[] {
  if (text.length <= maxChars) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(". ", maxChars);
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf(" ", maxChars);
    if (cut < maxChars * 0.4) cut = maxChars;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

type SynthOutcome = {
  result: SpeechResult;
  file: string;
  duration: number;
};

function speechCacheHash(params: { providerId: string; voiceId: string; text: string; language: string; style: string; speed: number }): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ p: params.providerId, v: params.voiceId, t: params.text, l: params.language, s: params.style, sp: params.speed }))
    .digest("hex")
    .slice(0, 40);
}

async function synthesizeToFile(params: {
  providerId: string;
  voiceId: string;
  text: string;
  language: string;
  style: string;
  speed: number;
  outFile: string;
}): Promise<SynthOutcome> {
  const cfg = getVoiceoverConfig();
  const provider = resolveProvider(params.providerId, cfg);
  const hash = speechCacheHash(params);
  const cacheKey = keys.speechCache(hash);
  const cacheAbs = resolveKey(cacheKey);
  let result: SpeechResult;
  // TTS result cache: reuse audio for an identical request.
  if (fs.existsSync(cacheAbs)) {
    const audio = fs.readFileSync(cacheAbs);
    result = {
      audio,
      mime: "audio/mpeg",
      provider: provider.id,
      voiceId: params.voiceId,
      characters: params.text.length,
      estimatedCostUsd: 0,
    };
  } else {
    // Retry with exponential backoff on transient provider failures.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        result = await provider.generateSpeech(
          { text: params.text, voiceId: params.voiceId, language: params.language, style: params.style, speed: params.speed },
          cfg,
        );
        break;
      } catch (e) {
        const status = (e as { status?: number })?.status ?? 0;
        const retryable = status === 429 || status >= 500 || status === 0;
        if (!retryable || attempt === 2) throw e;
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
      }
    }
    ensureParent(cacheAbs);
    fs.writeFileSync(cacheAbs, result!.audio);
  }
  ensureParent(params.outFile);
  fs.writeFileSync(params.outFile, result!.audio);
  let duration = await audioDuration(params.outFile);
  if (!duration || duration <= 0) {
    // Fallback estimate for formats whose duration ffprobe cannot read.
    duration = Math.max(1, scriptStats(params.text, params.speed).estimatedSeconds);
  }
  return { result: result!, file: params.outFile, duration };
}

/** Generates speech for one text block, splitting at sentence boundaries when very long. */
async function synthesizeLong(params: {
  providerId: string;
  voiceId: string;
  text: string;
  language: string;
  style: string;
  speed: number;
  workDir: string;
  tag: string;
}): Promise<{ file: string; duration: number; characters: number; costUsd: number }> {
  const chunks = providerChunks(params.text);
  const files: string[] = [];
  let duration = 0;
  let characters = 0;
  let costUsd = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const out = path.join(params.workDir, `${params.tag}-${i}.mp3`);
    const res = await synthesizeToFile({ ...params, text: chunks[i], outFile: out });
    files.push(out);
    duration += res.duration;
    characters += res.result.characters;
    costUsd += res.result.estimatedCostUsd;
  }
  if (files.length === 1) return { file: files[0], duration, characters, costUsd };
  const joined = path.join(params.workDir, `${params.tag}-joined.mp3`);
  await concatAudio(files, joined);
  return { file: joined, duration: await audioDuration(joined).then((d) => d || duration), characters, costUsd };
}

/**
 * Dubbing preparation: get audio from the chosen clip or project, transcribe
 * it (reusing a stored transcript when it matches the source), detect the
 * language, then translate segment by segment with the LLM.
 */
async function prepareDub(
  vo: VoiceoverRow,
  settings: VoiceoverSettings,
  workDir: string,
  onStage: (stage: string, progress: number) => void,
): Promise<{ segments: Array<{ start: number; end: number; text: string; translated: string }>; sourceDuration: number; sourcePath: string | null; sourceLanguage: string }> {
  const db = getDb();
  let clipRow: { id: string; project_id: string; start_time: number; end_time: number; duration: number; video_key: string | null } | undefined;
  let project: { original_video_key: string | null; duration: number | null } | undefined;
  if (vo.clip_id) {
    clipRow = db
      .prepare("SELECT id, project_id, start_time, end_time, duration, video_key FROM clips WHERE id = ? AND user_id = ?")
      .get(vo.clip_id, vo.user_id) as typeof clipRow;
  }
  if (vo.project_id) {
    project = db
      .prepare("SELECT original_video_key, duration FROM projects WHERE id = ? AND user_id = ?")
      .get(vo.project_id, vo.user_id) as typeof project;
  }

  onStage("Extracting original audio", 8);
  let sourcePath: string | null = null;
  let sourceDuration = 0;
  const clipVideo = clipRow?.video_key ? resolveKey(clipRow.video_key) : "";
  if (clipRow && clipVideo && fs.existsSync(clipVideo)) {
    sourcePath = clipVideo;
    sourceDuration = clipRow.duration || (await probe(clipVideo)).duration;
  } else if (project?.original_video_key && fs.existsSync(resolveKey(project.original_video_key))) {
    sourcePath = resolveKey(project.original_video_key);
    sourceDuration = Math.max(1, Number(project.duration) || (await probe(sourcePath)).duration);
  } else if (clipRow && project?.original_video_key && fs.existsSync(resolveKey(project.original_video_key))) {
    // Clip video not rendered yet: use the source project range.
    sourcePath = resolveKey(project.original_video_key);
    sourceDuration = clipRow.duration || Math.max(1, Number(project.duration) || 0);
  }
  if (!sourcePath) throw new Error("The selected video file is not available. Upload or render it first.");

  const extracted = path.join(workDir, "original.flac");
  const isClipRange =
    Boolean(clipRow) &&
    !(clipRow?.video_key && fs.existsSync(resolveKey(clipRow.video_key)));
  if (isClipRange && clipRow) {
    await extractAudio(sourcePath, extracted, clipRow.start_time, clipRow.duration);
  } else {
    await extractAudio(sourcePath, extracted, 0, sourceDuration + 0.5);
  }
  // Keep a clean audio copy of the exact clip range for mixing later.
  const originalAudio = path.join(workDir, "original-mix.m4a");
  const { run } = await import("../ffmpeg");
  const { ffmpegPath } = await import("../ffmpeg");
  if (isClipRange && clipRow) {
    await run(
      ffmpegPath(),
      ["-y", "-ss", clipRow.start_time.toFixed(3), "-t", Math.max(1, clipRow.duration).toFixed(3), "-i", sourcePath, "-vn", "-ac", "2", "-ar", "44100", "-c:a", "aac", "-b:a", "192k", originalAudio],
      { label: "Original audio extract", timeoutMs: 10 * 60_000 },
    );
  } else {
    await run(
      ffmpegPath(),
      ["-y", "-i", sourcePath, "-vn", "-ac", "2", "-ar", "44100", "-c:a", "aac", "-b:a", "192k", originalAudio],
      { label: "Original audio extract", timeoutMs: 10 * 60_000 },
    );
  }

  onStage("Transcribing speech", 18);
  let language = "en";
  let segments: Array<{ start: number; end: number; text: string }> = [];
  let transcriptText = "";

  // Reuse a stored transcript when it exists for the project and covers the range.
  const stored = db
    .prepare("SELECT timestamps FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(clipRow?.project_id ?? vo.project_id ?? "") as { timestamps: string } | undefined;
  if (stored) {
    try {
      const payload = loadTranscriptPayload(stored.timestamps);
      const sliced = clipRow && isClipRange
        ? payload.segments
            .filter((s) => s.end > clipRow!.start_time && s.start < clipRow!.end_time)
            .map((s) => ({
              start: Math.max(0, s.start - clipRow!.start_time),
              end: Math.min(clipRow!.duration, s.end - clipRow!.start_time),
              text: s.text.trim(),
            }))
            .filter((s) => s.text)
        : payload.segments.map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })).filter((s) => s.text);
      if (sliced.length) {
        segments = sliced;
        language = normalizeLanguageCode(payload.language) || payload.language || "en";
        transcriptText = payload.text;
      }
    } catch {
      /* fall through to transcription */
    }
  }
  if (!segments.length) {
    const payload = await transcribe(extracted, sourceDuration, workDir, 0, vo.user_id);
    segments = payload.segments.map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })).filter((s) => s.text);
    language = payload.language || "en";
    transcriptText = payload.text;
    if (!segments.length && transcriptText.trim()) {
      segments = [{ start: 0, end: sourceDuration, text: transcriptText.trim() }];
    }
  }
  if (!segments.length) {
    throw new Error("No speech was detected in this video, so it cannot be dubbed. Check the audio or add captions first.");
  }
  // Group tiny Whisper segments into readable caption-sized chunks (max ~220 chars / 12s).
  const grouped: Array<{ start: number; end: number; text: string }> = [];
  for (const seg of segments) {
    const last = grouped[grouped.length - 1];
    if (last && (last.text + " " + seg.text).length <= 220 && seg.end - last.start <= 12) {
      last.text = `${last.text} ${seg.text}`;
      last.end = seg.end;
    } else {
      grouped.push({ ...seg });
    }
  }

  onStage("Translating transcript", 30);
  const target = vo.language;
  const sourceLanguage = language.toLowerCase();
  let translated: string[] = [];
  if (sourceLanguage === target.toLowerCase() || sourceLanguage.split("-")[0] === target.toLowerCase().split("-")[0]) {
    translated = grouped.map((s) => s.text);
  } else {
    const raw = await llmComplete({
      system: `You are a professional subtitle and dubbing translator. Translate each numbered segment into ${languageLabel(target)}. Keep the meaning, tone and names. Keep each translation short enough to be spoken in about the same time as the original. Return ONLY valid JSON: {"segments":[{"i":0,"text":"translated text"}]}. Do not merge, drop or add segments.`,
      user: `Translate from ${languageLabel(sourceLanguage)} to ${languageLabel(target)}.\nSegments:\n${grouped.map((s, i) => `${i}. ${s.text}`).join("\n")}`,
      temperature: 0.2,
      json: true,
      maxTokens: 3000,
    });
    try {
      const parsed = JSON.parse(raw) as { segments?: Array<{ i?: number; text?: string }> };
      const arr = parsed.segments ?? [];
      translated = grouped.map((_, i) => arr.find((x) => Number(x.i) === i)?.text?.trim() ?? "");
    } catch {
      throw new Error("Translation returned an unreadable response. Try again.");
    }
    if (translated.some((t) => !t)) throw new Error("Translation missed part of the transcript. Try again.");
  }

  return {
    segments: grouped.map((s, i) => ({ start: s.start, end: s.end, text: s.text, translated: translated[i] })),
    sourceDuration,
    sourcePath: originalAudio,
    sourceLanguage,
  };
}

/**
 * The worker entry point. Runs in the existing background queue (inline or
 * external worker). Handles narrator, explainer and dubbing.
 */
export async function processVoiceoverJob(jobId: string): Promise<void> {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; voiceover_id: string | null }
    | undefined;
  if (!job?.voiceover_id) throw new Error("Voiceover job is missing its voiceover id.");
  const vo = db.prepare("SELECT * FROM voiceovers WHERE id = ?").get(job.voiceover_id) as VoiceoverRow | undefined;
  if (!vo) throw new Error("Voiceover no longer exists.");
  if (vo.status === "completed") return; // idempotent retry
  const settings = parseSettings(vo);
  const workDir = path.dirname(workPath(`vo-${vo.id}-${jobId}`, "work.txt"));
  fs.mkdirSync(workDir, { recursive: true });
  const onStage = (stage: string, progress: number) => {
    updateVoiceover(vo.id, { status: "processing", stage, progress });
    updateJob(jobId, stage, progress);
  };

  let finalAudioPath: string | null = null;
  let audioKey: string | null = null;
  try {
    onStage("Checking provider", 4);
    const cfg = getVoiceoverConfig();
    const provider = resolveProvider(vo.provider, cfg);

    let totalSeconds = 0;
    let totalCharacters = 0;
    let totalCostUsd = 0;
    let finalAudioSeconds = 0;
    let mode: VoiceoverMode = vo.mode;

    if (mode === "dub") {
      const prepared = await prepareDub(vo, settings, workDir, onStage);
      const sourceDuration = Math.max(1, prepared.sourceDuration);
      // Persist the extracted original audio so segment regeneration can remix it later.
      const originalAudioKey = `voiceovers/${vo.user_id}/${vo.project_id || "standalone"}/${vo.id}/original.m4a`;
      try {
        ensureParent(resolveKey(originalAudioKey));
        fs.copyFileSync(prepared.sourcePath as string, resolveKey(originalAudioKey));
        updateVoiceover(vo.id, { settings: JSON.stringify({ ...settings, originalAudioKey }) });
      } catch {
        /* original audio is optional for remixing */
      }
      // Save source language + translated segments.
      updateVoiceover(vo.id, {
        source_language: prepared.sourceLanguage,
        translated_script: prepared.segments.map((s) => s.translated).join("\n\n"),
      });
      db.prepare("DELETE FROM voiceover_segments WHERE voiceover_id = ?").run(vo.id);
      const insert = db.prepare(
        "INSERT INTO voiceover_segments (id, voiceover_id, idx, text, translated_text, start_sec, end_sec, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
      );
      prepared.segments.forEach((s, idx) => insert.run(uid(), vo.id, idx, s.text, s.translated, s.start, s.end, now(), now()));

      const placed: Array<{ path: string; startSec: number; duration: number }> = [];
      const segRows = getSegments(vo.id);
      for (let i = 0; i < segRows.length; i += 1) {
        const seg = segRows[i];
        onStage(`Generating dubbed speech ${i + 1}/${segRows.length}`, 35 + Math.round(((i + 0.3) / segRows.length) * 45));
        const text = seg.translated_text || seg.text;
        const out = resolveKey(keys.voiceoverSegment(vo.user_id, vo.project_id, vo.id, seg.idx));
        const res = await synthesizeLong({
          providerId: provider.id,
          voiceId: vo.voice_id!,
          text,
          language: vo.language,
          style: vo.voice_style,
          speed: vo.speed,
          workDir,
          tag: `seg-${seg.idx}-${Date.now()}`,
        });
        ensureParent(out);
        fs.copyFileSync(res.file, out);
        const startSec = Math.max(0, Math.min(sourceDuration - 0.2, Number(seg.start_sec ?? 0)));
        const segKey = keys.voiceoverSegment(vo.user_id, vo.project_id, vo.id, seg.idx);
        updateSegment(seg.id, { audio_key: segKey, audio_duration: res.duration, status: "completed", error: null });
        totalCharacters += res.characters;
        totalCostUsd += res.costUsd;
        placed.push({ path: out, startSec, duration: res.duration });
      }
      onStage("Synchronizing dubbed audio", 82);
      const placedTrack = path.join(workDir, "dub-voice.mp3");
      await placeSpeechSegments(placed, sourceDuration, placedTrack, { speechVolume: settings.speechVolume ?? 1 });

      const keepOriginal = settings.keepOriginal !== false;
      const originalVol = Math.max(0, Math.min(2, Number(settings.originalVolume ?? 0.15)));
      const originalPath = prepared.sourcePath;
      const mixed = path.join(workDir, "dub-mix.mp3");
      await mixOriginalWithVoice({
        originalPath: keepOriginal ? originalPath : null,
        hasOriginalAudio: Boolean(keepOriginal && originalPath && fs.existsSync(originalPath)),
        voicePath: placedTrack,
        totalDuration: sourceDuration,
        originalVolume: originalVol,
        voiceVolume: 1,
        ducking: Boolean(settings.ducking),
        out: mixed,
      });
      finalAudioPath = mixed;
      finalAudioSeconds = await audioDuration(mixed);
      totalSeconds = finalAudioSeconds || sourceDuration;
    } else {
      // Narrator and explainer use the script paragraphs stored as segments.
      let segments = getSegments(vo.id);
      if (!segments.length) {
        const chunks = splitScriptIntoParagraphs(vo.script);
        const insert = db.prepare(
          "INSERT INTO voiceover_segments (id, voiceover_id, idx, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
        );
        chunks.forEach((text, idx) => insert.run(uid(), vo.id, idx, text, now(), now()));
        segments = getSegments(vo.id);
      }
      if (!segments.length) throw new Error("The script has no speakable text.");
      const files: string[] = [];
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        onStage(`Generating speech ${i + 1}/${segments.length}`, 10 + Math.round(((i + 0.3) / segments.length) * 78));
        const res = await synthesizeLong({
          providerId: provider.id,
          voiceId: vo.voice_id!,
          text: seg.text,
          language: vo.language,
          style: vo.voice_style,
          speed: vo.speed,
          workDir,
          tag: `seg-${seg.idx}-${Date.now()}`,
        });
        const segKey = keys.voiceoverSegment(vo.user_id, vo.project_id, vo.id, seg.idx);
        const out = resolveKey(segKey);
        ensureParent(out);
        fs.copyFileSync(res.file, out);
        updateSegment(seg.id, { audio_key: segKey, audio_duration: res.duration, status: "completed", error: null });
        files.push(out);
        totalSeconds += res.duration;
        totalCharacters += res.characters;
        totalCostUsd += res.costUsd;
      }
      onStage("Joining audio", 90);
      const joined = path.join(workDir, "joined.mp3");
      await concatAudio(files, joined);
      finalAudioPath = joined;
      finalAudioSeconds = await audioDuration(joined);
      if (!finalAudioSeconds) finalAudioSeconds = totalSeconds;
    }

    // Optional background music mix.
    const musicKey = (settings as { musicKey?: string }).musicKey;
    const musicVolume = (settings as { musicVolume?: number }).musicVolume;
    if (musicKey && exists(musicKey)) {
      onStage("Mixing background music", 93);
      const musicPath = resolveKey(musicKey);
      const withMusic = path.join(workDir, "with-music.mp3");
      const { mixMusicIntoAudio } = await import("./audio");
      await mixMusicIntoAudio({
        voicePath: finalAudioPath as string,
        musicPath,
        out: withMusic,
        totalDuration: finalAudioSeconds || totalSeconds || 1,
        musicVolume: musicVolume ?? 0.18,
      });
      finalAudioPath = withMusic;
      finalAudioSeconds = await audioDuration(withMusic);
    }

    onStage("Saving audio", 95);
    const ext = "mp3";
    audioKey = keys.voiceover(vo.user_id, vo.project_id, vo.id, ext);
    const finalOut = resolveKey(audioKey);
    ensureParent(finalOut);
    fs.copyFileSync(finalAudioPath as string, finalOut);

    // Billing: capture the actual cost based on the real generated duration.
    const actualCredits = Math.min(
      Number(vo.credits_charged || 0) > 0 ? Number(vo.credits_charged) : Number.MAX_SAFE_INTEGER,
      Math.max(
        cfg.pricing.minCredits,
        Math.ceil(((finalAudioSeconds || totalSeconds) / 60) * (mode === "dub" ? cfg.pricing.dubbingPerMinuteCredits : cfg.pricing.perMinuteCredits)),
      ),
    );
    if (vo.reservation_id) {
      settleReservation(vo.reservation_id, actualCredits, mode === "dub" ? "AI dubbing generated" : "AI voiceover generated");
    }

    db.prepare(
      `INSERT INTO voiceover_usage (id, user_id, voiceover_id, mode, provider, voice_id, language, characters, audio_seconds, cost_credits, provider_cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      uid(),
      vo.user_id,
      vo.id,
      mode,
      provider.id,
      vo.voice_id,
      vo.language,
      totalCharacters,
      Math.round(finalAudioSeconds * 10) / 10,
      actualCredits,
      Math.round(totalCostUsd * 1_000_000) / 1_000_000,
      now(),
    );

    const meta = {
      characters: totalCharacters,
      providerCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
      segments: getSegments(vo.id).length,
      workDirCleaned: true,
    };
    updateVoiceover(vo.id, {
      audio_key: audioKey,
      audio_mime: "audio/mpeg",
      audio_duration: Math.round(finalAudioSeconds * 1000) / 1000,
      status: "completed",
      stage: "completed",
      progress: 100,
      error: null,
      credits_charged: actualCredits,
      provider_cost_usd: totalCostUsd,
      usage_meta: JSON.stringify(meta),
      completed_at: now(),
    });
    updateJob(jobId, "completed", 100);
  } catch (error) {
    const message = fatalError(error);
    // Release any remaining hold so a failed generation costs nothing.
    if (vo.reservation_id) {
      try {
        settleReservation(vo.reservation_id, 0, "Voiceover generation failed — credits returned");
      } catch {
        try {
          releaseReservation(vo.reservation_id, "Voiceover generation failed");
        } catch {
          /* already released */
        }
      }
    }
    if (audioKey) {
      try {
        fs.rmSync(resolveKey(audioKey), { force: true });
      } catch {
        /* ignore */
      }
    }
    updateVoiceover(vo.id, {
      status: "failed",
      stage: "failed",
      error: message,
      credits_charged: 0,
      reservation_id: null,
      updated_at: now(),
    });
    db.prepare(
      "UPDATE voiceover_segments SET status = 'failed', error = ?, updated_at = ? WHERE voiceover_id = ? AND status = 'pending'",
    ).run(message, now(), vo.id);
    throw error;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** Rebuilds the combined audio after one segment is regenerated. */
export async function rebuildVoiceoverAudio(vo: VoiceoverRow): Promise<{ duration: number }> {
  const db = getDb();
  const segments = getSegments(vo.id);
  const settings = parseSettings(vo);
  const workDir = path.dirname(workPath(`vo-${vo.id}-rebuild`, "work.txt"));
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const audioKey = keys.voiceover(vo.user_id, vo.project_id, vo.id, "mp3");
    const target = resolveKey(audioKey);
    ensureParent(target);
    if (vo.mode === "dub") {
      const sourceDuration = Math.max(
        ...segments.map((s) => Number(s.end_sec ?? 0) + Number(s.audio_duration || 0)),
        Number(vo.audio_duration || 0),
        1,
      );
      const placed = segments
        .filter((s) => s.audio_key && fs.existsSync(resolveKey(s.audio_key)))
        .map((s) => ({
          path: resolveKey(s.audio_key as string),
          startSec: Math.max(0, Number(s.start_sec ?? 0)),
          duration: s.audio_duration,
        }));
      const placedTrack = path.join(workDir, "voice.mp3");
      await placeSpeechSegments(placed, sourceDuration, placedTrack, { speechVolume: settings.speechVolume ?? 1 });
      const originalKey = settings.originalAudioKey;
      const originalPath = originalKey && exists(originalKey) ? resolveKey(originalKey) : null;
      const keepOriginal = settings.keepOriginal !== false;
      const mixed = path.join(workDir, "dub-mix.mp3");
      await mixOriginalWithVoice({
        originalPath: keepOriginal ? originalPath : null,
        hasOriginalAudio: Boolean(keepOriginal && originalPath),
        voicePath: placedTrack,
        totalDuration: sourceDuration,
        originalVolume: settings.originalVolume ?? 0.15,
        voiceVolume: 1,
        ducking: Boolean(settings.ducking),
        out: mixed,
      });
      fs.copyFileSync(mixed, target);
      const dur = await audioDuration(target);
      db.prepare("UPDATE voiceovers SET audio_key = ?, audio_duration = ?, updated_at = ? WHERE id = ?").run(
        audioKey,
        Math.round((dur || sourceDuration) * 1000) / 1000,
        now(),
        vo.id,
      );
      return { duration: dur || sourceDuration };
    }
    const files = segments
      .map((s) => (s.audio_key ? resolveKey(s.audio_key) : ""))
      .filter((p) => p && fs.existsSync(p));
    if (!files.length) throw new Error("No generated segments to join.");
    await concatAudio(files, target);
    const dur = await audioDuration(target);
    db.prepare("UPDATE voiceovers SET audio_key = ?, audio_duration = ?, updated_at = ? WHERE id = ?").run(
      audioKey,
      Math.round(dur * 1000) / 1000,
      now(),
      vo.id,
    );
    return { duration: dur };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** Deletes a voiceover's audio assets and database records. */
export function deleteVoiceoverAssets(vo: VoiceoverRow) {
  const db = getDb();
  const segments = getSegments(vo.id);
  for (const seg of segments) if (seg.audio_key) removeAudioKey(seg.audio_key);
  if (vo.audio_key) removeAudioKey(vo.audio_key);
  if (vo.dubbed_video_key) removeAudioKey(vo.dubbed_video_key);
  const usageMeta = (() => {
    try {
      return JSON.parse(vo.usage_meta) as { exportKey?: string };
    } catch {
      return {} as { exportKey?: string };
    }
  })();
  if (usageMeta.exportKey) removeAudioKey(usageMeta.exportKey);
  const dir = path.dirname(resolveKey(keys.voiceover(vo.user_id, vo.project_id, vo.id, "mp3")));
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  db.prepare("DELETE FROM voiceover_segments WHERE voiceover_id = ?").run(vo.id);
  db.prepare("DELETE FROM voiceovers WHERE id = ?").run(vo.id);
}

function removeAudioKey(key: string) {
  try {
    fs.rmSync(resolveKey(key), { force: true });
  } catch {
    /* ignore */
  }
}

/** True when any clip on the project still references this voiceover's audio. */
export function voiceoverReferencedByClip(vo: VoiceoverRow) {
  const rows = getDb().prepare("SELECT settings FROM clips WHERE user_id = ? AND project_id = ?").all(vo.user_id, vo.project_id ?? "") as Array<{ settings: string }>;
  return rows.some((r) => r.settings.includes(vo.id));
}

export async function regenerateSegment(
  userId: string,
  planId: string,
  voiceover: VoiceoverRow,
  segmentId: string,
  patch: { text?: string; translatedText?: string; startSec?: number; endSec?: number } = {},
): Promise<{ credits: number; duration: number }> {
  const db = getDb();
  const cfg = getVoiceoverConfig();
  const segment = db
    .prepare("SELECT * FROM voiceover_segments WHERE id = ? AND voiceover_id = ?")
    .get(segmentId, voiceover.id) as VoiceoverSegmentRow | undefined;
  if (!segment) throw new VoiceError("Segment not found.", 404, "not_found");
  if (voiceover.status === "processing") throw new VoiceError("This voiceover is still generating.", 409, "busy");
  const text = (patch.text ?? segment.text ?? "").trim();
  const translated = (patch.translatedText ?? segment.translated_text ?? "").trim();
  if (!text) throw new VoiceError("Segment text cannot be empty.", 400);
  const speakText = voiceover.mode === "dub" ? translated || text : text;
  if (!speakText) throw new VoiceError("There is no text to speak for this segment.", 400);
  if (patch.startSec != null) updateSegment(segment.id, { start_sec: patch.startSec });
  if (patch.endSec != null) updateSegment(segment.id, { end_sec: patch.endSec });
  updateSegment(segment.id, { text, translated_text: translated, status: "processing", error: null });

  const seconds = segment.audio_duration > 0 ? segment.audio_duration : scriptStats(speakText, voiceover.speed).estimatedSeconds;
  const credits = Math.max(cfg.pricing.segmentMinCredits, estimateCreditsForSeconds(seconds, voiceover.mode, cfg));
  const reservation = reserveCredits({
    userId,
    amount: credits,
    idempotencyKey: `voice-seg:${segment.id}:${Date.now()}`,
    description: `Regenerate voiceover segment`,
    feature: voiceover.mode === "dub" ? "dubbing" : "voiceover",
    projectId: voiceover.project_id,
    clipId: voiceover.clip_id,
  });
  if (!reservation.ok) {
    updateSegment(segment.id, { status: "failed", error: reservation.message });
    throw new VoiceError(reservation.message, reservation.error === "insufficient_credits" ? 402 : 400, reservation.error, {
      required: reservation.required,
      available: reservation.available,
      shortfall: reservation.shortfall,
      nextRefresh: reservation.nextRefresh,
    });
  }
  const workDir = path.dirname(workPath(`vo-${voiceover.id}-seg-${segment.id}`, "work.txt"));
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const res = await synthesizeLong({
      providerId: voiceover.provider!,
      voiceId: voiceover.voice_id!,
      text: speakText,
      language: voiceover.language,
      style: voiceover.voice_style,
      speed: voiceover.speed,
      workDir,
      tag: `seg-${segment.idx}-${Date.now()}`,
    });
    const segKey = keys.voiceoverSegment(voiceover.user_id, voiceover.project_id, voiceover.id, segment.idx);
    const out = resolveKey(segKey);
    ensureParent(out);
    fs.copyFileSync(res.file, out);
    updateSegment(segment.id, { audio_key: segKey, audio_duration: res.duration, status: "completed", error: null });
    const rebuilt = await rebuildVoiceoverAudio({ ...voiceover, text: voiceover.script } as VoiceoverRow);
    const actualCredits = Math.max(cfg.pricing.segmentMinCredits, Math.ceil((res.duration / 60) * (voiceover.mode === "dub" ? cfg.pricing.dubbingPerMinuteCredits : cfg.pricing.perMinuteCredits)));
    settleReservation(reservation.reservation.id, actualCredits, "Voiceover segment regenerated");
    db.prepare(
      `INSERT INTO voiceover_usage (id, user_id, voiceover_id, mode, provider, voice_id, language, characters, audio_seconds, cost_credits, provider_cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(uid(), userId, voiceover.id, voiceover.mode, voiceover.provider, voiceover.voice_id, voiceover.language, res.characters, res.duration, actualCredits, Math.round(res.costUsd * 1_000_000) / 1_000_000, now());
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return { credits: actualCredits, duration: rebuilt.duration };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Segment regeneration failed.";
    updateSegment(segment.id, { status: "failed", error: message });
    try {
      releaseReservation(reservation.reservation.id, "Segment regeneration failed");
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw new VoiceError(message, 502, "generation_failed");
  }
}

export function walletAfter(userId: string) {
  return getWalletSummary(userId).available;
}

