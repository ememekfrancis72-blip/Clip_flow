import { createPasswordReset } from "@/lib/auth";
import { config } from "@/lib/config";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  adminGenerateRecoveryToken,
  supabaseConfigured,
} from "@/lib/supabase-auth";
import { getDb } from "@/lib/db";
import { resendConfigured, sendEmail } from "@/lib/email";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`forgot:${clientIp(req)}`, 5, 15 * 60_000);
  if (!limit.ok) return fail("Too many reset requests. Try again later.", 429);

  const body = (await req.json().catch(() => ({}))) as { email?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email) return fail("Enter your email address.");

  const response: Record<string, unknown> = {
    ok: true,
    message: "If an account exists for that address, a reset link has been created.",
  };

  const local = getDb().prepare("SELECT id FROM users WHERE email = ?").get(email) as
    | { id: string }
    | undefined;

  if (local) {
    let token: string | null = null;
    if (supabaseConfigured()) {
      try {
        token = await adminGenerateRecoveryToken(
          email,
          `${config.appUrl}/reset-password`,
        );
      } catch (error) {
        // Accounts created before Supabase Auth have no Supabase user yet.
        // Only then use a local reset token: for any other failure a local
        // token would set an app password that Supabase does not know.
        const missingUser =
          error instanceof SupabaseAuthError &&
          (error.status === 404 ||
            error.code.includes("not_found") ||
            error.message.toLowerCase().includes("not found"));
        if (missingUser) {
          token = createPasswordReset(email)?.token ?? null;
        } else {
          console.error(
            "[supabase-auth] recovery link not created:",
            error instanceof Error ? error.message : error,
          );
          return json(response);
        }
      }
    } else {
      token = createPasswordReset(email)?.token ?? null;
    }
    if (token) {
      const resetUrl = `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
      const resetHref = resetUrl.replace(/&/g, "&amp;");

      // Deliver the reset link by email when Resend is configured. This is what
      // makes the flow work in production instead of only returning the link.
      if (resendConfigured()) {
        try {
          await sendEmail({
            to: email,
            subject: "Reset your 01CLIP password",
            html: `<div style="background:#090811;padding:32px 16px;font-family:Inter,Arial,sans-serif;color:#ffffff">
<div style="max-width:520px;margin:0 auto;background:#171525;border:1px solid #2d2942;border-radius:16px;padding:28px">
<p style="margin:0 0 20px;font-size:22px;font-weight:800;letter-spacing:-0.04em;color:#ffffff">01CLIP</p>
<p>You requested a password reset for your 01CLIP account.</p>
<p><a href="${resetHref}" style="display:inline-block;background:#7c3aed;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:10px">Reset your password</a></p>
<p style="color:#a7a3b8;font-size:13px">This link expires in one hour. If you did not request this, you can ignore this email.</p>
<p style="color:#a7a3b8;font-size:12px;word-break:break-all">If the button does not work, copy this link into your browser:<br>${resetHref}</p>
</div>
</div>`,
            text: `Reset your 01CLIP password: ${resetUrl}\n\nThis link expires in one hour. If you did not request this, you can ignore this email.`,
          });
        } catch (error) {
          console.error(
            "[email] password reset email not sent:",
            error instanceof Error ? error.message : error,
          );
        }
      }

      // Outside production the link is also returned directly so the flow stays
      // testable without an email provider.
      if (process.env.NODE_ENV !== "production") {
        response.resetUrl = resetUrl;
      }
    }
  }
  return json(response);
}
