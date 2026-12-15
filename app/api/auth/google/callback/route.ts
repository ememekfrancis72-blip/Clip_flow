import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { setSessionCookie } from "@/lib/auth";
import {
  GOOGLE_STATE_COOKIE,
  decodeStateCookie,
  exchangeCode,
  googleConfigured,
  requestOrigin,
} from "@/lib/oauth-google";
import { findOrCreateGoogleUser } from "@/lib/oauth-accounts";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getDb } from "@/lib/db";
import {
  REFERRAL_COOKIE,
  attributeSignup,
  clientIpHash,
  ensureAffiliate,
} from "@/lib/affiliate";

function back(origin: string, params: Record<string, string>) {
  const url = new URL("/login", origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return NextResponse.redirect(url, 303);
}

export async function GET(req: Request) {
  const origin = requestOrigin(req);
  const url = new URL(req.url);

  if (!googleConfigured()) {
    return back(origin, { error: "google_unconfigured" });
  }

  const limit = rateLimit(`google-callback:${clientIp(req)}`, 20, 10 * 60_000);
  if (!limit.ok) return back(origin, { error: "rate_limited" });

  const googleError = url.searchParams.get("error");
  if (googleError) {
    return back(origin, {
      error: googleError === "access_denied" ? "google_denied" : "google_failed",
    });
  }

  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (!code || !state) return back(origin, { error: "google_failed" });

  const rawCookie = (await cookies()).get(GOOGLE_STATE_COOKIE)?.value;
  const saved = decodeStateCookie(rawCookie);
  if (!saved || saved.state !== state) {
    return back(origin, { error: "google_state" });
  }

  try {
    const profile = await exchangeCode(origin, code, saved.verifier, saved.nonce);
    const result = findOrCreateGoogleUser(profile);
    ensureAffiliate(result.userId);
    if (result.created) {
      const ipHash = clientIpHash(req);
      getDb().prepare("UPDATE users SET signup_ip_hash = ? WHERE id = ?").run(ipHash, result.userId);
      const refCode = saved.ref || (await cookies()).get(REFERRAL_COOKIE)?.value;
      if (refCode) attributeSignup(result.userId, refCode, req);
    }
    await setSessionCookie(result.userId);

    const target = saved.next.startsWith("/") ? saved.next : "/dashboard";
    const response = NextResponse.redirect(new URL(target, origin), 303);
    response.cookies.set(GOOGLE_STATE_COOKIE, "", { path: "/", maxAge: 0 });
    return response;
  } catch (error) {
    // The full provider message is logged; the browser only sees a stable code.
    console.error("[google-oauth] sign-in failed:", error);
    return back(origin, { error: "google_failed" });
  }
}
