import { getDb, now, uid } from "./db";
import { planFor, type PlanId } from "./config";
import { isCreditExempt } from "./entitlements";

/**
 * ClipFlow Credit Engine
 * ----------------------
 * One server-side service for every AI-powered operation:
 *   - wallets with three separate buckets (daily, subscription, purchased)
 *   - dynamic generation pricing with a configurable cap
 *   - atomic reservations with idempotency keys, capture and refunds
 *   - daily (UTC) free refresh and subscription allowance grants
 *   - credit pack orders and refunds
 *   - immutable transaction ledger (amounts never change; only status moves)
 *
 * Spending priority defaults to daily -> subscription -> purchased and is
 * configurable in credit_settings. All amounts are integer credits.
 */

export type CreditSource = "daily" | "subscription" | "purchased";
export type QualityId = "standard" | "high" | "premium";

export type CreditFeature = {
  key: string;
  label: string;
  credits: number;
  plans: PlanId[];
  includedInBase: boolean;
  available: boolean;
};

export type CreditQualityOption = {
  id: QualityId;
  label: string;
  plans: PlanId[];
  available: boolean;
};

export type CreditConfig = {
  allowances: { freeDaily: number; proMonthly: number; premiumMonthly: number };
  maxGenerationCost: number;
  planMaxGeneration: Record<PlanId, number>;
  subscriptionPeriodDays: number;
  planPrices: { currency: string; proMinor: number; premiumMinor: number };
  qualityBase: Record<QualityId, Array<{ seconds: number; credits: number }>>;
  resolutionMultipliers: Record<string, number>;
  qualities: CreditQualityOption[];
  features: CreditFeature[];
  spendingPriority: CreditSource[];
  upgradePolicy: "replace" | "stack" | "prorate";
  refundPolicy: { failed: "full" | "none"; partialSuccess: "proportional" | "none"; cancelled: "full" };
  purchaseExpiryDays: number;
  abandonedReservationMinutes: number;
};

export type Balances = { daily: number; subscription: number; purchased: number; total: number };

export type CreditBreakdown = {
  durationSec: number;
  quality: QualityId;
  resolution: string;
  baseCredits: number;
  resolutionMultiplier: number;
  features: Array<{ key: string; label: string; credits: number; included: boolean }>;
  subtotal: number;
  cap: number;
  capped: boolean;
  total: number;
  includedFeatures: string[];
  planId: PlanId;
};

export type EstimateResult =
  | ({ ok: true } & CreditBreakdown)
  | { ok: false; error: string };

const SOURCES: CreditSource[] = ["daily", "subscription", "purchased"];

function envInt(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

export function defaultCreditConfig(): CreditConfig {
  const currency = (process.env.PAYSTACK_CURRENCY || "NGN").toUpperCase();
  const proMajor = Number(process.env.PAYSTACK_PLAN_AMOUNT_NGN || 25000);
  const premiumMajor = Number(process.env.PAYSTACK_PREMIUM_AMOUNT_NGN || 45000);
  return {
    allowances: {
      freeDaily: envInt("CREDIT_FREE_DAILY", 100),
      proMonthly: envInt("CREDIT_PRO_MONTHLY", 1500),
      premiumMonthly: envInt("CREDIT_PREMIUM_MONTHLY", 3000),
    },
    maxGenerationCost: 30,
    planMaxGeneration: { free: 30, pro: 30, premium: 30 },
    subscriptionPeriodDays: 30,
    planPrices: {
      currency,
      proMinor: Math.round((Number.isFinite(proMajor) && proMajor > 0 ? proMajor : 25000) * 100),
      premiumMinor: Math.round((Number.isFinite(premiumMajor) && premiumMajor > 0 ? premiumMajor : 45000) * 100),
    },
    qualityBase: {
      standard: [
        { seconds: 10, credits: 5 },
        { seconds: 15, credits: 8 },
        { seconds: 30, credits: 12 },
      ],
      high: [
        { seconds: 10, credits: 8 },
        { seconds: 15, credits: 12 },
        { seconds: 30, credits: 18 },
      ],
      premium: [
        { seconds: 10, credits: 10 },
        { seconds: 15, credits: 16 },
        { seconds: 30, credits: 24 },
      ],
    },
    resolutionMultipliers: { "720": 1, "1080": 1.25 },
    qualities: [
      { id: "standard", label: "Standard (720p)", plans: ["free", "pro", "premium"], available: true },
      { id: "high", label: "High (1080p)", plans: ["pro", "premium"], available: true },
      // Premium processing is priced now but hidden until the render pipeline can deliver it.
      { id: "premium", label: "Premium processing", plans: ["premium"], available: false },
    ],
    features: [
      { key: "momentDetection", label: "AI moment detection", credits: 3, plans: ["free", "pro", "premium"], includedInBase: true, available: true },
      { key: "captions", label: "AI captions", credits: 2, plans: ["free", "pro", "premium"], includedInBase: false, available: true },
      { key: "smartReframe", label: "Smart Reframe", credits: 3, plans: ["pro", "premium"], includedInBase: false, available: true },
      { key: "script", label: "AI script generation", credits: 2, plans: ["pro", "premium"], includedInBase: false, available: true },
      { key: "voiceover", label: "AI voiceover", credits: 3, plans: ["free", "pro", "premium"], includedInBase: false, available: true },
      { key: "dubbing", label: "AI dubbing", credits: 8, plans: ["free", "pro", "premium"], includedInBase: false, available: true },
      { key: "advancedAudio", label: "Advanced audio processing", credits: 2, plans: ["free", "pro", "premium"], includedInBase: false, available: true },
    ],
    spendingPriority: ["daily", "subscription", "purchased"],
    upgradePolicy: "replace",
    refundPolicy: { failed: "full", partialSuccess: "proportional", cancelled: "full" },
    purchaseExpiryDays: 0,
    abandonedReservationMinutes: 180,
  };
}

function mergeConfig(base: CreditConfig, patch: Partial<CreditConfig>): CreditConfig {
  const merged: CreditConfig = {
    ...base,
    ...patch,
    allowances: { ...base.allowances, ...(patch.allowances ?? {}) },
    planMaxGeneration: { ...base.planMaxGeneration, ...(patch.planMaxGeneration ?? {}) },
    planPrices: { ...base.planPrices, ...(patch.planPrices ?? {}) },
    qualityBase: { ...base.qualityBase, ...(patch.qualityBase ?? {}) },
    resolutionMultipliers: { ...base.resolutionMultipliers, ...(patch.resolutionMultipliers ?? {}) },
    refundPolicy: { ...base.refundPolicy, ...(patch.refundPolicy ?? {}) },
    qualities: patch.qualities ?? base.qualities,
    features: patch.features ?? base.features,
    spendingPriority: patch.spendingPriority ?? base.spendingPriority,
  };
  return sanitizeConfig(merged);
}

function intOr(v: unknown, fallback: number, min = 0, max = 1_000_000) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeConfig(cfg: CreditConfig): CreditConfig {
  cfg.allowances = {
    freeDaily: intOr(cfg.allowances.freeDaily, 100),
    proMonthly: intOr(cfg.allowances.proMonthly, 1500),
    premiumMonthly: intOr(cfg.allowances.premiumMonthly, 3000),
  };
  cfg.maxGenerationCost = intOr(cfg.maxGenerationCost, 30, 1, 100000);
  cfg.planMaxGeneration = {
    free: intOr(cfg.planMaxGeneration.free, cfg.maxGenerationCost, 1, 100000),
    pro: intOr(cfg.planMaxGeneration.pro, cfg.maxGenerationCost, 1, 100000),
    premium: intOr(cfg.planMaxGeneration.premium, cfg.maxGenerationCost, 1, 100000),
  };
  cfg.subscriptionPeriodDays = intOr(cfg.subscriptionPeriodDays, 30, 1, 366);
  cfg.planPrices = {
    currency: String(cfg.planPrices.currency || "NGN").toUpperCase().slice(0, 8),
    proMinor: intOr(cfg.planPrices.proMinor, 2500000, 0, 1_000_000_000),
    premiumMinor: intOr(cfg.planPrices.premiumMinor, 4500000, 0, 1_000_000_000),
  };
  const qualities: QualityId[] = ["standard", "high", "premium"];
  for (const q of qualities) {
    const rows = (cfg.qualityBase[q] ?? []).map((r) => ({
      seconds: intOr(r.seconds, 10, 1, 3600),
      credits: intOr(r.credits, 1, 0, 100000),
    }));
    rows.sort((a, b) => a.seconds - b.seconds);
    cfg.qualityBase[q] = rows.length ? rows : defaultCreditConfig().qualityBase[q];
  }
  const mults: Record<string, number> = {};
  for (const [key, value] of Object.entries(cfg.resolutionMultipliers ?? {})) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0 && n <= 10) mults[String(key)] = Math.round(n * 100) / 100;
  }
  cfg.resolutionMultipliers = Object.keys(mults).length ? mults : { "720": 1, "1080": 1.25 };
  cfg.qualities = (cfg.qualities ?? []).map((q) => ({
    id: q.id,
    label: String(q.label || q.id).slice(0, 60),
    plans: (q.plans ?? []).filter((p): p is PlanId => ["free", "pro", "premium"].includes(p)),
    available: Boolean(q.available),
  }));
  if (!cfg.qualities.length) cfg.qualities = defaultCreditConfig().qualities;
  cfg.features = (cfg.features ?? []).map((f) => ({
    key: String(f.key || "").slice(0, 40),
    label: String(f.label || f.key).slice(0, 60),
    credits: intOr(f.credits, 0, 0, 100000),
    plans: (f.plans ?? []).filter((p): p is PlanId => ["free", "pro", "premium"].includes(p)),
    includedInBase: Boolean(f.includedInBase),
    available: Boolean(f.available),
  })).filter((f) => f.key);
  if (!cfg.features.length) cfg.features = defaultCreditConfig().features;
  const priority = (cfg.spendingPriority ?? []).filter((s): s is CreditSource => SOURCES.includes(s));
  for (const s of SOURCES) if (!priority.includes(s)) priority.push(s);
  cfg.spendingPriority = Array.from(new Set(priority));
  if (!["replace", "stack", "prorate"].includes(cfg.upgradePolicy)) cfg.upgradePolicy = "replace";
  cfg.refundPolicy = {
    failed: cfg.refundPolicy.failed === "none" ? "none" : "full",
    partialSuccess: cfg.refundPolicy.partialSuccess === "none" ? "none" : "proportional",
    cancelled: "full",
  };
  cfg.purchaseExpiryDays = intOr(cfg.purchaseExpiryDays, 0, 0, 3650);
  cfg.abandonedReservationMinutes = intOr(cfg.abandonedReservationMinutes, 180, 5, 100000);
  return cfg;
}

export function getCreditConfig(): CreditConfig {
  const db = getDb();
  const row = db.prepare("SELECT value FROM credit_settings WHERE key = 'config'").get() as
    | { value: string }
    | undefined;
  const defaults = defaultCreditConfig();
  if (!row) {
    db.prepare(
      "INSERT OR IGNORE INTO credit_settings (key, value, updated_at) VALUES ('config', ?, ?)",
    ).run(JSON.stringify(defaults), now());
    ensureDefaultPackages(db, defaults);
    return defaults;
  }
  let stored: Partial<CreditConfig> = {};
  try {
    stored = JSON.parse(row.value) as Partial<CreditConfig>;
  } catch {
    stored = {};
  }
  const merged = mergeConfig(defaults, stored);
  ensureDefaultPackages(db, merged);
  return merged;
}

export function updateCreditConfig(patch: Partial<CreditConfig>, actorUserId: string): CreditConfig {
  const db = getDb();
  const current = getCreditConfig();
  const merged = mergeConfig(current, patch);
  db.prepare(
    "INSERT INTO credit_settings (key, value, updated_at) VALUES ('config', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(JSON.stringify(merged), now());
  auditLog(db, actorUserId, "settings_update", null, 0, "", { changed: Object.keys(patch) });
  return merged;
}

function ensureDefaultPackages(db: ReturnType<typeof getDb>, cfg: CreditConfig) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM credit_packages").get() as { n: number };
  if (Number(count.n) > 0) return;
  const currency = cfg.planPrices.currency;
  const defaults: Array<[string, string, number, number, number]> = [
    ["credits-500", "Starter pack", 500, 750_000, 10],
    ["credits-1000", "Creator pack", 1000, 1_400_000, 20],
    ["credits-2000", "Pro pack", 2000, 2_600_000, 30],
    ["credits-5000", "Studio pack", 5000, 6_000_000, 40],
  ];
  const insert = db.prepare(
    "INSERT OR IGNORE INTO credit_packages (id, name, credits, price_minor, currency, active, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)",
  );
  for (const [id, name, credits, price, sort] of defaults) {
    insert.run(id, name, credits, price, currency, sort, now(), now());
  }
}

function auditLog(
  db: ReturnType<typeof getDb>,
  actorUserId: string | null,
  action: string,
  targetUserId: string | null,
  amount: number,
  reason: string,
  detail: Record<string, unknown> = {},
) {
  db.prepare(
    "INSERT INTO credit_audit_logs (id, actor_user_id, target_user_id, action, amount, reason, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(uid(), actorUserId, targetUserId, action, amount, reason, JSON.stringify(detail), now());
}

function tx<T>(db: ReturnType<typeof getDb>, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already rolled back */
    }
    throw error;
  }
}

function ensureWallet(db: ReturnType<typeof getDb>, userId: string) {
  db.prepare(
    "INSERT OR IGNORE INTO credit_wallets (user_id, daily_balance, subscription_balance, purchased_balance, next_daily_refresh, updated_at) VALUES (?, 0, 0, 0, NULL, ?)",
  ).run(userId, now());
}

function readWallet(db: ReturnType<typeof getDb>, userId: string) {
  ensureWallet(db, userId);
  return db
    .prepare(
      "SELECT daily_balance, subscription_balance, purchased_balance, next_daily_refresh FROM credit_wallets WHERE user_id = ?",
    )
    .get(userId) as {
    daily_balance: number;
    subscription_balance: number;
    purchased_balance: number;
    next_daily_refresh: string | null;
  };
}

function balancesOf(w: { daily_balance: number; subscription_balance: number; purchased_balance: number }): Balances {
  const daily = Math.max(0, Number(w.daily_balance) || 0);
  const subscription = Math.max(0, Number(w.subscription_balance) || 0);
  const purchased = Math.max(0, Number(w.purchased_balance) || 0);
  return { daily, subscription, purchased, total: daily + subscription + purchased };
}

function writeBalances(db: ReturnType<typeof getDb>, userId: string, b: Balances, nextDaily?: string | null) {
  db.prepare(
    "UPDATE credit_wallets SET daily_balance = ?, subscription_balance = ?, purchased_balance = ?, updated_at = ?" +
      (nextDaily !== undefined ? ", next_daily_refresh = ?" : "") +
      " WHERE user_id = ?",
  ).run(
    ...(nextDaily !== undefined
      ? [b.daily, b.subscription, b.purchased, now(), nextDaily, userId]
      : [b.daily, b.subscription, b.purchased, now(), userId]),
  );
  db.prepare("UPDATE subscriptions SET credits_remaining = ?, updated_at = ? WHERE user_id = ?").run(
    b.subscription,
    now(),
    userId,
  );
}

function totalOf(b: Balances) {
  return b.total;
}

function nextUtcMidnightIso(nowIso: string): string {
  const d = new Date(nowIso);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

export function nextDailyRefreshIso(nowIso = now()): string {
  return nextUtcMidnightIso(nowIso);
}

type SubscriptionRow = {
  plan: string;
  status: string;
  credits_remaining: number;
  renewal_date: string | null;
};

function subscriptionOf(db: ReturnType<typeof getDb>, userId: string): SubscriptionRow | undefined {
  return db
    .prepare("SELECT plan, status, credits_remaining, renewal_date FROM subscriptions WHERE user_id = ?")
    .get(userId) as SubscriptionRow | undefined;
}

function userPlanOf(db: ReturnType<typeof getDb>, userId: string): PlanId {
  const row = db.prepare("SELECT plan FROM users WHERE id = ?").get(userId) as
    | { plan: string }
    | undefined;
  return planFor(row?.plan).id;
}

function paidActive(sub: SubscriptionRow | undefined, plan: string, nowIso: string) {
  return (
    (plan === "pro" || plan === "premium") &&
    sub?.status === "active" &&
    Boolean(sub.renewal_date) &&
    String(sub.renewal_date) > nowIso
  );
}

function insertTx(
  db: ReturnType<typeof getDb>,
  row: {
    userId: string;
    type: string;
    source: string;
    amount: number;
    balanceAfter: number;
    projectId?: string | null;
    clipId?: string | null;
    reservationId?: string | null;
    feature?: string | null;
    description: string;
    referenceId?: string | null;
    idempotencyKey?: string | null;
    status?: string;
    providerCostMinor?: number | null;
    createdAt?: string;
    expiresAt?: string | null;
  },
) {
  db.prepare(
    `INSERT INTO credit_transactions
      (id, user_id, type, source, amount, balance_after, project_id, clip_id, reservation_id, feature, description, reference_id, idempotency_key, status, provider_cost_minor, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uid(),
    row.userId,
    row.type,
    row.source,
    row.amount,
    row.balanceAfter,
    row.projectId ?? null,
    row.clipId ?? null,
    row.reservationId ?? null,
    row.feature ?? null,
    row.description,
    row.referenceId ?? null,
    row.idempotencyKey ?? null,
    row.status ?? "completed",
    row.providerCostMinor ?? null,
    row.createdAt ?? now(),
    row.expiresAt ?? null,
  );
}

function refundAllocation(db: ReturnType<typeof getDb>, allocation: Partial<Record<CreditSource, number>>, refund: number) {
  const sources = SOURCES.filter((s) => (allocation[s] ?? 0) > 0);
  const total = sources.reduce((sum, s) => sum + (allocation[s] ?? 0), 0);
  const out: Record<CreditSource, number> = { daily: 0, subscription: 0, purchased: 0 };
  if (refund <= 0 || total <= 0) return out;
  const amount = Math.min(refund, total);
  let assigned = 0;
  for (const s of sources) {
    const part = Math.floor((amount * (allocation[s] ?? 0)) / total);
    out[s] = Math.min(part, allocation[s] ?? 0);
    assigned += out[s];
  }
  let remainder = amount - assigned;
  if (remainder > 0) {
    for (const s of sources) {
      if (remainder <= 0) break;
      const room = (allocation[s] ?? 0) - out[s];
      const add = Math.min(room, remainder);
      out[s] += add;
      remainder -= add;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Refresh: daily free credits, expiry, stale reservations              */
/* ------------------------------------------------------------------ */

function refreshTx(db: ReturnType<typeof getDb>, userId: string, nowIso: string, cfg: CreditConfig) {
  ensureWallet(db, userId);
  const user = db.prepare("SELECT plan FROM users WHERE id = ?").get(userId) as
    | { plan: string }
    | undefined;
  if (!user) return;
  let plan = planFor(user.plan).id;
  const sub = subscriptionOf(db, userId);

  // Paid entitlement is only active while the subscription is active and inside
  // its paid period. Otherwise fall back to Free (remaining subscription credits
  // stay spendable until used, but no new monthly grant is made).
  if ((plan === "pro" || plan === "premium") && !paidActive(sub, plan, nowIso)) {
    db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(userId);
    db.prepare(
      "UPDATE subscriptions SET plan = 'free', status = 'expired', updated_at = ? WHERE user_id = ?",
    ).run(nowIso, userId);
    plan = "free";
  }

  let wallet = readWallet(db, userId);
  let b = balancesOf(wallet);

  // Expire purchased credit lots (only when an expiry policy is configured).
  const expiredLots = db
    .prepare(
      "SELECT id, credits_remaining FROM credit_purchased_lots WHERE user_id = ? AND expires_at IS NOT NULL AND expires_at <= ? AND credits_remaining > 0",
    )
    .all(userId, nowIso) as Array<{ id: string; credits_remaining: number }>;
  for (const lot of expiredLots) {
    const remove = Math.min(b.purchased, Number(lot.credits_remaining) || 0);
    if (remove > 0) {
      b = { ...b, purchased: b.purchased - remove, total: b.total - remove };
      insertTx(db, {
        userId,
        type: "expiry",
        source: "purchased",
        amount: -remove,
        balanceAfter: b.total,
        description: "Purchased credits expired",
        idempotencyKey: `lot-expire:${lot.id}`,
        createdAt: nowIso,
      });
    }
    db.prepare("UPDATE credit_purchased_lots SET credits_remaining = 0 WHERE id = ?").run(lot.id);
  }

  if (plan === "free") {
    const day = nowIso.slice(0, 10);
    const fresh = db
      .prepare(
        "INSERT OR IGNORE INTO credit_daily_refreshes (user_id, refresh_date, credits, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(userId, day, cfg.allowances.freeDaily, nowIso);
    const next = nextUtcMidnightIso(nowIso);
    if (Number(fresh.changes) === 1) {
      if (b.daily > 0) {
        const old = b.daily;
        b = { ...b, daily: 0, total: b.total - old };
        insertTx(db, {
          userId,
          type: "expiry",
          source: "daily",
          amount: -old,
          balanceAfter: b.total,
          description: "Unused daily credits reset",
          idempotencyKey: `daily-reset:${userId}:${day}`,
          createdAt: nowIso,
        });
      }
      if (cfg.allowances.freeDaily > 0) {
        b = { ...b, daily: cfg.allowances.freeDaily, total: b.total + cfg.allowances.freeDaily };
        insertTx(db, {
          userId,
          type: "grant",
          source: "daily",
          amount: cfg.allowances.freeDaily,
          balanceAfter: b.total,
          description: "Daily free credits",
          idempotencyKey: `daily:${userId}:${day}`,
          referenceId: day,
          createdAt: nowIso,
        });
      }
    }
    writeBalances(db, userId, b, next);
  } else {
    writeBalances(db, userId, b, null);
  }

  // Release abandoned reservations so held credits return to the wallet.
  const stale = db
    .prepare(
      "SELECT id, captured_amount, released_amount, amount FROM credit_reservations WHERE user_id = ? AND status IN ('reserved','partial') AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .all(userId, nowIso) as Array<{
    id: string;
    captured_amount: number;
    released_amount: number;
    amount: number;
  }>;
  for (const r of stale) {
    const pending = Number(r.amount) - Number(r.captured_amount) - Number(r.released_amount);
    if (pending > 0) settleReservationTx(db, r.id, Number(r.captured_amount), "Reservation expired", nowIso);
  }
}

export function refreshUserCredits(userId: string, at?: string) {
  if (isCreditExempt(userId)) {
    const db = getDb();
    return balancesOf(readWallet(db, userId));
  }
  const db = getDb();
  const cfg = getCreditConfig();
  return tx(db, () => {
    refreshTx(db, userId, at || now(), cfg);
    const wallet = readWallet(db, userId);
    return balancesOf(wallet);
  });
}

/** Resolves the next allowance refresh for the user: UTC midnight (Free) or renewal date (paid). */
export function getNextRefresh(userId: string, at?: string): { plan: PlanId; nextRefresh: string | null } {
  const db = getDb();
  const nowIso = at || now();
  const plan = userPlanOf(db, userId);
  const sub = subscriptionOf(db, userId);
  if (paidActive(sub, plan, nowIso)) {
    return { plan, nextRefresh: sub?.renewal_date ?? null };
  }
  return { plan: "free", nextRefresh: nextUtcMidnightIso(nowIso) };
}

/* ------------------------------------------------------------------ */
/* Pricing engine                                                       */
/* ------------------------------------------------------------------ */

function resolveTier(tiers: Array<{ seconds: number; credits: number }>, durationSec: number): number {
  if (!tiers.length) return 1;
  const d = Math.max(0.5, durationSec);
  if (d <= tiers[0].seconds) return Math.max(1, Math.ceil((tiers[0].credits * d) / tiers[0].seconds));
  for (let i = 0; i < tiers.length - 1; i += 1) {
    const a = tiers[i];
    const b = tiers[i + 1];
    if (d <= b.seconds) {
      const span = b.seconds - a.seconds;
      const rate = span > 0 ? (b.credits - a.credits) / span : 0;
      return Math.max(1, Math.ceil(a.credits + rate * (d - a.seconds)));
    }
  }
  const last = tiers[tiers.length - 1];
  const prev = tiers[tiers.length - 2] ?? { seconds: 0, credits: 0 };
  const span = last.seconds - prev.seconds;
  const rate = span > 0 ? (last.credits - prev.credits) / span : 0;
  return Math.max(1, last.credits + Math.ceil(rate * (d - last.seconds)));
}

export function isFeatureAllowed(cfg: CreditConfig, planId: PlanId, featureKey: string): boolean {
  const feature = cfg.features.find((f) => f.key === featureKey);
  if (!feature) return false;
  if (!feature.available) return false;
  return feature.plans.includes(planId);
}

/**
 * Prices one video generation from duration, quality tier, output resolution
 * and selected AI features. The cap is applied to the total only; selected
 * features are never removed to fit the cap.
 */
export function estimateGeneration(
  input: {
    durationSec: number;
    quality?: string;
    resolution?: number | string;
    features?: string[];
    planId?: PlanId;
  },
  cfg: CreditConfig = getCreditConfig(),
): EstimateResult {
  const durationSec = Number(input.durationSec);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { ok: false, error: "Duration must be longer than 0 seconds." };
  }
  const planId: PlanId = input.planId ?? "free";
  const quality = (input.quality ?? (planId === "free" ? "standard" : "high")) as QualityId;
  const qualityOption = cfg.qualities.find((q) => q.id === quality);
  if (!qualityOption) return { ok: false, error: "Unknown quality option." };
  if (!qualityOption.available) {
    return { ok: false, error: `${qualityOption.label} is not available in the render pipeline yet.` };
  }
  if (!qualityOption.plans.includes(planId)) {
    return { ok: false, error: `${qualityOption.label} is not included in your plan.` };
  }
  const tiers = cfg.qualityBase[quality];
  const resolutionKey = String(input.resolution ?? (planId === "free" ? 720 : 1080));
  const multiplier = cfg.resolutionMultipliers[resolutionKey] ?? 1;
  const baseCredits = Math.max(1, Math.ceil(resolveTier(tiers, durationSec) * multiplier));

  const selected = Array.from(new Set(input.features ?? []));
  const lines: CreditBreakdown["features"] = [];
  let featureTotal = 0;
  for (const key of selected) {
    const feature = cfg.features.find((f) => f.key === key);
    if (!feature) continue;
    if (!feature.available) return { ok: false, error: `${feature.label} is not available yet.` };
    if (!feature.plans.includes(planId)) {
      return { ok: false, error: `${feature.label} is not available on the ${planFor(planId).name} plan.` };
    }
    const credits = feature.includedInBase ? 0 : feature.credits;
    lines.push({ key, label: feature.label, credits, included: feature.includedInBase });
    featureTotal += credits;
  }
  // AI moment detection is part of every generation package.
  const includedFeature = cfg.features.find((f) => f.key === "momentDetection");
  const includedFeatures: string[] = [];
  if (includedFeature && !selected.includes("momentDetection")) {
    lines.unshift({
      key: includedFeature.key,
      label: includedFeature.label,
      credits: 0,
      included: true,
    });
    includedFeatures.push(includedFeature.label);
  }
  for (const line of lines) if (line.included && !includedFeatures.includes(line.label)) includedFeatures.push(line.label);

  const subtotal = baseCredits + featureTotal;
  const cap = Math.min(cfg.maxGenerationCost, cfg.planMaxGeneration[planId] ?? cfg.maxGenerationCost);
  const capped = subtotal > cap;
  const total = Math.max(1, Math.min(subtotal, cap));
  return {
    ok: true,
    durationSec,
    quality,
    resolution: resolutionKey,
    baseCredits,
    resolutionMultiplier: multiplier,
    features: lines,
    subtotal,
    cap,
    capped,
    total,
    includedFeatures,
    planId,
  };
}

/** Cost of one standalone paid operation (for example Smart Reframe analysis). */
export function estimateFeature(
  featureKey: string,
  planId: PlanId,
  cfg: CreditConfig = getCreditConfig(),
): { ok: true; key: string; label: string; credits: number } | { ok: false; error: string } {
  const feature = cfg.features.find((f) => f.key === featureKey);
  if (!feature) return { ok: false, error: "Unknown feature." };
  if (!feature.available) return { ok: false, error: `${feature.label} is not available yet.` };
  if (!feature.plans.includes(planId)) {
    return { ok: false, error: `${feature.label} is not available on the ${planFor(planId).name} plan.` };
  }
  return { ok: true, key: feature.key, label: feature.label, credits: Math.max(1, feature.credits) };
}

/** Recommended generation features for a plan (captions are always rendered). */
export function defaultGenerationFeatures(planId: PlanId, opts: { captions?: boolean; smartReframe?: boolean; advancedAudio?: boolean } = {}) {
  const features: string[] = [];
  if (opts.captions !== false) features.push("captions");
  if (opts.smartReframe && planId !== "free") features.push("smartReframe");
  if (opts.advancedAudio) features.push("advancedAudio");
  return features;
}

/* ------------------------------------------------------------------ */
/* Reservations, capture and refunds                                    */
/* ------------------------------------------------------------------ */

export type ReservationRow = {
  id: string;
  user_id: string;
  project_id: string | null;
  clip_id: string | null;
  analysis_id: string | null;
  amount: number;
  captured_amount: number;
  released_amount: number;
  status: string;
  feature: string;
  description: string;
  breakdown: string;
  meta: string;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
};

export type ReserveResult =
  | {
      ok: true;
      reservation: ReservationRow;
      balances: Balances;
      nextRefresh: string | null;
      idempotent: boolean;
    }
  | {
      ok: false;
      error: "insufficient_credits" | "invalid_amount" | "invalid_holds" | "out_of_credits";
      message: string;
      required: number;
      available: number;
      shortfall: number;
      balances: Balances;
      nextRefresh: string | null;
    };

export function reserveCredits(params: {
  userId: string;
  amount: number;
  idempotencyKey: string;
  description: string;
  feature?: string;
  projectId?: string | null;
  clipId?: string | null;
  analysisId?: string | null;
  holds?: Array<{ clipId?: string | null; amount: number }>;
  breakdown?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  ttlMinutes?: number;
}): ReserveResult {
  const db = getDb();
  const cfg = getCreditConfig();
  const amount = Math.round(Number(params.amount));
  const key = String(params.idempotencyKey || "").trim();
  const emptyBalances: Balances = { daily: 0, subscription: 0, purchased: 0, total: 0 };
  if (!key) {
    return {
      ok: false,
      error: "invalid_amount",
      message: "An idempotency key is required.",
      required: amount,
      available: 0,
      shortfall: amount,
      balances: emptyBalances,
      nextRefresh: null,
    };
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      ok: false,
      error: "invalid_amount",
      message: "Credit amount must be a positive whole number.",
      required: amount,
      available: 0,
      shortfall: amount,
      balances: emptyBalances,
      nextRefresh: null,
    };
  }
  const holds =
    params.holds && params.holds.length
      ? params.holds.map((h) => ({ clipId: h.clipId ?? null, amount: Math.round(Number(h.amount)) }))
      : [{ clipId: params.clipId ?? null, amount }];
  if (holds.some((h) => !Number.isFinite(h.amount) || h.amount <= 0) || holds.reduce((s, h) => s + h.amount, 0) !== amount) {
    return {
      ok: false,
      error: "invalid_holds",
      message: "Reservation holds must add up to the total amount.",
      required: amount,
      available: 0,
      shortfall: amount,
      balances: emptyBalances,
      nextRefresh: null,
    };
  }

  // Internal entitlements bypass normal credit deductions entirely.
  if (isCreditExempt(params.userId)) {
    const nowIso = now();
    return tx(db, () => {
      const existing = db
        .prepare("SELECT * FROM credit_reservations WHERE idempotency_key = ?")
        .get(key) as ReservationRow | undefined;
      if (existing) {
        if (existing.user_id !== params.userId) {
          return {
            ok: false as const,
            error: "invalid_amount" as const,
            message: "This idempotency key belongs to another account.",
            required: amount,
            available: 999999,
            shortfall: 0,
            balances: { daily: 0, subscription: 0, purchased: 0, total: 999999 },
            nextRefresh: null,
          };
        }
        return {
          ok: true as const,
          reservation: existing,
          balances: { daily: 0, subscription: 0, purchased: 0, total: 999999 },
          nextRefresh: null,
          idempotent: true,
        };
      }
      const reservationId = uid();
      const ttlMinutes = params.ttlMinutes ?? 180;
      const expiresAt = new Date(new Date(nowIso).getTime() + ttlMinutes * 60_000).toISOString();
      db.prepare(
        `INSERT INTO credit_reservations
          (id, user_id, project_id, clip_id, analysis_id, amount, captured_amount, released_amount, status, feature, description, breakdown, meta, idempotency_key, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        reservationId,
        params.userId,
        params.projectId ?? null,
        params.clipId ?? null,
        params.analysisId ?? null,
        amount,
        params.feature ?? "generation",
        params.description,
        JSON.stringify({ allocation: {}, exempt: true }),
        JSON.stringify({ ...(params.meta ?? {}), exempt: true }),
        key,
        nowIso,
        nowIso,
        expiresAt,
      );
      for (const hold of holds) {
        if (hold.clipId) {
          db.prepare(
            "INSERT OR REPLACE INTO credit_clip_holds (clip_id, user_id, reservation_id, amount, split, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)",
          ).run(hold.clipId, params.userId, reservationId, hold.amount, JSON.stringify({}), nowIso, nowIso);
        }
      }
      const reservation = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(reservationId) as ReservationRow;
      return {
        ok: true as const,
        reservation,
        balances: { daily: 0, subscription: 0, purchased: 0, total: 999999 },
        nextRefresh: null,
        idempotent: false,
      };
    });
  }

  const nowIso = now();
  refreshUserCredits(params.userId, nowIso);
  const refreshInfo = getNextRefresh(params.userId, nowIso);

  return tx(db, () => {
    const existing = db
      .prepare("SELECT * FROM credit_reservations WHERE idempotency_key = ?")
      .get(key) as ReservationRow | undefined;
    if (existing) {
      if (existing.user_id !== params.userId) {
        return {
          ok: false as const,
          error: "invalid_amount" as const,
          message: "This idempotency key belongs to another account.",
          required: amount,
          available: 0,
          shortfall: amount,
          balances: emptyBalances,
          nextRefresh: refreshInfo.nextRefresh,
        };
      }
      return {
        ok: true as const,
        reservation: existing,
        balances: balancesOf(readWallet(db, params.userId)),
        nextRefresh: refreshInfo.nextRefresh,
        idempotent: true,
      };
    }
    ensureWallet(db, params.userId);
    const start = balancesOf(readWallet(db, params.userId));
    if (start.total < amount) {
      return {
        ok: false as const,
        error: "insufficient_credits" as const,
        message: "Not enough credits for this generation.",
        required: amount,
        available: start.total,
        shortfall: amount - start.total,
        balances: start,
        nextRefresh: refreshInfo.nextRefresh,
      };
    }

    const buckets: Record<CreditSource, number> = {
      daily: start.daily,
      subscription: start.subscription,
      purchased: start.purchased,
    };
    const allocation: Record<CreditSource, number> = { daily: 0, subscription: 0, purchased: 0 };
    const holdRows: Array<{ clipId: string | null; amount: number; split: Partial<Record<CreditSource, number>> }> = [];
    for (const hold of holds) {
      let remaining = hold.amount;
      const split: Partial<Record<CreditSource, number>> = {};
      for (const source of cfg.spendingPriority) {
        if (remaining <= 0) break;
        const take = Math.min(buckets[source], remaining);
        if (take <= 0) continue;
        buckets[source] -= take;
        allocation[source] += take;
        split[source] = take;
        remaining -= take;
      }
      holdRows.push({ clipId: hold.clipId, amount: hold.amount, split });
    }
    const after: Balances = {
      daily: buckets.daily,
      subscription: buckets.subscription,
      purchased: buckets.purchased,
      total: buckets.daily + buckets.subscription + buckets.purchased,
    };
    writeBalances(db, params.userId, after, readWallet(db, params.userId).next_daily_refresh);

    const reservationId = uid();
    const ttlMinutes = params.ttlMinutes ?? cfg.abandonedReservationMinutes;
    const expiresAt = new Date(new Date(nowIso).getTime() + ttlMinutes * 60_000).toISOString();
    const breakdown = {
      ...(params.breakdown ?? {}),
      allocation,
    };
    db.prepare(
      `INSERT INTO credit_reservations
        (id, user_id, project_id, clip_id, analysis_id, amount, captured_amount, released_amount, status, feature, description, breakdown, meta, idempotency_key, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      reservationId,
      params.userId,
      params.projectId ?? null,
      params.clipId ?? null,
      params.analysisId ?? null,
      amount,
      params.feature ?? "generation",
      params.description,
      JSON.stringify(breakdown),
      JSON.stringify(params.meta ?? {}),
      key,
      nowIso,
      nowIso,
      expiresAt,
    );

    for (const hold of holdRows) {
      if (hold.clipId) {
        db.prepare(
          "INSERT OR REPLACE INTO credit_clip_holds (clip_id, user_id, reservation_id, amount, split, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)",
        ).run(hold.clipId, params.userId, reservationId, hold.amount, JSON.stringify(hold.split), nowIso, nowIso);
      }
    }

    let running = start.total;
    for (const source of SOURCES) {
      const taken = allocation[source];
      if (taken <= 0) continue;
      running -= taken;
      insertTx(db, {
        userId: params.userId,
        type: "reserve",
        source,
        amount: -taken,
        balanceAfter: running,
        projectId: params.projectId ?? null,
        clipId: params.clipId ?? null,
        reservationId,
        feature: params.feature ?? "generation",
        description: params.description,
        referenceId: reservationId,
        status: "reserved",
        createdAt: nowIso,
      });
    }

    const reservation = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(reservationId) as ReservationRow;
    return {
      ok: true as const,
      reservation,
      balances: after,
      nextRefresh: refreshInfo.nextRefresh,
      idempotent: false,
    };
  });
}

function appendRefundRows(
  db: ReturnType<typeof getDb>,
  userId: string,
  split: Partial<Record<CreditSource, number>>,
  meta: { projectId?: string | null; clipId?: string | null; reservationId?: string | null; feature?: string | null; description: string; reason?: string; orderId?: string },
  nowIso: string,
) {
  const wallet = balancesOf(readWallet(db, userId));
  const buckets: Record<CreditSource, number> = {
    daily: wallet.daily,
    subscription: wallet.subscription,
    purchased: wallet.purchased,
  };
  let running = wallet.total;
  let totalRefunded = 0;
  for (const source of SOURCES) {
    const amount = split[source] ?? 0;
    if (amount <= 0) continue;
    buckets[source] += amount;
    running += amount;
    totalRefunded += amount;
    insertTx(db, {
      userId,
      type: "refund",
      source,
      amount,
      balanceAfter: running,
      projectId: meta.projectId ?? null,
      clipId: meta.clipId ?? null,
      reservationId: meta.reservationId ?? null,
      feature: meta.feature ?? null,
      description: meta.description,
      referenceId: meta.reservationId ?? null,
      status: "completed",
      createdAt: nowIso,
    });
  }
  if (totalRefunded > 0) {
    writeBalances(
      db,
      userId,
      { daily: buckets.daily, subscription: buckets.subscription, purchased: buckets.purchased, total: running },
      readWallet(db, userId).next_daily_refresh,
    );
    db.prepare(
      "INSERT INTO credit_refunds (id, user_id, reservation_id, order_id, amount, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(uid(), userId, meta.reservationId ?? null, meta.orderId ?? null, totalRefunded, meta.reason ?? meta.description, nowIso);
  }
  return totalRefunded;
}

function allocationOf(reservation: ReservationRow): Partial<Record<CreditSource, number>> {
  try {
    const parsed = JSON.parse(reservation.breakdown) as { allocation?: Partial<Record<CreditSource, number>> };
    return parsed.allocation ?? {};
  } catch {
    return {};
  }
}

/**
 * Finalises a whole reservation with the credits actually earned. Any
 * difference is refunded to the buckets that were originally charged.
 */
function settleReservationTx(
  db: ReturnType<typeof getDb>,
  reservationId: string,
  capturedAmount: number,
  reason: string,
  nowIso: string,
): { captured: number; refunded: number; reservation: ReservationRow | null } {
  const r = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(reservationId) as
    | ReservationRow
    | undefined;
  if (!r) return { captured: 0, refunded: 0, reservation: null };
  if (r.status === "captured" || r.status === "released") {
    return { captured: Number(r.captured_amount), refunded: Number(r.released_amount), reservation: r };
  }
  if (isCreditExempt(r.user_id)) {
    db.prepare(
      "UPDATE credit_reservations SET captured_amount = 0, released_amount = 0, status = 'captured', updated_at = ? WHERE id = ?",
    ).run(nowIso, r.id);
    db.prepare("UPDATE credit_transactions SET status = 'completed' WHERE reservation_id = ? AND type = 'reserve'").run(r.id);
    return { captured: 0, refunded: 0, reservation: { ...r, status: "captured" } };
  }
  const remaining = Math.max(0, Number(r.amount) - Number(r.captured_amount) - Number(r.released_amount));
  const captured = Math.min(remaining, Math.max(0, Math.round(Number(capturedAmount) || 0)));
  const refund = remaining - captured;
  const allocation = allocationOf(r);
  let refunded = 0;
  if (refund > 0) {
    refunded = appendRefundRows(
      db,
      r.user_id,
      refundAllocation(db, allocation, refund),
      {
        projectId: r.project_id,
        clipId: r.clip_id,
        reservationId: r.id,
        feature: r.feature,
        description: reason,
        reason,
      },
      nowIso,
    );
  }
  if (captured > 0) {
    db.prepare(
      "INSERT INTO credit_usage (id, user_id, project_id, clip_id, feature, credits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(uid(), r.user_id, r.project_id, r.clip_id, r.feature, captured, nowIso);
  }
  const newCaptured = Number(r.captured_amount) + captured;
  const newReleased = Number(r.released_amount) + refund;
  const status = newCaptured > 0 ? (newReleased > 0 ? "partial" : "captured") : "released";
  db.prepare(
    "UPDATE credit_reservations SET captured_amount = ?, released_amount = ?, status = ?, updated_at = ? WHERE id = ?",
  ).run(newCaptured, newReleased, status, nowIso, r.id);
  db.prepare(
    "UPDATE credit_transactions SET status = ? WHERE reservation_id = ? AND type = 'reserve'",
  ).run(newCaptured > 0 ? "completed" : "released", r.id);
  return { captured: newCaptured, refunded: newReleased, reservation: { ...r, status } };
}

export function settleReservation(reservationId: string, capturedAmount: number, reason = "Generation completed") {
  const db = getDb();
  return tx(db, () => settleReservationTx(db, reservationId, capturedAmount, reason, now()));
}

export function releaseReservation(reservationId: string, reason = "Generation failed") {
  const db = getDb();
  return tx(db, () => {
    const r = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(reservationId) as
      | ReservationRow
      | undefined;
    if (!r) return { captured: 0, refunded: 0, reservation: null };
    // Release only what is still held (keep anything already captured).
    return settleReservationTx(db, reservationId, Number(r.captured_amount), reason, now());
  });
}

/** Settle one clip hold inside a multi-clip reservation. */
export function settleClipHold(clipId: string, success: boolean, reason?: string) {
  const db = getDb();
  return tx(db, () => settleClipHoldTx(db, clipId, success, reason));
}

/** Same settlement, for callers that already own a BEGIN IMMEDIATE transaction. */
export function settleClipHoldTx(
  db: ReturnType<typeof getDb>,
  clipId: string,
  success: boolean,
  reason?: string,
) {
  const nowIso = now();
  {
    const hold = db.prepare("SELECT * FROM credit_clip_holds WHERE clip_id = ?").get(clipId) as
      | { clip_id: string; user_id: string; reservation_id: string; amount: number; split: string; status: string }
      | undefined;
    if (!hold || hold.status !== "reserved") return { settled: false as const };
    const r = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(hold.reservation_id) as
      | ReservationRow
      | undefined;
    if (!r) return { settled: false as const };
    if (isCreditExempt(hold.user_id)) {
      db.prepare("UPDATE credit_clip_holds SET status = ?, updated_at = ? WHERE clip_id = ?").run(
        success ? "captured" : "released",
        nowIso,
        clipId,
      );
      return { settled: true as const, success };
    }
    let split: Partial<Record<CreditSource, number>> = {};
    try {
      split = JSON.parse(hold.split) as Partial<Record<CreditSource, number>>;
    } catch {
      split = {};
    }
    if (success) {
      db.prepare("UPDATE credit_clip_holds SET status = 'captured', updated_at = ? WHERE clip_id = ?").run(nowIso, clipId);
      db.prepare("UPDATE credit_reservations SET captured_amount = captured_amount + ?, updated_at = ? WHERE id = ?").run(
        hold.amount,
        nowIso,
        r.id,
      );
      db.prepare(
        "INSERT INTO credit_usage (id, user_id, project_id, clip_id, feature, credits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(uid(), hold.user_id, r.project_id, clipId, r.feature, hold.amount, nowIso);
    } else {
      db.prepare("UPDATE credit_clip_holds SET status = 'released', updated_at = ? WHERE clip_id = ?").run(nowIso, clipId);
      appendRefundRows(
        db,
        hold.user_id,
        split,
        {
          projectId: r.project_id,
          clipId,
          reservationId: r.id,
          feature: r.feature,
          description: reason ?? "Clip generation failed — credits refunded",
          reason: reason ?? "failed",
        },
        nowIso,
      );
      db.prepare("UPDATE credit_reservations SET released_amount = released_amount + ?, updated_at = ? WHERE id = ?").run(
        hold.amount,
        nowIso,
        r.id,
      );
    }
    const pending = db
      .prepare("SELECT COUNT(*) AS n FROM credit_clip_holds WHERE reservation_id = ? AND status = 'reserved'")
      .get(r.id) as { n: number };
    if (Number(pending.n) === 0) {
      const fresh = db.prepare("SELECT * FROM credit_reservations WHERE id = ?").get(r.id) as ReservationRow;
      const captured = Number(fresh.captured_amount);
      const released = Number(fresh.released_amount);
      const status = captured > 0 ? (released > 0 ? "partial" : "captured") : "released";
      db.prepare("UPDATE credit_reservations SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso, r.id);
      db.prepare("UPDATE credit_transactions SET status = ? WHERE reservation_id = ? AND type = 'reserve'").run(
        captured > 0 ? "completed" : "released",
        r.id,
      );
    }
    return { settled: true as const, success };
  }
}

/* ------------------------------------------------------------------ */
/* Grants, subscriptions, purchases, adjustments                        */
/* ------------------------------------------------------------------ */

export function addCredits(params: {
  userId: string;
  source: CreditSource;
  amount: number;
  type?: "grant" | "purchase" | "adjustment" | "reversal";
  description: string;
  idempotencyKey?: string | null;
  referenceId?: string | null;
  expiresAt?: string | null;
  feature?: string | null;
  createdAt?: string;
}): { ok: true; balances: Balances; duplicate: boolean } | { ok: false; error: string } {
  const db = getDb();
  const cfg = getCreditConfig();
  const amount = Math.round(Number(params.amount));
  if (!SOURCES.includes(params.source)) return { ok: false, error: "Unknown credit source." };
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "Credit amount must be positive." };
  const nowIso = params.createdAt || now();
  refreshUserCredits(params.userId, nowIso);
  return tx(db, () => {
    if (params.idempotencyKey) {
      const existing = db
        .prepare("SELECT id FROM credit_transactions WHERE idempotency_key = ?")
        .get(params.idempotencyKey) as { id: string } | undefined;
      if (existing) {
        return { ok: true as const, balances: balancesOf(readWallet(db, params.userId)), duplicate: true };
      }
    }
    const before = balancesOf(readWallet(db, params.userId));
    const after: Balances = { ...before, total: before.total + amount };
    after[params.source] += amount;
    writeBalances(db, params.userId, after, readWallet(db, params.userId).next_daily_refresh);
    insertTx(db, {
      userId: params.userId,
      type: params.type ?? "grant",
      source: params.source,
      amount,
      balanceAfter: after.total,
      description: params.description,
      referenceId: params.referenceId ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      feature: params.feature ?? null,
      createdAt: nowIso,
      expiresAt: params.expiresAt ?? null,
    });
    if (params.source === "purchased") {
      db.prepare(
        "INSERT INTO credit_purchased_lots (id, user_id, order_id, credits_total, credits_remaining, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(uid(), params.userId, params.referenceId ?? null, amount, amount, params.expiresAt ?? null, nowIso);
    }
    void cfg;
    return { ok: true as const, balances: after, duplicate: false };
  });
}

/**
 * Grants a plan allowance for a verified payment. Idempotent per payment
 * reference, so webhook retries and verification callbacks never double-grant.
 * Policy defaults to "replace": unused subscription credits are replaced by the
 * new allowance (an upgrade never stacks two full allowances).
 */
export function grantSubscriptionAllowance(params: {
  userId: string;
  planId: "pro" | "premium";
  paymentReference: string;
  periodStart?: string;
  periodEnd?: string;
  previousPlan?: PlanId;
  policy?: "replace" | "stack" | "prorate";
}): { granted: boolean; credits: number; balances: Balances; duplicate: boolean } {
  const db = getDb();
  const cfg = getCreditConfig();
  const nowIso = now();
  return tx(db, () => {
    ensureWallet(db, params.userId);
    const existing = db
      .prepare("SELECT * FROM subscription_credit_allowances WHERE payment_reference = ?")
      .get(params.paymentReference) as { credits: number } | undefined;
    if (existing) {
      return {
        granted: false,
        credits: Number(existing.credits),
        balances: balancesOf(readWallet(db, params.userId)),
        duplicate: true,
      };
    }
    const allowance =
      params.planId === "premium" ? cfg.allowances.premiumMonthly : cfg.allowances.proMonthly;
    const policy = params.policy ?? cfg.upgradePolicy;
    const periodDays = Math.max(1, cfg.subscriptionPeriodDays);
    const periodStart = params.periodStart ?? nowIso;
    const periodEnd =
      params.periodEnd ?? new Date(new Date(periodStart).getTime() + periodDays * 864e5).toISOString();
    const before = balancesOf(readWallet(db, params.userId));
    let delta = 0;
    if (policy === "stack") {
      delta = allowance;
    } else if (
      policy === "prorate" &&
      params.previousPlan &&
      params.previousPlan !== params.planId &&
      params.previousPlan !== "free"
    ) {
      const prevAllowance = params.previousPlan === "premium" ? cfg.allowances.premiumMonthly : cfg.allowances.proMonthly;
      delta = Math.max(0, allowance - prevAllowance);
    } else {
      delta = allowance - before.subscription;
    }
    let running = before.total;
    let after = before;
    if (delta < 0) {
      const remove = Math.min(before.subscription, -delta);
      after = { ...before, subscription: before.subscription - remove, total: before.total - remove };
      running -= remove;
      writeBalances(db, params.userId, after, readWallet(db, params.userId).next_daily_refresh);
      insertTx(db, {
        userId: params.userId,
        type: "expiry",
        source: "subscription",
        amount: -remove,
        balanceAfter: running,
        description:
          before.subscription > 0 && policy === "replace"
            ? "Unused subscription credits replaced by new allowance"
            : "Subscription credits adjusted on plan change",
        referenceId: params.paymentReference,
        idempotencyKey: `sub-replace:${params.paymentReference}`,
        createdAt: nowIso,
      });
    }
    if (delta > 0) {
      after = { ...after, subscription: after.subscription + delta, total: after.total + delta };
      running += delta;
      writeBalances(db, params.userId, after, readWallet(db, params.userId).next_daily_refresh);
      insertTx(db, {
        userId: params.userId,
        type: "grant",
        source: "subscription",
        amount: delta,
        balanceAfter: running,
        description: `${planFor(params.planId).name} monthly subscription payment ${params.paymentReference}`,
        referenceId: params.paymentReference,
        idempotencyKey: `sub-grant:${params.paymentReference}`,
        createdAt: nowIso,
        expiresAt: periodEnd,
      });
    }
    if (delta === 0) {
      writeBalances(db, params.userId, after, readWallet(db, params.userId).next_daily_refresh);
    }
    db.prepare(
      "INSERT INTO subscription_credit_allowances (id, user_id, plan, credits, period_start, period_end, payment_reference, policy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(uid(), params.userId, params.planId, allowance, periodStart, periodEnd, params.paymentReference, policy, nowIso);
    return {
      granted: true,
      credits: allowance,
      balances: balancesOf(readWallet(db, params.userId)),
      duplicate: false,
    };
  });
}

/** Revokes paid entitlement after a verified refund or chargeback. */
export function revokeSubscription(reference: string, status: "refunded" | "disputed") {
  const db = getDb();
  const nowIso = now();
  return tx(db, () => {
    const allowance = db
      .prepare("SELECT * FROM subscription_credit_allowances WHERE payment_reference = ?")
      .get(reference) as { user_id: string; plan: string } | undefined;
    if (!allowance) return { revoked: false };
    ensureWallet(db, allowance.user_id);
    const before = balancesOf(readWallet(db, allowance.user_id));
    const remove = before.subscription;
    const after: Balances = { ...before, subscription: 0, total: before.total - remove };
    if (remove > 0) {
      writeBalances(db, allowance.user_id, after, readWallet(db, allowance.user_id).next_daily_refresh);
      insertTx(db, {
        userId: allowance.user_id,
        type: "reversal",
        source: "subscription",
        amount: -remove,
        balanceAfter: after.total,
        description: `Subscription ${status}: unused credits removed`,
        referenceId: reference,
        idempotencyKey: `sub-revoke:${reference}`,
        createdAt: nowIso,
      });
      db.prepare(
        "INSERT INTO credit_refunds (id, user_id, reservation_id, order_id, amount, reason, created_at) VALUES (?, ?, NULL, NULL, ?, ?, ?)",
      ).run(uid(), allowance.user_id, -remove, status, nowIso);
    }
    db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").run(allowance.user_id);
    db.prepare("UPDATE subscriptions SET plan = 'free', status = ?, updated_at = ? WHERE user_id = ?").run(
      status,
      nowIso,
      allowance.user_id,
    );
    return { revoked: true, userId: allowance.user_id };
  });
}

export type PurchaseOrderRow = {
  id: string;
  user_id: string;
  package_id: string;
  credits: number;
  amount: number;
  currency: string;
  provider: string;
  reference: string;
  status: string;
  channel: string | null;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
};

export function applyPaidCreditPurchase(reference: string, channel = "") {
  const db = getDb();
  const cfg = getCreditConfig();
  const nowIso = now();
  return tx(db, () => {
    const order = db
      .prepare("SELECT * FROM credit_purchase_orders WHERE reference = ?")
      .get(reference) as PurchaseOrderRow | undefined;
    if (!order) return { applied: false, reason: "unknown_order" as const };
    if (order.status === "success") {
      return { applied: false, reason: "already_applied" as const, credits: Number(order.credits) };
    }
    if (order.status !== "pending") {
      return { applied: false, reason: "not_pending" as const };
    }
    ensureWallet(db, order.user_id);
    const before = balancesOf(readWallet(db, order.user_id));
    const after: Balances = {
      ...before,
      purchased: before.purchased + order.credits,
      total: before.total + order.credits,
    };
    db.prepare(
      "UPDATE credit_purchase_orders SET status = 'success', channel = ?, paid_at = ? WHERE reference = ?",
    ).run(channel || null, nowIso, reference);
    writeBalances(db, order.user_id, after, readWallet(db, order.user_id).next_daily_refresh);
    const expiresAt =
      cfg.purchaseExpiryDays > 0
        ? new Date(new Date(nowIso).getTime() + cfg.purchaseExpiryDays * 864e5).toISOString()
        : null;
    insertTx(db, {
      userId: order.user_id,
      type: "purchase",
      source: "purchased",
      amount: order.credits,
      balanceAfter: after.total,
      description: `Credit pack purchase: ${order.credits} credits`,
      referenceId: reference,
      idempotencyKey: `order:${reference}`,
      createdAt: nowIso,
      expiresAt,
    });
    db.prepare(
      "INSERT INTO credit_purchased_lots (id, user_id, order_id, credits_total, credits_remaining, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(uid(), order.user_id, order.id, order.credits, order.credits, expiresAt, nowIso);
    return { applied: true, credits: order.credits, order };
  });
}

export function refundCreditPurchase(reference: string, reason = "refund") {
  const db = getDb();
  const nowIso = now();
  return tx(db, () => {
    const order = db
      .prepare("SELECT * FROM credit_purchase_orders WHERE reference = ?")
      .get(reference) as PurchaseOrderRow | undefined;
    if (!order || order.status !== "success") return { refunded: false };
    ensureWallet(db, order.user_id);
    const before = balancesOf(readWallet(db, order.user_id));
    const remove = Math.min(before.purchased, Number(order.credits));
    const after: Balances = { ...before, purchased: before.purchased - remove, total: before.total - remove };
    db.prepare(
      "UPDATE credit_purchase_orders SET status = 'refunded', refunded_at = ? WHERE reference = ?",
    ).run(nowIso, reference);
    if (remove > 0) {
      writeBalances(db, order.user_id, after, readWallet(db, order.user_id).next_daily_refresh);
      insertTx(db, {
        userId: order.user_id,
        type: "reversal",
        source: "purchased",
        amount: -remove,
        balanceAfter: after.total,
        description: `Credit pack ${reason}: purchased credits removed`,
        referenceId: reference,
        idempotencyKey: `order-refund:${reference}`,
        createdAt: nowIso,
      });
      db.prepare(
        "INSERT INTO credit_refunds (id, user_id, reservation_id, order_id, amount, reason, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)",
      ).run(uid(), order.user_id, order.id, remove, reason, nowIso);
    }
    db.prepare("UPDATE credit_purchased_lots SET credits_remaining = 0 WHERE order_id = ?").run(order.id);
    return { refunded: true, credits: remove, userId: order.user_id };
  });
}

export function adminAdjustCredits(
  adminUserId: string,
  params: { targetUserId: string; source: CreditSource; amount: number; reason: string },
): { ok: true; balances: Balances } | { ok: false; error: string } {
  const db = getDb();
  const amount = Math.round(Number(params.amount));
  const reason = String(params.reason || "").trim();
  if (!reason) return { ok: false, error: "A reason is required for manual credit adjustments." };
  if (!SOURCES.includes(params.source)) return { ok: false, error: "Unknown credit source." };
  if (!Number.isFinite(amount) || amount === 0) return { ok: false, error: "Adjustment amount cannot be zero." };
  const target = db.prepare("SELECT id FROM users WHERE id = ?").get(params.targetUserId) as
    | { id: string }
    | undefined;
  if (!target) return { ok: false, error: "User not found." };
  refreshUserCredits(params.targetUserId);
  const result = tx(db, () => {
    ensureWallet(db, params.targetUserId);
    const before = balancesOf(readWallet(db, params.targetUserId));
    const currently = before[params.source];
    if (amount < 0 && currently + amount < 0) {
      return { ok: false as const, error: `Cannot deduct more than the ${params.source} balance (${currently}).` };
    }
    const after: Balances = { ...before, total: before.total + amount };
    after[params.source] = currently + amount;
    const nowIso = now();
    writeBalances(db, params.targetUserId, after, readWallet(db, params.targetUserId).next_daily_refresh);
    insertTx(db, {
      userId: params.targetUserId,
      type: "adjustment",
      source: params.source,
      amount,
      balanceAfter: after.total,
      description: `Admin adjustment: ${reason}`,
      referenceId: adminUserId,
      createdAt: nowIso,
    });
    auditLog(db, adminUserId, "manual_adjustment", params.targetUserId, amount, reason, {
      source: params.source,
      balanceBefore: before.total,
      balanceAfter: after.total,
    });
    return { ok: true as const, balances: after };
  });
  return result;
}

/* ------------------------------------------------------------------ */
/* Queries                                                              */
/* ------------------------------------------------------------------ */

export type WalletSummary = {
  plan: PlanId;
  planName: string;
  balances: Balances;
  available: number;
  usedThisMonth: number;
  nextRefresh: string | null;
  renewalDate: string | null;
  dailyAllowance: number;
  monthlyAllowance: number;
  hasPaidSubscription: boolean;
};

export function getWalletSummary(userId: string, at?: string): WalletSummary {
  const db = getDb();
  const cfg = getCreditConfig();
  const nowIso = at || now();
  refreshUserCredits(userId, nowIso);
  const wallet = readWallet(db, userId);
  const balances = balancesOf(wallet);
  const plan = userPlanOf(db, userId);
  const sub = subscriptionOf(db, userId);
  const paid = paidActive(sub, plan, nowIso);
  const monthStart = `${nowIso.slice(0, 7)}-01T00:00:00.000Z`;
  const usedRow = db
    .prepare(
      "SELECT COALESCE(SUM(-amount), 0) AS used FROM credit_transactions WHERE user_id = ? AND type IN ('reserve','refund') AND created_at >= ? AND status != 'released'",
    )
    .get(userId, monthStart) as { used: number };
  return {
    plan,
    planName: planFor(plan).name,
    balances,
    available: balances.total,
    usedThisMonth: Math.max(0, Number(usedRow.used) || 0),
    nextRefresh: paid ? sub?.renewal_date ?? null : nextUtcMidnightIso(nowIso),
    renewalDate: sub?.renewal_date ?? null,
    dailyAllowance: cfg.allowances.freeDaily,
    monthlyAllowance:
      plan === "premium"
        ? cfg.allowances.premiumMonthly
        : plan === "pro"
          ? cfg.allowances.proMonthly
          : cfg.allowances.freeDaily,
    hasPaidSubscription: paid,
  };
}

export type CreditTransactionRow = {
  id: string;
  type: string;
  source: string;
  amount: number;
  balance_after: number;
  project_id: string | null;
  clip_id: string | null;
  reservation_id: string | null;
  feature: string | null;
  description: string;
  reference_id: string | null;
  status: string;
  created_at: string;
};

export function getCreditTransactions(userId: string, opts: { page?: number; limit?: number } = {}) {
  const db = getDb();
  refreshUserCredits(userId);
  const limit = Math.min(50, Math.max(1, Math.round(opts.limit ?? 10)));
  const page = Math.max(1, Math.round(opts.page ?? 1));
  const totalRow = db
    .prepare("SELECT COUNT(*) AS n FROM credit_transactions WHERE user_id = ?")
    .get(userId) as { n: number };
  const rows = db
    .prepare(
      "SELECT * FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?",
    )
    .all(userId, limit, (page - 1) * limit) as CreditTransactionRow[];
  return { transactions: rows, page, limit, total: Number(totalRow.n), pages: Math.max(1, Math.ceil(Number(totalRow.n) / limit)) };
}

export function listCreditPackages(activeOnly = true) {
  const db = getDb();
  getCreditConfig();
  const rows = db
    .prepare(
      "SELECT * FROM credit_packages " + (activeOnly ? "WHERE active = 1 " : "") + "ORDER BY sort ASC, credits ASC",
    )
    .all() as Array<{
    id: string;
    name: string;
    credits: number;
    price_minor: number;
    currency: string;
    active: number;
    sort: number;
  }>;
  return rows.map((r) => ({ ...r, active: Boolean(r.active) }));
}

export function upsertCreditPackage(
  actorUserId: string,
  pkg: { id?: string; name: string; credits: number; priceMinor: number; currency: string; active?: boolean; sort?: number },
) {
  const db = getDb();
  const credits = Math.round(Number(pkg.credits));
  const priceMinor = Math.round(Number(pkg.priceMinor));
  if (!pkg.name?.trim()) return { ok: false as const, error: "Package name is required." };
  if (!Number.isFinite(credits) || credits <= 0) return { ok: false as const, error: "Credits must be a positive whole number." };
  if (!Number.isFinite(priceMinor) || priceMinor < 0) return { ok: false as const, error: "Price cannot be negative." };
  const id = pkg.id?.trim() || `pkg-${uid().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO credit_packages (id, name, credits, price_minor, currency, active, sort, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, credits = excluded.credits, price_minor = excluded.price_minor, currency = excluded.currency, active = excluded.active, sort = excluded.sort, updated_at = excluded.updated_at`,
  ).run(
    id,
    pkg.name.trim().slice(0, 60),
    credits,
    priceMinor,
    (pkg.currency || "NGN").toUpperCase().slice(0, 8),
    pkg.active === false ? 0 : 1,
    Math.round(Number(pkg.sort) || 0),
    now(),
    now(),
  );
  auditLog(db, actorUserId, "package_save", null, credits, pkg.name.trim(), { packageId: id, priceMinor });
  return { ok: true as const, id };
}

export function deleteCreditPackage(actorUserId: string, id: string) {
  const db = getDb();
  db.prepare("DELETE FROM credit_packages WHERE id = ?").run(id);
  auditLog(db, actorUserId, "package_delete", null, 0, "", { packageId: id });
  return { ok: true as const };
}

export function getAdminCreditOverview() {
  const db = getDb();
  refreshAllFreeUsers();
  const cfg = getCreditConfig();
  const wallets = db
    .prepare(
      `SELECT w.user_id, u.email, u.name, u.plan, w.daily_balance, w.subscription_balance, w.purchased_balance, w.next_daily_refresh, s.renewal_date
       FROM credit_wallets w JOIN users u ON u.id = w.user_id LEFT JOIN subscriptions s ON s.user_id = u.id
       ORDER BY (w.daily_balance + w.subscription_balance + w.purchased_balance) DESC LIMIT 80`,
    )
    .all() as Array<Record<string, unknown>>;
  const transactions = db
    .prepare(
      `SELECT t.id, t.user_id, u.email, t.type, t.source, t.amount, t.balance_after, t.description, t.status, t.project_id, t.clip_id, t.feature, t.reservation_id, t.created_at
       FROM credit_transactions t JOIN users u ON u.id = t.user_id ORDER BY t.created_at DESC, t.rowid DESC LIMIT 80`,
    )
    .all() as Array<Record<string, unknown>>;
  const reservations = db
    .prepare(
      `SELECT r.id, r.user_id, u.email, r.project_id, r.clip_id, r.amount, r.captured_amount, r.released_amount, r.status, r.feature, r.description, r.idempotency_key, r.created_at, r.updated_at, r.expires_at
       FROM credit_reservations r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 60`,
    )
    .all() as Array<Record<string, unknown>>;
  const auditLogs = db
    .prepare(
      `SELECT a.*, u.email AS actor_email FROM credit_audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.created_at DESC LIMIT 40`,
    )
    .all() as Array<Record<string, unknown>>;
  const packages = listCreditPackages(false);

  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const sinceDay = new Date(Date.now() - 864e5).toISOString();
  const scalar = (sql: string, ...args: unknown[]) => {
    const row = db.prepare(sql).get(...(args as Array<string | number | null>)) as Record<string, number> | undefined;
    return Number(row ? Object.values(row)[0] : 0) || 0;
  };
  const issued = scalar(
    "SELECT COALESCE(SUM(amount),0) AS v FROM credit_transactions WHERE amount > 0 AND type IN ('grant','purchase','adjustment') AND created_at >= ?",
    since30,
  );
  const consumed = scalar(
    "SELECT COALESCE(SUM(-amount),0) AS v FROM credit_transactions WHERE type IN ('reserve','refund') AND status != 'reserved' AND created_at >= ?",
    since30,
  );
  const refunded = scalar(
    "SELECT COALESCE(SUM(amount),0) AS v FROM credit_transactions WHERE type = 'refund' AND created_at >= ?",
    since30,
  );
  const dau = scalar(
    "SELECT COUNT(DISTINCT user_id) AS v FROM credit_transactions WHERE created_at >= ?",
    sinceDay,
  );
  const mau = scalar(
    "SELECT COUNT(DISTINCT user_id) AS v FROM credit_transactions WHERE created_at >= ?",
    since30,
  );
  const consumingUsers = scalar(
    "SELECT COUNT(DISTINCT user_id) AS v FROM credit_usage WHERE created_at >= ?",
    since30,
  );
  const clipsCharged = scalar("SELECT COUNT(*) AS v FROM credit_usage WHERE created_at >= ?", since30);
  const jobsOk = scalar(
    "SELECT COUNT(*) AS v FROM processing_jobs WHERE status = 'completed' AND created_at >= ?",
    since30,
  );
  const jobsFailed = scalar(
    "SELECT COUNT(*) AS v FROM processing_jobs WHERE status = 'failed' AND created_at >= ?",
    since30,
  );
  const featureUsage = db
    .prepare(
      "SELECT feature, COUNT(*) AS uses, COALESCE(SUM(credits),0) AS credits FROM credit_usage WHERE created_at >= ? GROUP BY feature ORDER BY credits DESC",
    )
    .all(since30) as Array<{ feature: string; uses: number; credits: number }>;
  const providerCostUsd = scalar(
    "SELECT COALESCE(SUM(cost_estimate),0) AS v FROM ai_analyses WHERE created_at >= ?",
    since30,
  );
  const packageRevenue = scalar(
    "SELECT COALESCE(SUM(amount),0) AS v FROM credit_purchase_orders WHERE status = 'success' AND created_at >= ?",
    since30,
  );
  const packageRefunds = scalar(
    "SELECT COALESCE(SUM(amount),0) AS v FROM credit_purchase_orders WHERE status = 'refunded' AND created_at >= ?",
    since30,
  );

  return {
    settings: cfg,
    packages,
    wallets,
    transactions,
    reservations,
    auditLogs,
    analytics: {
      issued,
      consumed,
      refunded,
      dau,
      mau,
      avgCreditsPerUser: consumingUsers > 0 ? Math.round(consumed / consumingUsers) : 0,
      avgCreditsPerClip: clipsCharged > 0 ? Math.round((consumed / clipsCharged) * 10) / 10 : 0,
      clipsCharged,
      jobsCompleted: jobsOk,
      jobsFailed,
      successRate: jobsOk + jobsFailed > 0 ? Math.round((jobsOk / (jobsOk + jobsFailed)) * 1000) / 10 : null,
      featureUsage,
      providerCostMinor: Math.round(providerCostUsd * 100),
      packageRevenueMinor: packageRevenue,
      packageRefundMinor: packageRefunds,
      windowDays: 30,
    },
  };
}

/** Runs the daily refresh for every user (called before admin reporting). */
export function refreshAllFreeUsers() {
  const db = getDb();
  const nowIso = now();
  const cfg = getCreditConfig();
  const users = db
    .prepare("SELECT id, plan FROM users WHERE plan = 'free'")
    .all() as Array<{ id: string; plan: string }>;
  for (const u of users) {
    const day = nowIso.slice(0, 10);
    const done = db
      .prepare("SELECT 1 AS x FROM credit_daily_refreshes WHERE user_id = ? AND refresh_date = ?")
      .get(u.id, day);
    if (done) continue;
    try {
      tx(db, () => refreshTx(db, u.id, nowIso, cfg));
    } catch (error) {
      console.error("[credits] refresh failed", u.id, error);
    }
  }
}

/** Lightweight read used by auth to show the live wallet balance. */
export function creditBalanceFor(userId: string): number {
  if (isCreditExempt(userId)) return 999999;
  try {
    refreshUserCredits(userId);
    const db = getDb();
    return balancesOf(readWallet(db, userId)).total;
  } catch {
    return 0;
  }
}

export { nextUtcMidnightIso };
