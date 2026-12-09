import {
  chunkSegments,
  dedupeCandidates,
  overlapFraction,
  computeOverall,
  rangeFor,
  type AiCandidate,
  type AiSettings,
} from "../../lib/ai-agent";
import type { Segment } from "../../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function mkSeg(start: number, end: number, text: string): Segment {
  return { start, end, text };
}

// ---- chunkSegments ----
{
  const segs: Segment[] = [];
  for (let i = 0; i < 12; i++) segs.push(mkSeg(i * 5, i * 5 + 5, `seg ${i}`));
  const chunks = chunkSegments(segs, 30, 10);
  assert(chunks.length >= 2, "long transcript should produce multiple chunks");
  // offsets preserved
  assert(chunks[0].start === 0, "first chunk starts at 0");
  // coverage: last chunk end reaches total end
  assert(chunks[chunks.length - 1].end >= segs[segs.length - 1].end - 0.01, "last chunk reaches end");
  // overlap: chunks overlap
  if (chunks.length >= 2) {
    assert(chunks[1].start < chunks[0].end, "chunks overlap");
  }
  console.log("PASS chunkSegments basic");
}

// short video -> single chunk
{
  const segs = [mkSeg(0, 5, "a"), mkSeg(5, 10, "b"), mkSeg(10, 15, "c")];
  const chunks = chunkSegments(segs, 60, 20);
  assert(chunks.length === 1, "short transcript should produce one chunk");
  console.log("PASS chunkSegments short");
}

// empty
{
  const chunks = chunkSegments([], 60, 20);
  assert(chunks.length === 0, "empty transcript produces no chunks");
  console.log("PASS chunkSegments empty");
}

// ---- dedupeCandidates ----
{
  const cands: AiCandidate[] = [
    { start: 0, end: 10, title: "A", description: "", reason: "", promptMatch: 90, engagement: 80, emotional: 70, storytelling: 60, hook: 50, context: 80, visual: 40, overall: 90 },
    { start: 2, end: 12, title: "B", description: "", reason: "", promptMatch: 85, engagement: 75, emotional: 65, storytelling: 55, hook: 45, context: 75, visual: 35, overall: 80 },
    { start: 30, end: 40, title: "C", description: "", reason: "", promptMatch: 70, engagement: 60, emotional: 50, storytelling: 40, hook: 30, context: 60, visual: 30, overall: 65 },
  ];
  const deduped = dedupeCandidates(cands, 0.3);
  // A and B overlap heavily -> one removed
  assert(deduped.length === 2, `expected 2 after dedup, got ${deduped.length}`);
  // C retained
  assert(deduped.some((c) => c.title === "C"), "non-overlapping candidate retained");
  console.log("PASS dedupeCandidates");
}

// ---- overlapFraction ----
{
  const a: AiCandidate = { start: 0, end: 10, title: "A", description: "", reason: "", promptMatch: 0, engagement: 0, emotional: 0, storytelling: 0, hook: 0, context: 0, visual: 0, overall: 0 };
  const b: AiCandidate = { start: 5, end: 15, title: "B", description: "", reason: "", promptMatch: 0, engagement: 0, emotional: 0, storytelling: 0, hook: 0, context: 0, visual: 0, overall: 0 };
  const f = overlapFraction(a, b);
  assert(f > 0 && f < 1, "overlap fraction between 0 and 1");
  // 5s overlap / min(10,10) = 0.5
  assert(Math.abs(f - 0.5) < 0.001, `expected 0.5, got ${f}`);
  console.log("PASS overlapFraction");
}

// ---- computeOverall: prompt match has highest weight ----
{
  const highPrompt = computeOverall({ promptMatch: 100, engagement: 0, emotional: 0, storytelling: 0, hook: 0, context: 0, visual: 0 }, "balanced");
  const highEngagement = computeOverall({ promptMatch: 0, engagement: 100, emotional: 0, storytelling: 0, hook: 0, context: 0, visual: 0 }, "balanced");
  assert(highPrompt > highEngagement, "prompt match should outweigh engagement");
  console.log("PASS computeOverall weighting");
}

// relevance preference boosts prompt match further
{
  const rel = computeOverall({ promptMatch: 80, engagement: 50, emotional: 50, storytelling: 50, hook: 50, context: 50, visual: 50 }, "relevance");
  const bal = computeOverall({ promptMatch: 80, engagement: 50, emotional: 50, storytelling: 50, hook: 50, context: 50, visual: 50 }, "balanced");
  assert(rel >= bal, "relevance preference should not lower score");
  console.log("PASS computeOverall preference");
}

// ---- rangeFor ----
{
  const settings: AiSettings = { prompt: "x", durationRange: "30-60", clipCount: 5, selectionPreference: "balanced", aspectRatio: "9:16", quickCategories: [] };
  const r = rangeFor(settings);
  assert(r.min === 30 && r.max === 60, "30-60 range");
  const custom: AiSettings = { prompt: "x", durationRange: "custom", customMin: 20, customMax: 90, clipCount: 5, selectionPreference: "balanced", aspectRatio: "9:16", quickCategories: [] };
  const rc = rangeFor(custom);
  assert(rc.min === 20 && rc.max === 90, "custom range");
  console.log("PASS rangeFor");
}

console.log("\nAll AI agent unit checks passed.");
