/**
 * Tiny email sender backed by the Resend REST API. No SDK dependency: a single
 * fetch call keeps the bundle small and avoids adding a package. Used by the
 * forgot-password flow to deliver reset links.
 *
 * Env:
 *   RESEND_API_KEY      - Resend API key (full-access or sending-only).
 *   RESEND_FROM_EMAIL   - Verified sender address. Defaults to the Resend test
 *                         sender onboarding@resend.dev, which only delivers to
 *                         the Resend account owner. The 01CLIP display name is
 *                         added when the value is a bare email address.
 */
export function resendConfigured(): boolean {
  return Boolean((process.env.RESEND_API_KEY || "").trim());
}

export type SendEmailInput = {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
};

export async function sendEmail(input: SendEmailInput): Promise<{ id?: string }> {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured.");
  }
  const rawFrom =
    input.from ||
    (process.env.RESEND_FROM_EMAIL || "").trim() ||
    "onboarding@resend.dev";
  const from = rawFrom.includes("<") ? rawFrom : `01CLIP <${rawFrom}>`;

  const to = Array.isArray(input.to) ? input.to : [input.to];

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
    cache: "no-store",
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const raw = obj.message ?? obj.error ?? obj.name ?? "";
    const message =
      typeof raw === "string" && raw ? raw : `Resend request failed (${res.status}).`;
    throw new Error(message);
  }
  const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  return { id: typeof obj.id === "string" ? obj.id : undefined };
}