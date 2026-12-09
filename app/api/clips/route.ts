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
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 48));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);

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

  // Run the count and the page together so the client can paginate without
  // fetching every clip up front (the old LIMIT 300 + full transcripts was
  // the largest response the app produced).
  const total = (
    getDb()
      .prepare(
        `SELECT COUNT(*) as n FROM clips c JOIN projects p ON p.id = c.project_id
         WHERE ${clauses.join(" AND ")}`,
      )
      .get(...values) as { n: number }
  ).n;

  const rows = getDb()
    .prepare(
      `SELECT c.id, c.project_id, c.user_id, c.title, c.description, c.start_time, c.end_time,
              c.duration, c.engagement_score, c.reason, c.status, c.settings, c.thumbnail_key,
              c.video_key, c.created_at, c.updated_at, p.title as project_title
       FROM clips c JOIN projects p ON p.id = c.project_id
       WHERE ${clauses.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...values, limit, offset) as Array<ClipRow & { project_title: string }>;

  return json({
    clips: rows.map((row) => serializeClip(row as ClipRow, row.project_title, { transcript: false })),
    total: Number(total) || 0,
    hasMore: offset + rows.length < (Number(total) || 0),
  });
}

export async function DELETE() {
  return fail("Use DELETE /api/clips/:id to remove a clip.", 405);
}

export type ClipListProject = Pick<ProjectRow, "id" | "title">;
