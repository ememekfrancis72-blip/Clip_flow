import crypto from "node:crypto";
import { config, planFor } from "./config";
import { ensureSubscription } from "./auth";
import { getDb, now, uid } from "./db";
import { proCharge } from "./pricing";
import { recordPaymentCommission } from "./affiliate";

/**
 * Paystack billing: initialise a transaction, verify it, and apply the
 * entitlement exactly once per reference. A payment is only ever applied from
 * a signature-verified webhook or a server-side /transaction/verify call —
 * never from the browser redirect.
 */

const PAYSTACK_API = "https://api.paystack.co";
const REQUEST_TIMEOUT_MS = 15_000;

export type PaymentRow = {
  id: string;
  user_id: string;
  provider: string;
  reference: string;
  plan: string;
  amount: number;
  currency: string;
  status: string;
  channel: string | null;
  created_at: string;
  paid_at: string | null;
};

export class BillingError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "BillingError";
    this.status = status;
  }
}

export function paystackEnabled() {
  return Boolean(config.paystackKey);
}

export function getPayment(reference: string) {
  return getDb().prepare("SELECT * FROM payments WHERE reference = ?").get(reference) as
    | PaymentRow
    | undefined;
}

export function listPayments(userId: string, limit = 6) {
  return getDb()
    .prepare(
      "SELECT reference, amount, currency, status, created_at, paid_at FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(userId, limit) as Array<
    Pick<PaymentRow, "reference" | "amount" | "currency" | "status" | "created_at" | "paid_at">
  >;
}

/** Creates a pending payment row, then asks Paystack for a checkout URL. */
export async function startCheckout(user: { id: string; email: string }) {
  if (!config.paystackKey) {
    throw new BillingError(
      "Payments are not configured. Add PAYSTACK_SECRET_KEY to enable Pro checkout.",
      503,
    );
  }
  const { amount, currency } = proCharge();
  const reference = `clipflow_${user.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const db = getDb();
  db.prepare(
    "INSERT INTO payments (id, user_id, provider, reference, plan, amount, currency, status, created_at) VALUES (?, ?, 'paystack', ?, 'pro', ?, ?, 'pending', ?)",
  ).run(uid(), user.id, reference, amount, currency, now());

  const markFailed = () =>
    db
      .prepare("UPDATE payments SET status = 'failed' WHERE reference = ? AND status = 'pending'")
      .run(reference);

  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_API}/transaction/initialize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.paystackKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        amount,
        currency,
        reference,
        callback_url: `${config.appUrl}/dashboard/subscription`,
        metadata: { userId: user.id, plan: "pro", product: "ClipFlow Pro" },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    markFailed();
    throw new BillingError(
      "Could not reach Paystack. Check the server's network connection and try again.",
      502,
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { authorization_url?: string; reference?: string };
  };
  if (!res.ok || !data.status || !data.data?.authorization_url) {
    markFailed();
    throw new BillingError(
      data.message || "The payment provider rejected the checkout request.",
      502,
    );
  }
  return { authorizationUrl: data.data.authorization_url, reference };
}

type VerifiedTransaction = {
  status: string;
  amount: number;
  currency: string;
  channel: string;
};

/** Server-side verification against Paystack (used by the return handler). */
export async function fetchTransaction(reference: string): Promise<VerifiedTransaction> {
  if (!config.paystackKey) throw new BillingError("Payments are not configured.", 503);
  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_API}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${config.paystackKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new BillingError("Could not reach Paystack to verify the payment.", 502);
  }
  const payload = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: {
      status?: string;
      amount?: number;
      currency?: string;
      channel?: string;
    };
  };
  if (!res.ok || !payload.status || !payload.data) {
    throw new BillingError(payload.message || "Paystack could not verify that reference.", 502);
  }
  return {
    status: String(payload.data.status || ""),
    amount: Number(payload.data.amount) || 0,
    currency: String(payload.data.currency || "").toUpperCase(),
    channel: String(payload.data.channel || ""),
  };
}

export type AppliedPayment = {
  applied: boolean;
  plan: string;
  credits: number | null;
  reason?: "unknown_reference" | "already_applied";
};

/**
 * Applies a paid reference exactly once. The unique reference plus the status
 * re-check inside the transaction make repeated webhook deliveries harmless.
 */
export function applyPaidPayment(reference: string, channel = ""): AppliedPayment {
  const db = getDb();
  const payment = getPayment(reference);
  if (!payment) return { applied: false, plan: "free", credits: null, reason: "unknown_reference" };

  if (payment.status === "success") {
    const sub = ensureSubscription(payment.user_id);
    return {
      applied: false,
      plan: payment.plan,
      credits: sub.credits_remaining,
      reason: "already_applied",
    };
  }

  const plan = planFor(payment.plan);
  const renewal = new Date(Date.now() + 30 * 864e5).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const fresh = db.prepare("SELECT status FROM payments WHERE reference = ?").get(reference) as
      | { status: string }
      | undefined;
    if (!fresh) {
      db.exec("ROLLBACK");
      return { applied: false, plan: "free", credits: null, reason: "unknown_reference" };
    }
    if (fresh.status === "success") {
      db.exec("ROLLBACK");
      const sub = ensureSubscription(payment.user_id);
      return {
        applied: false,
        plan: payment.plan,
        credits: sub.credits_remaining,
        reason: "already_applied",
      };
    }

    const current = ensureSubscription(payment.user_id);
    const balance = Math.max(0, plan.credits);
    db.prepare(
      "UPDATE payments SET status = 'success', channel = ?, paid_at = ? WHERE reference = ?",
    ).run(channel || null, now(), reference);
    db.prepare("UPDATE users SET plan = ? WHERE id = ?").run(plan.id, payment.user_id);
    db.prepare(
      "UPDATE subscriptions SET plan = ?, status = 'active', credits_remaining = ?, renewal_date = ?, updated_at = ? WHERE user_id = ?",
    ).run(plan.id, balance, renewal, now(), payment.user_id);

    const delta = balance - current.credits_remaining;
    if (delta !== 0) {
      db.prepare(
        "INSERT INTO credit_ledger (id, user_id, project_id, delta, balance, reason, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)",
      ).run(
        uid(),
        payment.user_id,
        delta,
        balance,
        `Pro subscription payment ${reference}`,
        now(),
      );
    }
    db.exec("COMMIT");
    // Commission is only created after the payment itself is committed, and
    // its UNIQUE payment_reference makes this safe to repeat on webhook retries.
    try {
      recordPaymentCommission({
        userId: payment.user_id,
        reference,
        amountMinor: payment.amount,
        currency: payment.currency,
      });
    } catch (error) {
      console.error("[affiliate] commission failed for payment", reference, error);
    }
    return { applied: true, plan: plan.id, credits: balance };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Verifies a reference with Paystack and applies it if it is a genuine,
 * matching success for this user. Used when the browser returns from checkout.
 */
export async function confirmPayment(reference: string, userId: string) {
  const payment = getDb()
    .prepare("SELECT * FROM payments WHERE reference = ? AND user_id = ?")
    .get(reference, userId) as PaymentRow | undefined;
  if (!payment) {
    return {
      ok: false as const,
      status: "unknown",
      message: "No payment with that reference belongs to your account.",
    };
  }
  const sub = ensureSubscription(userId);
  if (payment.status === "success") {
    return { ok: true as const, plan: payment.plan, credits: sub.credits_remaining, confirmed: false };
  }

  const tx = await fetchTransaction(reference);
  if (tx.status !== "success") {
    getDb()
      .prepare("UPDATE payments SET status = ? WHERE reference = ? AND status = 'pending'")
      .run(tx.status === "failed" ? "failed" : "pending", reference);
    return {
      ok: false as const,
      status: tx.status || "unconfirmed",
      message: `Paystack reports this payment as ${tx.status || "unconfirmed"}. If you were charged, the webhook will still activate Pro.`,
    };
  }
  if (tx.amount < payment.amount || tx.currency !== payment.currency.toUpperCase()) {
    return {
      ok: false as const,
      status: "amount_mismatch",
      message: "The verified amount does not match the checkout, so the plan was not changed.",
    };
  }
  const applied = applyPaidPayment(reference, tx.channel);
  return {
    ok: true as const,
    plan: applied.plan,
    credits: applied.credits,
    confirmed: true,
  };
}
