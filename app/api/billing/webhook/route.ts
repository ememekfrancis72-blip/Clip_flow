import crypto from "node:crypto";
import { config } from "@/lib/config";
import { applyPaidPayment, getPayment, getPurchaseOrder, paystackEnabled } from "@/lib/billing";
import { getDb, now, uid } from "@/lib/db";
import { fail, json } from "@/lib/api";
import { reverseCommissionByPaymentReference } from "@/lib/affiliate";
import {
  applyPaidCreditPurchase,
  getCreditConfig,
  refundCreditPurchase,
  revokeSubscription,
} from "@/lib/credits";

/**
 * Paystack webhook. Only a signature-verified charge.success grants a plan,
 * credits or a credit pack, and each reference is applied at most once, so
 * Paystack's retries cannot refill credits or extend a subscription twice.
 */
export async function POST(req: Request) {
  if (!paystackEnabled()) return fail("Payments are not configured.", 503);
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
      channel?: string;
      customer?: { email?: string };
      metadata?: { userId?: string; plan?: string; kind?: string; orderId?: string; packageId?: string };
    };
  };
  try {
    event = JSON.parse(raw);
  } catch {
    return fail("Invalid webhook payload.", 400);
  }
  const db = getDb();

  // Refunds and chargebacks reverse the matching commission and entitlement.
  if (event.event === "refund.processed" || event.event?.startsWith("charge.dispute")) {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const tx = (data.transaction ?? {}) as Record<string, unknown>;
    const reference = String(data.transaction_reference ?? data.reference ?? tx.reference ?? "").trim();
    if (!reference) return json({ ok: true, ignored: true, reason: "missing_reference" });
    const reason = event.event === "refund.processed" ? "refund" : "chargeback";
    const order = getPurchaseOrder(reference);
    if (order) {
      const refunded = refundCreditPurchase(reference, reason);
      return json({ ok: true, event: event.event, reference, kind: "credits", refunded });
    }
    db.prepare("UPDATE payments SET status = ? WHERE reference = ? AND status = 'success'").run(
      reason === "refund" ? "refunded" : "disputed",
      reference,
    );
    const reversed = reverseCommissionByPaymentReference(reference, reason);
    const revoked = revokeSubscription(reference, reason === "refund" ? "refunded" : "disputed");
    return json({ ok: true, event: event.event, reference, reversed, subscriptionRevoked: revoked.revoked });
  }

  if (event.event === "charge.failed" || event.event === "transfer.failed") {
    const reference = event.data?.reference;
    if (reference) {
      db.prepare("UPDATE payments SET status = 'failed' WHERE reference = ? AND status = 'pending'").run(reference);
      db.prepare("UPDATE credit_purchase_orders SET status = 'failed' WHERE reference = ? AND status = 'pending'").run(
        reference,
      );
    }
    return json({ ok: true, ignored: true });
  }

  if (event.event !== "charge.success" || event.data?.status !== "success") {
    return json({ ok: true, ignored: true });
  }
  const reference = event.data.reference;
  const userId = event.data.metadata?.userId;
  if (!reference || !userId) {
    return json({ ok: true, ignored: true });
  }
  const user = db.prepare("SELECT id FROM users WHERE id = ?").get(userId) as
    | { id: string }
    | undefined;
  if (!user) return json({ ok: true, ignored: true, reason: "unknown_user" });
  const amount = Number(event.data.amount) || 0;
  const currency = String(event.data.currency || "").toUpperCase();

  // Credit pack purchase?
  const order = getPurchaseOrder(reference);
  if (order || event.data.metadata?.kind === "credits") {
    if (!order) return json({ ok: true, ignored: true, reason: "unknown_order" });
    if (order.user_id !== userId) return json({ ok: true, ignored: true, reason: "user_mismatch" });
    if (amount < order.amount || (currency && currency !== order.currency.toUpperCase())) {
      return json({ ok: true, ignored: true, reason: "amount_mismatch" });
    }
    const applied = applyPaidCreditPurchase(reference, String(event.data.channel || ""));
    return json({ ok: true, applied: applied.applied, kind: "credits", credits: applied.credits ?? null });
  }

  // Subscription (new, upgrade or renewal).
  const plan = event.data.metadata?.plan === "premium" ? "premium" : event.data.metadata?.plan === "pro" ? "pro" : "";
  if (!plan) return json({ ok: true, ignored: true, reason: "unknown_plan" });

  let payment = getPayment(reference);
  if (!payment) {
    // A signed event for a reference we did not record (for example a renewal
    // created in the Paystack dashboard). Record it so it can be applied once.
    db.prepare(
      "INSERT OR IGNORE INTO payments (id, user_id, provider, reference, plan, amount, currency, status, kind, period_days, created_at) VALUES (?, ?, 'paystack', ?, ?, ?, ?, 'pending', ?, ?, ?)",
    ).run(
      uid(),
      userId,
      reference,
      plan,
      amount,
      currency || "NGN",
      event.data.metadata?.kind === "renewal" ? "renewal" : "subscription",
      getCreditConfig().subscriptionPeriodDays,
      now(),
    );
    payment = getPayment(reference);
  }
  if (!payment) return json({ ok: true, ignored: true, reason: "unrecorded_payment" });
  if (payment.user_id !== userId) {
    return json({ ok: true, ignored: true, reason: "user_mismatch" });
  }
  if (amount < payment.amount || (currency && currency !== payment.currency.toUpperCase())) {
    return json({ ok: true, ignored: true, reason: "amount_mismatch" });
  }

  const result = applyPaidPayment(reference, String(event.data.channel || ""));
  return json({ ok: true, applied: result.applied, plan: result.plan, credits: result.credits });
}
