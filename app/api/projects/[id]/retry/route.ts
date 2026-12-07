import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { enqueueJob, startInlineWorker } from "@/lib/queue";
import type { ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const db = getDb();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Project not found.", 404);
  if (project.status === "processing" || project.status === "queued") {
    return fail("This project is already processing.", 409);
  }
  if (project.status === "awaiting_authorized_media") {
    return fail(
      "This imported link has no media file yet. Attach a video you own or are authorised to use first.",
      409,
    );
  }

  db.prepare("UPDATE projects SET status = 'queued', error_message = NULL, updated_at = ? WHERE id = ?").run(
    now(),
    id,
  );
  const jobId = enqueueJob({ type: "process", userId: user.id, projectId: id });
  startInlineWorker();
  return json({ ok: true, jobId });
}
