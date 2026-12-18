import { config } from "./config";
import { FEATURE_KEYS, isFeatureEnabled } from "./feature-flags";
import type { AudioAnalysis } from "./ffmpeg";
import { JobCancelledError, mapLimit } from "./perf";
import type { Segment, TranscriptPayload } from "./types";

export type ClipCandidate = {
  start: number;
  end: number;
  title: string;
  description: string;
  score: number;
  reason: string;
};

export type DetectionResult = {
  candidates: ClipCandidate[];
  engine: "llm" | "heuristic";
  fallbackReason?: string;
};

export const CLIP_LENGTHS: Record<
  string,
  { label: string; min: number; max: number; ideal: number }
> = {
  auto: { label: "Automatic", min: 18, max: 90, ideal: 38 },
  "10-30": { label: "10–30 seconds", min: 10, max: 30, ideal: 20 },
  "15-30": { label: "15–30 seconds", min: 15, max: 30, ideal: 24 },
  "30-60": { label: "30–60 seconds", min: 30, max: 60, ideal: 42 },
  "60-90": { label: "60–90 seconds", min: 60, max: 90, ideal: 72 },
  "90-120": { label: "90–120 seconds", min: 90, max: 120, ideal: 105 },
  "90-180": { label: "90–180 seconds", min: 90, max: 180, ideal: 120 },
  "120-180": { label: "120–180 seconds", min: 120, max: 180, ideal: 150 },
};

export function lengthRange(id: string) {
  return CLIP_LENGTHS[id] ?? CLIP_LENGTHS.auto;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Validates and repairs every AI timestamp against the real video duration. */
export function validateCandidate(
  raw: Partial<ClipCandidate>,
  duration: number,
  range: { min: number; max: number },
): ClipCandidate | null {
  let start = Number(raw.start);
  let end = Number(raw.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  start = clamp(start, 0, Math.max(0, duration - 1));
  end = clamp(end, 0, duration);
  if (end - start < 4) {
    end = clamp(start + range.min, 0, duration);
    start = Math.max(0, end - range.min);
  }
  if (end - start > range.max + 5) end = start + range.max;
  if (end - start < 5) return null;
  const title = String(raw.title ?? "").trim().slice(0, 90) || defaultTitle(start);
  return {
    start: round(start),
    end: round(end),
    title,
    description: String(raw.description ?? "").trim().slice(0, 400),
    score: clamp(Math.round(Number(raw.score) || 65), 1, 100),
    reason: String(raw.reason ?? "").trim().slice(0, 300),
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

function defaultTitle(start: number) {
  const m = Math.floor(start / 60);
  const s = Math.floor(start % 60);
  return `Highlight at ${m}:${String(s).padStart(2, "0")}`;
}

function overlapFraction(a: ClipCandidate, b: ClipCandidate) {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (overlap <= 0) return 0;
  return overlap / Math.min(a.end - a.start, b.end - b.start);
}

export function selectNonOverlapping(
  candidates: ClipCandidate[],
  count: number,
  maxOverlap = 0.25,
) {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const chosen: ClipCandidate[] = [];
  for (const candidate of sorted) {
    if (chosen.length >= count) break;
    if (chosen.some((c) => overlapFraction(c, candidate) > maxOverlap)) continue;
    chosen.push(candidate);
  }
  // If the strict pass could not reach the requested count, add the best
  // remaining candidates that do not meaningfully duplicate a selected clip.
  if (chosen.length < count) {
    for (const candidate of sorted) {
      if (chosen.length >= count) break;
      if (chosen.includes(candidate)) continue;
      if (chosen.some((c) => overlapFraction(c, candidate) > 0.06)) continue;
      chosen.push(candidate);
    }
  }
  return chosen.sort((a, b) => a.start - b.start);
}

function transcriptForRange(segments: Segment[], start: number, end: number) {
  return segments
    .filter((s) => s.end > start + 0.1 && s.start < end - 0.1)
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Heuristic moment detection (no API key required). Real transcript scoring.
// ---------------------------------------------------------------------------

const EMOTION = /\b(love|hate|amazing|terrible|incredible|shocked|scared|angry|excited|heartbreak|painful|beautiful|insane|crazy|fear|grateful|proud|embarrass|devastat|thrill)\w*/gi;
const SURPRISE = /\b(actually|surprisingly|unexpectedly|turns out|nobody expected|you won't believe|secret|hidden|truth is|myth|mistake)\w*/gi;
const VALUE = /\b(because|so that|the reason|which means|for example|the key|the trick|the lesson|strategy|framework|step|principle|rule)\b/gi;
const STORY = /\b(I remember|when I was|one time|I once|we were|he said|she said|then I|last year|years ago|so I)\b/gi;
const CONTRAST = /\b(but|however|although|instead|on the other hand|most people|everyone thinks)\b/gi;
const CONCLUSION = /\b(so the lesson|in the end|the point is|that's why|bottom line|takeaway|remember this)\b/gi;
const FILLER = /\b(um|uh|erm|hmm|you know|like I said)\b/gi;
const QUESTION_START =
  /^(how|why|what|when|where|who|do you|did you|have you|are you|is it|can you|would you|should you)\b/i;
const HOOK_START =
  /^(the (truth|problem|secret|reason|biggest|hardest|best|worst)|nobody|everyone|most people|99%|i (spent|lost|made|built|learned|quit|failed)|stop|start|never|always|don't|do not|here's|this is)\b/i;

function countMatches(text: string, re: RegExp) {
  re.lastIndex = 0;
  return (text.match(re) ?? []).length;
}

function sentenceScore(sentence: string) {
  let score = 0;
  if (QUESTION_START.test(sentence)) score += 6;
  if (HOOK_START.test(sentence)) score += 6;
  if (/\d/.test(sentence)) score += 3;
  score += Math.min(4, countMatches(sentence, EMOTION) * 2);
  score += Math.min(3, countMatches(sentence, SURPRISE) * 1.5);
  if (/[!?]/.test(sentence)) score += 1;
  return score;
}

type AudioProfile = {
  /** Cumulative seconds of speech / silence at each whole second. */
  speech: Float64Array;
  silence: Float64Array;
  maxSec: number;
};

/**
 * Builds prefix sums of speech and silence once, so scoring a candidate
 * window is O(1) instead of scanning every audio window each time.
 */
function buildAudioProfile(audio: AudioAnalysis): AudioProfile {
  const maxSec = Math.max(1, Math.ceil(audio.duration || 0) + 2);
  const speechSec = new Float64Array(maxSec);
  const silenceSec = new Float64Array(maxSec);
  for (const w of audio.windows) {
    const from = Math.max(0, Math.min(maxSec - 1, Math.floor(w.start)));
    const to = Math.max(from + 1, Math.min(maxSec, Math.ceil(w.end)));
    const share = (w.end - w.start) / (to - from);
    for (let i = from; i < to && i < maxSec; i += 1) {
      if (w.kind === "speech") speechSec[i] += share;
      else if (w.kind === "silence") silenceSec[i] += share;
    }
  }
  for (let i = 1; i < maxSec; i += 1) {
    speechSec[i] += speechSec[i - 1];
    silenceSec[i] += silenceSec[i - 1];
  }
  return { speech: speechSec, silence: silenceSec, maxSec };
}

function profileSum(prefix: Float64Array, maxSec: number, start: number, end: number) {
  const a = Math.max(0, Math.min(maxSec - 1, Math.floor(start)));
  const b = Math.max(a, Math.min(maxSec - 1, Math.floor(end)));
  return Math.max(0, prefix[b] - prefix[a]);
}

function scoreWindow(
  segments: Segment[],
  startIdx: number,
  endIdx: number,
  range: { min: number; max: number; ideal: number },
  audio?: AudioAnalysis,
  audioProfile?: AudioProfile,
) {
  const slice = segments.slice(startIdx, endIdx + 1);
  let start = slice[0].start;
  let end = slice[slice.length - 1].end;
  // Snap clip boundaries out of detected silence gaps.
  if (audio) {
    for (const s of audio.silence) {
      if (s.start <= start && start < s.end && s.end - start < 1.5) start = s.end;
      if (s.start < end && end <= s.end && end - s.start < 1.5) end = s.start;
    }
  }
  if (end - start < range.min * 0.65) {
    start = slice[0].start;
    end = slice[slice.length - 1].end;
  }
  const length = end - start;
  if (length < range.min * 0.65 || length > range.max * 1.15) return null;

  const text = slice.map((s) => s.text).join(" ");
  const words = text.split(/\s+/).filter(Boolean).length;
  const density = words / Math.max(1, length);

  let score = 40;
  const reasons: string[] = [];

  const opening = slice[0].text.trim();
  if (QUESTION_START.test(opening)) {
    score += 16;
    reasons.push("opens with a direct question");
  } else if (HOOK_START.test(opening)) {
    score += 18;
    reasons.push("opens with a strong statement");
  } else if (/\d/.test(opening)) {
    score += 10;
    reasons.push("opens with a concrete number");
  }

  const questions = countMatches(text, /\?/g);
  if (questions) {
    score += Math.min(9, questions * 3);
    reasons.push("uses questions to hold attention");
  }

  const numbers = countMatches(text, /\b\d[\d.,]*%?\b/g);
  if (numbers) {
    score += Math.min(12, numbers * 3);
    reasons.push("includes specific data");
  }

  const emotion = countMatches(text, EMOTION);
  if (emotion) {
    score += Math.min(10, emotion * 2.5);
    reasons.push("carries emotional language");
  }

  const surprise = countMatches(text, SURPRISE);
  if (surprise) {
    score += Math.min(9, surprise * 3);
    reasons.push("contains a surprising reveal");
  }

  const story = countMatches(text, STORY);
  if (story) {
    score += Math.min(9, story * 3);
    reasons.push("tells a personal story");
  }

  const value = countMatches(text, VALUE);
  if (value) {
    score += Math.min(8, value * 2);
    reasons.push("explains a concrete idea");
  }

  const contrast = countMatches(text, CONTRAST);
  if (contrast) {
    score += Math.min(6, contrast * 2);
    reasons.push("sets up a contrast or tension");
  }

  const conclusion = Conclusion(slice);
  if (conclusion) {
    score += 7;
    reasons.push("ends on a resolved point");
  }

  const filler = countMatches(text, FILLER);
  score -= Math.min(6, filler * 1.5);

  const idealDistance = Math.abs(length - range.ideal) / Math.max(1, range.ideal);
  score -= Math.min(12, idealDistance * 12);

  if (density < 1.2) {
    score -= 10;
  } else if (density > 3.4) {
    score += 4;
    reasons.push("keeps a fast pace");
  }

  // Audio intelligence adjustments (O(1) prefix-sum lookup).
  if (audio) {
    const profile = audioProfile ?? buildAudioProfile(audio);
    const total = Math.max(0.1, end - start);
    const speechRatio = profileSum(profile.speech, profile.maxSec, start, end) / total;
    const silenceRatio = profileSum(profile.silence, profile.maxSec, start, end) / total;
    if (speechRatio > 0 || silenceRatio > 0) {
      score += Math.round(Math.min(1, speechRatio) * 12);
      score -= Math.round(Math.min(1, silenceRatio) * 22);
      if (silenceRatio > 0.4) score -= 8;
    }
  }

  const finalScore = clamp(Math.round(score), 30, 96);
  return {
    candidate: {
      start: round(start),
      end: round(end),
      title: pickTitle(slice, start),
      description: describe(slice),
      score: finalScore,
      reason: reasons.slice(0, 3).join(", ").replace(/^./, (c) => c.toUpperCase()) || "Coherent spoken segment",
    } satisfies ClipCandidate,
    length,
  };
}

function Conclusion(slice: Segment[]) {
  const tail = slice.slice(-2).map((s) => s.text).join(" ");
  return CONCLUSION.test(tail);
}

function pickTitle(slice: Segment[], start: number) {
  const sentences = slice
    .flatMap((s) => s.text.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/).length >= 3);
  if (!sentences.length) return defaultTitle(start);
  const ranked = sentences
    .map((sentence) => ({ sentence, score: sentenceScore(sentence) }))
    .sort((a, b) => b.score - a.score);
  let best = ranked[0].sentence
    .replace(/^(so|and|but|okay|ok|now|well|um|uh)[,\s]+/i, "")
    .replace(/^(you know|I mean)[,\s]+/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (best.length > 72) {
    best = `${best.slice(0, 72).replace(/\s+\S*$/, "")}…`;
  }
  return best ? best.charAt(0).toUpperCase() + best.slice(1) : defaultTitle(start);
}

function describe(slice: Segment[]) {
  const text = slice.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  if (text.length <= 180) return text;
  return `${text.slice(0, 177).replace(/\s+\S*$/, "")}…`;
}

export function heuristicCandidates(
  segments: Segment[],
  duration: number,
  count: number,
  range: { min: number; max: number; ideal: number },
  audio?: AudioAnalysis,
): ClipCandidate[] {
  // range provided by caller
  const candidates: ClipCandidate[] = [];
  const maxSegments = 24;
  const profile = audio ? buildAudioProfile(audio) : undefined;

  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i; j < Math.min(segments.length, i + maxSegments); j += 1) {
      const length = segments[j].end - segments[i].start;
      if (length > range.max) break;
      if (length < range.min * 0.65) continue;
      const scored = scoreWindow(segments, i, j, range, audio, profile);
      if (scored) candidates.push(scored.candidate);
    }
  }

  if (!candidates.length && segments.length) {
    // Short videos: take the whole spoken section as one clip.
    const start = Math.max(0, segments[0].start - 0.2);
    const end = Math.min(duration, Math.max(segments[segments.length - 1].end + 0.2, start + 5));
    candidates.push({
      start: round(start),
      end: round(end),
      title: pickTitle(segments, start),
      description: describe(segments),
      score: 62,
      reason: "The full spoken section of a short video",
    });
  }

  return selectNonOverlapping(candidates, count);
}

// ---------------------------------------------------------------------------
// LLM moment detection
// ---------------------------------------------------------------------------

const clipSchemaHint = `{"clips":[{"start":0,"end":42.5,"title":"Short punchy title","description":"One sentence describing the moment","score":88,"reason":"Why this moment works"}]}`;

async function llmRequest(prompt: string): Promise<{ clips?: unknown[] }> {
  const res = await fetch(`${config.analysisBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.analysisKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.analysisModel,
      temperature: 0.4,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You select short-form video moments from transcripts. Reply with JSON only, containing a clips array. All timestamps are seconds as numbers.",
        },
        { role: "user", content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Moment detection failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  return JSON.parse(extractJson(content)) as { clips?: unknown[] };
}

function buildMomentPrompt(args: {
  lines: string[];
  duration: number;
  count: number;
  range: { min: number; max: number; ideal: number };
  language: string;
  audioHint: string;
  window?: { index: number; total: number; start: number; end: number };
}) {
  const { lines, duration, count, range, language, audioHint, window } = args;
  const scope = window
    ? `\nYou are reviewing window ${window.index + 1} of ${window.total} of the transcript, covering ${window.start.toFixed(1)}s to ${window.end.toFixed(1)}s. Only choose moments inside this window, and return at most ${Math.max(2, Math.min(6, count))} candidates.`
    : "";
  return `You are the moment-selection engine for an AI video clipping product.
The video is ${duration.toFixed(1)} seconds long (${(duration / 60).toFixed(1)} minutes) and the transcript language is ${language}.${audioHint}${scope}

Transcript segments (index, start-end seconds, text):
${lines.join("\n")}

Select the ${count} best standalone short-form moments.
Rules:
- Each clip must be between ${range.min} and ${range.max} seconds, ideally ~${range.ideal}s.
- Prefer a compelling opening line, one clear idea, enough context, and a satisfying ending.
- Do not pick random speech. Rank by hook strength, emotion, clarity, insight and standalone value.
- Clips must not overlap, must stay inside 0-${duration.toFixed(1)} seconds, and must be sorted by start.
- Titles: under 60 characters, specific, no clickbait numbering, no emojis.
- score: 1-100 estimated engagement potential (not a virality guarantee).
Respond with ONLY valid JSON in this shape: ${clipSchemaHint}`;
}

async function llmWithRetry(prompt: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await llmRequest(prompt);
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 600 + Math.random() * 300));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Moment detection failed.");
}

async function llmCandidates(
  segments: Segment[],
  duration: number,
  count: number,
  range: { min: number; max: number; ideal: number },
  language: string,
  audio?: AudioAnalysis,
  opts: { onProgress?: (fraction: number) => void; shouldCancel?: () => boolean } = {},
): Promise<ClipCandidate[]> {
  const allLines = segments.map(
    (s, i) => `[${i}] ${s.start.toFixed(1)}-${s.end.toFixed(1)} ${s.text.replace(/\s+/g, " ")}`,
  );
  const audioHint = audio
    ? `\nAudio intelligence: ${(audio.speechRatio * 100).toFixed(0)}% speech, ${(audio.musicRatio * 100).toFixed(0)}% music, ${(audio.sfxRatio * 100).toFixed(0)}% sfx, ${(audio.silenceRatio * 100).toFixed(0)}% silence. Silence gaps: ${audio.silence.slice(0, 40).map((s) => `${s.start.toFixed(1)}-${s.end.toFixed(1)}`).join(", ") || "none"}. Prefer moments with strong speech and avoid cutting through silence.`
    : "";

  // Window the transcript so long videos are fully analysed (no silent
  // truncation) and the windows are sent to the model concurrently.
  const windows: Array<{ lines: string[]; start: number; end: number; segStart: number }> = [];
  let current: string[] = [];
  let currentChars = 0;
  let winStart = segments[0]?.start ?? 0;
  let segStart = 0;
  let lastIndex = 0;
  for (let i = 0; i < allLines.length; i += 1) {
    const line = allLines[i];
    if (current.length && currentChars + line.length > 20000) {
      windows.push({ lines: current, start: winStart, end: segments[lastIndex]?.end ?? duration, segStart });
      current = [];
      currentChars = 0;
      winStart = segments[i].start;
      segStart = i;
    }
    current.push(line);
    currentChars += line.length + 1;
    lastIndex = i;
  }
  if (current.length) windows.push({ lines: current, start: winStart, end: segments[lastIndex]?.end ?? duration, segStart });

  let done = 0;
  const validated: ClipCandidate[] = [];
  let failure: unknown = null;
  if (windows.length === 1) {
    const parsed = await llmWithRetry(
      buildMomentPrompt({ lines: windows[0].lines, duration, count, range, language, audioHint }),
    );
    if (!Array.isArray(parsed.clips)) throw new Error("The AI response did not include a clips array.");
    for (const raw of parsed.clips) {
      if (typeof raw !== "object" || raw === null) continue;
      const candidate = validateCandidate(raw as Partial<ClipCandidate>, duration, range);
      if (candidate) validated.push(candidate);
    }
  } else {
    const perWindow = Math.max(2, Math.ceil(count * 1.5 / windows.length) + 2);
    await mapLimit(windows, config.analysisConcurrency, async (win, index) => {
      if (opts.shouldCancel?.()) throw new JobCancelledError();
      try {
        const parsed = await llmWithRetry(
          buildMomentPrompt({ lines: win.lines, duration, count: perWindow, range, language, audioHint, window: { index, total: windows.length, start: win.start, end: win.end } }),
        );
        if (Array.isArray(parsed.clips)) {
          for (const raw of parsed.clips) {
            if (typeof raw !== "object" || raw === null) continue;
            const item = raw as Partial<ClipCandidate>;
            // Keep candidates inside their window so merging windows is safe.
            const s = Math.max(win.start, Number(item.start));
            const e = Math.min(win.end, Number(item.end));
            const candidate = validateCandidate({ ...item, start: s, end: e }, duration, range);
            if (candidate) validated.push(candidate);
          }
        }
      } catch (error) {
        failure = error;
      } finally {
        done += 1;
        opts.onProgress?.(done / windows.length);
      }
    });
    if (!validated.length) {
      throw failure instanceof Error ? failure : new Error("No valid clip timestamps were returned by the AI.");
    }
  }
  if (!validated.length) throw new Error("No valid clip timestamps were returned by the AI.");
  return validated;
}

function extractJson(content: string) {
  const trimmed = content.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("The AI response was not valid JSON.");
  return trimmed.slice(start, end + 1);
}

export async function detectMoments(params: {
  transcript: TranscriptPayload;
  duration: number;
  count: number;
  lengthId: string;
  minClipDuration?: number | null;
  maxClipDuration?: number | null;
  userId?: string | null;
  audio?: AudioAnalysis;
  onProgress?: (fraction: number) => void;
  shouldCancel?: () => boolean;
}): Promise<DetectionResult> {
  const segments = params.transcript.segments.filter(
    (s) => s.end > s.start && s.text.trim().length > 0,
  );
  if (!segments.length) throw new Error("The transcript has no usable spoken segments.");

  const min = params.minClipDuration && params.minClipDuration > 0 ? params.minClipDuration : null;
  const max = params.maxClipDuration && params.maxClipDuration > 0 ? params.maxClipDuration : null;
  const range =
    min !== null || max !== null
      ? { min: min ?? 15, max: max ?? 90, ideal: Math.round(((min ?? 15) + (max ?? 90)) / 2) }
      : lengthRange(params.lengthId);

  let fallbackReason: string | undefined;
  const aiEnabled = isFeatureEnabled(FEATURE_KEYS.aiAnalysis, params.userId);
  if (aiEnabled && config.analysisKey) {
    try {
      const candidates = await llmCandidates(
        segments,
        params.duration,
        params.count,
        range,
        params.transcript.language,
        params.audio,
        { onProgress: params.onProgress, shouldCancel: params.shouldCancel },
      );
      return { candidates: selectNonOverlapping(candidates, params.count), engine: "llm" };
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : "AI moment detection failed.";
    }
  } else if (!aiEnabled) {
    fallbackReason = "AI analysis is turned off, so heuristic transcript scoring was used.";
  } else {
    fallbackReason = "No AI model key configured (DEEPSEEK_API_KEY or OPENAI_API_KEY), so heuristic transcript scoring was used.";
  }

  const candidates = heuristicCandidates(
    segments,
    params.duration,
    params.count,
    range,
    params.audio,
  );
  return { candidates, engine: "heuristic", fallbackReason };
}

export function transcriptTextForRange(
  payload: TranscriptPayload,
  start: number,
  end: number,
) {
  return transcriptForRange(payload.segments, start, end);
}
