import fs from "node:fs";
import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { config } from "@/lib/config";
import { validateVideoFile } from "@/lib/project-options";
import { keys, resolveKey } from "@/lib/storage";
import { initUploadState, signUploadToken, UPLOAD_CHUNK_SIZE } from "@/lib/upload-session";
import { workPath } from "@/lib/storage";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

const CHUNK_SIZE = UPLOAD_CHUNK_SIZE;

/**
 * Starts an authorised-file upload for an imported link. The chunks then go to
 * the existing /api/uploads/[id] endpoints, so there is one upload path.
 */
export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;

  const body = (await req.json().catch(() => null)) as
    | (Record<string, unknown> & { fileName?: string; size?: number; mime?: string })
    | null;
  if (!body) return fail("Invalid upload request.");

  const project = getDb()
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Project not found.", 404);
  if (!["awaiting_authorized_media", "failed"].includes(project.status)) {
    return fail("This project is not waiting for a source file.", 409);
  }

  const fileName = String(body.fileName ?? "video.mp4");
  const size = Number(body.size);
  const invalid = validateVideoFile(
    fileName,
    size,
    String(body.mime ?? ""),
    config.maxUploadMb * 1024 * 1024,
  );
  if (invalid) return fail(invalid, 400);

  const ext = fileName.toLowerCase().match(/\.(mp4|mov|webm)$/)?.[0] ?? ".mp4";
  const sourceKey = keys.source(user.id, id, ext);
  const target = resolveKey(sourceKey);
  if (fs.existsSync(target)) {
    // A previous attempt left a partial file behind; the upload restarts it.
    fs.rmSync(target, { force: true });
  }

  getDb()
    .prepare(
      "UPDATE projects SET original_video_key = ?, file_size = ?, status = 'uploading', error_message = NULL, updated_at = ? WHERE id = ?",
    )
    .run(sourceKey, size, now(), id);

  // A new attach session starts a fresh manifest and clears stale work files.
  try {
    fs.rmSync(workPath(id, "upload-state.json"), { force: true });
  } catch {
    /* ignore */
  }
  initUploadState(id, size, CHUNK_SIZE);
  const { token, expiresAt } = signUploadToken(id, user.id);
  return json({
    uploadId: id,
    projectId: id,
    chunkSize: CHUNK_SIZE,
    totalChunks: Math.ceil(size / CHUNK_SIZE),
    uploadUrl: `/api/uploads/${id}`,
    token,
    tokenExpiresAt: expiresAt,
    concurrency: config.uploadParallelism,
  });
}
