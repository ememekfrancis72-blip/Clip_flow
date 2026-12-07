import fs from "node:fs";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { workPath } from "@/lib/storage";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

const CHUNK_SIZE = 6 * 1024 * 1024;

function loadProject(id: string, userId: string) {
  return getDb()
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, userId) as ProjectRow | undefined;
}

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const project = loadProject(id, user.id);
  if (!project) return fail("Upload not found.", 404);
  const partsDir = workPath(id, "parts");
  const received: number[] = [];
  if (fs.existsSync(partsDir)) {
    for (const file of fs.readdirSync(partsDir)) {
      const m = /^part-(\d+)$/.exec(file);
      if (m) received.push(Number(m[1]));
    }
  }
  return json({ uploadId: id, received, chunkSize: CHUNK_SIZE });
}

export async function PUT(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const project = loadProject(id, user.id);
  if (!project) return fail("Upload not found.", 404);
  if (project.status !== "uploading") return fail("This upload has already been finalized.", 409);

  const url = new URL(req.url);
  const index = Number(url.searchParams.get("index"));
  const totalSize = project.file_size ?? 0;
  const totalChunks = Math.ceil(totalSize / CHUNK_SIZE);
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    return fail("Invalid chunk index.", 400);
  }

  const expected =
    index === totalChunks - 1 ? totalSize - index * CHUNK_SIZE : CHUNK_SIZE;
  const buffer = Buffer.from(await req.arrayBuffer());
  if (buffer.length !== expected) {
    return fail(
      `Chunk ${index} has ${buffer.length} bytes but ${expected} were expected.`,
      400,
    );
  }

  const partPath = workPath(id, `parts/part-${index}`);
  fs.writeFileSync(partPath, buffer);
  return json({ ok: true, index, received: buffer.length });
}
