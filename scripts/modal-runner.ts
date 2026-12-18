/**
 * Pure media runner executed inside the Modal container.
 *
 * Input is a local JSON file prepared by modal_app/app.py. All network and
 * storage work is done by the Python wrapper: it downloads inputs, calls this
 * process, uploads declared outputs and sends signed callbacks. This runner
 * only touches temporary local files. It never opens the database.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeThumbnail, probe, renderClip } from "../lib/ffmpeg";
import { buildAss } from "../lib/subtitles";
import type { ModalAudioTrackSpec, ModalRenderClipSpec } from "../lib/modal/protocol";

type LocalAudioTrack = ModalAudioTrackSpec & { path: string };

type LocalModalJob = {
  kind: "render_clip";
  sourcePath: string;
  watermarkPath?: string;
  audioTracks: LocalAudioTrack[];
  outputs: { video: string; thumbnail: string };
  spec: ModalRenderClipSpec;
};

function emit(event: Record<string, unknown>) {
  process.stdout.write(`CF_EVENT ${JSON.stringify(event)}\n`);
}

function fail(message: string) {
  const retryable = /timed out|FFmpeg render failed|FFmpeg failed to start|Command .* failed|ECONN|ETIMEDOUT|EAI_AGAIN|HTTP 5\d\d|rate limit|429/i.test(
    message,
  );
  process.stdout.write(`CF_ERROR ${JSON.stringify({ message: message.slice(0, 1800), retryable })}\n`);
}

async function runRenderClip(job: LocalModalJob) {
  const { spec } = job;
  emit({ stage: "downloaded", progress: 10, detail: "Input files are ready" });

  const info = await probe(job.sourcePath);
  if (!info.duration || info.duration <= 0) throw new Error("Could not read the source video duration.");
  if (spec.start < 0 || spec.end > info.duration + 0.05) {
    throw new Error("Clip timestamps fall outside the source video.");
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "clipflow-modal-"));
  try {
    emit({ stage: "preparing_captions", progress: 12, detail: "Building caption file" });
    const assPath = path.join(workDir, "captions.ass");
    fs.writeFileSync(assPath, buildAss(spec.subtitle), "utf8");

    const audioTracks = (spec.audioTracks || [])
      .map((track, index) => {
        const local = job.audioTracks[index];
        if (!local?.path || !fs.existsSync(local.path)) return null;
        const { inputId: _ignored, ...options } = track;
        return { ...options, path: local.path };
      })
      .filter((track): track is NonNullable<typeof track> => Boolean(track));

    emit({ stage: "rendering", progress: 15, detail: "Rendering clip frames" });
    let lastEmitAt = 0;
    let lastFraction = 0;
    await renderClip({
      input: job.sourcePath,
      output: job.outputs.video,
      start: spec.start,
      end: spec.end,
      aspect: spec.aspect,
      quality: spec.quality,
      sourceWidth: info.width,
      sourceHeight: info.height,
      hasAudio: info.hasAudio,
      subtitlesPath: assPath,
      background: spec.background,
      cropX: spec.cropX,
      cropY: spec.cropY,
      cropPath: spec.cropPath,
      volume: spec.volume,
      normalizeAudio: spec.normalizeAudio,
      audioTracks,
      watermarkPath: job.watermarkPath && fs.existsSync(job.watermarkPath) ? job.watermarkPath : undefined,
      watermarkPosition: spec.watermarkPosition,
      onProgress: (fraction) => {
        const clamped = Math.max(0, Math.min(1, fraction));
        const wall = Date.now();
        if (clamped - lastFraction < 0.02 && wall - lastEmitAt < 1000 && clamped < 1) return;
        lastFraction = clamped;
        lastEmitAt = wall;
        emit({
          stage: "rendering",
          progress: Math.round(15 + clamped * 78),
          detail: "Rendering clip frames",
        });
      },
    });

    const outInfo = await probe(job.outputs.video);
    if (!outInfo.duration || outInfo.duration < 0.5) {
      throw new Error("The rendered clip is empty; rendering was rejected.");
    }
    emit({ stage: "thumbnail", progress: 94, detail: "Creating clip thumbnail" });
    await makeThumbnail(job.outputs.video, Math.min(2, outInfo.duration / 2), job.outputs.thumbnail);
    if (!fs.existsSync(job.outputs.thumbnail) || fs.statSync(job.outputs.thumbnail).size <= 0) {
      throw new Error("The clip thumbnail was not created.");
    }
    emit({ stage: "rendered", progress: 97, detail: "Clip outputs are ready" });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error("Missing local Modal job file.");
  const job = JSON.parse(fs.readFileSync(inputPath, "utf8")) as LocalModalJob;
  if (job.kind !== "render_clip") throw new Error(`Unsupported Modal job kind: ${String(job.kind)}`);
  if (!job.sourcePath || !job.outputs?.video || !job.outputs?.thumbnail) {
    throw new Error("The local Modal job is incomplete.");
  }
  fs.mkdirSync(path.dirname(job.outputs.video), { recursive: true });
  fs.mkdirSync(path.dirname(job.outputs.thumbnail), { recursive: true });
  await runRenderClip(job);
  process.stdout.write("CF_DONE\n");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Rendering failed.";
  fail(message);
  process.exitCode = 1;
});
