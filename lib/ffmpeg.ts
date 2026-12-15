import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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
 * and no error). The DejaVu files are installed as a dependency, so this works
 * on any host; CAPTION_FONTS_DIR overrides it.
 */
const localFonts = path.resolve("node_modules/dejavu-fonts-ttf/ttf");

export function fontsDir(): string | null {
  const fromEnv = process.env.CAPTION_FONTS_DIR;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  return fs.existsSync(localFonts) ? localFonts : null;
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

export async function probe(file: string): Promise<MediaInfo> {
  return parseProbe(await probeJson(file));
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
};

export async function renderClip(opts: RenderOptions) {
  const duration = Math.max(0.5, opts.end - opts.start);
  const { width: outW, height: outH } = outputSize(opts.aspect, opts.quality);
  const filters: string[] = [];

  if (opts.background === "blur") {
    filters.push(
      `[0:v]split=2[bgsrc][fgsrc]`,
      `[bgsrc]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},gblur=sigma=28[bg]`,
      `[fgsrc]scale=${outW}:${outH}:force_original_aspect_ratio=decrease[fgs]`,
      `[bg][fgs]overlay=(W-w)/2:(H-h)/2[base]`,
    );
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
    filters.push(
      `[0:v]crop='${cwE}:${chE}:${xExpr}:${yExpr}',scale=${outW}:${outH}:flags=lanczos[base]`,
    );
  } else {
    const { cw, ch, x, y } = cropGeometry(
      opts.sourceWidth,
      opts.sourceHeight,
      opts.aspect,
      opts.cropX ?? 0,
      opts.cropY ?? 0,
    );
    filters.push(`[0:v]crop=${cw}:${ch}:${x}:${y},scale=${outW}:${outH}:flags=lanczos[base]`);
  }

  let lastLabel = "base";
  let nextInput = 1;
  if (opts.watermarkPath && fs.existsSync(opts.watermarkPath)) {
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
    nextInput += 1;
  }

  if (opts.subtitlesPath && fs.existsSync(opts.subtitlesPath)) {
    const fonts = fontsDir();
    if (!fonts) {
      throw new CommandError(
        "Caption fonts are missing. Reinstall dependencies (dejavu-fonts-ttf) or set CAPTION_FONTS_DIR to a directory of .ttf files.",
      );
    }
    filters.push(
      `[${lastLabel}]ass=filename='${escapeFilterValue(opts.subtitlesPath)}':fontsdir='${escapeFilterValue(fonts)}'[v]`,
    );
    lastLabel = "v";
  }

  const tracks = (opts.audioTracks ?? []).filter((t) => t?.path && fs.existsSync(t.path));
  const hasExtraAudio = tracks.length > 0;
  const args = [
    "-y",
    "-ss",
    opts.start.toFixed(3),
    "-i",
    opts.input,
  ];
  if (opts.watermarkPath && fs.existsSync(opts.watermarkPath)) {
    args.push("-i", opts.watermarkPath);
  }
  const audioTrackBase = 1 + (opts.watermarkPath && fs.existsSync(opts.watermarkPath) ? 1 : 0);
  for (const t of tracks) args.push("-i", t.path);
  if (hasExtraAudio) {
    const audioChains: string[] = [];
    const labels: string[] = [];
    if (opts.hasAudio) {
      const volume = typeof opts.volume === "number" ? opts.volume : 1;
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
  }
  args.push(
    "-t",
    duration.toFixed(3),
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${lastLabel}]`,
  );
  if (hasExtraAudio) {
    args.push("-map", "[aout]", "-c:a", "aac", "-b:a", "192k");
  } else if (opts.hasAudio) {
    const audioFilters: string[] = [];
    const volume = typeof opts.volume === "number" ? opts.volume : 1;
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
    "-movflags",
    "+faststart",
    "-progress",
    "pipe:3",
    opts.output,
  );

  await renderWithProgress(args, duration, opts.onProgress);
  const stat = fs.statSync(opts.output);
  if (!stat.size) throw new CommandError("Rendering produced an empty file.");
}

function renderWithProgress(
  args: string[],
  duration: number,
  onProgress?: (fraction: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, {
      stdio: ["ignore", "ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let progressBuf = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60_000);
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
      reject(new CommandError(`FFmpeg failed to start: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new CommandError(`FFmpeg render failed: ${lastLines(stderr, 5)}`, stderr));
    });
  });
}
