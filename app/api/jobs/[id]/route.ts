import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { requestCancel } from "@/lib/queue";
import { serializeJob } from "@/lib/serialize";
import type { JobRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const job = getDb()
    .prepare("SELECT * FROM processing_jobs WHERE id = ? AND user_id = ?")
    .get(id, user.id) as JobRow | undefined;
  if (!job) return fail("Job not found.", 404);
  return json({ job: serializeJob(job) });
}

/** Cancels one queued or running job owned by the caller. */
export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const job = getDb()
    .prepare("SELECT * FROM processing_jobs WHERE id = ? AND user_id = ?")
    .get(id, user.id) as JobRow | undefined;
  if (!job) return fail("Job not found.", 404);
  const result = requestCancel(id);
  if (!result.ok) return fail(result.message || "This job cannot be cancelled.", 409, { code: "not_running", status: result.status });
  return json({ ok: true, status: result.status });
}
