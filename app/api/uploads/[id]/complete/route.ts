import fs from "node:fs";
import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { keys, resolveKey, ensureParent, workPath, cleanupWork } from "@/lib/storage";
import { probe, makeThumbnail } from "@/lib/ffmpeg";
import { parseManualTranscript } from "@/lib/transcribe";
import { saveTranscript } from "@/lib/pipeline";
import { enqueueJob, startInlineWorker } from "@/lib/queue";
import {
  assembleLegacyParts,
  legacyPartsDir,
  readUploadState,
  UPLOAD_CHUNK_SIZE,
  UploadWriteError,
} from "@/lib/upload-session";
import { logStage } from "@/lib/perf";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const db = getDb();
  const started = Date.now();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Upload not found.", 404);
  if (!project.original_video_key) return fail("This upload has no target file.", 400);
  if (project.status !== "uploading") return fail("This upload was already finalized.", 409);

  const totalSize = project.file_size ?? 0;
  const totalChunks = Math.ceil(totalSize / UPLOAD_CHUNK_SIZE);
  const target = resolveKey(project.original_video_key);
  ensureParent(target);

  try {
    const state = readUploadState(id);
    if (state) {
      const have = new Set(state.received);
      const missing: number[] = [];
      for (let i = 0; i < totalChunks; i += 1) if (!have.has(i)) missing.push(i + 1);
      if (missing.length) {
        // Keep the parts and manifest so the browser can upload only the gaps.
        return fail(
          `Upload is missing part${missing.length === 1 ? "" : "s"} ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? "…" : ""}. Resume the upload to finish.`,
          409,
        );
      }
      if (!fs.existsSync(target)) throw new Error("The uploaded file is missing. Upload it again.");
      const size = fs.statSync(target).size;
      if (size !== totalSize) throw new Error(`Uploaded file is ${size} bytes but ${totalSize} were expected.`);
    } else if (fs.existsSync(legacyPartsDir(id))) {
      // Older clients that uploaded separate part files still finalize.
      await assembleLegacyParts(id, target, totalSize);
    } else {
      throw new Error("No uploaded data was found for this project. Upload it again.");
    }

    let info;
    try {
      info = await probe(target);
    } catch (error) {
      throw new Error(
        `That file could not be read as a video (${error instanceof Error ? error.message : "invalid media"}). Upload an MP4, MOV or WebM file.`,
      );
    }

    const thumbnailKey = keys.projectThumb(user.id, id);
    const thumbPath = resolveKey(thumbnailKey);
    ensureParent(thumbPath);
    await makeThumbnail(target, Math.min(3, info.duration / 5), thumbPath);

    const transcriptPath = workPath(id, "manual-transcript.txt");
    if (fs.existsSync(transcriptPath)) {
      const raw = fs.readFileSync(transcriptPath, "utf8");
      const payload = parseManualTranscript(raw, info.duration);
      saveTranscript(id, payload);
    }

    db.prepare(
      `UPDATE projects SET duration = ?, width = ?, height = ?, status = 'queued', thumbnail_key = ?, error_message = NULL, updated_at = ? WHERE id = ?`,
    ).run(info.duration, info.width, info.height, thumbnailKey, now(), id);

    try {
      fs.rmSync(workPath(id, "upload-state.json"), { force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(workPath(id, "parts"), { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    const jobId = enqueueJob({ type: "process", userId: user.id, projectId: id });
    logStage("upload", "finalize", Date.now() - started, `bytes=${totalSize}`);
    startInlineWorker();
    return json({ ok: true, projectId: id, jobId, duration: info.duration, width: info.width, height: info.height }, 201);
  } catch (error) {
    // Remove a partial file so a failed finalise cannot leave a corrupt source.
    try {
      if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    } catch {
      /* ignore */
    }
    cleanupWork(id);
    const message = error instanceof Error ? error.message : "Upload could not be finalized.";
    db.prepare("UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
      message,
      now(),
      id,
    );
    return fail(message, error instanceof UploadWriteError ? error.status : 400);
  }
}
