import {
  filterSegmentsToRange,
  applyTimestampOffset,
  normalizeGeneratedClip,
} from "../../lib/ai-agent";
import type { Segment } from "../../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

// ---- filterSegmentsToRange ----
{
  const segs: Segment[] = [
    { start: 0, end: 5, text: "a" },
    { start: 10, end: 15, text: "b" },
    { start: 20, end: 25, text: "c" },
    { start: 30, end: 35, text: "d" },
  ];
  const filtered = filterSegmentsToRange(segs, 12, 28);
  // segment b (10-15) overlaps, c (20-25) inside; a (0-5) and d (30-35) out
  assert(filtered.length === 2, `expected 2 segments, got ${filtered.length}`);
  assert(filtered.some((s) => s.text === "b"), "segment b retained");
  assert(filtered.some((s) => s.text === "c"), "segment c retained");
  assert(!filtered.some((s) => s.text === "a"), "segment a filtered");
  assert(!filtered.some((s) => s.text === "d"), "segment d filtered");
  console.log("PASS filterSegmentsToRange basic");
}

// entire range keeps all
{
  const segs: Segment[] = [
    { start: 0, end: 5, text: "a" },
    { start: 10, end: 15, text: "b" },
  ];
  const filtered = filterSegmentsToRange(segs, 0, 100);
  assert(filtered.length === 2, "all segments kept for full range");
  console.log("PASS filterSegmentsToRange full");
}

// null range keeps all (Infinity end)
{
  const segs: Segment[] = [{ start: 0, end: 5, text: "a" }];
  const filtered = filterSegmentsToRange(segs, null, null);
  assert(filtered.length === 1, "null range keeps segment");
  console.log("PASS filterSegmentsToRange null");
}

// ---- applyTimestampOffset ----
{
  const segs: Segment[] = [
    { start: 0, end: 5, text: "a" },
    { start: 5, end: 10, text: "b" },
  ];
  const shifted = applyTimestampOffset(segs, 120);
  assert(shifted[0].start === 120 && shifted[0].end === 125, "offset applied to start/end");
  assert(shifted[1].start === 125 && shifted[1].end === 130, "second segment shifted");
  // original unchanged
  assert(segs[0].start === 0, "original not mutated");
  console.log("PASS applyTimestampOffset basic");
}

{
  const segs: Segment[] = [{ start: 1, end: 2, text: "x" }];
  const shifted = applyTimestampOffset(segs, 0);
  assert(shifted[0].start === 1 && shifted[0].end === 2, "zero offset no change");
  console.log("PASS applyTimestampOffset zero");
}

// words too
{
  const words = [{ start: 0, end: 1, word: "hi" }];
  const shifted = applyTimestampOffset(words, 50);
  assert(shifted[0].start === 50 && shifted[0].end === 51, "word offset");
  console.log("PASS applyTimestampOffset words");
}

// ---- normalizeGeneratedClip: range filtering ----
{
  const res = normalizeGeneratedClip(
    { start_time: -5, end_time: 3 },
    { rangeStart: 10, rangeEnd: 20, sourceDuration: 100, minDur: 5, maxDur: 30 },
  );
  // candidate outside range gets expanded into the range window
  assert(res !== null, "out-of-range candidate expanded into range");
  assert(res!.start >= 10 && res!.end <= 20, "expanded candidate stays in range");
  console.log("PASS normalizeGeneratedClip out of range expansion");
}

{
  const res = normalizeGeneratedClip(
    { start_time: 12, end_time: 16 },
    { rangeStart: 10, rangeEnd: 20, sourceDuration: 100, minDur: 5, maxDur: 30 },
  );
  assert(res !== null, "in-range candidate accepted");
  assert(res!.start >= 10 && res!.end <= 20, "stays within range");
  console.log("PASS normalizeGeneratedClip in range");
}

// ---- min duration enforcement (expand) ----
{
  const res = normalizeGeneratedClip(
    { start_time: 12, end_time: 13 },
    { rangeStart: 10, rangeEnd: 20, sourceDuration: 100, minDur: 5, maxDur: 30 },
  );
  assert(res !== null, "short candidate expanded, not rejected");
  assert(res!.end - res!.start >= 5 - 1e-9, `min duration enforced: ${res!.end - res!.start}`);
  assert(res!.start >= 10 && res!.end <= 20, "expansion stays in range");
  console.log("PASS normalizeGeneratedClip min expand");
}

// ---- max duration enforcement (cap) ----
{
  const res = normalizeGeneratedClip(
    { start_time: 10, end_time: 50 },
    { rangeStart: 0, rangeEnd: 100, sourceDuration: 100, minDur: 5, maxDur: 20 },
  );
  assert(res !== null, "long candidate accepted");
  assert(res!.end - res!.start <= 20 + 1e-9, `max duration enforced: ${res!.end - res!.start}`);
  console.log("PASS normalizeGeneratedClip max cap");
}

// ---- source duration validation ----
{
  const res = normalizeGeneratedClip(
    { start_time: 95, end_time: 110 },
    { rangeStart: 0, rangeEnd: 100, sourceDuration: 100, minDur: 5, maxDur: 30 },
  );
  // end clamped to 100; 95-100 =5 ok; but end_time 110 min(100,110)=100; start max(0,95)=95; duration 5 >=4; sourceDuration check end 100 <= 100.05 ok
  assert(res !== null, "candidate at source end accepted");
  assert(res!.end <= 100 + 0.05, "end clamped to source duration");
  console.log("PASS normalizeGeneratedClip source duration");
}

// ---- too short after all -> null ----
{
  const res = normalizeGeneratedClip(
    { start_time: 10, end_time: 11 },
    { rangeStart: 10, rangeEnd: 11, sourceDuration: 100, minDur: 5, maxDur: 30 },
  );
  // range too small to fit minDur -> expansion can't reach 5 -> end<=? let's see: start=10,end=11 diff1<5; need4; canEnd=min(11,11+4)=11; end=11; still diff1<5; canStart=max(10,10-(5-1))=10; start=10; diff1; max no; end<=start? no; start ok; end 11 <=100.05; diff1<4 -> null
  assert(res === null, "impossible range rejected");
  console.log("PASS normalizeGeneratedClip impossible range");
}

console.log("\\nAll range/offset/duration checks passed.");
