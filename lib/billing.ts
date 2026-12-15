import crypto from "node:crypto";
import { config, planFor } from "./config";
import { ensureSubscription } from "./auth";
import { getDb, now, uid } from "./db";
import { recordPaymentCommission } from "./affiliate";
import {
  applyPaidCreditPurchase,
  getCreditConfig,
  getWalletSummary,
  grantSubscriptionAllowance,
  listCreditPackages,
  type PurchaseOrderRow,
} from "./credits";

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
  kind?: string | null;
  period_days?: number | null;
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

export type PayablePlan = "pro" | "premium";

/** Server-side plan price from admin-configurable credit settings (minor units). */
export function planCharge(planId: PayablePlan) {
  const prices = getCreditConfig().planPrices;
  return {
    amount: planId === "premium" ? prices.premiumMinor : prices.proMinor,
    currency: prices.currency,
  };
}

export function getPurchaseOrder(reference: string) {
  return getDb()
    .prepare("SELECT * FROM credit_purchase_orders WHERE reference = ?")
    .get(reference) as PurchaseOrderRow | undefined;
}

export function listCreditOrders(userId: string, limit = 10) {
  return getDb()
    .prepare(
      "SELECT reference, package_id, credits, amount, currency, status, created_at, paid_at FROM credit_purchase_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(userId, limit) as Array<{
    reference: string;
    package_id: string;
    credits: number;
    amount: number;
    currency: string;
    status: string;
    created_at: string;
    paid_at: string | null;
  }>;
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
export async function startCheckout(user: { id: string; email: string }, planId: PayablePlan = "pro") {
  if (!config.paystackKey) {
    throw new BillingError(
      "Payments are not configured. Add PAYSTACK_SECRET_KEY to enable checkout.",
      503,
    );
  }
  const { amount, currency } = planCharge(planId);
  const periodDays = getCreditConfig().subscriptionPeriodDays;
  const reference = `clipflow_${user.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const db = getDb();
  db.prepare(
    "INSERT INTO payments (id, user_id, provider, reference, plan, amount, currency, status, kind, period_days, created_at) VALUES (?, ?, 'paystack', ?, ?, ?, ?, 'pending', 'subscription', ?, ?)",
  ).run(uid(), user.id, reference, planId, amount, currency, periodDays, now());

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
        metadata: { userId: user.id, plan: planId, kind: "subscription", product: `ClipFlow ${planFor(planId).name}` },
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
 * The plan allowance is granted by the Credit Engine, idempotent per payment
 * reference, so a retry can heal a crash between payment and allowance grant.
 */
export function applyPaidPayment(reference: string, channel = ""): AppliedPayment {
  const db = getDb();
  const payment = getPayment(reference);
  if (!payment) return { applied: false, plan: "free", credits: null, reason: "unknown_reference" };
  const plan = planFor(payment.plan);
  if (plan.id !== "pro" && plan.id !== "premium") {
    return { applied: false, plan: "free", credits: null, reason: "unknown_reference" };
  }

  if (payment.status === "success") {
    // Heal a missing allowance if the process died after committing the payment.
    const existingSub = db
      .prepare("SELECT renewal_date FROM subscriptions WHERE user_id = ?")
      .get(payment.user_id) as { renewal_date: string | null } | undefined;
    grantSubscriptionAllowance({
      userId: payment.user_id,
      planId: plan.id,
      paymentReference: reference,
      periodEnd: existingSub?.renewal_date ?? undefined,
    });
    return {
      applied: false,
      plan: payment.plan,
      credits: getWalletSummary(payment.user_id).available,
      reason: "already_applied",
    };
  }

  const cfg = getCreditConfig();
  const nowIso = now();
  const periodDays = Math.max(1, Number(payment.period_days) || cfg.subscriptionPeriodDays);
  db.exec("BEGIN IMMEDIATE");
  let periodStart = nowIso;
  let periodEnd = new Date(Date.now() + periodDays * 864e5).toISOString();
  let previousPlan: "free" | "pro" | "premium" = "free";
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
      return {
        applied: false,
        plan: payment.plan,
        credits: getWalletSummary(payment.user_id).available,
        reason: "already_applied",
      };
    }

    const current = ensureSubscription(payment.user_id);
    previousPlan = planFor(current.plan).id;
    const existingRenewal = current.renewal_date ? new Date(current.renewal_date).getTime() : 0;
    // A renewal of the same active paid plan extends from the current period
    // end (so early renewals never lose paid days). New plans and upgrades
    // start a fresh period from now.
    const isRenewal =
      payment.kind === "renewal" ||
      (previousPlan === plan.id && current.status === "active" && existingRenewal > Date.now());
    if (isRenewal && existingRenewal > Date.now()) {
      periodStart = new Date(existingRenewal).toISOString();
      periodEnd = new Date(existingRenewal + periodDays * 864e5).toISOString();
    }

    db.prepare(
      "UPDATE payments SET status = 'success', channel = ?, paid_at = ? WHERE reference = ?",
    ).run(channel || null, nowIso, reference);
    db.prepare("UPDATE users SET plan = ? WHERE id = ?").run(plan.id, payment.user_id);
    db.prepare(
      "UPDATE subscriptions SET plan = ?, status = 'active', renewal_date = ?, updated_at = ? WHERE user_id = ?",
    ).run(plan.id, periodEnd, nowIso, payment.user_id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const allowance = grantSubscriptionAllowance({
    userId: payment.user_id,
    planId: plan.id,
    paymentReference: reference,
    periodStart,
    periodEnd,
    previousPlan,
  });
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
  return { applied: true, plan: plan.id, credits: allowance.balances.total };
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
  if (payment.status === "success") {
    return { ok: true as const, plan: payment.plan, credits: getWalletSummary(userId).available, confirmed: false };
  }
  if (payment.status !== "pending") {
    return {
      ok: false as const,
      status: payment.status,
      message: `This payment is marked ${payment.status}.`,
    };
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

/* ------------------------------------------------------------------ */
/* Credit pack purchases (same Paystack integration)                    */
/* ------------------------------------------------------------------ */

export async function startCreditPurchase(user: { id: string; email: string }, packageId: string) {
  if (!config.paystackKey) {
    throw new BillingError(
      "Payments are not configured. Add PAYSTACK_SECRET_KEY to enable credit purchases.",
      503,
    );
  }
  const pkg = listCreditPackages(true).find((p) => p.id === packageId);
  if (!pkg) throw new BillingError("That credit package is not available.", 404);
  const db = getDb();
  const orderId = uid();
  const reference = `cfcredits_${user.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  db.prepare(
    "INSERT INTO credit_purchase_orders (id, user_id, package_id, credits, amount, currency, provider, reference, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'paystack', ?, 'pending', ?)",
  ).run(orderId, user.id, pkg.id, pkg.credits, pkg.price_minor, pkg.currency, reference, now());

  const markFailed = () =>
    db
      .prepare("UPDATE credit_purchase_orders SET status = 'failed' WHERE reference = ? AND status = 'pending'")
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
        amount: pkg.price_minor,
        currency: pkg.currency,
        reference,
        callback_url: `${config.appUrl}/dashboard/credits`,
        metadata: {
          userId: user.id,
          kind: "credits",
          orderId,
          packageId: pkg.id,
          credits: pkg.credits,
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    markFailed();
    throw new BillingError("Could not reach Paystack. Check the server's network connection and try again.", 502);
  }
  const data = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { authorization_url?: string };
  };
  if (!res.ok || !data.status || !data.data?.authorization_url) {
    markFailed();
    throw new BillingError(data.message || "The payment provider rejected the checkout request.", 502);
  }
  return { authorizationUrl: data.data.authorization_url, reference };
}

/** Server-side verification of a credit pack order when the browser returns. */
export async function confirmCreditPurchase(reference: string, userId: string) {
  const order = getPurchaseOrder(reference);
  if (!order || order.user_id !== userId) {
    return {
      ok: false as const,
      status: "unknown",
      message: "No credit purchase with that reference belongs to your account.",
    };
  }
  if (order.status === "success") {
    return { ok: true as const, kind: "credits" as const, credits: order.credits, confirmed: false };
  }
  if (order.status !== "pending") {
    return { ok: false as const, status: order.status, message: `This order is marked ${order.status}.` };
  }
  const tx = await fetchTransaction(reference);
  if (tx.status !== "success") {
    if (tx.status === "failed") {
      getDb()
        .prepare("UPDATE credit_purchase_orders SET status = 'failed' WHERE reference = ? AND status = 'pending'")
        .run(reference);
    }
    return {
      ok: false as const,
      status: tx.status || "unconfirmed",
      message: `Paystack reports this payment as ${tx.status || "unconfirmed"}. If you were charged, the webhook will still add the credits.`,
    };
  }
  if (tx.amount < order.amount || tx.currency !== order.currency.toUpperCase()) {
    return {
      ok: false as const,
      status: "amount_mismatch",
      message: "The verified amount does not match the order, so no credits were added.",
    };
  }
  const applied = applyPaidCreditPurchase(reference, tx.channel);
  return { ok: true as const, kind: "credits" as const, credits: order.credits, confirmed: applied.applied };
}
