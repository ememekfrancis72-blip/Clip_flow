import { consumePasswordReset } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  adminUpdatePassword,
  markLocalPasswordChanged,
  supabaseConfigured,
  verifyRecoveryToken,
} from "@/lib/supabase-auth";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`reset:${clientIp(req)}`, 10, 15 * 60_000);
  if (!limit.ok) return fail("Too many attempts. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as { token?: string; password?: string };
  const token = String(body.token ?? "");
  const password = String(body.password ?? "");
  if (!token) return fail("The reset token is missing.");
  if (password.length < 8) return fail("Password must be at least 8 characters.");
  if (password.length > 200) return fail("Password is too long.");
  if (!/[A-Z]/.test(password)) return fail("Password must include an uppercase letter.");
  if (!/[a-z]/.test(password)) return fail("Password must include a lowercase letter.");
  if (!/[0-9]/.test(password)) return fail("Password must include a number.");
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>/?`~]/.test(password))
    return fail("Password must include a special character.");

  const unavailable = () =>
    fail("Could not reset the password right now. Try again shortly.", 503);

  if (supabaseConfigured()) {
    let authUser;
    try {
      authUser = await verifyRecoveryToken(token);
    } catch (error) {
      // Invalid or expired Supabase token: try a legacy local reset token below.
      const invalidToken =
        error instanceof SupabaseAuthError && error.status < 500;
      if (!invalidToken) {
        console.error("[supabase-auth] password reset check failed:", error);
        return unavailable();
      }
    }
    if (authUser) {
      try {
        await adminUpdatePassword(authUser.id, password);
      } catch (error) {
        console.error("[supabase-auth] password reset failed:", error);
        return unavailable();
      }
      const email = String(authUser.email ?? "").trim().toLowerCase();
      if (email) markLocalPasswordChanged(email);
      return json({ ok: true });
    }
  }

  if (consumePasswordReset(token, password)) return json({ ok: true });
  return fail("That reset link is invalid or has expired.", 400);
}
