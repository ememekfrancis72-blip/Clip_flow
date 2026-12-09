import { config } from "./config";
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

function scoreWindow(
  segments: Segment[],
  startIdx: number,
  endIdx: number,
  range: { min: number; max: number; ideal: number },
) {
  const slice = segments.slice(startIdx, endIdx + 1);
  const start = slice[0].start;
  const end = slice[slice.length - 1].end;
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
): ClipCandidate[] {
  // range provided by caller
  const candidates: ClipCandidate[] = [];
  const maxSegments = 24;

  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i; j < Math.min(segments.length, i + maxSegments); j += 1) {
      const length = segments[j].end - segments[i].start;
      if (length > range.max) break;
      if (length < range.min * 0.65) continue;
      const scored = scoreWindow(segments, i, j, range);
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

async function llmCandidates(
  segments: Segment[],
  duration: number,
  count: number,
  range: { min: number; max: number; ideal: number },
  language: string,
): Promise<ClipCandidate[]> {
  let lines = segments.map(
    (s, i) => `[${i}] ${s.start.toFixed(1)}-${s.end.toFixed(1)} ${s.text.replace(/\s+/g, " ")}`,
  );
  let joined = lines.join("\n");
  if (joined.length > 48000) {
    joined = joined.slice(0, 48000);
    lines = joined.split("\n");
  }

  const prompt = `You are the moment-selection engine for an AI video clipping product.
The video is ${duration.toFixed(1)} seconds long (${(duration / 60).toFixed(1)} minutes) and the transcript language is ${language}.

Transcript segments (index, start-end seconds, text):
${joined}

Select the ${count} best standalone short-form moments.
Rules:
- Each clip must be between ${range.min} and ${range.max} seconds, ideally ~${range.ideal}s.
- Prefer a compelling opening line, one clear idea, enough context, and a satisfying ending.
- Do not pick random speech. Rank by hook strength, emotion, clarity, insight and standalone value.
- Clips must not overlap, must stay inside 0-${duration.toFixed(1)} seconds, and must be sorted by start.
- Titles: under 60 characters, specific, no clickbait numbering, no emojis.
- score: 1-100 estimated engagement potential (not a virality guarantee).
Respond with ONLY valid JSON in this shape: ${clipSchemaHint}`;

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
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Moment detection failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const parsed = JSON.parse(extractJson(content)) as { clips?: unknown[] };
  if (!Array.isArray(parsed.clips)) throw new Error("The AI response did not include a clips array.");

  const validated: ClipCandidate[] = [];
  for (const raw of parsed.clips) {
    if (typeof raw !== "object" || raw === null) continue;
    const candidate = validateCandidate(raw as Partial<ClipCandidate>, duration, range);
    if (candidate) validated.push(candidate);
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
  if (config.analysisKey) {
    try {
      const candidates = await llmCandidates(
        segments,
        params.duration,
        params.count,
        range,
        params.transcript.language,
      );
      return { candidates: selectNonOverlapping(candidates, params.count), engine: "llm" };
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : "AI moment detection failed.";
    }
  } else {
    fallbackReason = "No AI model key configured (DEEPSEEK_API_KEY or OPENAI_API_KEY), so heuristic transcript scoring was used.";
  }

  const candidates = heuristicCandidates(
    segments,
    params.duration,
    params.count,
    range,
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
