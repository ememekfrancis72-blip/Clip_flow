import { createPasswordReset } from "@/lib/auth";
import { config } from "@/lib/config";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`forgot:${clientIp(req)}`, 5, 15 * 60_000);
  if (!limit.ok) return fail("Too many reset requests. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as { email?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email) return fail("Enter your email address.");

  const reset = createPasswordReset(email);
  const response: Record<string, unknown> = {
    ok: true,
    message: "If an account exists for that address, a reset link has been created.",
  };
  // No email provider is configured in this environment. Outside production the
  // link is returned directly so the flow is testable; production needs SMTP.
  if (reset && process.env.NODE_ENV !== "production") {
    response.resetUrl = `${config.appUrl}/reset-password?token=${reset.token}`;
  }
  return json(response);
}
