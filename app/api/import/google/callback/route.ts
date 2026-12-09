import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { config } from "@/lib/config";
import {
  DRIVE_STATE_COOKIE,
  driveConfigured,
  exchangeDriveCode,
  fetchGoogleAccount,
  saveDriveConnection,
  verifyDriveState,
} from "@/lib/google-drive";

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
  if (!user) return NextResponse.redirect(new URL("/login", origin), 303);

  const saved = verifyDriveState(url.searchParams.get("state"));
  if (!saved || saved.userId !== user.id) {
    return NextResponse.redirect(new URL("/dashboard/create?tab=cloud&drive=bad_state", origin), 303);
  }
  const back = (code: string) =>
    NextResponse.redirect(new URL(`${saved.next}${saved.next.includes("?") ? "&" : "?"}drive=${code}`, origin), 303);

  if (!driveConfigured()) return back("unconfigured");
  if (url.searchParams.get("error")) return back("denied");

  const code = url.searchParams.get("code");
  if (!code) return back("error");

  try {
    const token = await exchangeDriveCode(origin, code);
    const accountId = await fetchGoogleAccount(token.access_token ?? "");
    saveDriveConnection(user.id, token, accountId);
    const response = back("connected");
    const jar = await cookies();
    jar.set(DRIVE_STATE_COOKIE, "", { path: "/", maxAge: 0 });
    return response;
  } catch (error) {
    console.error("[drive-oauth] connection failed:", error instanceof Error ? error.message : error);
    return back("error");
  }
}
