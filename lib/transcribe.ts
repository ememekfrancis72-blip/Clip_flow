import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { config } from "./config";
import { FEATURE_KEYS, isFeatureEnabled } from "./feature-flags";
import { ffmpegPath, run } from "./ffmpeg";
import { JobCancelledError, mapLimit } from "./perf";
import type { Segment, TranscriptPayload, Word } from "./types";

const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  afrikaans: "af", albanian: "sq", amharic: "am", arabic: "ar", armenian: "hy", assamese: "as",
  azerbaijani: "az", basque: "eu", belarusian: "be", bengali: "bn", bosnian: "bs", bulgarian: "bg",
  catalan: "ca", chinese: "zh", croatian: "hr", czech: "cs", danish: "da", dutch: "nl",
  english: "en", estonian: "et", filipino: "tl", finnish: "fi", french: "fr", galician: "gl",
  georgian: "ka", german: "de", greek: "el", gujarati: "gu", hebrew: "he", hindi: "hi",
  hungarian: "hu", icelandic: "is", indonesian: "id", irish: "ga", italian: "it", japanese: "ja",
  kannada: "kn", kazakh: "kk", khmer: "km", korean: "ko", lao: "lo", latvian: "lv",
  lithuanian: "lt", macedonian: "mk", malay: "ms", malayalam: "ml", maltese: "mt",
  maori: "mi", marathi: "mr", mongolian: "mn", nepali: "ne", norwegian: "no", odia: "or",
  pashto: "ps", persian: "fa", polish: "pl", portuguese: "pt", punjabi: "pa", romanian: "ro",
  russian: "ru", samoan: "sm", serbian: "sr", shona: "sn", sindhi: "sd", sinhala: "si",
  slovak: "sk", slovenian: "sl", somali: "so", spanish: "es", sundanese: "su", swahili: "sw",
  swedish: "sv", tagalog: "tl", tamil: "ta", telugu: "te", thai: "th", turkish: "tr",
  ukrainian: "uk", urdu: "ur", uzbek: "uz", vietnamese: "vi", welsh: "cy", xhosa: "xh",
  yoruba: "yo", zulu: "zu",
};

export function normalizeLanguageCode(input: unknown): string | undefined {
  if (input === null || input === undefined) return undefined;
  let value = String(input).trim();
  if (!value) return undefined;
  if (value.toLowerCase() === "auto" || value.toLowerCase() === "unknown") return undefined;
  // Regional variant like hi-IN or en_US.
  const regionMatch = value.match(/^([A-Za-z]{2,3})[-_]/);
  if (regionMatch) value = regionMatch[1];
  const lower = value.toLowerCase();
  if (/^[a-z]{2,3}$/.test(lower)) return lower;
  const mapped = LANGUAGE_NAME_TO_CODE[lower];
  if (mapped) return mapped;
  // Try removing spaces.
  const compact = lower.replace(/\s+/g, "");
  return LANGUAGE_NAME_TO_CODE[compact];
}

let rateLimitUntil = 0;

function parseRetryAfterMs(res: Response, bodyText: string): number {
  const header = res.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const reset = res.headers.get("x-ratelimit-reset") || res.headers.get("x-ratelimit-reset-requests");
  if (reset) {
    const n = Number(reset);
    if (Number.isFinite(n) && n > 0) {
      // Some providers return seconds, others a unix timestamp.
      const ms = n > 1e12 ? n - Date.now() : n * 1000;
      if (ms > 0) return Math.ceil(ms);
    }
  }
  try {
    const parsed = JSON.parse(bodyText) as { retry_after?: number; retryAfter?: number; error?: { retry_after?: number } };
    const v = parsed.retry_after ?? parsed.retryAfter ?? parsed.error?.retry_after;
    if (typeof v === "number" && v > 0) return Math.ceil(v * 1000);
  } catch {
    /* ignore */
  }
  return 0;
}

export class ProviderUnavailableError extends Error {
  code: string;
  constructor(message: string, code = "provider_unavailable") {
    super(message);
    this.code = code;
  }
}

/**
 * Splits long audio into fixed windows. Chunks are extracted in parallel and
 * then transcribed in parallel, so a 60-minute video no longer uploads one
 * huge file in a single sequential request. Short audio stays one request.
 */
async function chunkAudio(audioPath: string, workDir: string, duration: number, chunkSeconds = config.transcribeChunkSeconds) {
  const stat = fs.statSync(audioPath);
  if (stat.size <= 23 * 1024 * 1024 && duration <= chunkSeconds + 1) {
    return [{ path: audioPath, offset: 0 }];
  }
  const windows: Array<{ offset: number; index: number }> = [];
  for (let offset = 0, i = 0; offset < duration; offset += chunkSeconds, i += 1) {
    windows.push({ offset, index: i });
  }
  return mapLimit(windows, 2, async ({ offset, index }) => {
    const out = path.join(workDir, `audio-part-${index}.flac`);
    await run(
      ffmpegPath(),
      [
        "-y",
        "-ss",
        String(offset),
        "-t",
        String(chunkSeconds),
        "-i",
        audioPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "flac",
        out,
      ],
      { label: "Audio chunking", timeoutMs: 5 * 60_000 },
    );
    return { path: out, offset };
  });
}

type VerboseResponse = {
  text?: string;
  language?: string;
  segments?: Array<{ start: number; end: number; text: string }>;
  words?: Array<{ word: string; start: number; end: number }>;
};

async function openaiTranscribeOnce(file: string, language?: string): Promise<VerboseResponse> {
  // openAsBlob streams the file from disk instead of copying it into memory.
  const blob =
    typeof (fs as unknown as { openAsBlob?: (p: string) => Promise<Blob> }).openAsBlob === "function"
      ? await (fs as unknown as { openAsBlob: (p: string) => Promise<Blob> }).openAsBlob(file)
      : new Blob([new Uint8Array(fs.readFileSync(file))], { type: "audio/flac" });
  const form = new FormData();
  form.append("file", blob, path.basename(file));
  form.append("model", config.transcriptionModel);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  // Preserve the original spoken language: only force a language when one was
  // already detected, never default to English. Normalize names to ISO codes.
  const code = normalizeLanguageCode(language);
  if (code) {
    form.append("language", code);
  }

  const res = await fetch(`${config.transcriptionBaseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.transcriptionKey}` },
    body: form,
    signal: AbortSignal.timeout(20 * 60_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status >= 500;
    const retryAfterMs = res.status === 429 ? parseRetryAfterMs(res, text) : 0;
    if (res.status === 429) {
      const until = Date.now() + (retryAfterMs || 5 * 60 * 1000);
      if (until > rateLimitUntil) rateLimitUntil = until;
    }
    const error = new Error(
      `Transcription provider returned ${res.status}. ${extractApiError(text) || "Check OPENAI_API_KEY and billing."}`,
    ) as Error & { retryable?: boolean; retryAfterMs?: number; status?: number };
    error.retryable = retryable;
    error.status = res.status;
    error.retryAfterMs = retryAfterMs;
    throw error;
  }
  return (await res.json()) as VerboseResponse;
}

/** Uploads one audio file, retrying transient provider/network errors. */
async function openaiTranscribe(file: string, language?: string): Promise<VerboseResponse> {
  const attempts = 1 + config.transcribeRetries;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // Respect a provider-wide rate limit before every attempt.
    if (rateLimitUntil > Date.now()) {
      const wait = rateLimitUntil - Date.now();
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    try {
      return await openaiTranscribeOnce(file, language);
    } catch (error) {
      lastError = error;
      const status = (error as { status?: number }).status;
      const retryAfterMs = (error as { retryAfterMs?: number }).retryAfterMs || 0;
      const retryable = (error as { retryable?: boolean }).retryable !== false;
      if (!retryable || attempt >= attempts - 1) break;
      let delay = 800 * 2 ** attempt + Math.random() * 300;
      if (status === 429) {
        delay = retryAfterMs > 0 ? retryAfterMs + Math.random() * 1000 : Math.max(delay, 60_000);
        if (delay > 10 * 60 * 1000) delay = 10 * 60 * 1000; // cap at 10 minutes
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Transcription failed.");
}

function extractApiError(raw: string) {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    return parsed.error?.message ?? "";
  } catch {
    return raw.slice(0, 200);
  }
}

export async function transcribeWithOpenAI(
  audioPath: string,
  duration: number,
  workDir: string,
  offset = 0,
  opts: { onProgress?: (done: number, total: number) => void; shouldCancel?: () => boolean; language?: string } = {},
): Promise<TranscriptPayload> {
  const chunks = await chunkAudio(audioPath, workDir, duration);
  const words: Word[] = [];
  const segments: Segment[] = [];
  let language = normalizeLanguageCode(opts.language) || "";
  let done = 0;

  const cachePath = (i: number) => path.join(workDir, `transcript-chunk-${i}.json`);
  const readCache = (i: number): VerboseResponse | null => {
    try {
      if (fs.existsSync(cachePath(i))) return JSON.parse(fs.readFileSync(cachePath(i), "utf8")) as VerboseResponse;
    } catch {
      /* ignore */
    }
    return null;
  };
  const writeCache = (i: number, r: VerboseResponse) => {
    try {
      fs.writeFileSync(cachePath(i), JSON.stringify(r), "utf8");
    } catch {
      /* ignore */
    }
  };

  // Detect the spoken language from the first chunk first, then force that
  // language for every other chunk. This keeps a single language across the
  // whole transcript instead of letting each chunk re-detect (and drift).
  const results: Array<{ chunk: { path: string; offset: number }; result: VerboseResponse }> = [];
  if (chunks.length > 1) {
    if (opts.shouldCancel?.()) throw new JobCancelledError();
    let first = readCache(0);
    if (!first) {
      first = await openaiTranscribe(chunks[0].path, language || undefined);
      writeCache(0, first);
    }
    if (!language) language = normalizeLanguageCode(first.language) || "";
    results.push({ chunk: chunks[0], result: first });
    done += 1;
    opts.onProgress?.(done, chunks.length);
    const rest = await mapLimit(chunks.slice(1), config.transcribeConcurrency, async (chunk, idx) => {
      const i = idx + 1;
      if (opts.shouldCancel?.()) throw new JobCancelledError();
      let result = readCache(i);
      if (!result) {
        result = await openaiTranscribe(chunk.path, language || undefined);
        writeCache(i, result);
      }
      done += 1;
      opts.onProgress?.(done, chunks.length);
      return { chunk, result };
    });
    results.push(...rest);
  } else {
    if (opts.shouldCancel?.()) throw new JobCancelledError();
    let result = readCache(0);
    if (!result) {
      result = await openaiTranscribe(chunks[0].path, language || undefined);
      writeCache(0, result);
    }
    if (!language) language = normalizeLanguageCode(result.language) || "";
    results.push({ chunk: chunks[0], result });
    done += 1;
    opts.onProgress?.(done, chunks.length);
  }
  let fullText = "";
  for (const { chunk, result } of results) {
    if (!language) language = normalizeLanguageCode(result.language) || language;
    fullText += `${result.text ?? ""} `;
    for (const w of result.words ?? []) {
      const start = w.start + chunk.offset + offset;
      const end = w.end + chunk.offset + offset;
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        words.push({ word: w.word.trim(), start, end });
      }
    }
    if (!(result.words ?? []).length) {
      for (const s of result.segments ?? []) {
        segments.push({
          start: s.start + chunk.offset + offset,
          end: s.end + chunk.offset + offset,
          text: s.text.trim(),
        });
      }
    }
  }

  if (!words.length && !segments.length) {
    throw new Error("The transcription provider returned no speech for this video.");
  }

  if (words.length && !segments.length) {
    segments.push(...groupWordsIntoPhrases(words));
  }
  if (segments.length && !words.length) {
    words.push(...segmentsToWords(segments));
  }

  return {
    text: fullText.trim() || segments.map((s) => s.text).join(" "),
    language: language || "auto",
    segments,
    words,
    alignment: "word",
    provider:
      config.transcriptionProvider === "groq"
        ? "groq"
        : config.transcriptionProvider === "custom"
          ? "custom"
          : "openai",
  };
}

export async function transcribeWithLocalWhisper(
  audioPath: string,
  workDir: string,
  offset = 0,
): Promise<TranscriptPayload> {
  const output = path.join(workDir, "whisper.json");
  const command = config.whisperCmd
    .replace(/\{audio\}/g, shellQuote(audioPath))
    .replace(/\{output\}/g, shellQuote(output));
  if (!command.includes(output)) {
    throw new ProviderUnavailableError(
      "WHISPER_CMD must reference {audio} and {output} placeholders.",
      "whisper_config",
    );
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn("sh", ["-c", command], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Local Whisper failed (${code}): ${stderr.slice(-400)}`));
    });
  });

  const raw = JSON.parse(fs.readFileSync(output, "utf8")) as Record<string, unknown>;
  const payload = parseWhisperJson(raw);
  if (offset > 0) {
    payload.segments = payload.segments.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset }));
    if (payload.words) payload.words = payload.words.map((w) => ({ ...w, start: w.start + offset, end: w.end + offset }));
  }
  return payload;
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseWhisperJson(raw: Record<string, unknown>): TranscriptPayload {
  // whisper.cpp style
  const cpp = raw.transcription as
    | Array<{ timestamps?: { from?: string; to?: string }; offsets?: { from?: number; to?: number }; text?: string }>
    | undefined;
  if (Array.isArray(cpp)) {
    const segments: Segment[] = cpp.map((item) => ({
      start: (item.offsets?.from ?? parseTimestamp(item.timestamps?.from)) / 1000,
      end: (item.offsets?.to ?? parseTimestamp(item.timestamps?.to)) / 1000,
      text: (item.text ?? "").trim(),
    }));
    return {
      text: segments.map((s) => s.text).join(" "),
      language: String(raw.language ?? "auto"),
      segments,
      words: segmentsToWords(segments),
      alignment: "segment",
      provider: "local-whisper",
    };
  }
  // faster-whisper / OpenAI-compatible style
  const segmentsRaw = (raw.segments ?? []) as Array<{
    start: number;
    end: number;
    text: string;
    words?: Array<{ word: string; start: number; end: number }>;
  }>;
  const segments: Segment[] = segmentsRaw.map((s) => ({
    start: Number(s.start) || 0,
    end: Number(s.end) || 0,
    text: (s.text ?? "").trim(),
    words: s.words?.map((w) => ({
      word: w.word.trim(),
      start: Number(w.start),
      end: Number(w.end),
    })),
  }));
  const hasWordTimings = segments.some((s) => s.words?.length);
  const words = hasWordTimings
    ? segments.flatMap((s) => s.words ?? [])
    : segmentsToWords(segments);
  return {
    text: String(raw.text ?? segments.map((s) => s.text).join(" ")),
    language: String(raw.language ?? "en"),
    segments,
    words,
    alignment: hasWordTimings ? "word" : "segment",
    provider: "local-whisper",
  };
}

function parseTimestamp(stamp: string | undefined) {
  if (!stamp) return 0;
  const [h, m, s] = stamp.split(":").map(Number);
  return Math.round(((h || 0) * 3600 + (m || 0) * 60 + (s || 0)) * 1000);
}

export function groupWordsIntoPhrases(words: Word[]): Segment[] {
  const segments: Segment[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (!current.length) return;
    segments.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      text: current.map((w) => w.word).join(" ").trim(),
    });
    current = [];
  };
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const next = words[i + 1];
    current.push(w);
    if (
      current.length >= 12 ||
      !next ||
      next.start - w.end > 0.7 ||
      /[.!?]$/.test(w.word)
    ) {
      flush();
    }
  }
  flush();
  return segments;
}

export function segmentsToWords(segments: Segment[]): Word[] {
  const words: Word[] = [];
  for (const segment of segments) {
    const tokens = segment.text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const weights = tokens.map((t) => Math.max(1, t.replace(/[^\w']/g, "").length));
    const total = weights.reduce((a, b) => a + b, 0);
    const span = Math.max(0.1, segment.end - segment.start);
    let cursor = segment.start;
    tokens.forEach((token, i) => {
      const share = (weights[i] / total) * span;
      words.push({ word: token, start: cursor, end: cursor + share });
      cursor += share;
    });
  }
  return words;
}

/** Parses SRT, WebVTT, or plain text into a transcript. */
export function parseManualTranscript(raw: string, duration: number): TranscriptPayload {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("The transcript is empty.");
  const isSrt = /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(text);
  if (isSrt) return parseSrtLike(text, duration);

  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 8) {
    throw new Error(
      "Paste a longer transcript, or upload an SRT/VTT file with timestamps for accurate clip boundaries.",
    );
  }
  const wordsPerSecond = 2.6;
  const estimatedDuration = Math.min(duration, tokens.length / wordsPerSecond);
  const segmentSize = 14;
  const segments: Segment[] = [];
  let cursor = 0;
  for (let i = 0; i < tokens.length; i += segmentSize) {
    const chunk = tokens.slice(i, i + segmentSize);
    const seconds = chunk.length / wordsPerSecond;
    const start = Math.min(duration, cursor);
    const end = Math.min(duration, start + seconds);
    segments.push({ start, end, text: chunk.join(" ") });
    cursor = end + 0.15;
    if (cursor >= duration) break;
  }
  return {
    text,
    language: "auto",
    segments,
    alignment: "estimated",
    provider: "manual",
  };
}

function parseSrtLike(text: string, duration: number): TranscriptPayload {
  const blocks = text.split(/\n\n+/);
  const segments: Segment[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter(Boolean);
    const timeLine = lines.find((l) => l.includes("-->"));
    if (!timeLine) continue;
    const [from, to] = timeLine.split("-->").map((s) => s.trim());
    const start = toSeconds(from);
    const end = Math.min(duration, toSeconds(to));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const content = lines
      .filter((l) => l !== timeLine && !/^\d+$/.test(l.trim()))
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (content) segments.push({ start: Math.min(start, duration), end, text: content });
  }
  if (!segments.length) throw new Error("No valid subtitle cues were found.");
  segments.sort((a, b) => a.start - b.start);
  return {
    text: segments.map((s) => s.text).join(" "),
    language: "auto",
    segments,
    alignment: "segment",
    provider: "manual",
  };
}

function toSeconds(stamp: string) {
  const cleaned = stamp.replace(",", ".").trim();
  const parts = cleaned.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return Number(cleaned);
}

/**
 * Best-effort check that automatic transcription can work, run before a large
 * upload starts so a bad key does not waste the upload. Returns a message for
 * the user, or null when processing can go ahead.
 */
export async function transcriptionPreflight(
  hasPastedTranscript: boolean,
  userId?: string | null,
): Promise<string | null> {
  if (hasPastedTranscript) return null;
  if (!isFeatureEnabled(FEATURE_KEYS.aiTranscription, userId)) {
    return "Automatic transcription is turned off. Paste a transcript when you create the project.";
  }
  if (config.whisperCmd) return null;
  if (!config.transcriptionKey) {
    return "Speech-to-text is not set up. Paste a transcript when you create the project, or add a Groq/OpenAI key on the server.";
  }
  try {
    const url = `${config.transcriptionBaseUrl}/models`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${config.transcriptionKey}`,
    };
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401 || res.status === 403) {
      return "The server's speech-to-text key was rejected. Paste a transcript when you create the project, or add a valid key.";
    }
  } catch {
    // Network trouble is not an auth failure: let the upload continue and let
    // processing report the real error.
  }
  return null;
}

export async function transcribe(
  audioPath: string,
  duration: number,
  workDir: string,
  offset = 0,
  userId?: string | null,
  opts: { onProgress?: (done: number, total: number) => void; shouldCancel?: () => boolean; language?: string } = {},
): Promise<TranscriptPayload> {
  if (!isFeatureEnabled(FEATURE_KEYS.aiTranscription, userId)) {
    throw new ProviderUnavailableError(
      "Automatic transcription is turned off by an administrator. Paste a transcript when creating the project.",
      "transcription_unavailable",
    );
  }
  if (config.transcriptionKey) {
    return transcribeWithOpenAI(audioPath, duration, workDir, offset, opts);
  }
  if (config.whisperCmd) {
    return transcribeWithLocalWhisper(audioPath, workDir, offset);
  }
  throw new ProviderUnavailableError(
    "Automatic transcription is not configured. Add OPENAI_API_KEY (or WHISPER_CMD) to enable it, or paste a transcript when creating the project.",
    "transcription_unavailable",
  );
}

/** Rebuilds a transcript payload from stored JSON. */
export function loadTranscriptPayload(timestamps: string): TranscriptPayload {
  const parsed = JSON.parse(timestamps) as TranscriptPayload & { words?: Word[] };
  const segments = parsed.segments ?? [];
  return {
    text: parsed.text ?? segments.map((s) => s.text).join(" "),
    language: parsed.language ?? "auto",
    segments,
    // Keep stored word timings so captions stay word-accurate after reload.
    ...(Array.isArray(parsed.words) && parsed.words.length ? { words: parsed.words } : {}),
    alignment: parsed.alignment ?? "segment",
    provider: parsed.provider ?? "stored",
  };
}

export function wordsForPayload(payload: TranscriptPayload): Word[] {
  const anyPayload = payload as TranscriptPayload & { words?: Word[] };
  if (anyPayload.words?.length) return anyPayload.words;
  const segments = payload.segments;
  if (segments.some((s) => s.words?.length)) {
    return segments.flatMap((s) => s.words ?? []);
  }
  return segmentsToWords(segments);
}

export function transcriptionRateLimitUntil(): number {
  return rateLimitUntil;
}

export function isTranscriptionRateLimited(): boolean {
  return rateLimitUntil > Date.now();
}

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "clipflow-"));
