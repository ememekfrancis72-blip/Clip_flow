import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { DriveError } from "@/lib/google-drive";
import { createDriveProject, queueDriveImport } from "@/lib/import-actions";
import { enqueueJob, latestJob, startInlineWorker } from "@/lib/queue";
import { serializeJob, serializeProject } from "@/lib/serialize";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/**
 * Imports one authorised Google Drive video. Metadata and download permission
 * are checked here; the byte download runs as a background job, so the browser
 * tab does not have to stay open.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to import from Google Drive.", 401);
  const limit = rateLimit(`drive-import:${clientIp(req)}`, 20, 60 * 60_000);
  if (!limit.ok) return fail("Import limit reached for this hour. Try again later.", 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const fileId = String(body.fileId ?? "").trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return fail("Choose a video from your Drive first.");

  try {
    const { project, reused, reusedFile } = await createDriveProject({ user, fileId, body });
    if (!reused) {
      if (reusedFile) enqueueJob({ type: "process", userId: user.id, projectId: project.id });
      else queueDriveImport(user.id, project.id);
      startInlineWorker();
    }
    return json(
      {
        project: serializeProject(project),
        job: serializeJob(latestJob(project.id)),
        reused: reused || reusedFile,
        reusedFile,
        message: reused
          ? "That Drive file is already importing. Opening the existing project."
          : reusedFile
            ? `Reusing the Drive copy of “${project.title}” already downloaded, then clipping starts.`
            : `Downloading “${project.title}” from Google Drive, then clipping starts.`,
      },
      reused || reusedFile ? 200 : 201,
    );
  } catch (error) {
    if (error instanceof DriveError) {
      return fail(error.message, error.status, {
        code: error.code,
        connectUrl:
          error.code === "not_connected" ? "/api/import/google/connect?next=/dashboard/create%3Ftab%3Dcloud" : undefined,
      });
    }
    return fail("Google Drive could not start that import. Try again.", 502);
  }
}
