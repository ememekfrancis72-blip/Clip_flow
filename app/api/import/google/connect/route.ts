import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { config } from "@/lib/config";
import {
  DRIVE_STATE_COOKIE,
  buildDriveAuthUrl,
  driveConfigured,
  driveStateCookieOptions,
  signDriveState,
} from "@/lib/google-drive";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/** Canonical origin for the Google redirect, taken from the live request. */
function originFor(req: Request) {
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host") || new URL(config.appUrl).host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || (process.env.APP_URL ? new URL(config.appUrl).protocol.replace(":", "") : "https");
  return `${proto}://${host}`;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = originFor(req);
  const user = await getCurrentUser();
  const nextRaw = url.searchParams.get("next") ?? "/dashboard/create?tab=cloud";
  const next = nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/dashboard/create?tab=cloud";

  if (!user) {
    return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, origin), 303);
  }
  if (!driveConfigured()) {
    return NextResponse.redirect(
      new URL(`${next}${next.includes("?") ? "&" : "?"}drive=unconfigured`, origin),
      303,
    );
  }
  const limit = rateLimit(`drive-connect:${clientIp(req)}`, 20, 10 * 60_000);
  if (!limit.ok) {
    return NextResponse.redirect(new URL(`${next}${next.includes("?") ? "&" : "?"}drive=rate_limited`, origin), 303);
  }

  const state = signDriveState(user.id, next);
  const response = NextResponse.redirect(buildDriveAuthUrl(origin, state), 303);
  const jar = await cookies();
  jar.set(DRIVE_STATE_COOKIE, state, driveStateCookieOptions());
  return response;
}
