import crypto from "node:crypto";
import { config } from "./config";
import { getDb, now, uid } from "./db";
import { grantCredits } from "./auth";
import { clientIp } from "./rate-limit";

/**
 * Referral & affiliate programme.
 *
 * All money is stored and calculated as integer minor units (kobo/cents).
 * Commission rows are immutable except for their lifecycle status, and every
 * balance change is written to the append-only affiliate_transactions ledger
 * in the same database transaction as the wallet update.
 */

export const REFERRAL_COOKIE = "clipflow_ref";

export type AffiliateSettings = {
  enabled: boolean;
  commissionRateBps: number;
  firstPaymentRateBps: number;
  recurringRateBps: number;
  firstPaymentEnabled: boolean;
  recurringEnabled: boolean;
  commissionType: "first_only" | "recurring";
  commissionDurationMonths: number;
  fixedRewardMinor: number;
  creditReward: number;
  attributionDays: number;
  validationPeriodDays: number;
  minWithdrawal: Record<string, number>;
  payoutCurrency: string;
  payoutMethods: string[];
};

export const DEFAULT_AFFILIATE_SETTINGS: AffiliateSettings = {
  enabled: true,
  commissionRateBps: 2000,
  firstPaymentRateBps: 2000,
  recurringRateBps: 2000,
  firstPaymentEnabled: true,
  recurringEnabled: true,
  commissionType: "recurring",
  commissionDurationMonths: 12,
  fixedRewardMinor: 0,
  creditReward: 0,
  attributionDays: 30,
  validationPeriodDays: 14,
  minWithdrawal: { NGN: 500000, USD: 1000 },
  payoutCurrency: "NGN",
  payoutMethods: ["bank_transfer", "paystack_transfer"],
};

export function isAdminEmail(email: string | null | undefined): boolean {
  const list = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (!email) return false;
  return list.includes(email.trim().toLowerCase());
}

export function isAdmin(user: { id: string; email: string } | null | undefined): boolean {
  if (!user) return false;
  if (isAdminEmail(user.email)) return true;
  const row = getDb().prepare("SELECT role FROM users WHERE id = ?").get(user.id) as
    | { role?: string }
    | undefined;
  return row?.role === "admin";
}

export function hashIp(ip: string): string {
  if (!ip || ip === "local") return "local";
  return crypto.createHash("sha256").update(`clipflow-ref:${ip}`).digest("hex").slice(0, 32);
}

export function clientIpHash(req: Request): string {
  return hashIp(clientIp(req));
}

/* ------------------------------------------------------------------ settings */

export function getAffiliateSettings(): AffiliateSettings {
  const db = getDb();
  const rows = db.prepare("SELECT key, value FROM affiliate_settings").all() as Array<{
    key: string;
    value: string;
  }>;
  const stored: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      stored[row.key] = JSON.parse(row.value);
    } catch {
      /* ignore malformed rows */
    }
  }
  const merged = { ...DEFAULT_AFFILIATE_SETTINGS } as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_AFFILIATE_SETTINGS)) {
    if (stored[key] !== undefined) merged[key] = stored[key];
  }
  return normalizeSettings(merged);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function normalizeSettings(input: Record<string, unknown>): AffiliateSettings {
  const base = DEFAULT_AFFILIATE_SETTINGS;
  const minWithdrawalRaw = (input.minWithdrawal ?? {}) as Record<string, unknown>;
  const minWithdrawal: Record<string, number> = {};
  for (const [currency, amount] of Object.entries(minWithdrawalRaw)) {
    const key = currency.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
    if (!key) continue;
    minWithdrawal[key] = clampInt(amount, 0, 1_000_000_000, 0);
  }
  if (!Object.keys(minWithdrawal).length) minWithdrawal[base.payoutCurrency] = 500000;
  const methodsRaw = Array.isArray(input.payoutMethods) ? input.payoutMethods : base.payoutMethods;
  const allowed = new Set(["bank_transfer", "paystack_transfer", "other"]);
  const payoutMethods = methodsRaw.map((m) => String(m)).filter((m) => allowed.has(m));
  return {
    enabled: input.enabled !== false,
    commissionRateBps: clampInt(input.commissionRateBps, 0, 10000, base.commissionRateBps),
    firstPaymentRateBps: clampInt(input.firstPaymentRateBps, 0, 10000, base.firstPaymentRateBps),
    recurringRateBps: clampInt(input.recurringRateBps, 0, 10000, base.recurringRateBps),
    firstPaymentEnabled: input.firstPaymentEnabled !== false,
    recurringEnabled: input.recurringEnabled !== false,
    commissionType: input.commissionType === "first_only" ? "first_only" : "recurring",
    commissionDurationMonths: clampInt(input.commissionDurationMonths, 0, 120, base.commissionDurationMonths),
    fixedRewardMinor: clampInt(input.fixedRewardMinor, 0, 1_000_000_000, 0),
    creditReward: clampInt(input.creditReward, 0, 100000, 0),
    attributionDays: clampInt(input.attributionDays, 1, 365, base.attributionDays),
    validationPeriodDays: clampInt(input.validationPeriodDays, 0, 180, base.validationPeriodDays),
    minWithdrawal,
    payoutCurrency: String(input.payoutCurrency || base.payoutCurrency).toUpperCase().slice(0, 4),
    payoutMethods: payoutMethods.length ? payoutMethods : base.payoutMethods,
  };
}

export function updateAffiliateSettings(patch: Partial<AffiliateSettings>, actorUserId: string) {
  const current = getAffiliateSettings();
  const next = normalizeSettings({ ...current, ...patch });
  const db = getDb();
  const upsert = db.prepare(
    "INSERT INTO affiliate_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const key of Object.keys(next) as Array<keyof AffiliateSettings>) {
      upsert.run(key, JSON.stringify(next[key]), now());
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  audit(actorUserId, "settings.update", "affiliate_settings", next);
  return next;
}

/* -------------------------------------------------------------------- audit */

export function audit(
  actorUserId: string | null,
  action: string,
  target: string | null,
  detail: unknown = {},
) {
  getDb()
    .prepare(
      "INSERT INTO affiliate_audit_logs (id, actor_user_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(uid(), actorUserId, action, target, JSON.stringify(detail ?? {}), now());
}

/* ------------------------------------------------------------------ codes */

function generateCode(name: string, email: string): string {
  const db = getDb();
  const seed = (name || email.split("@")[0] || "clip").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  const base = (seed.slice(0, 6) || "CLIP") + String(new Date().getFullYear());
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const suffix = attempt === 0 ? "" : crypto.randomBytes(2).toString("hex").toUpperCase().slice(0, 3);
    const code = `${base}${suffix}`.slice(0, 16);
    const exists = db
      .prepare("SELECT code FROM referral_codes WHERE code = ?")
      .get(code);
    if (!exists) return code;
  }
  return `CLIP${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export type AffiliateRow = {
  user_id: string;
  referral_code: string;
  status: string;
  created_at: string;
  updated_at: string;
};

export function ensureAffiliate(userId: string): AffiliateRow {
  const db = getDb();
  const existing = db.prepare("SELECT * FROM affiliates WHERE user_id = ?").get(userId) as
    | AffiliateRow
    | undefined;
  if (existing) return existing;
  const user = db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(userId) as
    | { id: string; name: string; email: string }
    | undefined;
  if (!user) throw new Error("User not found");
  const code = generateCode(user.name, user.email);
  const timestamp = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const again = db.prepare("SELECT * FROM affiliates WHERE user_id = ?").get(userId) as
      | AffiliateRow
      | undefined;
    if (again) {
      db.exec("COMMIT");
      return again;
    }
    db.prepare(
      "INSERT INTO affiliates (user_id, referral_code, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)",
    ).run(userId, code, timestamp, timestamp);
    db.prepare(
      "INSERT OR IGNORE INTO referral_codes (code, user_id, active, created_at) VALUES (?, ?, 1, ?)",
    ).run(code, userId, timestamp);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return db.prepare("SELECT * FROM affiliates WHERE user_id = ?").get(userId) as AffiliateRow;
}

export function ensureAllAffiliates() {
  const users = getDb().prepare("SELECT id FROM users").all() as Array<{ id: string }>;
  for (const user of users) ensureAffiliate(user.id);
}

export function referralLinkFor(code: string): string {
  const base = config.appUrl.replace(/\/$/, "");
  return `${base}/signup?ref=${encodeURIComponent(code)}`;
}

/* ------------------------------------------------------------- tracking */

export function normalizeCode(input: unknown): string {
  return String(input ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
}

type ResolvedCode = { code: string; userId: string; status: string };

export function resolveReferralCode(raw: unknown): ResolvedCode | null {
  const code = normalizeCode(raw);
  if (!code) return null;
  const row = getDb()
    .prepare(
      `SELECT rc.code, rc.user_id, rc.active, a.status
       FROM referral_codes rc
       JOIN affiliates a ON a.user_id = rc.user_id
       WHERE rc.code = ?`,
    )
    .get(code) as
    | { code: string; user_id: string; active: number; status: string }
    | undefined;
  if (!row || !row.active) return null;
  if (row.status !== "active") return null;
  return { code: row.code, userId: row.user_id, status: row.status };
}

export function recordReferralVisit(code: string, affiliateUserId: string, req: Request) {
  getDb()
    .prepare(
      "INSERT INTO referral_visits (id, code, affiliate_user_id, ip_hash, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      uid(),
      code,
      affiliateUserId,
      clientIpHash(req),
      String(req.headers.get("user-agent") || "").slice(0, 250),
      now(),
    );
}

export function referralCookieOptions(settings = getAffiliateSettings()) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: settings.attributionDays * 86400,
  };
}

export type AttributionRow = {
  id: string;
  referred_user_id: string;
  affiliate_user_id: string;
  code: string;
  ip_hash: string | null;
  status: string;
  expires_at: string | null;
  created_at: string;
};

/**
 * Attributes a freshly created account to the referral code. Returns null when
 * the code is invalid, the affiliate is suspended, the user is referring
 * themselves, or the account already has an attribution (which is permanent).
 */
export function attributeSignup(
  referredUserId: string,
  rawCode: unknown,
  req: Request,
): AttributionRow | null {
  const settings = getAffiliateSettings();
  if (!settings.enabled) return null;
  const resolved = resolveReferralCode(rawCode);
  if (!resolved) return null;
  if (resolved.userId === referredUserId) return null;
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM referral_attributions WHERE referred_user_id = ?")
    .get(referredUserId) as AttributionRow | undefined;
  if (existing) return null;
  const referred = db.prepare("SELECT id, email FROM users WHERE id = ?").get(referredUserId) as
    | { id: string; email: string }
    | undefined;
  const affiliate = db.prepare("SELECT id, email FROM users WHERE id = ?").get(resolved.userId) as
    | { id: string; email: string }
    | undefined;
  if (!referred || !affiliate) return null;
  if (referred.email.toLowerCase() === affiliate.email.toLowerCase()) return null;

  const timestamp = now();
  const expires = new Date(Date.now() + settings.attributionDays * 864e5).toISOString();
  const id = uid();
  const ipHash = clientIpHash(req);
  db.prepare(
    "INSERT OR IGNORE INTO referral_attributions (id, referred_user_id, affiliate_user_id, code, ip_hash, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
  ).run(id, referredUserId, resolved.userId, resolved.code, ipHash, expires, timestamp);
  return db
    .prepare("SELECT * FROM referral_attributions WHERE referred_user_id = ?")
    .get(referredUserId) as AttributionRow;
}

/* ------------------------------------------------------------------ wallets */

export type WalletRow = {
  user_id: string;
  currency: string;
  pending_minor: number;
  available_minor: number;
  total_earned_minor: number;
  reversed_minor: number;
  updated_at: string;
};

export function getWallet(userId: string, currency: string): WalletRow {
  const db = getDb();
  const code = currency.toUpperCase();
  const row = db
    .prepare("SELECT * FROM affiliate_wallets WHERE user_id = ? AND currency = ?")
    .get(userId, code) as WalletRow | undefined;
  if (row) return row;
  const timestamp = now();
  db.prepare(
    "INSERT OR IGNORE INTO affiliate_wallets (user_id, currency, pending_minor, available_minor, total_earned_minor, reversed_minor, updated_at) VALUES (?, ?, 0, 0, 0, 0, ?)",
  ).run(userId, code, timestamp);
  return db
    .prepare("SELECT * FROM affiliate_wallets WHERE user_id = ? AND currency = ?")
    .get(userId, code) as WalletRow;
}

function adjustWallet(
  userId: string,
  currency: string,
  deltas: { pending?: number; available?: number; earned?: number; reversed?: number },
) {
  const db = getDb();
  const code = currency.toUpperCase();
  getWallet(userId, code);
  db.prepare(
    `UPDATE affiliate_wallets
     SET pending_minor = pending_minor + ?,
         available_minor = available_minor + ?,
         total_earned_minor = total_earned_minor + ?,
         reversed_minor = reversed_minor + ?,
         updated_at = ?
     WHERE user_id = ? AND currency = ?`,
  ).run(
    deltas.pending ?? 0,
    deltas.available ?? 0,
    deltas.earned ?? 0,
    deltas.reversed ?? 0,
    now(),
    userId,
    code,
  );
}

function ledger(
  userId: string,
  currency: string,
  type: string,
  amountMinor: number,
  availableDelta: number,
  pendingDelta: number,
  reference: string | null,
  description: string,
) {
  getDb()
    .prepare(
      "INSERT INTO affiliate_transactions (id, affiliate_user_id, type, amount_minor, available_delta_minor, pending_delta_minor, currency, reference, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      uid(),
      userId,
      type,
      amountMinor,
      availableDelta,
      pendingDelta,
      currency.toUpperCase(),
      reference,
      description,
      now(),
    );
}

/* ------------------------------------------------------------- commissions */

export type CommissionRow = {
  id: string;
  affiliate_user_id: string;
  referred_user_id: string;
  payment_reference: string;
  amount_minor: number;
  currency: string;
  rate_bps: number;
  kind: string;
  status: string;
  flagged_reason: string | null;
  available_at: string;
  created_at: string;
  updated_at: string;
  reversed_at: string | null;
  reversal_reason: string | null;
};

export type PaymentForCommission = {
  userId: string;
  reference: string;
  amountMinor: number;
  currency: string;
};

/**
 * Creates the commission for a verified, successfully applied payment.
 * Idempotent: the UNIQUE payment_reference and INSERT OR IGNORE mean a
 * duplicate webhook can never create a second commission.
 */
export function recordPaymentCommission(payment: PaymentForCommission): CommissionRow | null {
  const db = getDb();
  const settings = getAffiliateSettings();
  if (!settings.enabled) return null;

  const attribution = db
    .prepare("SELECT * FROM referral_attributions WHERE referred_user_id = ? AND status = 'active'")
    .get(payment.userId) as AttributionRow | undefined;
  if (!attribution) return null;

  const affiliate = db
    .prepare("SELECT * FROM affiliates WHERE user_id = ?")
    .get(attribution.affiliate_user_id) as AffiliateRow | undefined;
  if (!affiliate || affiliate.status !== "active") return null;

  const currency = payment.currency.toUpperCase();
  const amount = Math.trunc(payment.amountMinor);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  // Existing commission for this payment -> idempotent no-op.
  const already = db
    .prepare("SELECT * FROM affiliate_commissions WHERE payment_reference = ?")
    .get(payment.reference) as CommissionRow | undefined;
  if (already) return already;

  // Commission duration measured from the attribution date.
  if (settings.commissionDurationMonths > 0) {
    const windowEnd = new Date(attribution.created_at);
    windowEnd.setMonth(windowEnd.getMonth() + settings.commissionDurationMonths);
    if (windowEnd.getTime() < Date.now()) return null;
  }

  const priorCount = (
    db
      .prepare("SELECT COUNT(*) as count FROM affiliate_commissions WHERE referred_user_id = ?")
      .get(payment.userId) as { count: number }
  ).count;
  const isFirst = priorCount === 0;

  let rateBps = 0;
  if (isFirst) {
    if (settings.firstPaymentEnabled) rateBps = settings.firstPaymentRateBps;
  } else if (settings.recurringEnabled && settings.commissionType === "recurring") {
    rateBps = settings.recurringRateBps;
  }
  // Integer math only: amount (minor) * basis points / 10,000, rounded down.
  const percentage = Math.floor((amount * rateBps) / 10000);
  const fixed = isFirst ? settings.fixedRewardMinor : 0;
  const commissionAmount = percentage + fixed;
  if (commissionAmount <= 0) {
    // Still record the conversion so reporting is accurate.
    db.prepare(
      "INSERT INTO referral_conversions (id, attribution_id, affiliate_user_id, referred_user_id, payment_reference, event, amount_minor, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      uid(),
      attribution.id,
      attribution.affiliate_user_id,
      payment.userId,
      payment.reference,
      isFirst ? "first_payment" : "renewal",
      amount,
      currency,
      now(),
    );
    return null;
  }

  const flags = riskFlags(attribution, payment.userId, isFirst);
  const flagged = flags.length > 0;
  const timestamp = now();
  const availableAt = new Date(
    Date.now() + settings.validationPeriodDays * 864e5,
  ).toISOString();
  const id = uid();
  const kind = isFirst ? "first" : "recurring";

  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db
      .prepare(
        `INSERT OR IGNORE INTO affiliate_commissions
         (id, affiliate_user_id, referred_user_id, payment_reference, amount_minor, currency, rate_bps, kind, status, flagged_reason, available_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        attribution.affiliate_user_id,
        payment.userId,
        payment.reference,
        commissionAmount,
        currency,
        rateBps,
        kind,
        flagged ? "flagged" : "pending",
        flagged ? flags.join(",") : null,
        availableAt,
        timestamp,
        timestamp,
      );
    if (!result.changes) {
      db.exec("ROLLBACK");
      return db
        .prepare("SELECT * FROM affiliate_commissions WHERE payment_reference = ?")
        .get(payment.reference) as CommissionRow;
    }
    db.prepare(
      "INSERT INTO referral_conversions (id, attribution_id, affiliate_user_id, referred_user_id, payment_reference, event, amount_minor, currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      uid(),
      attribution.id,
      attribution.affiliate_user_id,
      payment.userId,
      payment.reference,
      isFirst ? "first_payment" : "renewal",
      amount,
      currency,
      timestamp,
    );
    adjustWallet(attribution.affiliate_user_id, currency, {
      pending: commissionAmount,
      earned: commissionAmount,
    });
    ledger(
      attribution.affiliate_user_id,
      currency,
      "commission",
      commissionAmount,
      0,
      commissionAmount,
      payment.reference,
      flagged
        ? `Referral commission (flagged: ${flags.join(", ")})`
        : `Referral commission – ${kind} payment`,
    );

    // Optional one-time platform credit reward for the affiliate.
    if (isFirst && settings.creditReward > 0) {
      const credited = db
        .prepare(
          "SELECT id FROM affiliate_transactions WHERE affiliate_user_id = ? AND type = 'credit_reward' AND reference = ?",
        )
        .get(attribution.affiliate_user_id, payment.userId);
      if (!credited) {
        grantCreditsSafe(attribution.affiliate_user_id, settings.creditReward);
        ledger(
          attribution.affiliate_user_id,
          currency,
          "credit_reward",
          0,
          0,
          0,
          payment.userId,
          `Referral credit reward: ${settings.creditReward} credits`,
        );
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return db
    .prepare("SELECT * FROM affiliate_commissions WHERE payment_reference = ?")
    .get(payment.reference) as CommissionRow;
}

function grantCreditsSafe(userId: string, amount: number) {
  grantCredits(userId, amount, "Affiliate referral credit reward");
}

function riskFlags(attribution: AttributionRow, referredUserId: string, isFirst: boolean): string[] {
  const db = getDb();
  const flags: string[] = [];
  const affiliate = db
    .prepare("SELECT signup_ip_hash FROM users WHERE id = ?")
    .get(attribution.affiliate_user_id) as { signup_ip_hash?: string } | undefined;
  const referred = db
    .prepare("SELECT signup_ip_hash FROM users WHERE id = ?")
    .get(referredUserId) as { signup_ip_hash?: string } | undefined;
  const attrIp = attribution.ip_hash || "";
  if (attrIp && attrIp !== "local") {
    if (affiliate?.signup_ip_hash && affiliate.signup_ip_hash === attrIp) {
      flags.push("same_ip_as_affiliate");
    }
    if (referred?.signup_ip_hash && referred.signup_ip_hash === attrIp) {
      flags.push("same_ip_as_referred");
    }
    const sameIpRecent = db
      .prepare(
        "SELECT COUNT(*) as count FROM referral_attributions WHERE affiliate_user_id = ? AND ip_hash = ? AND created_at > ?",
      )
      .get(attribution.affiliate_user_id, attrIp, new Date(Date.now() - 864e5).toISOString()) as {
      count: number;
    };
    if (sameIpRecent.count >= 3) flags.push("multiple_accounts_same_ip");
  }
  if (isFirst && attrIp && attrIp !== "local") {
    const visit = db
      .prepare(
        "SELECT created_at FROM referral_visits WHERE affiliate_user_id = ? AND ip_hash = ? ORDER BY created_at DESC LIMIT 1",
      )
      .get(attribution.affiliate_user_id, attrIp) as { created_at: string } | undefined;
    if (visit) {
      const ageMs = Date.now() - new Date(attribution.created_at).getTime();
      if (ageMs < 60_000) flags.push("instant_signup");
    }
  }
  return flags;
}

/** Moves matured pending commissions to approved and releases them to available. */
export function matureCommissions(affiliateUserId?: string): number {
  const db = getDb();
  const rows = (
    affiliateUserId
      ? db
          .prepare(
            "SELECT * FROM affiliate_commissions WHERE affiliate_user_id = ? AND status = 'pending' AND available_at <= ?",
          )
          .all(affiliateUserId, now())
      : db
          .prepare("SELECT * FROM affiliate_commissions WHERE status = 'pending' AND available_at <= ?")
          .all(now())
  ) as unknown as CommissionRow[];
  if (!rows.length) return 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const updated = db
        .prepare(
          "UPDATE affiliate_commissions SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'pending'",
        )
        .run(now(), row.id);
      if (!updated.changes) continue;
      adjustWallet(row.affiliate_user_id, row.currency, {
        pending: -row.amount_minor,
        available: row.amount_minor,
      });
      ledger(
        row.affiliate_user_id,
        row.currency,
        "commission_approved",
        row.amount_minor,
        row.amount_minor,
        -row.amount_minor,
        row.payment_reference,
        "Commission approved after validation period",
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return rows.length;
}

/** Reverses a commission after a refund or chargeback. Idempotent. */
export function reverseCommissionByPaymentReference(
  paymentReference: string,
  reason: string,
): boolean {
  const db = getDb();
  const commission = db
    .prepare("SELECT * FROM affiliate_commissions WHERE payment_reference = ?")
    .get(paymentReference) as CommissionRow | undefined;
  if (!commission || commission.status === "reversed") return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    const fresh = db
      .prepare("SELECT * FROM affiliate_commissions WHERE id = ?")
      .get(commission.id) as CommissionRow | undefined;
    if (!fresh || fresh.status === "reversed") {
      db.exec("ROLLBACK");
      return false;
    }
    db.prepare(
      "UPDATE affiliate_commissions SET status = 'reversed', reversed_at = ?, reversal_reason = ?, updated_at = ? WHERE id = ?",
    ).run(now(), reason.slice(0, 200), now(), fresh.id);
    const wasAvailable = fresh.status === "approved" || fresh.status === "paid";
    if (wasAvailable) {
      adjustWallet(fresh.affiliate_user_id, fresh.currency, {
        available: -fresh.amount_minor,
        reversed: fresh.amount_minor,
      });
      ledger(
        fresh.affiliate_user_id,
        fresh.currency,
        "reversal",
        -fresh.amount_minor,
        -fresh.amount_minor,
        0,
        fresh.payment_reference,
        `Commission reversed (${reason})`,
      );
    } else {
      adjustWallet(fresh.affiliate_user_id, fresh.currency, {
        pending: -fresh.amount_minor,
        reversed: fresh.amount_minor,
      });
      ledger(
        fresh.affiliate_user_id,
        fresh.currency,
        "reversal",
        -fresh.amount_minor,
        0,
        -fresh.amount_minor,
        fresh.payment_reference,
        `Commission reversed (${reason})`,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  audit(null, "commission.reverse", commission.id, { paymentReference, reason });
  return true;
}

export function reverseCommissionById(commissionId: string, reason: string, actorUserId: string) {
  const row = getDb()
    .prepare("SELECT payment_reference FROM affiliate_commissions WHERE id = ?")
    .get(commissionId) as { payment_reference: string } | undefined;
  if (!row) return false;
  const ok = reverseCommissionByPaymentReference(row.payment_reference, reason);
  if (ok) audit(actorUserId, "commission.reverse", commissionId, { reason });
  return ok;
}

/* ------------------------------------------------------------- withdrawals */

export type WithdrawalRow = {
  id: string;
  affiliate_user_id: string;
  amount_minor: number;
  currency: string;
  method: string;
  destination: string;
  status: string;
  reason: string | null;
  payout_reference: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  paid_at: string | null;
};

export function requestWithdrawal(
  userId: string,
  input: { amount: unknown; currency: unknown; method: unknown; destination: unknown },
): { ok: true; withdrawal: WithdrawalRow } | { ok: false; error: string } {
  const settings = getAffiliateSettings();
  if (!settings.enabled) return { ok: false, error: "The referral programme is currently paused." };
  const currency = String(input.currency || settings.payoutCurrency).toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
  if (!currency) return { ok: false, error: "Choose a payout currency." };
  const min = settings.minWithdrawal[currency];
  if (min === undefined) return { ok: false, error: `Payouts in ${currency} are not enabled.` };
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    return { ok: false, error: "Enter a valid amount in minor units." };
  }
  if (amount < min) {
    return { ok: false, error: `The minimum withdrawal in ${currency} is ${(min / 100).toLocaleString()}.` };
  }
  const method = String(input.method || "");
  if (!settings.payoutMethods.includes(method)) {
    return { ok: false, error: "Choose a supported payout method." };
  }
  const destination = String(input.destination || "").trim().slice(0, 500);
  if (destination.length < 5) return { ok: false, error: "Add your payout details." };

  matureCommissions(userId);
  const db = getDb();
  const wallet = getWallet(userId, currency);
  if (wallet.available_minor < amount) {
    return { ok: false, error: "That amount is more than your available balance." };
  }
  const id = uid();
  const timestamp = now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const fresh = getWallet(userId, currency);
    if (fresh.available_minor < amount) {
      db.exec("ROLLBACK");
      return { ok: false, error: "That amount is more than your available balance." };
    }
    adjustWallet(userId, currency, { available: -amount });
    db.prepare(
      "INSERT INTO affiliate_withdrawals (id, affiliate_user_id, amount_minor, currency, method, destination, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
    ).run(id, userId, amount, currency, method, destination, timestamp);
    ledger(
      userId,
      currency,
      "withdrawal_request",
      -amount,
      -amount,
      0,
      id,
      "Withdrawal requested",
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  audit(userId, "withdrawal.request", id, { amount, currency, method });
  return {
    ok: true,
    withdrawal: db.prepare("SELECT * FROM affiliate_withdrawals WHERE id = ?").get(id) as WithdrawalRow,
  };
}

export function reviewWithdrawal(
  actorUserId: string,
  id: string,
  action: "approve" | "reject" | "paid",
  options: { reason?: string; payoutReference?: string } = {},
): { ok: true; withdrawal: WithdrawalRow } | { ok: false; error: string } {
  const db = getDb();
  const row = db.prepare("SELECT * FROM affiliate_withdrawals WHERE id = ?").get(id) as
    | WithdrawalRow
    | undefined;
  if (!row) return { ok: false, error: "Withdrawal not found." };
  const timestamp = now();
  if (action === "approve") {
    if (row.status !== "pending") return { ok: false, error: `Cannot approve a ${row.status} request.` };
    db.prepare(
      "UPDATE affiliate_withdrawals SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ?",
    ).run(timestamp, actorUserId, id);
  } else if (action === "reject") {
    if (row.status !== "pending" && row.status !== "approved") {
      return { ok: false, error: `Cannot reject a ${row.status} request.` };
    }
    const reason = String(options.reason || "").trim().slice(0, 300) || "Rejected by administrator";
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE affiliate_withdrawals SET status = 'rejected', reason = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?",
      ).run(reason, timestamp, actorUserId, id);
      adjustWallet(row.affiliate_user_id, row.currency, { available: row.amount_minor });
      ledger(
        row.affiliate_user_id,
        row.currency,
        "withdrawal_refund",
        row.amount_minor,
        row.amount_minor,
        0,
        id,
        `Withdrawal rejected: ${reason}`,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else if (action === "paid") {
    const payoutReference = String(options.payoutReference || "").trim().slice(0, 200);
    if (!payoutReference) return { ok: false, error: "A payout reference is required to mark a payout as paid." };
    if (row.status !== "approved" && row.status !== "pending") {
      return { ok: false, error: `Cannot mark a ${row.status} request as paid.` };
    }
    db.prepare(
      "UPDATE affiliate_withdrawals SET status = 'paid', payout_reference = ?, reviewed_at = COALESCE(reviewed_at, ?), reviewed_by = COALESCE(reviewed_by, ?), paid_at = ? WHERE id = ?",
    ).run(payoutReference, timestamp, actorUserId, timestamp, id);
  }
  audit(actorUserId, `withdrawal.${action}`, id, options);
  return {
    ok: true,
    withdrawal: db.prepare("SELECT * FROM affiliate_withdrawals WHERE id = ?").get(id) as WithdrawalRow,
  };
}

/* --------------------------------------------------------------- reporting */

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "hidden";
  const visible = user.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(2, user.length - 2))}@${domain}`;
}

export type AffiliateDashboard = Awaited<ReturnType<typeof getAffiliateDashboard>>;

export function getAffiliateDashboard(userId: string, page = 1, pageSize = 10) {
  matureCommissions(userId);
  const db = getDb();
  const affiliate = ensureAffiliate(userId);
  const settings = getAffiliateSettings();
  const wallets = db
    .prepare("SELECT * FROM affiliate_wallets WHERE user_id = ? ORDER BY currency")
    .all(userId) as unknown as WalletRow[];

  const totals = db
    .prepare(
      `SELECT COUNT(*) as referrals,
              SUM(CASE WHEN u.plan = 'pro' THEN 1 ELSE 0 END) as paying
       FROM referral_attributions ra
       JOIN users u ON u.id = ra.referred_user_id
       WHERE ra.affiliate_user_id = ?`,
    )
    .get(userId) as { referrals: number; paying: number | null };

  const commissionStats = db
    .prepare(
      `SELECT status, currency, SUM(amount_minor) as total, COUNT(*) as count
       FROM affiliate_commissions WHERE affiliate_user_id = ? GROUP BY status, currency`,
    )
    .all(userId) as Array<{ status: string; currency: string; total: number; count: number }>;

  const total = pageSize * (Math.max(1, page) - 1);
  const rows = db
    .prepare(
      `SELECT ra.id, ra.created_at, ra.code, u.email, u.plan, u.created_at as joined_at,
              (SELECT SUM(c.amount_minor) FROM affiliate_commissions c WHERE c.referred_user_id = ra.referred_user_id AND c.affiliate_user_id = ra.affiliate_user_id AND c.status != 'reversed') as reward_minor,
              (SELECT c.status FROM affiliate_commissions c WHERE c.referred_user_id = ra.referred_user_id AND c.affiliate_user_id = ra.affiliate_user_id ORDER BY c.created_at DESC LIMIT 1) as commission_status,
              (SELECT c.currency FROM affiliate_commissions c WHERE c.referred_user_id = ra.referred_user_id AND c.affiliate_user_id = ra.affiliate_user_id ORDER BY c.created_at DESC LIMIT 1) as currency
       FROM referral_attributions ra
       JOIN users u ON u.id = ra.referred_user_id
       WHERE ra.affiliate_user_id = ?
       ORDER BY ra.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(userId, pageSize, total) as Array<{
    id: string;
    created_at: string;
    code: string;
    email: string;
    plan: string;
    joined_at: string;
    reward_minor: number | null;
    commission_status: string | null;
    currency: string | null;
  }>;

  const withdrawals = db
    .prepare("SELECT * FROM affiliate_withdrawals WHERE affiliate_user_id = ? ORDER BY created_at DESC LIMIT 20")
    .all(userId) as unknown as WithdrawalRow[];

  const recentCommissions = db
    .prepare(
      "SELECT * FROM affiliate_commissions WHERE affiliate_user_id = ? ORDER BY created_at DESC LIMIT 12",
    )
    .all(userId) as unknown as CommissionRow[];

  const referralCount = totals?.referrals ?? 0;
  const paying = totals?.paying ?? 0;
  return {
    affiliate: {
      code: affiliate.referral_code,
      status: affiliate.status,
      link: referralLinkFor(affiliate.referral_code),
    },
    settings: {
      enabled: settings.enabled,
      commissionRateBps: settings.commissionRateBps,
      firstPaymentRateBps: settings.firstPaymentRateBps,
      recurringRateBps: settings.recurringRateBps,
      firstPaymentEnabled: settings.firstPaymentEnabled,
      recurringEnabled: settings.recurringEnabled,
      commissionType: settings.commissionType,
      commissionDurationMonths: settings.commissionDurationMonths,
      fixedRewardMinor: settings.fixedRewardMinor,
      creditReward: settings.creditReward,
      attributionDays: settings.attributionDays,
      validationPeriodDays: settings.validationPeriodDays,
      minWithdrawal: settings.minWithdrawal,
      payoutCurrency: settings.payoutCurrency,
      payoutMethods: settings.payoutMethods,
    },
    wallets,
    stats: {
      referrals: referralCount,
      signups: referralCount,
      paying,
      conversionRate: referralCount ? Math.round((paying / referralCount) * 1000) / 10 : 0,
      commissions: commissionStats,
    },
    referrals: rows.map((row) => ({
      id: row.id,
      code: row.code,
      date: row.created_at,
      joinedAt: row.joined_at,
      user: maskEmail(row.email),
      plan: row.plan,
      rewardMinor: row.reward_minor ?? 0,
      currency: row.currency ?? settings.payoutCurrency,
      status: row.commission_status,
    })),
    pagination: { page: Math.max(1, page), pageSize, hasMore: rows.length === pageSize },
    withdrawals,
    recentCommissions,
  };
}

/* -------------------------------------------------------------------- admin */

export function adminOverview() {
  ensureAllAffiliates();
  matureCommissions();
  const db = getDb();
  const settings = getAffiliateSettings();
  const affiliates = db
    .prepare(
      `SELECT a.user_id, a.referral_code, a.status, a.created_at, u.email, u.name,
              (SELECT COUNT(*) FROM referral_attributions ra WHERE ra.affiliate_user_id = a.user_id) as referrals,
              (SELECT COUNT(*) FROM referral_attributions ra JOIN users ru ON ru.id = ra.referred_user_id WHERE ra.affiliate_user_id = a.user_id AND ru.plan = 'pro') as paying,
              (SELECT COALESCE(SUM(w.available_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as available_minor,
              (SELECT COALESCE(SUM(w.pending_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as pending_minor,
              (SELECT COALESCE(SUM(w.total_earned_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as earned_minor
       FROM affiliates a JOIN users u ON u.id = a.user_id
       ORDER BY a.created_at DESC LIMIT 200`,
    )
    .all() as Array<Record<string, unknown>>;

  const withdrawals = db
    .prepare(
      `SELECT w.*, u.email, u.name FROM affiliate_withdrawals w JOIN users u ON u.id = w.affiliate_user_id ORDER BY (w.status = 'pending') DESC, w.created_at DESC LIMIT 100`,
    )
    .all() as Array<Record<string, unknown>>;

  const commissions = db
    .prepare(
      `SELECT c.*, u.email as affiliate_email, ru.email as referred_email
       FROM affiliate_commissions c
       JOIN users u ON u.id = c.affiliate_user_id
       JOIN users ru ON ru.id = c.referred_user_id
       ORDER BY c.created_at DESC LIMIT 100`,
    )
    .all() as Array<Record<string, unknown>>;

  const auditLogs = db
    .prepare("SELECT * FROM affiliate_audit_logs ORDER BY created_at DESC LIMIT 30")
    .all() as Array<Record<string, unknown>>;

  return { settings, affiliates, withdrawals, commissions, auditLogs };
}

export function exportAffiliateCsv(): string {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.email, a.referral_code, a.status,
              (SELECT COUNT(*) FROM referral_attributions ra WHERE ra.affiliate_user_id = a.user_id) as referrals,
              (SELECT COALESCE(SUM(w.total_earned_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as earned_minor,
              (SELECT COALESCE(SUM(w.available_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as available_minor,
              (SELECT COALESCE(SUM(w.pending_minor), 0) FROM affiliate_wallets w WHERE w.user_id = a.user_id) as pending_minor
       FROM affiliates a JOIN users u ON u.id = a.user_id ORDER BY earned_minor DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  const header = "email,code,status,referrals,earned_minor,available_minor,pending_minor";
  const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = rows.map((row) =>
    [
      row.email,
      row.referral_code,
      row.status,
      row.referrals,
      row.earned_minor,
      row.available_minor,
      row.pending_minor,
    ]
      .map(escape)
      .join(","),
  );
  return [header, ...lines].join("\n");
}
