import fs from "node:fs";
import { ffmpegPath, probe, run } from "../ffmpeg";
import { ensureParent } from "../storage";

export type PlacedAudio = {
  path: string;
  startSec: number;
  duration: number;
};

/** Probes duration of an audio-only file (or any media file). */
export async function audioDuration(file: string): Promise<number> {
  try {
    const info = await probeAudio(file);
    return info;
  } catch {
    return 0;
  }
}

async function probeAudio(file: string): Promise<number> {
  // probe() requires a video stream, so audio-only files use ffprobe directly.
  const { spawn } = await import("node:child_process");
  const { ffprobePath } = await import("../ffmpeg");
  return new Promise<number>((resolve, reject) => {
    const child = spawn(ffprobePath(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      const n = Number(out.trim());
      if (code === 0 && Number.isFinite(n) && n > 0) resolve(n);
      else reject(new Error("Could not read audio duration."));
    });
  });
}

/** Concatenates audio files in order into one MP3. */
export async function concatAudio(files: string[], out: string) {
  if (!files.length) throw new Error("No audio segments to join.");
  ensureParent(out);
  if (files.length === 1) {
    fs.copyFileSync(files[0], out);
    return;
  }
  const inputs = files.flatMap((f) => ["-i", f]);
  const chains = files
    .map((_, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`)
    .join(";");
  const labels = files.map((_, i) => `[a${i}]`).join("");
  const filter = `${chains};${labels}concat=n=${files.length}:v=0:a=1[out]`;
  await run(
    ffmpegPath(),
    ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-c:a", "libmp3lame", "-b:a", "160k", out],
    { label: "Audio join", timeoutMs: 10 * 60_000 },
  );
}

/**
 * Places speech segments at their timeline positions and mixes them into one
 * track of exactly `totalDuration` seconds. Positions are in seconds from the
 * start of the video and never drift because every delay is derived from the
 * same millisecond values.
 */
export async function placeSpeechSegments(
  segments: PlacedAudio[],
  totalDuration: number,
  out: string,
  opts: { speechVolume?: number; speechFadeOutMs?: number } = {},
) {
  ensureParent(out);
  if (!segments.length) throw new Error("No speech segments were generated.");
  const total = Math.max(0.5, totalDuration);
  const volume = opts.speechVolume ?? 1;
  const inputs = segments.flatMap((s) => ["-i", s.path]);
  const chains: string[] = [];
  const labels: string[] = [];
  segments.forEach((seg, i) => {
    const delayMs = Math.max(0, Math.round(seg.startSec * 1000));
    const trim = Math.min(Math.max(0.1, seg.duration), Math.max(0.1, total - seg.startSec));
    chains.push(
      `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${trim.toFixed(3)},asetpts=PTS-STARTPTS,volume=${volume.toFixed(2)},adelay=${delayMs}|${delayMs}[s${i}]`,
    );
    labels.push(`[s${i}]`);
  });
  let filter = `${chains.join(";")};`;
  if (labels.length > 1) {
    filter += `${labels.join("")}amix=inputs=${labels.length}:normalize=0:duration=longest:dropout_transition=0[mix]`;
  } else {
    filter += `${labels[0]}anull[mix]`;
  }
  filter += `;[mix]apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS[out]`;
  await run(
    ffmpegPath(),
    ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-c:a", "libmp3lame", "-b:a", "160k", out],
    { label: "Speech placement", timeoutMs: 15 * 60_000 },
  );
}

/**
 * Mixes original audio (optional) with the generated voice track. When ducking
 * is enabled the original audio is compressed by the voice track so speech
 * stays clear. All inputs are normalised to 44.1 kHz stereo MP3 output.
 */
export async function mixOriginalWithVoice(params: {
  originalPath?: string | null;
  hasOriginalAudio: boolean;
  voicePath: string;
  totalDuration: number;
  originalVolume?: number;
  voiceVolume?: number;
  ducking?: boolean;
  out: string;
}) {
  ensureParent(params.out);
  const total = Math.max(0.5, params.totalDuration);
  const hasOrig = Boolean(params.hasOriginalAudio && params.originalPath && fs.existsSync(params.originalPath));
  const inputs: string[] = [];
  if (hasOrig) inputs.push("-i", params.originalPath as string);
  const voiceIndex = hasOrig ? 1 : 0;
  inputs.push("-i", params.voicePath);
  const origVol = Math.max(0, Math.min(2, params.originalVolume ?? 0.2));
  const voiceVol = Math.max(0, Math.min(2, params.voiceVolume ?? 1));
  const chains: string[] = [];
  let filter = "";
  if (hasOrig) {
    chains.push(
      `[0:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${origVol.toFixed(2)}[orig]`,
    );
    chains.push(
      `[${voiceIndex}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${voiceVol.toFixed(2)}[voice]`,
    );
    if (params.ducking && origVol > 0) {
      chains.push(`[voice]asplit=2[v1][v2]`);
      chains.push(`[orig][v2]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=350[ducked]`);
      filter = `${chains.join(";")};[ducked][v1]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.98[out]`;
    } else {
      filter = `${chains.join(";")};[orig][voice]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.98[out]`;
    }
  } else {
    filter = `[0:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${voiceVol.toFixed(2)},alimiter=limit=0.98[out]`;
  }
  await run(
    ffmpegPath(),
    ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-t", total.toFixed(3), "-c:a", "libmp3lame", "-b:a", "192k", params.out],
    { label: "Audio mix", timeoutMs: 15 * 60_000 },
  );
}

/**
 * Mixes a background music track into an existing audio file. Music loops to
 * cover the full duration and is faded in/out. Voice (first input) stays on top.
 */
export async function mixMusicIntoAudio(params: {
  voicePath: string;
  musicPath: string;
  out: string;
  totalDuration: number;
  musicVolume?: number;
  voiceVolume?: number;
  ducking?: boolean;
}) {
  ensureParent(params.out);
  const total = Math.max(0.5, params.totalDuration);
  const mv = Math.max(0, Math.min(1, params.musicVolume ?? 0.18));
  const vv = Math.max(0, Math.min(2, params.voiceVolume ?? 1));
  const inputs = ["-i", params.voicePath, "-stream_loop", "-1", "-i", params.musicPath];
  const filter =
    `[0:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${vv.toFixed(2)}[voice];` +
    `[1:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume=${mv.toFixed(2)},afade=t=in:st=0:d=0.5,afade=t=out:st=${Math.max(0, total - 1).toFixed(2)}:d=1[music];` +
    `[voice][music]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.98[out]`;
  await run(
    ffmpegPath(),
    ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-t", total.toFixed(3), "-c:a", "libmp3lame", "-b:a", "192k", params.out],
    { label: "Music mix", timeoutMs: 15 * 60_000 },
  );
}

/** Muxes a video with an audio track without re-encoding video (no lip-sync claim). */
export async function muxVideoWithAudio(videoPath: string, audioPath: string, out: string, opts: { reencodeAudio?: boolean } = {}) {
  ensureParent(out);
  await run(
    ffmpegPath(),
    [
      "-y",
      "-i",
      videoPath,
      "-i",
      audioPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      ...(opts.reencodeAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-c:a", "copy"]),
      "-shortest",
      "-movflags",
      "+faststart",
      out,
    ],
    { label: "Dubbed video export", timeoutMs: 15 * 60_000 },
  );
}
