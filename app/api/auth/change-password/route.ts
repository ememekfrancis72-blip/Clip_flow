import { getDb } from "@/lib/db";
import { getCurrentUser, hashPassword, setSessionCookie, verifyPassword } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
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

  const db = getDb();
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as UserRow | undefined;
  if (!row || !verifyPassword(body.currentPassword, row.password_hash)) {
    return fail("Your current password is incorrect.", 401);
  }
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
    hashPassword(body.newPassword),
    user.id,
  );
  // Changing a password revokes every existing session, then re-issues this one,
  // so a stolen cookie cannot outlive the password it was created under.
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  await setSessionCookie(user.id);
  return json({ ok: true });
}
