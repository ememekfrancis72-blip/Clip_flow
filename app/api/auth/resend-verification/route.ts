import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  resendSignupOtp,
  supabaseConfigured,
} from "@/lib/supabase-auth";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`resend-verification:${clientIp(req)}`, 5, 15 * 60_000);
  if (!limit.ok) return fail("Too many requests. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as { email?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email) return fail("Enter your email address.");

  if (!supabaseConfigured()) {
    return fail("Email verification is not configured on this server.", 503);
  }

  try {
    await resendSignupOtp(email);
  } catch (error) {
    if (error instanceof SupabaseAuthError && error.status >= 500) {
      console.error("[supabase-auth] resend verification failed:", error.message);
      return fail("Could not resend the code right now. Try again shortly.", 503);
    }
    // Keep the response generic so account existence is not revealed.
  }
  return json({ ok: true, message: "If an account exists, a new code has been sent." });
}