import { NextResponse } from "next/server";
import {
  buildAuthorizationUrl,
  googleConfigured,
  requestOrigin,
  safeNext,
  stateCookieOptions,
} from "@/lib/oauth-google";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = requestOrigin(req);
  const next = safeNext(url.searchParams.get("next"));
  const ref = url.searchParams.get("ref") || undefined;

  if (!googleConfigured()) {
    return NextResponse.redirect(
      new URL("/login?error=google_unconfigured", origin),
      303,
    );
  }

  const limit = rateLimit(`google-start:${clientIp(req)}`, 20, 10 * 60_000);
  if (!limit.ok) {
    return NextResponse.redirect(new URL("/login?error=rate_limited", origin), 303);
  }

  const { url: authorizeUrl, cookie } = buildAuthorizationUrl(origin, next, ref);
  const response = NextResponse.redirect(authorizeUrl, 303);
  response.cookies.set("clipflow_oauth_state", cookie, stateCookieOptions());
  return response;
}
