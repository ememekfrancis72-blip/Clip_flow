/* Workflow test for the ClipFlow Credit Engine (isolated temp DB, no network). */
import assert from "node:assert/strict";
import fs from "node:fs";

const dbPath = `/tmp/clipflow-credits-test-${Date.now()}.db`;
process.env.DATABASE_PATH = dbPath;
process.env.APP_URL = "https://clipflowtool.fly.dev";
process.env.ADMIN_EMAILS = "admin@example.com";

const { getDb, uid, now } = require("../../lib/db") as typeof import("../../lib/db");
const { ensureSubscription } = require("../../lib/auth") as typeof import("../../lib/auth");
const C = require("../../lib/credits") as typeof import("../../lib/credits");
const B = require("../../lib/billing") as typeof import("../../lib/billing");

function createUser(email: string, plan: "free" | "pro" | "premium" = "free") {
  const db = getDb();
  const id = uid();
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, 'x', ?, ?)",
  ).run(id, email, email.split("@")[0], plan, now());
  ensureSubscription(id);
  return id;
}

function wallet(userId: string) {
  return C.getWalletSummary(userId).balances;
}

function insertPayment(userId: string, reference: string, plan: "pro" | "premium", amount = 2_500_000) {
  const db = getDb();
  db.prepare(
    `INSERT INTO payments (id, user_id, provider, reference, plan, amount, currency, status, kind, period_days, created_at)
     VALUES (?, ?, 'paystack', ?, ?, ?, 'NGN', 'pending', 'subscription', 30, ?)`,
  ).run(uid(), userId, reference, plan, amount, now());
}

function insertOrder(userId: string, reference: string, credits: number, amount = 750_000) {
  const db = getDb();
  db.prepare(
    `INSERT INTO credit_purchase_orders (id, user_id, package_id, reference, credits, amount, currency, status, created_at)
     VALUES (?, ?, 'pack', ?, ?, ?, 'NGN', 'pending', ?)`,
  ).run(uid(), userId, reference, credits, amount, now());
}

function run() {
  const db = getDb();
  const future = new Date(Date.now() + 36 * 3600_000).toISOString();

  // 1. Free user: 100 daily credits, spend 10, balance 90, no double daily refresh.
  const free = createUser("free@example.com");
  assert.equal(wallet(free).daily, 100);
  assert.equal(wallet(free).total, 100);
  const r1 = C.reserveCredits({ userId: free, amount: 5, idempotencyKey: "free-a", description: "Clip A" });
  const r2 = C.reserveCredits({ userId: free, amount: 5, idempotencyKey: "free-b", description: "Clip B" });
  assert.ok(r1.ok && r2.ok);
  assert.equal(wallet(free).total, 90);
  // The two generations complete and are captured (10 credits used).
  C.settleReservation(r1.reservation.id, 5);
  C.settleReservation(r2.reservation.id, 5);
  // Same-day refresh must not restore credits or double-grant.
  C.refreshUserCredits(free);
  C.refreshUserCredits(free);
  assert.equal(wallet(free).daily, 90);
  // Next UTC day restores the daily allowance to 100.
  C.refreshUserCredits(free, future);
  assert.equal(wallet(free).daily, 100);
  // Repeated calls on that day do not grant again.
  C.refreshUserCredits(free, future);
  assert.equal(wallet(free).daily, 100);
  const refreshes = db
    .prepare("SELECT COUNT(*) AS n FROM credit_daily_refreshes WHERE user_id = ?")
    .get(free) as { n: number };
  assert.equal(refreshes.n, 2);
  console.log("PASS 1 - free daily credits: 100 → spend 10 → 90 → one daily refresh → 100");

  // 2. One generation can never exceed the cap (30 by default).
  const cfg = C.getCreditConfig();
  assert.equal(cfg.allowances.freeDaily, 100);
  assert.equal(cfg.allowances.proMonthly, 1500);
  assert.equal(cfg.allowances.premiumMonthly, 3000);
  const capped = C.estimateGeneration(
    { durationSec: 45, quality: "high", resolution: 1080, features: ["captions", "smartReframe", "advancedAudio"], planId: "pro" },
    cfg,
  );
  assert.ok(capped.ok);
  assert.equal(capped.capped, true);
  assert.equal(capped.total, 30);
  assert.ok(capped.subtotal > 30);
  assert.equal(capped.features.some((f) => f.key === "smartReframe"), true, "features preserved under cap");
  const freeTooBig = C.estimateGeneration(
    { durationSec: 30, quality: "standard", resolution: 1080, features: ["captions"], planId: "free" },
    cfg,
  );
  assert.ok(freeTooBig.ok);
  assert.ok(freeTooBig.total <= 30);
  console.log("PASS 2 - per-generation cap enforced without dropping selected features");

  // 3. Dynamic estimation: duration, quality and features change the price; estimate equals the charge.
  const std10 = C.estimateGeneration({ durationSec: 10, quality: "standard", resolution: 720, features: [], planId: "free" }, cfg);
  const std15 = C.estimateGeneration({ durationSec: 15, quality: "standard", resolution: 720, features: [], planId: "free" }, cfg);
  const high15 = C.estimateGeneration({ durationSec: 15, quality: "high", resolution: 1080, features: [], planId: "pro" }, cfg);
  assert.ok(std10.ok && std15.ok && high15.ok);
  assert.equal(std10.baseCredits, 5);
  assert.equal(std15.baseCredits, 8);
  assert.ok(std15.total > std10.total);
  assert.equal(high15.baseCredits, 15); // 12 × 1.25 (1080p)
  const withFeatures = C.estimateGeneration(
    { durationSec: 15, quality: "standard", resolution: 720, features: ["captions", "smartReframe"], planId: "pro" },
    cfg,
  );
  assert.ok(withFeatures.ok);
  assert.equal(withFeatures.total, 8 + 2 + 3);
  const charge = C.reserveCredits({ userId: free, amount: withFeatures.total, idempotencyKey: "est-match", description: "Estimate match" });
  assert.ok(charge.ok);
  C.settleReservation(charge.reservation.id, withFeatures.total);
  assert.equal(wallet(free).total, 100 - withFeatures.total);
  console.log("PASS 3 - dynamic pricing (duration/quality/features) and actual charge matches estimate");

  // 4. Failed job refund, duplicate idempotency no double charge, abandoned reservation release.
  const beforeFail = wallet(free).total;
  const failRes = C.reserveCredits({ userId: free, amount: 7, idempotencyKey: "fail-1", description: "Will fail" });
  assert.ok(failRes.ok);
  assert.equal(wallet(free).total, beforeFail - 7);
  C.releaseReservation(failRes.reservation.id, "Generation failed");
  assert.equal(wallet(free).total, beforeFail);
  // Duplicate request with the same idempotency key returns the same reservation and charges once.
  const dup1 = C.reserveCredits({ userId: free, amount: 4, idempotencyKey: "dup-1", description: "Dup" });
  const dup2 = C.reserveCredits({ userId: free, amount: 4, idempotencyKey: "dup-1", description: "Dup" });
  assert.ok(dup1.ok && dup2.ok);
  assert.equal(dup2.idempotent, true);
  assert.equal(dup2.reservation.id, dup1.reservation.id);
  assert.equal(wallet(free).total, beforeFail - 4);
  // The duplicate generation completes (4 credits captured).
  C.settleReservation(dup1.reservation.id, 4);
  // Stale reservation is released on the next refresh: daily resets to 100 and the 6 held credits return.
  const stale = C.reserveCredits({ userId: free, amount: 6, idempotencyKey: "stale-1", description: "Abandoned" });
  assert.ok(stale.ok);
  C.refreshUserCredits(free, new Date(Date.now() + 60 * 3600_000).toISOString());
  assert.equal(wallet(free).total, 106, "abandoned hold is released and refunded");
  console.log("PASS 4 - failure refunds, duplicate idempotency blocks double charge, stale holds expire");

  // 5. Spending priority daily → subscription → purchased; daily reset never touches purchased.
  const prio = createUser("prio@example.com");
  const cfgBefore = C.getCreditConfig();
  C.addCredits({ userId: prio, source: "purchased", amount: 50, description: "Pack" });
  insertPayment(prio, "prio-sub-1", "pro");
  assert.equal(B.applyPaidPayment("prio-sub-1", "card").applied, true);
  assert.equal(wallet(prio).subscription, 1500);
  const spend = C.reserveCredits({ userId: prio, amount: 130, idempotencyKey: "prio-spend", description: "Big spend" });
  assert.ok(spend.ok);
  // 100 daily + 30 from subscription; purchased untouched.
  assert.equal(wallet(prio).daily, 0);
  assert.equal(wallet(prio).subscription, 1470);
  assert.equal(wallet(prio).purchased, 50);
  C.settleReservation(spend.reservation.id, 130);
  assert.equal(wallet(prio).daily, 0);
  assert.equal(wallet(prio).subscription, 1470);
  C.refreshUserCredits(prio, new Date(Date.now() + 36 * 3600_000).toISOString());
  // Pro has not expired yet: no free daily allowance while paid entitlement is active.
  assert.equal(wallet(prio).daily, 0);
  assert.equal(wallet(prio).purchased, 50);
  assert.equal(cfgBefore.spendingPriority.join(","), "daily,subscription,purchased");
  // Free user keeps purchased credits through daily refresh.
  const freeBuyer = createUser("buyer@example.com");
  C.addCredits({ userId: freeBuyer, source: "purchased", amount: 20, description: "Pack" });
  const buyerSpend = C.reserveCredits({ userId: freeBuyer, amount: 100, idempotencyKey: "buyer-spend", description: "Use daily" });
  assert.ok(buyerSpend.ok);
  C.settleReservation(buyerSpend.reservation.id, 100);
  assert.equal(wallet(freeBuyer).daily, 0);
  C.refreshUserCredits(freeBuyer, new Date(Date.now() + 36 * 3600_000).toISOString());
  assert.equal(wallet(freeBuyer).daily, 100);
  assert.equal(wallet(freeBuyer).purchased, 20);
  console.log("PASS 5 - spending priority daily → subscription → purchased; purchased survives daily refresh");

  // 6. Pro subscription from a verified payment: 1500 once; duplicate webhook does not double-grant.
  const pro = createUser("pro@example.com");
  insertPayment(pro, "pay_pro_1", "pro");
  const applied = B.applyPaidPayment("pay_pro_1", "card");
  assert.equal(applied.applied, true);
  assert.equal(applied.plan, "pro");
  assert.equal(wallet(pro).subscription, 1500);
  assert.equal(wallet(pro).daily, 0);
  const replay = B.applyPaidPayment("pay_pro_1", "card");
  assert.equal(replay.applied, false);
  assert.equal(replay.reason, "already_applied");
  assert.equal(wallet(pro).subscription, 1500);
  C.grantSubscriptionAllowance({ userId: pro, planId: "pro", paymentReference: "pay_pro_1" });
  assert.equal(wallet(pro).subscription, 1500);
  console.log("PASS 6 - verified Pro payment grants 1500 once; replay does not double-grant");

  // 7. Premium gets 3000; upgrading Pro → Premium replaces, never stacks both full allowances.
  const premium = createUser("premium@example.com");
  insertPayment(premium, "pay_prem_1", "premium", 4_500_000);
  assert.equal(B.applyPaidPayment("pay_prem_1").plan, "premium");
  assert.equal(wallet(premium).subscription, 3000);
  // Upgrade path: pro user spent 100, then upgrades.
  C.reserveCredits({ userId: pro, amount: 100, idempotencyKey: "pro-spend-1", description: "Spend" });
  assert.equal(wallet(pro).subscription, 1400);
  insertPayment(pro, "pay_pro_2", "premium", 4_500_000);
  const upgraded = B.applyPaidPayment("pay_pro_2", "card");
  assert.equal(upgraded.applied, true);
  assert.equal(upgraded.plan, "premium");
  assert.equal(wallet(pro).subscription, 3000, "replace policy: allowance becomes Premium, not Pro + Premium");
  console.log("PASS 7 - Premium grants 3000; Pro → Premium upgrade does not stack full allowances");

  // 8. Credit pack purchase grants once, duplicate blocked; refund removes unused purchased credits.
  const buyer = createUser("pack@example.com");
  insertOrder(buyer, "order_1", 500);
  const orderApplied = C.applyPaidCreditPurchase("order_1", "card");
  assert.equal(orderApplied.applied, true);
  assert.equal(wallet(buyer).purchased, 500);
  const orderReplay = C.applyPaidCreditPurchase("order_1", "card");
  assert.equal(orderReplay.applied, false);
  assert.equal(wallet(buyer).purchased, 500);
  const refunded = C.refundCreditPurchase("order_1", "refund");
  assert.equal(refunded.refunded, true);
  assert.equal(wallet(buyer).purchased, 0);
  console.log("PASS 8 - credit pack grants once and refund reverses purchased credits");

  // 9. Refund/chargeback of a subscription revokes paid entitlement and zeroes subscription credits.
  const revoked = C.revokeSubscription("pay_prem_1", "disputed");
  assert.equal(revoked.revoked, true);
  assert.equal(wallet(premium).subscription, 0);
  const premUser = db.prepare("SELECT plan FROM users WHERE id = ?").get(premium) as { plan: string };
  assert.equal(premUser.plan, "free");
  console.log("PASS 9 - subscription refund/chargeback revokes plan and subscription credits");

  // 10. Manual admin adjustments require a reason and never make a balance negative; audit is logged.
  const adminId = createUser("admin@example.com");
  const target = createUser("adjust@example.com");
  insertOrder(target, "order_2", 50);
  C.applyPaidCreditPurchase("order_2");
  const noReason = C.adminAdjustCredits(adminId, { targetUserId: target, source: "purchased", amount: 10, reason: "  " });
  assert.equal(noReason.ok, false);
  const overDraw = C.adminAdjustCredits(adminId, { targetUserId: target, source: "purchased", amount: -9999, reason: "Too much" });
  assert.equal(overDraw.ok, false);
  assert.equal(wallet(target).purchased, 50);
  const okAdjust = C.adminAdjustCredits(adminId, { targetUserId: target, source: "purchased", amount: -20, reason: "Goodwill reversal" });
  assert.equal(okAdjust.ok, true);
  assert.equal(wallet(target).purchased, 30);
  const log = db
    .prepare("SELECT actor_user_id, action, reason FROM credit_audit_logs WHERE target_user_id = ?")
    .get(target) as { actor_user_id: string; action: string; reason: string };
  assert.equal(log.actor_user_id, adminId);
  assert.equal(log.action, "manual_adjustment");
  assert.match(log.reason, /Goodwill/);
  console.log("PASS 10 - admin adjustments require a reason, cannot go negative, and are audited");

  // 11. Ledger integrity: no wallet is ever negative; ledger rows stay immutable in amount.
  const negatives = db
    .prepare("SELECT COUNT(*) AS n FROM credit_wallets WHERE daily_balance < 0 OR subscription_balance < 0 OR purchased_balance < 0")
    .get() as { n: number };
  assert.equal(negatives.n, 0);
  const refundRows = db
    .prepare("SELECT COUNT(*) AS n FROM credit_transactions WHERE type = 'refund' AND amount > 0 AND status = 'completed'")
    .get() as { n: number };
  assert.ok(refundRows.n >= 1, "refund ledger rows are recorded");
  console.log("PASS 11 - no negative wallets; refunds recorded in the ledger");
}

try {
  run();
  console.log("\nALL CREDIT TESTS PASSED");
} finally {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
}
