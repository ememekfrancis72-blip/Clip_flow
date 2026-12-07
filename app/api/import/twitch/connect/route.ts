import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { fail, isSameOrigin } from "@/lib/api";
import { signTwitchState, twitchConnectUrl, twitchConfigured } from "@/lib/twitch";
import type { ProjectRow } from "@/lib/types";

export async function GET(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  const projectId = new URL(req.url).searchParams.get("project") ?? "";

  const project = user
    ? (getDb()
        .prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?")
        .get(projectId, user.id) as ProjectRow | undefined)
    : undefined;
  const back = project ? `/dashboard/projects/${project.id}` : "/dashboard/create?tab=link";

  if (!user) {
    return Response.redirect(new URL(`/login?next=${encodeURIComponent(back)}`, req.url), 303);
  }
  if (!project || project.platform !== "twitch" || project.source_content_type !== "clip") {
    return Response.redirect(new URL(`${back}?twitch=unsupported`, req.url), 303);
  }
  if (!twitchConfigured() || !config.appUrl) {
    return Response.redirect(new URL(`${back}?twitch=unconfigured`, req.url), 303);
  }

  const state = signTwitchState(user.id, project.id);
  return Response.redirect(twitchConnectUrl(state), 303);
}
