import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { serializeJob } from "@/lib/serialize";
import type { JobRow } from "@/lib/types";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const job = getDb()
    .prepare("SELECT * FROM processing_jobs WHERE id = ? AND user_id = ?")
    .get(id, user.id) as JobRow | undefined;
  if (!job) return fail("Job not found.", 404);
  return json({ job: serializeJob(job) });
}
