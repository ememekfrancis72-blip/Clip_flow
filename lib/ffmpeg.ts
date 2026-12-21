import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ffmpegLimiter, JobCancelledError } from "./perf";

const localFfmpeg = path.resolve("bin/ffmpeg");
const localFfprobe = path.resolve("bin/ffprobe");

export function ffmpegPath(): string {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  return fs.existsSync(localFfmpeg) ? localFfmpeg : "ffmpeg";
}

/**
 * Caption fonts. libass needs a real font directory, and slim container images
 * ship no system fonts at all (without one it renders video with no captions
 * and no error). Discovery is ordered and every candidate is validated: a
 * directory only counts if it holds real font files. The production image
 * installs the Debian DejaVu packages, so `/usr/share/fonts/truetype/dejavu`
 * is the normal hit; CAPTION_FONTS_DIR overrides it, and the npm package path
 * still works for hosts that ship fonts that way.
 */
export const DEFAULT_CAPTION_FONT = "DejaVu Sans";

const FONT_FILE = /\.(ttf|otf|ttc)$/i;
const bundledFonts = path.resolve("node_modules/dejavu-fonts-ttf/ttf");
const systemFontDirs = [
  "/usr/share/fonts/truetype/dejavu",
  "/usr/share/fonts/dejavu",
  "/usr/share/fonts/TTF",
  "/usr/share/fonts/truetype",
  "/usr/local/share/fonts",
  "/usr/share/fonts",
  "/Library/Fonts",
  "/System/Library/Fonts",
  "C:\\Windows\\Fonts",
];

export type CaptionFontSource = "env" | "bundled" | "system" | "none";

export type CaptionFontStatus = {
  /** Directory passed to libass as `fontsdir`, or null when no fonts exist. */
  dir: string | null;
  source: CaptionFontSource;
  /** Font file names found in that directory. */
  files: string[];
  /** Present only when no usable font directory exists. */
  warning?: string;
};

function fontFilesIn(dir: string): string[] {
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
    return fs.readdirSync(dir).filter((name) => FONT_FILE.test(name));
  } catch {
    return [];
  }
}

/** Finds the caption font directory and reports where it came from. */
export function captionFontStatus(): CaptionFontStatus {
  const candidates: Array<[CaptionFontSource, string | undefined]> = [];
  if (process.env.CAPTION_FONTS_DIR) candidates.push(["env", process.env.CAPTION_FONTS_DIR]);
  candidates.push(["bundled", bundledFonts]);
  for (const dir of systemFontDirs) candidates.push(["system", dir]);
  for (const [source, dir] of candidates) {
    if (!dir) continue;
    const files = fontFilesIn(dir);
    if (files.length) return { dir, source, files };
  }
  const configured = process.env.CAPTION_FONTS_DIR;
  return {
    dir: null,
    source: "none",
    files: [],
    warning: configured
      ? `CAPTION_FONTS_DIR is set to ${configured} but it holds no .ttf/.otf files, and no system DejaVu fonts were found.`
      : "No caption fonts were found: CAPTION_FONTS_DIR is unset, node_modules/dejavu-fonts-ttf is missing and the system has no DejaVu fonts.",
  };
}

export function fontsDir(): string | null {
  return captionFontStatus().dir;
}

/**
 * Picks a family that the discovered font directory can actually draw. When a
 * requested family is absent, DejaVu Sans is used instead of letting libass
 * fail or draw nothing. The user's choice is kept whenever it is installed.
 */
export function resolveCaptionFontFamily(
  family: string | undefined,
  status: CaptionFontStatus = captionFontStatus(),
): { family: string; requested: string; fallback: boolean } {
  const requested = (family ?? "").trim() || DEFAULT_CAPTION_FONT;
  if (!status.dir) return { family: requested, requested, fallback: false };
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const stems = status.files.map((file) => norm(file.replace(FONT_FILE, "")));
  const wanted = norm(requested);
  if (stems.some((stem) => stem.includes(wanted))) {
    return { family: requested, requested, fallback: false };
  }
  if (stems.some((stem) => stem.includes(norm(DEFAULT_CAPTION_FONT)))) {
    return { family: DEFAULT_CAPTION_FONT, requested, fallback: true };
  }
  return { family: requested, requested, fallback: false };
}

/** Preflight for the render step: FFmpeg on disk and fonts libass can use. */
export function renderPreflight(): { ok: boolean; issues: string[]; fonts: CaptionFontStatus; ffmpeg: string } {
  const bin = ffmpegPath();
  const fonts = captionFontStatus();
  const issues: string[] = [];
  const available = bin === "ffmpeg" || fs.existsSync(bin);
  if (!available) issues.push(`FFmpeg binary not found at ${bin} and not on PATH.`);
  if (!fonts.dir) issues.push(fonts.warning ?? "Caption fonts are missing.");
  return { ok: issues.length === 0, issues, fonts, ffmpeg: bin };
}

export function ffprobePath(): string {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  return fs.existsSync(localFfprobe) ? localFfprobe : "ffprobe";
}

export class CommandError extends Error {
  stderrTail: string;
  constructor(message: string, stderrTail = "") {
    super(message);
    this.stderrTail = stderrTail;
  }
}

type RunOptions = {
  timeoutMs?: number;
  onStderr?: (chunk: string) => void;
  label?: string;
};

export function run(
  bin: string,
  args: string[],
  opts: RunOptions = {},
): Promise<{ stderr: string }> {
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stderr.on("data", (buf: Buffer) => {
      const text = buf.toString();
      stderr = (stderr + text).slice(-8000);
      opts.onStderr?.(text);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new CommandError(`${opts.label ?? "Command"} failed to start: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new CommandError(`${opts.label ?? "Command"} timed out after ${timeoutMs / 1000}s`));
      } else if (code !== 0) {
        reject(
          new CommandError(
            `${opts.label ?? "Command"} exited with code ${code}: ${lastLines(stderr, 4)}`,
            stderr,
          ),
        );
      } else {
        resolve({ stderr });
      }
    });
  });
}

function lastLines(text: string, n: number) {
  return text.trim().split("\n").slice(-n).join(" | ");
}

export type MediaInfo = {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  fps: number;
  size: number;
};

const probeCache = new Map<string, { mtimeMs: number; size: number; info: MediaInfo }>();

/**
 * FFprobe is spawned repeatedly during a job (pipeline, each render, editing,
 * thumbnails). Cache the result per file version so each file is probed once.
 */
export async function probe(file: string): Promise<MediaInfo> {
  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(file);
    const hit = probeCache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.info;
  } catch {
    /* fall through to ffprobe for the real error */
  }
  const info = parseProbe(await probeJson(file));
  if (stat) {
    if (probeCache.size >= 300) {
      const first = probeCache.keys().next().value;
      if (first !== undefined) probeCache.delete(first);
    }
    probeCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info });
  }
  return info;
}

async function probeJson(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffprobePath(),
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString()));
    child.stderr.on("data", (b: Buffer) => (err += b.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new CommandError(`ffprobe failed: ${err}`, err)),
    );
  });
}

function parseProbe(raw: string): MediaInfo {
  const data = JSON.parse(raw) as {
    format?: { duration?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };
  const video = data.streams?.find((s) => s.codec_type === "video");
  const audio = data.streams?.find((s) => s.codec_type === "audio");
  const duration = Number(data.format?.duration ?? video?.duration ?? 0);
  const fpsRaw = video?.avg_frame_rate || video?.r_frame_rate || "30/1";
  const [num, den] = fpsRaw.split("/").map(Number);
  const fps = den ? num / den : 30;
  if (!video) throw new CommandError("No video stream found in this file.");
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new CommandError("Could not read the video duration.");
  }
  return {
    duration,
    width: video.width ?? 0,
    height: video.height ?? 0,
    hasAudio: Boolean(audio),
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    size: Number(data.format?.size ?? 0),
  };
}

export async function extractAudio(
  input: string,
  output: string,
  start?: number,
  duration?: number,
) {
  const args: string[] = ["-y"];
  if (start && start > 0) args.push("-ss", String(start));
  if (duration && duration > 0) args.push("-t", String(duration));
  args.push("-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "flac", output);
  await run(ffmpegPath(), args, { label: "Audio extraction", timeoutMs: 10 * 60_000 });
}

export async function makeThumbnail(input: string, atSecond: number, output: string) {
  await run(
    ffmpegPath(),
    [
      "-y",
      "-ss",
      Math.max(0, atSecond).toFixed(3),
      "-i",
      input,
      "-frames:v",
      "1",
      "-vf",
      "scale=640:-2",
      "-q:v",
      "3",
      output,
    ],
    { label: "Thumbnail", timeoutMs: 60_000 },
  );
}

export type CropGeometry = {
  cw: number;
  ch: number;
  x: number;
  y: number;
};

/**
 * `quality` is the short side (720 or 1080), matching how “720p/1080p” is used
 * for social video: 1080p vertical is 1080x1920, not 608x1080.
 */
export function outputSize(aspect: string, quality: number) {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const q = even(quality);
  switch (aspect) {
    case "9:16":
      return { width: q, height: even((q * 16) / 9) };
    case "1:1":
      return { width: q, height: q };
    case "4:5":
      return { width: q, height: even((q * 5) / 4) };
    case "16:9":
    default:
      return { width: even((q * 16) / 9), height: q };
  }
}

export function cropGeometry(
  sourceWidth: number,
  sourceHeight: number,
  aspect: string,
  offsetX = 0,
  offsetY = 0,
): CropGeometry {
  const [aw, ah] = aspect.split(":").map(Number);
  const target = aw / ah;
  const source = sourceWidth / sourceHeight;
  let cw = sourceWidth;
  let ch = sourceHeight;
  if (source > target) {
    cw = Math.round(sourceHeight * target);
  } else {
    ch = Math.round(sourceWidth / target);
  }
  cw = Math.max(2, Math.min(sourceWidth, cw - (cw % 2)));
  ch = Math.max(2, Math.min(sourceHeight, ch - (ch % 2)));
  const maxX = sourceWidth - cw;
  const maxY = sourceHeight - ch;
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  const x = Math.round((maxX / 2) * (1 + clamp(offsetX)));
  const y = Math.round((maxY / 2) * (1 + clamp(offsetY)));
  return { cw, ch, x, y };
}

function buildCropExpr(
  kfs: CropKeyframe[],
  field: "x" | "y",
  srcDim: number,
  cropDim: number,
  maxDelta: number,
): string {
  const times = kfs.map((k) => k.time);
  const vals = kfs.map((k) => k[field]); // normalized center
  const toPx = (v: number) => Math.max(0, Math.min(maxDelta, v * srcDim - cropDim / 2));
  if (kfs.length === 1) return String(Math.round(toPx(vals[0])));
  // build piecewise linear, tail = last value
  let expr = String(Math.round(toPx(vals[vals.length - 1])));
  for (let i = kfs.length - 2; i >= 0; i--) {
    const t0 = times[i];
    const t1 = times[i + 1];
    if (t1 - t0 < 1e-9) continue;
    const a = toPx(vals[i]);
    const b = toPx(vals[i + 1]);
    const interp = `(${a}+(${b}-${a})*(t-${t0})/(${t1}-${t0}))`;
    const clamped = `clip(${interp},0,${maxDelta})`;
    expr = `if(between(t,${t0},${t1}),${clamped},${expr})`;
  }
  // before first keyframe
  expr = `if(lt(t,${times[0]}),${Math.round(toPx(vals[0]))},${expr})`;
  return expr;
}

const escapeFilterValue = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");

export type CropKeyframe = {
  time: number;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence?: number;
};

export type RenderOptions = {
  input: string;
  output: string;
  start: number;
  end: number;
  aspect: string;
  /** Short side of the output: 720 or 1080. */
  quality: number;
  sourceWidth: number;
  sourceHeight: number;
  hasAudio: boolean;
  subtitlesPath?: string;
  background?: "none" | "blur";
  cropX?: number;
  cropY?: number;
  cropPath?: CropKeyframe[];
  volume?: number;
  normalizeAudio?: boolean;
  watermarkPath?: string;
  watermarkPosition?: string;
  audioTracks?: Array<{
    path: string;
    startSec?: number;
    trimStart?: number;
    duration?: number;
    volume?: number;
    fadeIn?: number;
    fadeOut?: number;
    muted?: boolean;
  }>;
  onProgress?: (fraction: number) => void;
  /** Polled during rendering; returning true kills FFmpeg and rejects. */
  cancelCheck?: () => boolean;
  /** Overrides font discovery (diagnostics and tests). */
  fontStatus?: CaptionFontStatus;
};

export type RenderResult = {
  /** True when the ASS file was burned in with a real font directory. */
  captionsRendered: boolean;
  /** Non-fatal problems, for example captions skipped for missing fonts. */
  warnings: string[];
  duration: number;
};

export async function renderClip(opts: RenderOptions): Promise<RenderResult> {
  const duration = Math.max(0.5, opts.end - opts.start);
  const { width: outW, height: outH } = outputSize(opts.aspect, opts.quality);
  const filters: string[] = [];
  let lastLabel = "0:v";
  let nextInput = 1;

  const hasWatermark = Boolean(opts.watermarkPath && fs.existsSync(opts.watermarkPath));
  const hasSubtitles = Boolean(opts.subtitlesPath && fs.existsSync(opts.subtitlesPath));
  let videoHasFilters = false;

  if (opts.background === "blur") {
    filters.push(
      `[0:v]split=2[bgsrc][fgsrc]`,
      `[bgsrc]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},gblur=sigma=28[bg]`,
      `[fgsrc]scale=${outW}:${outH}:force_original_aspect_ratio=decrease[fgs]`,
      `[bg][fgs]overlay=(W-w)/2:(H-h)/2[base]`,
    );
    lastLabel = "base";
    videoHasFilters = true;
  } else if (opts.cropPath && opts.cropPath.length >= 2) {
    const kfs = [...opts.cropPath].sort((a, b) => a.time - b.time);
    const cw = Math.max(2, Math.round(kfs[0].width * opts.sourceWidth));
    const ch = Math.max(2, Math.round(kfs[0].height * opts.sourceHeight));
    const cwE = cw - (cw % 2);
    const chE = ch - (ch % 2);
    const maxDx = opts.sourceWidth - cwE;
    const maxDy = opts.sourceHeight - chE;
    const xExpr = buildCropExpr(kfs, "x", opts.sourceWidth, cwE, maxDx);
    const yExpr = buildCropExpr(kfs, "y", opts.sourceHeight, chE, maxDy);
    const scale = cwE !== outW || chE !== outH ? `,scale=${outW}:${outH}:flags=lanczos` : "";
    // Keyframe times are output-relative. Reset timestamps after input seek
    // so the crop filter sees t = 0 on the first rendered frame.
    filters.push(`[0:v]setpts=PTS-STARTPTS,crop='${cwE}:${chE}:${xExpr}:${yExpr}'${scale}[base]`);
    lastLabel = "base";
    videoHasFilters = true;
  } else {
    const { cw, ch, x, y } = cropGeometry(
      opts.sourceWidth,
      opts.sourceHeight,
      opts.aspect,
      opts.cropX ?? 0,
      opts.cropY ?? 0,
    );
    const ops: string[] = [];
    const needsCrop = cw !== opts.sourceWidth || ch !== opts.sourceHeight || x !== 0 || y !== 0;
    const needsScale = cw !== outW || ch !== outH;
    if (needsCrop) ops.push(`crop=${cw}:${ch}:${x}:${y}`);
    if (needsScale) ops.push(`scale=${outW}:${outH}:flags=lanczos`);
    if (ops.length) {
      filters.push(`[0:v]${ops.join(",")}[base]`);
      lastLabel = "base";
      videoHasFilters = true;
    }
  }

  if (hasWatermark) {
    const margin = Math.round(outW * 0.03);
    const positions: Record<string, string> = {
      "top-left": `${margin}:${margin}`,
      "top-right": `W-w-${margin}:${margin}`,
      "bottom-left": `${margin}:H-h-${margin}`,
      "bottom-right": `W-w-${margin}:H-h-${margin}`,
    };
    filters.push(
      `[${nextInput}:v]scale=${Math.round(outW * 0.18)}:-2[logo]`,
      `[${lastLabel}][logo]overlay=${positions[opts.watermarkPosition || "bottom-right"]}[wm]`,
    );
    lastLabel = "wm";
    videoHasFilters = true;
    nextInput += 1;
  }

  const warnings: string[] = [];
  let captionsRendered = false;
  if (hasSubtitles) {
    const fontStatus = opts.fontStatus ?? captionFontStatus();
    if (!fontStatus.dir) {
      // No font can draw the captions. Keep the clip: render it without
      // burned-in captions and tell the caller why. A missing font must not
      // fail the whole export.
      warnings.push(
        `Captions were skipped because no caption font is installed. ${fontStatus.warning ?? ""} Install the DejaVu fonts or set CAPTION_FONTS_DIR.`.trim(),
      );
      console.warn(`[render] captions skipped: ${fontStatus.warning ?? "no caption fonts"}`);
    } else {
      filters.push(
        `[${lastLabel}]ass=filename='${escapeFilterValue(opts.subtitlesPath!)}':fontsdir='${escapeFilterValue(fontStatus.dir)}'[v]`,
      );
      lastLabel = "v";
      videoHasFilters = true;
      captionsRendered = true;
    }
  }

  const tracks = (opts.audioTracks ?? []).filter((t) => t?.path && fs.existsSync(t.path));
  const hasExtraAudio = tracks.length > 0;
  const volume = typeof opts.volume === "number" ? opts.volume : 1;

  // Stream copy: when no frame has to change (no captions, watermark, crop,
  // scale, blur, volume change or mixed audio) the original packets can be
  // copied with no re-encode. This is exact, lossless and near-instant.
  const canStreamCopy =
    !videoHasFilters && !captionsRendered && !hasWatermark && !hasExtraAudio && Math.abs(volume - 1) <= 0.01 && !opts.normalizeAudio;

  const args: string[] = ["-y", "-ss", opts.start.toFixed(3), "-i", opts.input];
  let useFilterComplex = false;

  if (canStreamCopy) {
    args.push("-t", duration.toFixed(3), "-map", "0:v:0");
    if (opts.hasAudio) args.push("-map", "0:a:0");
    args.push("-c", "copy", "-avoid_negative_ts", "make_zero");
  } else {
    if (hasWatermark) args.push("-i", opts.watermarkPath!);
    const audioTrackBase = 1 + (hasWatermark ? 1 : 0);
    for (const t of tracks) args.push("-i", t.path);
    if (hasExtraAudio) {
      const audioChains: string[] = [];
      const labels: string[] = [];
      if (opts.hasAudio) {
        const af: string[] = [];
        if (Math.abs(volume - 1) > 0.01) af.push(`volume=${volume.toFixed(2)}`);
        if (opts.normalizeAudio) af.push("loudnorm=I=-16:TP=-1.5:LRA=11");
        audioChains.push(
          `[0:a]atrim=start=${opts.start.toFixed(3)}:end=${opts.end.toFixed(3)},asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,aresample=44100${af.length ? "," + af.join(",") : ""}[aorig]`,
        );
        labels.push("[aorig]");
      }
      tracks.forEach((t, i) => {
        const idx = audioTrackBase + i;
        const clipDur = Math.max(0.5, opts.end - opts.start);
        const trimStart = Math.max(0, Number(t.trimStart) || 0);
        const trackDur = Math.max(0.1, Number(t.duration) || clipDur - trimStart || clipDur);
        const vol = t.muted ? 0 : Math.max(0, Math.min(2, Number(t.volume) || 1));
        const fadeIn = Math.max(0, Number(t.fadeIn) || 0);
        const fadeOut = Math.max(0, Number(t.fadeOut) || 0);
        const delayMs = Math.max(0, Math.round((Number(t.startSec) || 0) * 1000));
        let chain = `[${idx}:a]atrim=start=${trimStart.toFixed(3)}:duration=${trackDur.toFixed(3)},asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo,aresample=44100,volume=${vol.toFixed(2)}`;
        if (fadeIn > 0) chain += `,afade=t=in:st=0:d=${fadeIn.toFixed(3)}`;
        if (fadeOut > 0) chain += `,afade=t=out:st=${Math.max(0, trackDur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`;
        chain += `,adelay=${delayMs}|${delayMs}[atrack${i}]`;
        audioChains.push(chain);
        labels.push(`[atrack${i}]`);
      });
      if (labels.length > 1) {
        audioChains.push(`${labels.join("")}amix=inputs=${labels.length}:normalize=0:duration=first,alimiter=limit=0.98[aout]`);
      } else {
        audioChains.push(`${labels[0]}anull[aout]`);
      }
      filters.push(...audioChains);
      useFilterComplex = true;
    }
    args.push("-t", duration.toFixed(3));
    if (filters.length) {
      args.push("-filter_complex", filters.join(";"));
      useFilterComplex = true;
    }
    args.push("-map", lastLabel === "0:v" ? "0:v:0" : `[${lastLabel}]`);
    if (hasExtraAudio) {
      args.push("-map", "[aout]", "-c:a", "aac", "-b:a", "192k");
    } else if (opts.hasAudio) {
      const audioFilters: string[] = [];
      if (Math.abs(volume - 1) > 0.01) audioFilters.push(`volume=${volume.toFixed(2)}`);
      if (opts.normalizeAudio) audioFilters.push("loudnorm=I=-16:TP=-1.5:LRA=11");
      args.push("-map", "0:a:0");
      if (audioFilters.length) args.push("-af", audioFilters.join(","));
      args.push("-c:a", "aac", "-b:a", "160k");
    }
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
    );
  }
  if (!opts.hasAudio && !hasExtraAudio) args.push("-an");
  args.push("-movflags", "+faststart", "-progress", "pipe:3", opts.output);
  void useFilterComplex;

  const release = await ffmpegLimiter.acquire();
  try {
    if (opts.cancelCheck?.()) throw new JobCancelledError();
    await renderWithProgress(args, duration, opts.onProgress, opts.cancelCheck);
  } finally {
    release();
  }
  const stat = fs.statSync(opts.output);
  if (!stat.size) throw new CommandError("Rendering produced an empty file.");
  return { captionsRendered, warnings, duration };
}

function renderWithProgress(
  args: string[],
  duration: number,
  onProgress?: (fraction: number) => void,
  cancelCheck?: () => boolean,
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, {
      stdio: ["ignore", "ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let progressBuf = "";
    let cancelled = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60_000);
    const cancelTimer = cancelCheck
      ? setInterval(() => {
          try {
            if (cancelCheck()) {
              cancelled = true;
              child.kill("SIGKILL");
            }
          } catch {
            /* ignore */
          }
        }, 300)
      : null;
    child.stderr?.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString()).slice(-8000);
    });
    child.stdio[3]?.on("data", (b: Buffer) => {
      progressBuf += b.toString();
      const lines = progressBuf.split("\n");
      progressBuf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /out_time_ms=(\d+)/.exec(line);
        if (m && onProgress) {
          const seconds = Number(m[1]) / 1_000_000;
          onProgress(Math.min(1, seconds / duration));
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (cancelTimer) clearInterval(cancelTimer);
      reject(new CommandError(`FFmpeg failed to start: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (cancelTimer) clearInterval(cancelTimer);
      if (cancelled) reject(new JobCancelledError());
      else if (code === 0) resolve();
      else reject(new CommandError(`FFmpeg render failed: ${lastLines(stderr, 5)}`, stderr));
    });
  });
}

// ---------------------------------------------------------------------------
// Audio intelligence: RMS/peak/loudness, silence detection, speech/music/SFX
// classification. Uses FFmpeg's ebur128 for loudness and a streaming PCM pass
// for per-window features. No external ML dependencies.
// ---------------------------------------------------------------------------

export type AudioWindowKind = "speech" | "music" | "sfx" | "silence";

export type AudioWindow = {
  start: number;
  end: number;
  rms: number; // dBFS
  peak: number; // dBFS
  zcr: number; // zero-crossing rate (0..1)
  kind: AudioWindowKind;
};

export type AudioSilence = { start: number; end: number; duration: number };

export type AudioAnalysis = {
  duration: number;
  start: number;
  integratedLoudness: number; // LUFS
  truePeak: number; // dBFS
  loudnessRange: number; // LU
  silence: AudioSilence[];
  windows: AudioWindow[];
  speechRatio: number;
  musicRatio: number;
  sfxRatio: number;
  silenceRatio: number;
};

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
function round3(n: number) {
  return Math.round(n * 1000) / 1000;
}
function finite(n: number) {
  return Number.isFinite(n) ? n : -96;
}

async function runEbur128(input: string, start: number, duration: number) {
  return new Promise<{ integratedLoudness: number; truePeak: number; loudnessRange: number }>(
    (resolve) => {
      const args: string[] = ["-y", "-hide_banner"];
      if (start > 0) args.push("-ss", String(start));
      if (duration > 0) args.push("-t", String(duration));
      args.push("-i", input, "-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-");
      const child = spawn(ffmpegPath(), args, { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
      child.on("error", () => resolve({ integratedLoudness: -Infinity, truePeak: -Infinity, loudnessRange: 0 }));
      child.on("close", () => {
        const iMatch = /Integrated loudness:[\s\S]*?I:\s*(-?[\d.]+)\s*LUFS/.exec(stderr);
        const lraMatch = /Loudness range:[\s\S]*?LRA:\s*([\d.]+)\s*LU/.exec(stderr);
        const peakMatch = /True peak:[\s\S]*?Peak:\s*(-?[\d.]+)\s*dBFS/.exec(stderr);
        resolve({
          integratedLoudness: iMatch ? Number(iMatch[1]) : -Infinity,
          loudnessRange: lraMatch ? Number(lraMatch[1]) : 0,
          truePeak: peakMatch ? Number(peakMatch[1]) : -Infinity,
        });
      });
    },
  );
}

export async function analyzeAudio(
  input: string,
  start = 0,
  duration?: number,
  opts: {
    windowSec?: number;
    silenceThresholdDb?: number;
    sampleRate?: number;
    /** Pass the known duration when the input is audio-only (for example the
     * extracted 16 kHz FLAC), so no video probe is needed. */
    audioOnlyDuration?: number;
  } = {},
): Promise<AudioAnalysis> {
  const infoDuration = opts.audioOnlyDuration && opts.audioOnlyDuration > 0 ? opts.audioOnlyDuration : (await probe(input)).duration;
  const s = Math.max(0, start);
  const d = duration && duration > 0 ? Math.min(duration, infoDuration - s) : infoDuration - s;
  if (d <= 0) throw new CommandError("Nothing to analyse.");

  const windowSec = opts.windowSec ?? 1.0;
  const silenceThresholdDb = opts.silenceThresholdDb ?? -40;
  const sampleRate = opts.sampleRate ?? 8000;

  const windows: AudioWindow[] = [];
  const samplesPerWindow = Math.max(1, Math.round(sampleRate * windowSec));
  let windowBufPeak = 0;
  let windowSumSq = 0;
  let windowZc = 0;
  let windowCount = 0;
  let windowStart = s;
  let prevSample = 0;
  let havePrev = false;

  // Loudness (ebur128) and the PCM feature pass are independent: run both
  // FFmpeg passes at the same time instead of one after the other.
  const loudnessPromise = runEbur128(input, s, d);
  const pcmPromise = new Promise<void>((resolve, reject) => {
    const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
    if (s > 0) args.push("-ss", String(s));
    if (d > 0) args.push("-t", String(d));
    args.push("-i", input, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "-");
    const child = spawn(ffmpegPath(), args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    child.stdout.on("data", (chunk: Buffer) => {
      const len = chunk.length - (chunk.length % 2);
      const view = new DataView(chunk.buffer, chunk.byteOffset, len);
      for (let i = 0; i < len; i += 2) {
        const sample = view.getInt16(i, true);
        if (windowCount >= samplesPerWindow) {
          const n = samplesPerWindow;
          const rmsLin = Math.sqrt(windowSumSq / n);
          const rmsDb = rmsLin > 0 ? 20 * Math.log10(rmsLin / 32768) : -120;
          const peakDb = windowBufPeak > 0 ? 20 * Math.log10(windowBufPeak / 32768) : -120;
          const zcr = windowZc / n;
          const wEnd = Math.min(s + d, windowStart + windowSec);
          let kind: AudioWindowKind = "speech";
          if (rmsDb < silenceThresholdDb) kind = "silence";
          else {
            const crest = peakDb - rmsDb;
            if (crest > 18) kind = "sfx";
            else if (zcr < 0.08) kind = "music";
            else kind = "speech";
          }
          windows.push({ start: round2(windowStart), end: round2(wEnd), rms: finite(rmsDb), peak: finite(peakDb), zcr: round3(zcr), kind });
          windowStart = wEnd;
          windowCount = 0;
          windowBufPeak = 0;
          windowSumSq = 0;
          windowZc = 0;
        }
        const abs = Math.abs(sample);
        if (abs > windowBufPeak) windowBufPeak = abs;
        windowSumSq += sample * sample;
        if (havePrev && (prevSample >= 0) !== (sample >= 0)) windowZc += 1;
        prevSample = sample;
        havePrev = true;
        windowCount += 1;
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new CommandError(`Audio analysis failed: ${stderr.slice(-300)}`));
        return;
      }
      if (windowCount > 0) {
        const n = windowCount;
        const rmsLin = Math.sqrt(windowSumSq / n);
        const rmsDb = rmsLin > 0 ? 20 * Math.log10(rmsLin / 32768) : -120;
        const peakDb = windowBufPeak > 0 ? 20 * Math.log10(windowBufPeak / 32768) : -120;
        const zcr = n > 0 ? windowZc / n : 0;
        let kind: AudioWindowKind = "speech";
        if (rmsDb < silenceThresholdDb) kind = "silence";
        else {
          const crest = peakDb - rmsDb;
          if (crest > 18) kind = "sfx";
          else if (zcr < 0.08) kind = "music";
          else kind = "speech";
        }
        windows.push({ start: round2(windowStart), end: round2(s + d), rms: finite(rmsDb), peak: finite(peakDb), zcr: round3(zcr), kind });
      }
      resolve();
    });
  });
  const [loudness] = await Promise.all([loudnessPromise, pcmPromise]);

  const silence: AudioSilence[] = [];
  let cur: { start: number; end: number } | null = null;
  for (const w of windows) {
    if (w.kind === "silence") {
      if (!cur) cur = { start: w.start, end: w.end };
      else cur.end = w.end;
    } else {
      if (cur) {
        silence.push({ start: cur.start, end: cur.end, duration: round2(cur.end - cur.start) });
        cur = null;
      }
    }
  }
  if (cur) silence.push({ start: cur.start, end: cur.end, duration: round2(cur.end - cur.start) });

  const totalWindowSec = windows.reduce((a, w) => a + (w.end - w.start), 0) || 1;
  const ratio = (k: AudioWindowKind) =>
    windows.filter((w) => w.kind === k).reduce((a, w) => a + (w.end - w.start), 0) / totalWindowSec;

  return {
    duration: infoDuration,
    start: s,
    integratedLoudness: loudness.integratedLoudness,
    truePeak: loudness.truePeak,
    loudnessRange: loudness.loudnessRange,
    silence,
    windows,
    speechRatio: ratio("speech"),
    musicRatio: ratio("music"),
    sfxRatio: ratio("sfx"),
    silenceRatio: ratio("silence"),
  };
}
