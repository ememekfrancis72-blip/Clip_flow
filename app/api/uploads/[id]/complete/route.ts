import fs from "node:fs";
import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { keys, resolveKey, ensureParent, workPath, cleanupWork } from "@/lib/storage";
import { probe, makeThumbnail } from "@/lib/ffmpeg";
import { parseManualTranscript } from "@/lib/transcribe";
import { saveTranscript } from "@/lib/pipeline";
import { enqueueJob, startInlineWorker } from "@/lib/queue";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

const CHUNK_SIZE = 6 * 1024 * 1024;

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const db = getDb();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Upload not found.", 404);
  if (!project.original_video_key) return fail("This upload has no target file.", 400);
  if (project.status !== "uploading") return fail("This upload was already finalized.", 409);

  const totalSize = project.file_size ?? 0;
  const totalChunks = Math.ceil(totalSize / CHUNK_SIZE);
  const partsDir = workPath(id, "parts");
  const target = resolveKey(project.original_video_key);
  ensureParent(target);

  let out: fs.WriteStream | null = null;
  try {
    out = fs.createWriteStream(target);
    const writeState: { error: Error | null } = { error: null };
    out.on("error", (error) => {
      writeState.error = error;
    });
    await new Promise<void>((resolve, reject) => {
      out!.once("open", () => resolve());
      out!.once("error", reject);
    });

    for (let i = 0; i < totalChunks; i += 1) {
      const partPath = `${partsDir}/part-${i}`;
      if (!fs.existsSync(partPath)) throw new Error(`Upload is missing part ${i + 1} of ${totalChunks}.`);
      await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(partPath);
        stream.on("error", reject);
        stream.on("end", () => resolve());
        stream.pipe(out!, { end: false });
      });
      if (writeState.error) throw writeState.error;
    }
    await new Promise<void>((resolve) => out!.end(() => resolve()));
    if (writeState.error) throw writeState.error;

    const stat = fs.statSync(target);
    if (stat.size !== totalSize) {
      throw new Error(`Uploaded file is ${stat.size} bytes but ${totalSize} were expected.`);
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
      fs.rmSync(partsDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    const jobId = enqueueJob({ type: "process", userId: user.id, projectId: id });
    startInlineWorker();
    return json({ ok: true, projectId: id, jobId, duration: info.duration, width: info.width, height: info.height }, 201);
  } catch (error) {
    // Release the file handle and remove a partial file so a failed finalise
    // cannot leak a descriptor or leave a corrupt source behind.
    try {
      out?.destroy();
    } catch {
      /* ignore */
    }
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
    return fail(message, 400);
  }
}
