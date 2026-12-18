import fs from "node:fs";
import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { resolveKey, workPath, cleanupWork } from "@/lib/storage";
import {
  markChunkReceived,
  receivedChunks,
  UPLOAD_CHUNK_SIZE,
  UploadWriteError,
  verifyUploadToken,
  writeChunkAtOffset,
} from "@/lib/upload-session";
import { logStage } from "@/lib/perf";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

function loadProject(id: string, userId: string) {
  return getDb()
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, userId) as ProjectRow | undefined;
}

/**
 * Accepts either the signed-in session or a short-lived signed upload token
 * from the chunk URL. Tokens only authorise one upload id for one user.
 */
async function resolveCaller(req: Request, id: string): Promise<{ project: ProjectRow; userId: string } | null> {
  const user = await getCurrentUser();
  if (user) {
    const project = loadProject(id, user.id);
    if (project) return { project, userId: user.id };
  }
  const token = new URL(req.url).searchParams.get("token");
  const verified = verifyUploadToken(token);
  if (verified && verified.uploadId === id) {
    const project = loadProject(id, verified.userId);
    if (project) return { project, userId: verified.userId };
  }
  return null;
}

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const caller = await resolveCaller(req, id);
  if (!caller) return fail("Upload not found.", 404);
  const { project } = caller;
  return json({
    uploadId: id,
    received: receivedChunks(id, project.file_size ?? 0),
    chunkSize: UPLOAD_CHUNK_SIZE,
    status: project.status,
  });
}

export async function PUT(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const { id } = await params;
  const caller = await resolveCaller(req, id);
  if (!caller) return fail("Upload not found.", 404);
  const { project } = caller;
  if (project.status !== "uploading") return fail("This upload has already been finalized.", 409);
  if (!project.original_video_key) return fail("This upload has no target file.", 400);

  const url = new URL(req.url);
  const index = Number(url.searchParams.get("index"));
  const totalSize = project.file_size ?? 0;
  const totalChunks = Math.max(1, Math.ceil(totalSize / UPLOAD_CHUNK_SIZE));
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    return fail("Invalid chunk index.", 400);
  }
  const expected = index === totalChunks - 1 ? totalSize - index * UPLOAD_CHUNK_SIZE : UPLOAD_CHUNK_SIZE;
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared && declared !== expected) {
    return fail(`Chunk ${index} has ${declared} bytes but ${expected} were expected.`, 400);
  }

  const started = Date.now();
  try {
    // Stream the chunk straight into the source file at its final offset.
    // Nothing is buffered in memory and finalize does not copy the file again.
    const { bytes } = await writeChunkAtOffset({
      target: resolveKey(project.original_video_key),
      index,
      expectedBytes: expected,
      chunkSize: UPLOAD_CHUNK_SIZE,
      body: req.body as unknown as AsyncIterable<Uint8Array> | null,
    });
    await markChunkReceived(id, index, totalSize, UPLOAD_CHUNK_SIZE, totalChunks);
    logStage("upload", `chunk_${index}`, Date.now() - started, `bytes=${bytes}`);
    return json({ ok: true, index, received: bytes });
  } catch (error) {
    if (error instanceof UploadWriteError) return fail(error.message, error.status);
    return fail("Could not save that upload chunk. Try again.", 500);
  }
}

/** Cancels an upload, removes partial data, and marks the project failed. */
export async function DELETE(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const project = loadProject(id, user.id);
  if (!project) return fail("Upload not found.", 404);
  if (project.status !== "uploading") return json({ ok: true, alreadyFinalized: true });
  try {
    if (project.original_video_key) fs.rmSync(resolveKey(project.original_video_key), { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(workPath(id, "upload-state.json"), { force: true });
  } catch {
    /* ignore */
  }
  cleanupWork(id);
  getDb()
    .prepare("UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?")
    .run("Upload cancelled.", now(), id);
  return json({ ok: true, cancelled: true });
}
