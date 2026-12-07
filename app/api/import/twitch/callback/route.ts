import { getDb, now } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { enqueueJob, startInlineWorker } from "@/lib/queue";
import {
  exchangeTwitchCode,
  fetchTwitchUser,
  helixJson,
  saveTwitchConnection,
  twitchClipDownloadUrl,
  verifyTwitchState,
} from "@/lib/twitch";
import type { ProjectRow } from "@/lib/types";

function redirect(req: Request, path: string) {
  return Response.redirect(new URL(path, req.url), 303);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const user = await getCurrentUser();
  if (!user) return redirect(req, "/login");

  const state = verifyTwitchState(url.searchParams.get("state"));
  if (!state || state.userId !== user.id) {
    return redirect(req, "/dashboard/create?tab=link&twitch=bad_state");
  }
  const { projectId } = state;
  const projectPath = `/dashboard/projects/${projectId}`;

  if (url.searchParams.get("error")) {
    return redirect(req, `${projectPath}?twitch=denied`);
  }
  const code = url.searchParams.get("code");
  if (!code) return redirect(req, `${projectPath}?twitch=error`);

  const db = getDb();
  const project = db
    .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
    .get(projectId, user.id) as ProjectRow | undefined;
  if (!project) return redirect(req, "/dashboard/projects");

  try {
    const token = await exchangeTwitchCode(code);
    const twitchUser = await fetchTwitchUser(token.access_token);
    saveTwitchConnection(user.id, token, twitchUser.id);

    if (project.platform !== "twitch" || project.source_content_type !== "clip" || !project.source_video_id) {
      return redirect(req, `${projectPath}?twitch=connected`);
    }

    const clips = await helixJson<{ data?: Array<{ id?: string; broadcaster_id?: string }> }>(
      "clips",
      { id: project.source_video_id },
    );
    const clip = clips.data?.[0];
    if (!clip?.broadcaster_id) {
      db.prepare(
        "UPDATE projects SET status = 'awaiting_authorized_media', import_note = ?, updated_at = ? WHERE id = ?",
      ).run("Twitch did not return that clip when the account was connected. It may have been deleted.", now(), project.id);
      return redirect(req, `${projectPath}?twitch=error`);
    }

    const download = await twitchClipDownloadUrl(user.id, clip.id ?? project.source_video_id, clip.broadcaster_id);
    db.prepare(
      "UPDATE projects SET status = 'queued', source_media_url = ?, import_note = ?, error_message = NULL, updated_at = ? WHERE id = ?",
    ).run(download.url, download.expiresNote, now(), project.id);
    enqueueJob({ type: "process", userId: user.id, projectId: project.id });
    startInlineWorker();
    return redirect(req, `${projectPath}?twitch=connected`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Twitch authorisation failed.";
    db.prepare(
      "UPDATE projects SET status = 'awaiting_authorized_media', import_note = ?, updated_at = ? WHERE id = ?",
    ).run(message, now(), projectId);
    console.error("[clipflow] twitch connect failed:", message);
    return redirect(req, `${projectPath}?twitch=error`);
  }
}
