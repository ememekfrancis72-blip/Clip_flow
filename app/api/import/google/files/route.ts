import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { driveConnected, driveConfigured, listDriveVideos, DriveError } from "@/lib/google-drive";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to browse Google Drive.", 401);

  if (!driveConfigured()) {
    return fail(
      "Google Drive import is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
      503,
      { code: "not_configured" },
    );
  }
  if (!driveConnected(user.id)) {
    return fail("Connect your Google account to browse Drive.", 401, {
      code: "not_connected",
      connectUrl: "/api/import/google/connect?next=/dashboard/create%3Ftab%3Dcloud",
    });
  }

  const url = new URL(req.url);
  try {
    const result = await listDriveVideos(user.id, {
      query: url.searchParams.get("q") ?? "",
      pageToken: url.searchParams.get("pageToken") ?? undefined,
    });
    return json(result);
  } catch (error) {
    if (error instanceof DriveError) {
      return fail(error.message, error.status, {
        code: error.code,
        connectUrl: error.code === "not_connected" ? "/api/import/google/connect?next=/dashboard/create%3Ftab%3Dcloud" : undefined,
      });
    }
    return fail("Google Drive could not be listed. Try again.", 502);
  }
}
