import { cookies } from "next/headers";
import { getDb, now, uid } from "@/lib/db";
import { ensureSubscription, hashPassword, setSessionCookie } from "@/lib/auth";
import { DEFAULT_SETTINGS, saveUserSettings } from "@/lib/settings";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  REFERRAL_COOKIE,
  attributeSignup,
  clientIpHash,
  ensureAffiliate,
} from "@/lib/affiliate";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`signup:${clientIp(req)}`, 10, 15 * 60_000);
  if (!limit.ok) return fail("Too many sign-up attempts. Try again later.", 429);

  let body: { email?: string; password?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request body.");
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const name = String(body.name ?? "").trim().slice(0, 80);

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return fail("Enter a valid email address.");
  if (password.length < 8) return fail("Password must be at least 8 characters.");
  if (password.length > 200) return fail("Password is too long.");

  const db = getDb();
  const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as
    | { id: string }
    | undefined;
  if (exists) {
    const google = db
      .prepare("SELECT id FROM oauth_accounts WHERE user_id = ? AND provider = 'google'")
      .get(exists.id);
    return fail(
      google
        ? "An account with that email already exists. Use Continue with Google to sign in."
        : "An account with that email already exists. Sign in instead.",
      409,
    );
  }

  const id = uid();
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, plan, signup_ip_hash, created_at) VALUES (?, ?, ?, ?, 'free', ?, ?)",
  ).run(id, email, name || email.split("@")[0], hashPassword(password), clientIpHash(req), now());
  ensureSubscription(id);
  saveUserSettings(id, { ...DEFAULT_SETTINGS });
  ensureAffiliate(id);
  const refCode = (await cookies()).get(REFERRAL_COOKIE)?.value;
  if (refCode) attributeSignup(id, refCode, req);
  await setSessionCookie(id);

  return json({ user: { id, email, name: name || email.split("@")[0], plan: "free" } }, 201);
}
