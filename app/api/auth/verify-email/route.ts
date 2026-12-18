import { setSessionCookie } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  SupabaseUser,
  linkLocalUser,
  supabaseConfigured,
  verifyEmailOtp,
} from "@/lib/supabase-auth";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`verify-email:${clientIp(req)}`, 10, 15 * 60_000);
  if (!limit.ok) return fail("Too many attempts. Try again later.", 429);

  let body: { email?: string; token?: string };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request body.");
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  const token = String(body.token ?? "").trim();
  if (!email) return fail("Enter your email address.");
  if (!/^\d{8}$/.test(token)) return fail("Enter the 8-digit code.");

  if (!supabaseConfigured()) {
    return fail("Email verification is not configured on this server.", 503);
  }

  let authUser: SupabaseUser;
  try {
    authUser = await verifyEmailOtp(email, token);
  } catch (error) {
    if (error instanceof SupabaseAuthError) {
      if (error.status >= 500) {
        console.error("[supabase-auth] email verify failed:", error.message);
        return fail("Could not verify the code right now. Try again shortly.", 503);
      }
      return fail("That verification code is invalid or has expired.", 400);
    }
    console.error("[supabase-auth] email verify failed:", error);
    return fail("Could not verify the code right now. Try again shortly.", 503);
  }

  const linked = linkLocalUser(authUser, email.split("@")[0]);
  await setSessionCookie(linked.id);

  return json({
    user: { id: linked.id, email: linked.email, name: linked.name, plan: linked.plan },
  });
}