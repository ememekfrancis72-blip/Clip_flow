import { consumePasswordReset } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`reset:${clientIp(req)}`, 10, 15 * 60_000);
  if (!limit.ok) return fail("Too many attempts. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as { token?: string; password?: string };
  const token = String(body.token ?? "");
  const password = String(body.password ?? "");
  if (!token) return fail("The reset token is missing.");
  if (password.length < 8) return fail("Password must be at least 8 characters.");

  if (!consumePasswordReset(token, password)) {
    return fail("That reset link is invalid or has expired.", 400);
  }
  return json({ ok: true });
}
