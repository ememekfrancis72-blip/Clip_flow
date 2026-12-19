import fs from "node:fs";
import { Archiver } from "archiver";



import { getDb, now, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin } from "@/lib/api";
import { resolveKey } from "@/lib/storage";
import type { ClipRow } from "@/lib/types";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);

  const body = (await req.json().catch(() => null)) as { clipIds?: unknown } | null;
  const ids = Array.isArray(body?.clipIds)
    ? body!.clipIds.filter((id): id is string => typeof id === "string").slice(0, 50)
    : [];
  if (!ids.length) return fail("Select at least one clip to export.");

  const placeholders = ids.map(() => "?").join(",");
  const clips = getDb()
    .prepare(
      `SELECT c.*, p.title as project_title FROM clips c JOIN projects p ON p.id = c.project_id
       WHERE c.user_id = ? AND c.id IN (${placeholders})`,
    )
    .all(user.id, ...ids) as Array<ClipRow & { project_title: string }>;

  const renderable = clips.filter((clip) => {
    if (!clip.video_key) return false;
    try {
      return fs.existsSync(resolveKey(clip.video_key));
    } catch {
      return false;
    }
  });
  if (!renderable.length) return fail("None of the selected clips have a rendered video yet.", 400);

  const exportId = uid();
  getDb()
    .prepare(
      "INSERT INTO exports (id, user_id, project_id, kind, clip_ids, status, created_at) VALUES (?, ?, ?, 'zip', ?, 'pending', ?)",
    )
    .run(exportId, user.id, renderable[0].project_id, JSON.stringify(renderable.map((c) => c.id)), now());

  const archiveTyped = (Archiver as unknown as { create: (format: string, opts?: unknown) => Archiver }).create("zip", { zlib: { level: 6 } }) as Archiver & { on(event: string, listener: (...args: unknown[]) => void): Archiver };
  const used = new Set<string>();

  for (const clip of renderable) {
    const base = `${clip.title.replace(/[^\w\s-]/g, "").trim().slice(0, 60) || "clip"}`;
    let name = `${base}.mp4`;
    let i = 2;
    while (used.has(name)) {
      name = `${base}-${i}.mp4`;
      i += 1;
    }
    used.add(name);
    archiveTyped.append(fs.createReadStream(resolveKey(clip.video_key!)), { name });
  }

  archiveTyped.on("end", () => {
    const archive = archiveTyped as unknown as { pointer: () => number };
    getDb()
      .prepare("UPDATE exports SET status = 'completed', size = ? WHERE id = ?")
      .run((archive as unknown as { pointer: () => number }).pointer(), exportId);
  });
  archiveTyped.on("error", (error: Error) => {
    console.error("[clipflow] zip export failed", error);
    getDb().prepare("UPDATE exports SET status = 'failed' WHERE id = ?").run(exportId);
  });
  archiveTyped.finalize();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      archiveTyped.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
      archiveTyped.on("end", () => controller.close());
      archiveTyped.on("error", (error: Error) => controller.error(error));
    },
    cancel() {
      archiveTyped.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="01clip-export-${exportId.slice(0, 8)}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
