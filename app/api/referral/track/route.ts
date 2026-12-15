import { NextResponse } from "next/server";
import { REFERRAL_COOKIE, recordReferralVisit, referralCookieOptions, resolveReferralCode } from "@/lib/affiliate";
import { clientIp, rateLimit } from "@/lib/rate-limit";

/**
 * Records a referral visit and stores the referral code in a first-party,
 * httpOnly cookie. The attribution itself is created later, server-side, when
 * the account is created (email signup or Google OAuth callback).
 */
export async function POST(req: Request) {
  const limit = rateLimit(`ref-visit:${clientIp(req)}`, 30, 10 * 60_000);
  if (!limit.ok) return NextResponse.json({ valid: false }, { status: 429 });

  const body = (await req.json().catch(() => ({}))) as { code?: string };
  const resolved = resolveReferralCode(body.code);
  if (!resolved) {
    const res = NextResponse.json({ valid: false });
    res.cookies.set(REFERRAL_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  }
  recordReferralVisit(resolved.code, resolved.userId, req);
  const res = NextResponse.json({ valid: true, code: resolved.code });
  res.cookies.set(REFERRAL_COOKIE, resolved.code, referralCookieOptions());
  return res;
}
