import { config } from "./config";
import type { Segment, TranscriptPayload } from "./types";
import { getDb, now, uid } from "./db";
import { mapLimit } from "./perf";

export type AiDurationRange =
  | "10-30"
  | "15-30"
  | "30-60"
  | "60-90"
  | "90-120"
  | "90-180"
  | "120-180"
  | "custom";

export type AiSettings = {
  prompt: string;
  durationRange: AiDurationRange;
  customMin?: number;
  customMax?: number;
  clipCount: number | "all";
  selectionPreference: "engagement" | "relevance" | "storytelling" | "entertainment" | "balanced";
  aspectRatio: "9:16" | "16:9" | "1:1" | "4:5";
  quickCategories: string[];
};

export type AiCandidate = {
  start: number;
  end: number;
  title: string;
  description: string;
  reason: string;
  promptMatch: number;
  engagement: number;
  emotional: number;
  storytelling: number;
  hook: number;
  context: number;
  visual: number;
  overall: number;
};

export type AnalysisResult = {
  candidates: AiCandidate[];
  model: string;
  tokenUsage: number;
  costEstimate: number;
};

const DURATION_MAP: Record<AiDurationRange, { min: number; max: number; ideal: number }> = {
  "10-30": { min: 10, max: 30, ideal: 20 },
  "15-30": { min: 15, max: 30, ideal: 24 },
  "30-60": { min: 30, max: 60, ideal: 42 },
  "60-90": { min: 60, max: 90, ideal: 72 },
  "90-120": { min: 90, max: 120, ideal: 105 },
  "90-180": { min: 90, max: 180, ideal: 120 },
  "120-180": { min: 120, max: 180, ideal: 150 },
  custom: { min: 20, max: 120, ideal: 45 },
};

function rangeFor(s: AiSettings) {
  if (s.durationRange === "custom") {
    const min = Math.max(5, s.customMin ?? 20);
    const max = Math.max(min + 1, s.customMax ?? 120);
    return { min, max, ideal: Math.round((min + max) / 2) };
  }
  return DURATION_MAP[s.durationRange];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (n: number) => Math.round(n * 100) / 100;

export function chunkSegments(segments: Segment[], windowSec: number, overlapSec: number) {
  if (!segments.length) return [];
  const chunks: { start: number; end: number; segments: Segment[] }[] = [];
  const totalStart = segments[0].start;
  const totalEnd = segments[segments.length - 1].end;
  let cursor = totalStart;
  while (cursor < totalEnd) {
    const winEnd = cursor + windowSec;
    const slice = segments.filter((s) => s.end > cursor + 0.1 && s.start < winEnd - 0.1);
    if (slice.length) {
      chunks.push({ start: cursor, end: Math.min(winEnd, totalEnd), segments: slice });
    }
    if (winEnd >= totalEnd) break;
    cursor += windowSec - overlapSec;
    if (cursor < totalStart) cursor = totalStart;
  }
  // ensure last segment covered
  if (chunks.length === 0 || chunks[chunks.length - 1].end < totalEnd - 1) {
    const last = segments.slice(-Math.min(segments.length, 40));
    if (last.length) {
      chunks.push({ start: last[0].start, end: totalEnd, segments: last });
    }
  }
  return chunks;
}

const CANDIDATE_SCHEMA = {
  type: "object",
  properties: {
    candidates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          start: { type: "number" },
          end: { type: "number" },
          title: { type: "string" },
          description: { type: "string" },
          reason: { type: "string" },
          promptMatch: { type: "integer" },
          engagement: { type: "integer" },
          emotional: { type: "integer" },
          storytelling: { type: "integer" },
          hook: { type: "integer" },
          context: { type: "integer" },
          visual: { type: "integer" },
        },
        required: ["start", "end", "title", "description", "reason", "promptMatch", "engagement", "emotional", "storytelling", "hook", "context", "visual"],
        additionalProperties: false,
      },
    },
  },
  required: ["candidates"],
  additionalProperties: false,
};

async function analyzeChunk(params: {
  chunk: { start: number; end: number; segments: Segment[] };
  prompt: string;
  settings: AiSettings;
  range: { min: number; max: number; ideal: number };
  duration: number;
  language: string;
  previousContext?: string;
}): Promise<{ candidates: AiCandidate[]; tokens: number }> {
  const { chunk, prompt, settings, range, duration, language, previousContext } = params;
  const lines = chunk.segments.map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text.replace(/\s+/g, " ")}`).join("\n");
  if (!lines.trim()) return { candidates: [], tokens: 0 };

  const system = `You are 01CLIP's AI video moment discovery engine. You analyze transcript segments from a video and find moments that match the user's natural-language request. You must interpret meaning and context, not just keywords. Return only valid JSON matching the provided schema. All timestamps are seconds as numbers and must fall within the chunk's time range. Score each dimension 0-100. Do not fabricate moments that are not supported by the transcript.

Example JSON output:
{"candidates":[{"start":12.5,"end":57,"title":"Short specific title","description":"One sentence about what happens.","reason":"Why this matches the request.","promptMatch":90,"engagement":80,"emotional":70,"storytelling":75,"hook":85,"context":80,"visual":60}]}`;

  const userMsg = `Video duration: ${duration.toFixed(1)}s. Transcript language: ${language}.
User request: ${prompt}
${settings.quickCategories.length ? `Quick categories: ${settings.quickCategories.join(", ")}` : ""}
Selection preference: ${settings.selectionPreference}
Target clip length: ${range.min}-${range.max}s (ideal ~${range.ideal}s).

Analyze ONLY this transcript window (${chunk.start.toFixed(1)}s to ${chunk.end.toFixed(1)}s):
${lines}

${previousContext ? `Context from previous window: ${previousContext.slice(0, 400)}` : ""}

Find moments in this window that match the user's request. For each:
- start/end within this window, between ${range.min} and ${range.max}s, ideally ~${range.ideal}s.
- title: short, specific, no clickbait numbering, no emojis.
- description: one sentence describing what happens.
- reason: why it matches the user's request, referencing actual content.
- promptMatch: how well it matches the user's described intent (0-100).
- engagement: estimated social media engagement potential (0-100, not a guarantee).
- emotional: emotional impact (0-100).
- storytelling: storytelling quality (0-100).
- hook: strength of opening hook (0-100).
- context: how self-contained/understandable the clip is (0-100).
- visual: estimated visual interest (0-100, based on transcript cues only).

Return at most 6 candidates per window. Only include genuinely relevant moments. If none, return empty array.`;

  const res = await fetch(`${config.analysisBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.analysisKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.analysisModel,
      temperature: 0.3,
      response_format: config.analysisJsonSchema
        ? {
            type: "json_schema",
            json_schema: { name: "clip_candidates", strict: true, schema: CANDIDATE_SCHEMA },
          }
        : { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: userMsg },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`AI analysis failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { total_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const tokens = data.usage?.total_tokens ?? 0;

  let parsed: { candidates?: unknown[] } = { candidates: [] };
  try {
    parsed = JSON.parse(content) as { candidates?: unknown[] };
  } catch {
    return { candidates: [], tokens };
  }
  if (!Array.isArray(parsed.candidates)) return { candidates: [], tokens };

  const out: AiCandidate[] = [];
  for (const raw of parsed.candidates) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    let start = Number(r.start);
    let end = Number(r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    start = clamp(start, chunk.start, chunk.end);
    end = clamp(end, chunk.start, chunk.end);
    if (end - start < 4) {
      end = clamp(start + range.min, chunk.start, chunk.end);
      start = Math.max(chunk.start, end - range.min);
    }
    if (end - start > range.max + 5) end = start + range.max;
    if (end - start < 5) continue;
    // clamp to video duration
    start = clamp(start, 0, Math.max(0, duration - 1));
    end = clamp(end, 0, duration);
    if (end - start < 5) continue;

    const promptMatch = clamp(Math.round(Number(r.promptMatch) || 60), 1, 100);
    const engagement = clamp(Math.round(Number(r.engagement) || 50), 1, 100);
    const emotional = clamp(Math.round(Number(r.emotional) || 40), 1, 100);
    const storytelling = clamp(Math.round(Number(r.storytelling) || 40), 1, 100);
    const hook = clamp(Math.round(Number(r.hook) || 50), 1, 100);
    const context = clamp(Math.round(Number(r.context) || 50), 1, 100);
    const visual = clamp(Math.round(Number(r.visual) || 40), 1, 100);

    const overall = computeOverall(
      { promptMatch, engagement, emotional, storytelling, hook, context, visual },
      settings.selectionPreference,
    );

    out.push({
      start: round(start),
      end: round(end),
      title: String(r.title ?? "").trim().slice(0, 90) || `Moment at ${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, "0")}`,
      description: String(r.description ?? "").trim().slice(0, 400),
      reason: String(r.reason ?? "").trim().slice(0, 400),
      promptMatch,
      engagement,
      emotional,
      storytelling,
      hook,
      context,
      visual,
      overall: clamp(overall, 1, 100),
    });
  }
  return { candidates: out, tokens };
}

export function overlapFraction(a: AiCandidate, b: AiCandidate) {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (overlap <= 0) return 0;
  return overlap / Math.min(a.end - a.start, b.end - b.start);
}

export function dedupeCandidates(candidates: AiCandidate[], maxOverlap = 0.3) {
  const sorted = [...candidates].sort((a, b) => b.overall - a.overall);
  const kept: AiCandidate[] = [];
  for (const c of sorted) {
    if (kept.some((k) => overlapFraction(k, c) > maxOverlap)) continue;
    kept.push(c);
  }
  return kept;
}

export function computeOverall(
  scores: { promptMatch: number; engagement: number; emotional: number; storytelling: number; hook: number; context: number; visual: number },
  preference: AiSettings["selectionPreference"],
): number {
  const { promptMatch, engagement, emotional, storytelling, hook, context, visual } = scores;
  return clamp(Math.round(
    promptMatch * 0.4 +
      (preference === "relevance" ? promptMatch * 0.2 : 0) +
      engagement * 0.15 +
      emotional * 0.1 +
      storytelling * 0.1 +
      hook * 0.1 +
      context * 0.1 +
      visual * 0.05,
  ), 1, 100);
}

export async function runAiAnalysis(params: {
  transcript: TranscriptPayload;
  duration: number;
  settings: AiSettings;
  onProgress?: (stage: string, progress: number) => void;
}): Promise<AnalysisResult> {
  const { transcript, duration, settings, onProgress } = params;
  const segments = transcript.segments.filter((s) => s.end > s.start && s.text.trim().length > 0);
  if (!segments.length) throw new Error("The transcript has no usable spoken segments.");

  const range = rangeFor(settings);
  const progress = onProgress ?? (() => {});

  progress("analysing_segments", 5);

  // adaptive chunking: ~90s windows with 20s overlap, fewer for short videos
  const windowSec = duration > 1800 ? 120 : duration > 600 ? 90 : 60;
  const overlapSec = 20;
  const chunks = chunkSegments(segments, windowSec, overlapSec);

  const allCandidates: AiCandidate[] = [];
  let totalTokens = 0;
  let failedChunks = 0;
  let lastError = "";
  let completed = 0;

  // Independent transcript windows are analysed concurrently (bounded), with
  // one retry per window. The results are merged in window order below.
  const chunkResults = await mapLimit(chunks, config.analysisConcurrency, async (chunk) => {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await analyzeChunk({
          chunk,
          prompt: settings.prompt,
          settings,
          range,
          duration,
          language: transcript.language,
        });
        completed += 1;
        progress("analysing_segments", Math.round(10 + (70 * completed) / Math.max(1, chunks.length)));
        return result;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 600 + Math.random() * 300));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }).catch((err) => {
    lastError = err instanceof Error ? err.message : String(err);
    return null;
  });

  if (chunkResults) {
    for (let i = 0; i < chunkResults.length; i += 1) {
      const result = chunkResults[i];
      if (!result) {
        failedChunks += 1;
        continue;
      }
      allCandidates.push(...result.candidates);
      totalTokens += result.tokens;
    }
  } else {
    failedChunks = chunks.length;
  }

  if (chunks.length > 0 && failedChunks === chunks.length) {
    throw new Error(lastError || "All analysis chunks failed.");
  }

  progress("discovering_moments", 82);

  // dedupe overlapping candidates globally
  const deduped = dedupeCandidates(allCandidates, 0.3);

  // sort by overall desc, then promptMatch
  deduped.sort((a, b) => b.overall - a.overall || b.promptMatch - a.promptMatch);

  // apply count limit
  let final = deduped;
  if (settings.clipCount !== "all") {
    const n = Math.max(1, Math.min(settings.clipCount, deduped.length));
    final = deduped.slice(0, n);
  }

  // sort by start time for display
  final.sort((a, b) => a.start - b.start);

  progress("ranking_candidates", 95);

  // rough cost estimate from the analysis model's token prices; assume 70/30 input/output
  const costEstimate =
    (totalTokens / 1_000_000) *
    (0.7 * config.analysisInputPrice + 0.3 * config.analysisOutputPrice);

  return {
    candidates: final,
    model: config.analysisModel,
    tokenUsage: totalTokens,
    costEstimate,
  };
}

export function saveAnalysis(params: {
  analysisId: string;
  candidates: AiCandidate[];
}) {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO ai_candidates (id, analysis_id, start_time, end_time, title, description, reason, prompt_match, engagement, emotional, storytelling, hook, context, visual, overall, selected, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  );
  for (const c of params.candidates) {
    stmt.run(
      uid(),
      params.analysisId,
      c.start,
      c.end,
      c.title,
      c.description,
      c.reason,
      c.promptMatch,
      c.engagement,
      c.emotional,
      c.storytelling,
      c.hook,
      c.context,
      c.visual,
      c.overall,
      now(),
    );
  }
}

export function filterSegmentsToRange(
  segments: Segment[],
  rangeStart: number | null | undefined,
  rangeEnd: number | null | undefined,
): Segment[] {
  const rs = rangeStart ?? 0;
  const re = rangeEnd ?? Number.POSITIVE_INFINITY;
  return segments.filter((s) => s.end > rs + 0.1 && s.start < re - 0.1);
}

export function applyTimestampOffset<T extends { start: number; end: number }>(
  items: T[],
  offset: number | null | undefined,
): T[] {
  const o = offset ?? 0;
  return items.map((item) => ({ ...item, start: item.start + o, end: item.end + o }));
}

export function normalizeGeneratedClip(
  candidate: { start_time: number; end_time: number },
  opts: {
    rangeStart: number;
    rangeEnd: number;
    sourceDuration: number;
    minDur: number;
    maxDur: number;
  },
): { start: number; end: number } | null {
  const { rangeStart, rangeEnd, sourceDuration, minDur, maxDur } = opts;
  let start = Math.max(rangeStart, Number(candidate.start_time));
  let end = Math.min(rangeEnd, Number(candidate.end_time));
  // expand if too short
  if (end - start < minDur) {
    const need = minDur - (end - start);
    const canEnd = Math.min(rangeEnd, end + need);
    end = canEnd;
    if (end - start < minDur) {
      const canStart = Math.max(rangeStart, start - (minDur - (end - start)));
      start = canStart;
    }
  }
  if (end - start > maxDur) end = start + maxDur;
  // validate
  if (end <= start) return null;
  if (start < 0 || end > sourceDuration + 0.05) return null;
  if (end - start < 4) return null;
  return { start, end };
}

export { rangeFor };
