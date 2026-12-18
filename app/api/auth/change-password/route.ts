import { getDb } from "@/lib/db";
import { getCurrentUser, setSessionCookie, verifyPassword } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  adminCreateUser,
  adminUpdatePassword,
  markLocalPasswordChanged,
  signInWithPassword,
  supabaseConfigured,
} from "@/lib/supabase-auth";
import type { UserRow } from "@/lib/types";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const limit = rateLimit(`change-password:${clientIp(req)}`, 8, 15 * 60_000);
  if (!limit.ok) return fail("Too many attempts. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as {
    currentPassword?: string;
    newPassword?: string;
  };
  if (!body.currentPassword || !body.newPassword) {
    return fail("Enter your current and new password.");
  }
  if (body.newPassword.length < 8) return fail("New password must be at least 8 characters.");
  if (body.newPassword.length > 200) return fail("New password is too long.");
  if (!/[A-Z]/.test(body.newPassword)) return fail("New password must include an uppercase letter.");
  if (!/[a-z]/.test(body.newPassword)) return fail("New password must include a lowercase letter.");
  if (!/[0-9]/.test(body.newPassword)) return fail("New password must include a number.");
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>/?`~]/.test(body.newPassword))
    return fail("New password must include a special character.");

  if (!supabaseConfigured()) {
    return fail("Password changes are not configured on this server.", 503);
  }

  const db = getDb();
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as UserRow | undefined;
  if (!row) return fail("Unauthorized", 401);

  let authUserId!: string;
  try {
    const authUser = await signInWithPassword(user.email, body.currentPassword);
    authUserId = authUser.id;
  } catch (error) {
    if (!(error instanceof SupabaseAuthError)) throw error;
    const invalid =
      error.status === 400 || error.status === 401 || error.status === 422;
    if (!invalid) {
      console.error("[supabase-auth] password check failed:", error.message);
      return fail("Password changes are temporarily unavailable. Try again shortly.", 503);
    }
    // Pre-Supabase account: verify the local hash once, then create the
    // Supabase user with that password before updating it.
    if (row.password_hash.startsWith("scrypt$") && verifyPassword(body.currentPassword, row.password_hash)) {
      let migrated = false;
      try {
        const created = await adminCreateUser(
          user.email,
          body.currentPassword,
          row.name || user.email.split("@")[0],
        );
        authUserId = created.id;
        migrated = true;
      } catch (createError) {
        if (
          createError instanceof SupabaseAuthError &&
          createError.status === 409
        ) {
          // Supabase user already exists; retry sign-in.
          try {
            const authUser = await signInWithPassword(user.email, body.currentPassword);
            authUserId = authUser.id;
            migrated = true;
          } catch {
            migrated = false;
          }
        } else if (
          createError instanceof SupabaseAuthError &&
          createError.status >= 500
        ) {
          console.error("[supabase-auth] legacy migration failed:", createError);
          return fail("Password changes are temporarily unavailable. Try again shortly.", 503);
        } else {
          // Policy mismatch (e.g. weak password): keep local auth.
          migrated = false;
        }
      }
      if (!migrated) {
        // Fall back to updating the local scrypt password hash directly.
        const { hashPassword } = await import("@/lib/auth");
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
          hashPassword(body.newPassword),
          user.id,
        );
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
        await setSessionCookie(user.id);
        return json({ ok: true });
      }
    } else {
      return fail("Your current password is incorrect.", 401);
    }
  }

  try {
    await adminUpdatePassword(authUserId, body.newPassword);
  } catch (error) {
    console.error("[supabase-auth] password update failed:", error);
    return fail("Password changes are temporarily unavailable. Try again shortly.", 503);
  }

  // Changing a password revokes every existing session, then re-issues this one,
  // so a stolen cookie cannot outlive the password it was created under.
  markLocalPasswordChanged(user.email);
  await setSessionCookie(user.id);
  return json({ ok: true });
}
