import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { requestCancel } from "@/lib/queue";
import type { JobRow, ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

/** Cancels the active processing job(s) of a project owned by the caller. */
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

  const jobs = db
    .prepare("SELECT * FROM processing_jobs WHERE project_id = ? AND status IN ('queued', 'processing') ORDER BY created_at ASC")
    .all(id) as JobRow[];
  if (!jobs.length) {
    return fail("This project is not processing right now.", 409, { code: "not_running" });
  }
  let cancelling = false;
  for (const job of jobs) {
    const result = requestCancel(job.id);
    if (result.status === "cancelling") cancelling = true;
  }
  db.prepare("UPDATE projects SET error_message = ?, updated_at = ? WHERE id = ? AND status NOT IN ('completed')").run(
    cancelling ? "Cancelling processing…" : "Processing cancelled by the user.",
    now(),
    id,
  );
  return json({ ok: true, status: cancelling ? "cancelling" : "cancelled" });
}
