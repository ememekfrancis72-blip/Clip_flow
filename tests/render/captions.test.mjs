/**
 * Caption rendering tests against the real FFmpeg binary.
 *
 * These tests reproduce the production failure ("caption fonts are missing")
 * and check the fix: fonts are discovered, a missing family falls back, a
 * missing font directory renders the clip without captions instead of failing
 * the whole export, and every aspect ratio produces a valid file with audio.
 *
 * Run with `npm run test:render`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { buildAss } from "../../lib/subtitles";
import {
  captionFontStatus,
  ffmpegPath,
  probe,
  renderClip,
  renderPreflight,
  resolveCaptionFontFamily,
} from "../../lib/ffmpeg";

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL ${name}: ${error?.message ?? error}`);
  }
}

function tool(name) {
  return spawnSync(name, Array.from(arguments).slice(1), { encoding: "utf8" });
}

function ffmpeg(args) {
  const result = spawnSync(ffmpegPath(), args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed: ${result.stderr?.toString().slice(-500)}`);
  }
  return result.stdout;
}

/** Mean luma of the first frame at `at` seconds (0 = black, 255 = white). */
function meanFrameLuma(file, at = 1) {
  const raw = ffmpeg(["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-"]);
  if (!raw.length) return 0;
  let sum = 0;
  for (const value of raw) sum += value;
  return sum / raw.length;
}

function ensureFonts() {
  const configured = process.env.CAPTION_FONTS_DIR;
  if (configured && fs.existsSync(path.join(configured, "DejaVuSans.ttf"))) return configured;
  const cached = "/tmp/dejavu/ttf";
  if (fs.existsSync(path.join(cached, "DejaVuSans.ttf"))) {
    process.env.CAPTION_FONTS_DIR = cached;
    return cached;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "clipflow-fonts-"));
  const pack = tool("npm", "pack", "dejavu-fonts-ttf@2.37.3", "--pack-destination", work);
  const tgz = fs.readdirSync(work).find((name) => name.endsWith(".tgz"));
  if (pack.status !== 0 || !tgz) {
    throw new Error(`Could not download the DejaVu fonts for the test run: ${pack.stderr?.slice(-300)}`);
  }
  const extract = tool("tar", "xzf", path.join(work, tgz), "-C", work, "--strip-components=1");
  if (extract.status !== 0) throw new Error(`Could not extract the fonts: ${extract.stderr?.slice(-300)}`);
  process.env.CAPTION_FONTS_DIR = path.join(work, "ttf");
  return process.env.CAPTION_FONTS_DIR;
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "clipflow-captions-"));
const source = path.join(workDir, "source.mp4");
const emptyFonts = path.join(workDir, "empty-fonts");
fs.mkdirSync(emptyFonts, { recursive: true });

console.log("Caption rendering tests");

const fontsDir = ensureFonts();
// A black source makes drawn captions easy to measure.
ffmpeg([
  "-y",
  "-f", "lavfi",
  "-i", "color=c=black:s=720x1280:r=30",
  "-f", "lavfi",
  "-i", "sine=frequency=440:sample_rate=44100",
  "-t", "6",
  "-c:v", "libx264",
  "-pix_fmt", "yuv420p",
  "-c:a", "aac",
  "-shortest",
  source,
]);

function assFile(name, { start = 0, end = 1.5, width = 720, height = 1280, preset = "bold", fontFamily, captionText, captionWords } = {}) {
  const list = captionWords ?? [
    { word: "Hello", start: start + 0.2, end: start + 0.6 },
    { word: "from", start: start + 0.6, end: start + 0.9 },
    { word: "ClipFlow", start: start + 0.9, end: start + 1.4 },
  ];
  const file = path.join(workDir, `${name}.ass`);
  fs.writeFileSync(
    file,
    buildAss({
      words: list,
      start,
      end,
      preset,
      width,
      height,
      fontFamily,
      captionText,
    }),
    "utf8",
  );
  return file;
}

let counter = 0;
async function render({ aspect = "9:16", quality = 720, captions = true, preset = "bold", fontFamily, captionText, captionWords, fontStatus, start = 0, end = 1.5 }) {
  counter += 1;
  const output = path.join(workDir, `clip-${counter}.mp4`);
  const subtitlesPath = captions
    ? assFile(`captions-${counter}`, { start, end, preset, fontFamily, captionText, captionWords })
    : undefined;
  const result = await renderClip({
    input: source,
    output,
    start,
    end,
    aspect,
    quality,
    sourceWidth: 720,
    sourceHeight: 1280,
    hasAudio: true,
    subtitlesPath,
    fontStatus,
  });
  return { output, result };
}

await test("font discovery finds a readable DejaVu directory", () => {
  const status = captionFontStatus();
  assert.equal(status.dir, fontsDir);
  assert.equal(status.source, "env");
  assert.ok(status.files.includes("DejaVuSans.ttf"));
});

await test("an empty CAPTION_FONTS_DIR is rejected instead of trusted", () => {
  const saved = process.env.CAPTION_FONTS_DIR;
  process.env.CAPTION_FONTS_DIR = emptyFonts;
  try {
    const status = captionFontStatus();
    if (status.dir === null) {
      assert.match(status.warning, /CAPTION_FONTS_DIR/);
    } else {
      assert.notEqual(status.source, "env");
      assert.ok(status.files.length > 0);
    }
  } finally {
    process.env.CAPTION_FONTS_DIR = saved;
  }
});

await test("default captions render onto the clip", async () => {
  const { output, result } = await render({});
  assert.equal(result.captionsRendered, true);
  assert.deepEqual(result.warnings, []);
  const info = await probe(output);
  assert.equal(info.width, 720);
  assert.equal(info.height, 1280);
  assert.equal(info.hasAudio, true);
  assert.ok(info.duration >= 1.4, `duration ${info.duration}`);
  assert.ok(meanFrameLuma(output) > 0.2, "captions should light up a black frame");
});

await test("a clip without captions stays clean and valid", async () => {
  const { output, result } = await render({ captions: false });
  assert.equal(result.captionsRendered, false);
  const info = await probe(output);
  assert.equal(info.hasAudio, true);
  assert.ok(info.duration >= 1.4);
  assert.ok(meanFrameLuma(output) < 0.05, "no caption pixels expected");
});

await test("a custom installed font is kept", async () => {
  const resolved = resolveCaptionFontFamily("DejaVu Serif");
  assert.equal(resolved.family, "DejaVu Serif");
  assert.equal(resolved.fallback, false);
  const { output, result } = await render({ fontFamily: resolved.family, preset: "podcast" });
  assert.equal(result.captionsRendered, true);
  assert.ok(meanFrameLuma(output) > 0.2);
});

await test("an unavailable family falls back to DejaVu Sans", async () => {
  const resolved = resolveCaptionFontFamily("Some Missing Studio Font");
  assert.equal(resolved.requested, "Some Missing Studio Font");
  assert.equal(resolved.family, "DejaVu Sans");
  assert.equal(resolved.fallback, true);
  const { output, result } = await render({ fontFamily: resolved.family });
  assert.equal(result.captionsRendered, true);
  assert.ok(meanFrameLuma(output) > 0.2);
});

await test("missing fonts skip captions instead of failing the clip", async () => {
  const { output, result } = await render({
    fontStatus: { dir: null, source: "none", files: [], warning: "No caption fonts were found." },
  });
  assert.equal(result.captionsRendered, false);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /Captions were skipped/);
  const info = await probe(output);
  assert.equal(info.hasAudio, true);
  assert.ok(info.duration >= 1.4);
});

await test("Unicode and typographic characters render", async () => {
  const unicode = [
    { word: "Café", start: 0.1, end: 0.4 },
    { word: "naïve", start: 0.4, end: 0.8 },
    { word: "“quotes”", start: 0.8, end: 1.1 },
    { word: "€100", start: 1.1, end: 1.4 },
  ];
  const { output, result } = await render({ captionText: "Café — naïve “quotes” €100" });
  assert.equal(result.captionsRendered, true);
  const { output: wordOutput, result: wordResult } = await render({ captionText: undefined, captionWords: unicode });
  assert.equal(wordResult.captionsRendered, true);
  assert.ok(meanFrameLuma(output) > 0.2);
  assert.ok(meanFrameLuma(wordOutput) > 0.2);
});

await test("an unknown caption preset does not break the render", async () => {
  const { result } = await render({ preset: "does-not-exist" });
  assert.equal(result.captionsRendered, true);
});

await test("multiple clips render from one source", async () => {
  const clips = [];
  for (const [start, end] of [
    [0, 1],
    [1.5, 3],
    [3, 5],
  ]) {
    const rendered = await render({ start, end, captions: true });
    const info = await probe(rendered.output);
    assert.ok(info.duration >= 0.9);
    assert.equal(info.hasAudio, true);
    assert.ok(meanFrameLuma(rendered.output, 0.5) > 0.2);
    clips.push(info.duration);
  }
  assert.equal(clips.length, 3);
});

for (const [aspect, width, height] of [
  ["9:16", 720, 1280],
  ["16:9", 1280, 720],
  ["1:1", 720, 720],
]) {
  await test(`${aspect} export has the expected size and captions`, async () => {
    const { output } = await render({ aspect });
    const info = await probe(output);
    assert.equal(info.width, width);
    assert.equal(info.height, height);
    assert.equal(info.hasAudio, true);
    assert.ok(meanFrameLuma(output) > 0.2);
  });
}

await test("1080p portrait export renders with captions", async () => {
  const { output } = await render({ quality: 1080 });
  const info = await probe(output);
  assert.equal(info.width, 1080);
  assert.equal(info.height, 1920);
  assert.ok(meanFrameLuma(output) > 0.2);
});

await test("render preflight reports fonts and FFmpeg", () => {
  const preflight = renderPreflight();
  assert.equal(preflight.fonts.dir, fontsDir);
  assert.equal(preflight.ok, true, preflight.issues.join("; "));
});

try {
  fs.rmSync(workDir, { recursive: true, force: true });
} catch {
  /* ignore */
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) {
    console.error(`\n${failure.name}\n${failure.error?.stack ?? failure.error}`);
  }
  process.exit(1);
}
