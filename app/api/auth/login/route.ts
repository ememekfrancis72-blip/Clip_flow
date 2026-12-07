import { getDb } from "@/lib/db";
import { hashPassword, setSessionCookie, verifyPassword } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { UserRow } from "@/lib/types";

// Hashing against this when the email is unknown keeps sign-in timing constant,
// so the endpoint cannot be used to enumerate registered addresses.
let decoyHash: string | null = null;
function getDecoyHash() {
  decoyHash ??= hashPassword("clipflow-not-a-real-password");
  return decoyHash;
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`login:${clientIp(req)}`, 12, 10 * 60_000);
  if (!limit.ok) return fail("Too many sign-in attempts. Try again shortly.", 429);

  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request body.");
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password) return fail("Email and password are required.");

  const user = getDb().prepare("SELECT * FROM users WHERE email = ?").get(email) as
    | UserRow
    | undefined;
  if (!user) {
    verifyPassword(password, getDecoyHash());
    return fail("Incorrect email or password.", 401);
  }
  if (!verifyPassword(password, user.password_hash)) {
    return fail("Incorrect email or password.", 401);
  }
  await setSessionCookie(user.id);
  return json({ user: { id: user.id, email: user.email, name: user.name, plan: user.plan } });
}
