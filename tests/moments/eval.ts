import { heuristicCandidates, lengthRange, type ClipCandidate } from "../../lib/moments";
import { FIXTURES } from "./fixtures";

/**
 * Moment-detection eval harness.
 *
 * Runs the heuristic engine over hand-labelled transcripts and reports how well
 * the selected windows match the window a human would cut:
 *
 *   recall     share of labelled moments covered by a selected clip (>= 50% of
 *              the labelled window)
 *   precision  share of selected clips that overlap a labelled moment
 *   IoU        mean intersection-over-union of each label's best clip
 *   overlaps   selected clips that duplicate each other
 *
 * These fixtures are small curated smoke tests, not a benchmark of clip quality.
 * Run with --verbose to print every selected clip.
 */
const COUNT = 3;
const LENGTH_ID = "auto";

const MIN_COVERAGE = 0.5;
const MIN_PRECISION_OVERLAP = 0.25;
const MAX_CLIP_OVERLAP = 0.25;

const THRESHOLDS = { recall: 0.75, iou: 0.4, precision: 0.5 };

const overlapSeconds = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

const duration = (window: { start: number; end: number }) => window.end - window.start;

function overlapFraction(a: { start: number; end: number }, b: { start: number; end: number }) {
  const overlap = overlapSeconds(a, b);
  if (overlap <= 0) return 0;
  return overlap / Math.min(duration(a), duration(b));
}

type FixtureResult = {
  id: string;
  clips: ClipCandidate[];
  recall: number;
  precision: number;
  iou: number;
  duplicateOverlaps: number;
};

function scoreFixture(fixture: (typeof FIXTURES)[number]): FixtureResult {
  const clips = heuristicCandidates(fixture.segments, fixture.duration, COUNT, lengthRange(LENGTH_ID));

  let matched = 0;
  let iouTotal = 0;
  for (const label of fixture.best) {
    let bestCoverage = 0;
    let bestIou = 0;
    for (const clip of clips) {
      const coverage = overlapSeconds(clip, label) / duration(label);
      const union = duration(label) + duration(clip) - overlapSeconds(clip, label);
      const iou = union > 0 ? overlapSeconds(clip, label) / union : 0;
      if (coverage > bestCoverage) {
        bestCoverage = coverage;
        bestIou = iou;
      }
    }
    if (bestCoverage >= MIN_COVERAGE) matched += 1;
    iouTotal += bestIou;
  }

  const useful = clips.filter((clip) =>
    fixture.best.some((label) => overlapSeconds(clip, label) / duration(clip) >= MIN_PRECISION_OVERLAP),
  ).length;

  let duplicateOverlaps = 0;
  for (let i = 0; i < clips.length; i += 1) {
    for (let j = i + 1; j < clips.length; j += 1) {
      if (overlapFraction(clips[i], clips[j]) > MAX_CLIP_OVERLAP) duplicateOverlaps += 1;
    }
  }

  return {
    id: fixture.id,
    clips,
    recall: fixture.best.length ? matched / fixture.best.length : 1,
    precision: clips.length ? useful / clips.length : 0,
    iou: fixture.best.length ? iouTotal / fixture.best.length : 0,
    duplicateOverlaps,
  };
}

function format(value: number, digits = 2) {
  return value.toFixed(digits);
}

function main() {
  const verbose = process.argv.includes("--verbose");
  const results = FIXTURES.map(scoreFixture);

  const header = ["fixture", "clips", "recall", "precision", "IoU", "overlaps"];
  console.log(header.join("  "));
  for (const result of results) {
    console.log(
      [
        result.id.padEnd(header[0].length),
        String(result.clips.length).padStart(header[1].length),
        format(result.recall).padStart(header[2].length),
        format(result.precision).padStart(header[3].length),
        format(result.iou).padStart(header[4].length),
        String(result.duplicateOverlaps).padStart(header[5].length),
      ].join("  "),
    );
    if (verbose) {
      for (const clip of result.clips) {
        console.log(
          `    ${clip.start.toFixed(1)}-${clip.end.toFixed(1)} (${(clip.end - clip.start).toFixed(1)}s) score ${clip.score} — ${clip.title}`,
        );
      }
    }
  }

  const recall = results.reduce((sum, r) => sum + r.recall, 0) / results.length;
  const iou = results.reduce((sum, r) => sum + r.iou, 0) / results.length;
  const precision = results.reduce((sum, r) => sum + r.precision, 0) / results.length;
  const duplicates = results.reduce((sum, r) => sum + r.duplicateOverlaps, 0);

  console.log("");
  console.log(
    `mean recall ${format(recall)}  precision ${format(precision)}  IoU ${format(iou)}  duplicate overlaps ${duplicates}`,
  );
  console.log(
    `thresholds: recall >= ${format(THRESHOLDS.recall)}, IoU >= ${format(THRESHOLDS.iou)}, precision >= ${format(THRESHOLDS.precision)}, no duplicate overlaps`,
  );

  const failures: string[] = [];
  if (recall < THRESHOLDS.recall) failures.push(`recall ${format(recall)} < ${THRESHOLDS.recall}`);
  if (iou < THRESHOLDS.iou) failures.push(`IoU ${format(iou)} < ${THRESHOLDS.iou}`);
  if (precision < THRESHOLDS.precision) failures.push(`precision ${format(precision)} < ${THRESHOLDS.precision}`);
  if (duplicates > 0) failures.push(`${duplicates} overlapping clips`);

  if (failures.length) {
    console.error(`\nFAIL ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nPASS");
}

main();
