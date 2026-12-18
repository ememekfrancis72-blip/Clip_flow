/* Workflow test for the referral & affiliate programme (isolated temp DB). */
import assert from "node:assert/strict";
import fs from "node:fs";

const dbPath = `/tmp/clipflow-affiliate-test-${Date.now()}.db`;
process.env.DATABASE_PATH = dbPath;
process.env.APP_URL = "https://clipflowtool.fly.dev";

const { getDb, uid, now } = require("../../lib/db") as typeof import("../../lib/db");
const { ensureSubscription } = require("../../lib/auth") as typeof import("../../lib/auth");
const aff = require("../../lib/affiliate") as typeof import("../../lib/affiliate");

function req(ip = "1.2.3.4") {
  return new Request("http://localhost/signup", { headers: { "x-forwarded-for": ip } });
}

function createUser(email: string, name: string) {
  const db = getDb();
  const id = uid();
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, 'x', 'free', ?)",
  ).run(id, email, name, now());
  ensureSubscription(id);
  return id;
}

function run() {
  const db = getDb();

  // 1. Affiliate gets a unique code and link.
  const affiliateId = createUser("emem@example.com", "Emem Francis");
  const affiliate = aff.ensureAffiliate(affiliateId);
  assert.match(affiliate.referral_code, /^[A-Z0-9]+$/);
  assert.ok(affiliate.referral_code.startsWith("EMEM"));
  assert.equal(
    aff.referralLinkFor(affiliate.referral_code),
    `https://clipflowtool.fly.dev/signup?ref=${affiliate.referral_code}`,
  );
  console.log("PASS 1 - referral code and link generated");

  // 2. Visit and signup attribution.
  const referredId = createUser("newuser@example.com", "New User");
  const attribution = aff.attributeSignup(referredId, affiliate.referral_code, req());
  assert.ok(attribution);
  assert.equal(attribution.affiliate_user_id, affiliateId);
  console.log("PASS 2 - referral attribution recorded");

  // 3. Self-referral and duplicate attribution are blocked.
  assert.equal(aff.attributeSignup(affiliateId, affiliate.referral_code, req()), null);
  assert.equal(aff.attributeSignup(referredId, affiliate.referral_code, req()), null);
  assert.equal(aff.attributeSignup(referredId, "BADCODE", req()), null);
  console.log("PASS 3 - self-referral, duplicate and invalid codes blocked");

  // 4. Commission is 20% of a 25,000 minor-unit payment = 5,000.
  const commission = aff.recordPaymentCommission({
    userId: referredId,
    reference: "pay_first_1",
    amountMinor: 25000,
    currency: "NGN",
  });
  assert.ok(commission);
  assert.equal(commission.amount_minor, 5000);
  assert.equal(commission.kind, "first");
  assert.equal(commission.status, "pending");
  console.log("PASS 4 - first payment commission calculated (20% = 5000)");

  // 5. Duplicate payment event is idempotent.
  const duplicate = aff.recordPaymentCommission({
    userId: referredId,
    reference: "pay_first_1",
    amountMinor: 25000,
    currency: "NGN",
  });
  assert.equal(duplicate?.id, commission.id);
  const count = db
    .prepare("SELECT COUNT(*) as c FROM affiliate_commissions WHERE payment_reference = ?")
    .get("pay_first_1") as { c: number };
  assert.equal(count.c, 1);
  console.log("PASS 5 - duplicate payment event creates no duplicate commission");

  // 6. Pending commission is not withdrawable before the validation period.
  aff.updateAffiliateSettings({ minWithdrawal: { NGN: 1000, USD: 1000 } }, affiliateId);
  const early = aff.requestWithdrawal(affiliateId, {
    amount: 5000,
    currency: "NGN",
    method: "bank_transfer",
    destination: "0123456789 GTBank Emem",
  });
  assert.equal(early.ok, false);
  assert.match(early.ok ? "" : early.error, /more than your available balance/);
  console.log("PASS 6 - pending commission is locked during validation");

  // 7. Minimum withdrawal is enforced.
  aff.updateAffiliateSettings(
    {
      validationPeriodDays: 0,
      minWithdrawal: { NGN: 500000, USD: 1000 },
    },
    affiliateId,
  );
  db.prepare("UPDATE affiliate_commissions SET available_at = ? WHERE id = ?").run(
    new Date(Date.now() - 3600_000).toISOString(),
    commission.id,
  );
  assert.equal(aff.matureCommissions(affiliateId), 1);
  const walletApproved = aff.getWallet(affiliateId, "NGN");
  assert.equal(walletApproved.available_minor, 5000);
  assert.equal(walletApproved.pending_minor, 0);
  const belowMin = aff.requestWithdrawal(affiliateId, {
    amount: 5000,
    currency: "NGN",
    method: "bank_transfer",
    destination: "0123456789 GTBank Emem",
  });
  assert.equal(belowMin.ok, false);
  assert.match(belowMin.ok ? "" : belowMin.error, /minimum withdrawal/);
  console.log("PASS 7 - commission matures after validation and minimum withdrawal is enforced");

  // 8. Withdrawal request, admin approval, payout recorded.
  aff.updateAffiliateSettings({ minWithdrawal: { NGN: 1000, USD: 1000 } }, affiliateId);
  const requested = aff.requestWithdrawal(affiliateId, {
    amount: 5000,
    currency: "NGN",
    method: "bank_transfer",
    destination: "0123456789 GTBank Emem",
  });
  assert.equal(requested.ok, true);
  assert.equal(aff.getWallet(affiliateId, "NGN").available_minor, 0);
  const wdId = requested.ok ? requested.withdrawal.id : "";
  assert.equal(aff.reviewWithdrawal(affiliateId, wdId, "approve").ok, true);
  const paidNoRef = aff.reviewWithdrawal(affiliateId, wdId, "paid", {});
  assert.equal(paidNoRef.ok, false);
  assert.equal(
    aff.reviewWithdrawal(affiliateId, wdId, "paid", { payoutReference: "TRF-123" }).ok,
    true,
  );
  const paid = db.prepare("SELECT * FROM affiliate_withdrawals WHERE id = ?").get(wdId) as {
    status: string;
    payout_reference: string;
  };
  assert.equal(paid.status, "paid");
  assert.equal(paid.payout_reference, "TRF-123");
  console.log("PASS 8 - withdrawal request, approval and verified payout reference recorded");

  // 9. Recurring payment earns a recurring commission, then refund reverses it.
  const recurring = aff.recordPaymentCommission({
    userId: referredId,
    reference: "pay_renew_2",
    amountMinor: 25000,
    currency: "NGN",
  });
  assert.ok(recurring);
  assert.equal(recurring.kind, "recurring");
  assert.equal(recurring.amount_minor, 5000);
  const reversed = aff.reverseCommissionByPaymentReference("pay_renew_2", "refund");
  assert.equal(reversed, true);
  assert.equal(aff.reverseCommissionByPaymentReference("pay_renew_2", "refund"), false);
  const walletAfterReversal = aff.getWallet(affiliateId, "NGN");
  assert.equal(walletAfterReversal.reversed_minor, 5000);
  assert.equal(walletAfterReversal.total_earned_minor, 10000);
  console.log("PASS 9 - recurring commission created and refund reversal applied once");

  // 10. Integer maths and configurable reward (10% + fixed 500).
  aff.updateAffiliateSettings(
    { firstPaymentRateBps: 1000, recurringRateBps: 1000, fixedRewardMinor: 500 },
    affiliateId,
  );
  const secondId = createUser("second@example.com", "Second");
  assert.ok(aff.attributeSignup(secondId, affiliate.referral_code, req("5.6.7.8")));
  const custom = aff.recordPaymentCommission({
    userId: secondId,
    reference: "pay_custom_3",
    amountMinor: 1999,
    currency: "NGN",
  });
  assert.ok(custom);
  // floor(1999 * 1000 / 10000) = 199, plus 500 fixed = 699.
  assert.equal(custom.amount_minor, 699);
  assert.equal(custom.kind, "first");
  console.log("PASS 10 - configurable rate, fixed reward and integer rounding correct");

  // 11. Suspended affiliate gets no new attributions or commissions.
  db.prepare("UPDATE affiliates SET status = 'suspended' WHERE user_id = ?").run(affiliateId);
  const thirdId = createUser("third@example.com", "Third");
  assert.equal(aff.attributeSignup(thirdId, affiliate.referral_code, req("9.9.9.9")), null);
  db.prepare("UPDATE affiliates SET status = 'active' WHERE user_id = ?").run(affiliateId);
  console.log("PASS 11 - suspended affiliate is blocked from new attributions");

  // 12. Dashboard reporting works and masks referred emails.
  const dashboard = aff.getAffiliateDashboard(affiliateId);
  assert.equal(dashboard.stats.referrals, 2);
  assert.ok(dashboard.referrals.every((r) => r.user.includes("*")));
  assert.ok(!JSON.stringify(dashboard.referrals).includes("newuser@example.com"));
  console.log("PASS 12 - dashboard reports referrals and masks emails");

  // 13. Ledger rows exist for every balance movement.
  const txCount = db
    .prepare("SELECT COUNT(*) as c FROM affiliate_transactions WHERE affiliate_user_id = ?")
    .get(affiliateId) as { c: number };
  assert.ok(txCount.c >= 6);
  console.log("PASS 13 - immutable transaction ledger populated");

  // 14. Admin authorisation uses role permissions.
  const ent = require("../../lib/entitlements") as typeof import("../../lib/entitlements");
  const adminId = createUser("admin@example.com", "Admin");
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adminId);
  const randomId = createUser("random@example.com", "Random");
  assert.equal(ent.hasPermission(adminId, "admin.affiliate.view"), true);
  assert.equal(ent.hasPermission(randomId, "admin.affiliate.view"), false);
  console.log("PASS 14 - admin role permissions work");

  // 15. Payment application hook creates the commission (and only once).
  const billing = require("../../lib/billing") as typeof import("../../lib/billing");
  const fourthId = createUser("fourth@example.com", "Fourth");
  assert.ok(aff.attributeSignup(fourthId, affiliate.referral_code, req("4.4.4.4")));
  db.prepare(
    "INSERT INTO payments (id, user_id, provider, reference, plan, amount, currency, status, created_at) VALUES (?, ?, 'paystack', ?, 'pro', ?, 'NGN', 'pending', ?)",
  ).run(uid(), fourthId, "pay_hook_4", 25000, now());
  const firstApply = billing.applyPaidPayment("pay_hook_4", "card");
  assert.equal(firstApply.applied, true);
  const secondApply = billing.applyPaidPayment("pay_hook_4", "card");
  assert.equal(secondApply.applied, false);
  const hookCommission = db
    .prepare("SELECT * FROM affiliate_commissions WHERE payment_reference = ?")
    .get("pay_hook_4") as { amount_minor: number; kind: string };
  assert.ok(hookCommission);
  assert.equal(hookCommission.kind, "first");
  assert.equal(
    (
      db
        .prepare("SELECT COUNT(*) as c FROM affiliate_commissions WHERE payment_reference = ?")
        .get("pay_hook_4") as { c: number }
    ).c,
    1,
  );
  console.log("PASS 15 - verified payment hook creates one commission on first apply only");

  fs.rmSync(dbPath, { force: true });
  console.log("ALL AFFILIATE WORKFLOW TESTS PASSED");
}

run();
