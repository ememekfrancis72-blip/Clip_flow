import crypto from "node:crypto";
import { getDb, now, uid } from "@/lib/db";
import { config, PLANS } from "@/lib/config";
import { ensureSubscription } from "@/lib/auth";
import { fail, json } from "@/lib/api";

/**
 * Paystack webhook. Only a signature-verified charge.success upgrades a plan —
 * the redirect back to the dashboard never grants entitlements by itself.
 */
export async function POST(req: Request) {
  if (!config.paystackKey) return fail("Payments are not configured.", 503);
  const raw = await req.text();
  const signature = req.headers.get("x-paystack-signature") ?? "";
  const expected = crypto.createHmac("sha512", config.paystackKey).update(raw).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return fail("Invalid webhook signature.", 401);
  }

  let event: {
    event?: string;
    data?: {
      status?: string;
      reference?: string;
      amount?: number;
      currency?: string;
      customer?: { email?: string };
      metadata?: { userId?: string; plan?: string };
    };
  };
  try {
    event = JSON.parse(raw);
  } catch {
    return fail("Invalid webhook payload.", 400);
  }

  if (event.event !== "charge.success" || event.data?.status !== "success") {
    return json({ ok: true, ignored: true });
  }
  const userId = event.data.metadata?.userId;
  const planId = event.data.metadata?.plan === "pro" ? "pro" : null;
  if (!userId || !planId) return json({ ok: true, ignored: true });

  const db = getDb();
  const user = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
  if (!user) return fail("Unknown user in webhook metadata.", 404);

  ensureSubscription(userId);
  const plan = PLANS.pro;
  const renewal = new Date(Date.now() + 30 * 864e5).toISOString();
  db.prepare("UPDATE users SET plan = 'pro' WHERE id = ?").run(userId);
  db.prepare(
    "UPDATE subscriptions SET plan = 'pro', status = 'active', credits_remaining = ?, renewal_date = ?, updated_at = ? WHERE user_id = ?",
  ).run(plan.credits, renewal, now(), userId);
  db.prepare(
    "INSERT INTO credit_ledger (id, user_id, project_id, delta, balance, reason, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)",
  ).run(
    uid(),
    userId,
    plan.credits,
    plan.credits,
    `Pro subscription payment ${event.data.reference ?? ""}`.trim(),
    now(),
  );
  return json({ ok: true });
}
