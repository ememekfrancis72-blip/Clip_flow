import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { serializeJob, serializeProject, serializeClip } from "@/lib/serialize";
import { latestJob } from "@/lib/queue";
import { removeProjectFiles, removeKey } from "@/lib/storage";
import { twitchConfigured } from "@/lib/twitch";
import type { ClipRow, ProjectRow } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const db = getDb();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Project not found.", 404);

  const clips = db
    .prepare(
      `SELECT id, project_id, user_id, title, description, start_time, end_time, duration,
              engagement_score, reason, status, settings, thumbnail_key, video_key, created_at, updated_at
       FROM clips WHERE project_id = ? ORDER BY start_time ASC`,
    )
    .all(id) as ClipRow[];
  const transcript = db
    .prepare("SELECT language, alignment, provider, content FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(id) as
    | { language: string; alignment: string; provider: string; content: string }
    | undefined;

  const twitchConnection = db
    .prepare("SELECT platform_user_id FROM platform_connections WHERE user_id = ? AND platform = 'twitch'")
    .get(user.id) as { platform_user_id: string } | undefined;

  return json({
    project: serializeProject(project),
    twitch: { configured: twitchConfigured(), connected: Boolean(twitchConnection) },
    job: serializeJob(latestJob(id)),
    clips: clips.map((clip) => serializeClip(clip, project.title, { transcript: false })),
    transcript: transcript
      ? {
          language: transcript.language,
          alignment: transcript.alignment,
          provider: transcript.provider,
          excerpt: transcript.content.slice(0, 400),
        }
      : null,
  });
}

export async function DELETE(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id } = await params;
  const db = getDb();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(id, user.id) as ProjectRow | undefined;
  if (!project) return fail("Project not found.", 404);

  const clips = db.prepare("SELECT * FROM clips WHERE project_id = ?").all(id) as ClipRow[];
  for (const clip of clips) {
    removeKey(clip.video_key);
    removeKey(clip.thumbnail_key);
  }
  removeProjectFiles(user.id, id);
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  return json({ ok: true });
}
