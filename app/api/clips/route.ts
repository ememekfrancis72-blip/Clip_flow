import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { serializeClip } from "@/lib/serialize";
import type { ClipRow, ProjectRow } from "@/lib/types";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const url = new URL(req.url);
  const sort = url.searchParams.get("sort") ?? "recent";
  const q = (url.searchParams.get("q") ?? "").trim();
  const projectId = url.searchParams.get("projectId");

  const order =
    sort === "score"
      ? "c.engagement_score DESC"
      : sort === "shortest"
        ? "c.duration ASC"
        : sort === "longest"
          ? "c.duration DESC"
          : "c.created_at DESC";

  const clauses = ["c.user_id = ?"];
  const values: Array<string | number> = [user.id];
  if (projectId) {
    clauses.push("c.project_id = ?");
    values.push(projectId);
  }
  if (q) {
    clauses.push("(c.title LIKE ? OR c.transcript LIKE ? OR p.title LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = getDb()
    .prepare(
      `SELECT c.*, p.title as project_title FROM clips c JOIN projects p ON p.id = c.project_id
       WHERE ${clauses.join(" AND ")} ORDER BY ${order} LIMIT 300`,
    )
    .all(...values) as Array<ClipRow & { project_title: string }>;

  return json({
    clips: rows.map((row) => serializeClip(row as ClipRow, row.project_title)),
  });
}

export async function DELETE() {
  return fail("Use DELETE /api/clips/:id to remove a clip.", 405);
}

export type ClipListProject = Pick<ProjectRow, "id" | "title">;
