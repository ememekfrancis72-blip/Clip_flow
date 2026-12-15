/**
 * Billing integration test. Boots the production build on a spare port with an
 * isolated database and a fake Paystack key, so it never touches real data or
 * real credentials. It exercises the trusted paths that do not require a live
 * Paystack account: signed webhook, replay handling, and verification guards.
 *
 * Run after `npm run build`:  npm run test:billing
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const key = "sk_test_local_fake";
const port = 3010 + Math.floor(Math.random() * 40);
const base = `http://127.0.0.1:${port}`;
const dbPath = `/tmp/clipflow-billing-${process.pid}.db`;
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });

const server = spawn(
  "./node_modules/.bin/next",
  ["start", "-H", "127.0.0.1", "-p", String(port)],
  {
    env: {
      ...process.env,
      DATABASE_PATH: dbPath,
      PAYSTACK_SECRET_KEY: key,
      PAYSTACK_CURRENCY: "NGN",
      PAYSTACK_PLAN_AMOUNT_NGN: "25000",
      APP_URL: base,
    },
    stdio: "ignore",
  },
);

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${base}/api/settings`);
      if (res.status < 500) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Server did not become ready");
}

let db;
try {
  await waitForServer();

  // 1. Sign up on the isolated database.
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "paytest@example.com", password: "Password123", name: "Pay Test" }),
  });
  const cookie = (signup.headers.get("set-cookie") || "").split(";")[0];
  const signupBody = await signup.json();
  check("signup", signup.status === 201 && Boolean(cookie), `status ${signup.status}`);
  const userId = signupBody.user.id;

  // 2. Checkout without a usable key fails cleanly instead of crashing.
  const checkout = await fetch(`${base}/api/billing/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ plan: "pro" }),
  });
  const checkoutBody = await checkout.json();
  check(
    "checkout with a rejected key fails cleanly",
    checkout.status === 502 && /key|rejected/i.test(checkoutBody.error || ""),
    `${checkout.status} ${checkoutBody.error || ""}`,
  );

  // 3. A signed webhook applies exactly once, even when delivered twice.
  const reference = `clipflow_test_${Date.now()}`;
  const payload = JSON.stringify({
    event: "charge.success",
    data: {
      status: "success",
      reference,
      amount: 2_500_000,
      currency: "NGN",
      channel: "card",
      customer: { email: "paytest@example.com" },
      metadata: { userId, plan: "pro" },
    },
  });
  const signature = crypto.createHmac("sha512", key).update(payload).digest("hex");
  const postWebhook = (sig = signature) =>
    fetch(`${base}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-paystack-signature": sig },
      body: payload,
    });

  const first = await postWebhook();
  const firstBody = await first.json();
  check(
    "webhook upgrades the first delivery",
    first.status === 200 && firstBody.applied === true,
    JSON.stringify(firstBody),
  );

  const replay = await postWebhook();
  const replayBody = await replay.json();
  check(
    "webhook replay is idempotent",
    replay.status === 200 && replayBody.applied === false,
    JSON.stringify(replayBody),
  );

  const bad = await postWebhook("deadbeef");
  check("webhook rejects a bad signature", bad.status === 401, `status ${bad.status}`);

  // 4. Persisted state: one payment, one credit grant, Pro allowance applied.
  db = new DatabaseSync(dbPath, { readOnly: true });
  const payment = db
    .prepare("SELECT status, amount, currency, paid_at FROM payments WHERE reference = ?")
    .get(reference);
  check(
    "payment recorded as success",
    payment?.status === "success" && payment?.amount === 2_500_000 && Boolean(payment?.paid_at),
    JSON.stringify(payment),
  );
  const ledger = db
    .prepare("SELECT amount, source, type FROM credit_transactions WHERE user_id = ? AND type = 'grant' AND source = 'subscription'")
    .all(userId);
  check(
    "exactly one subscription credit grant of 1500",
    ledger.length === 1 && ledger[0].amount === 1500,
    `rows: ${JSON.stringify(ledger)}`,
  );
  const wallet = db
    .prepare("SELECT daily_balance, subscription_balance, purchased_balance FROM credit_wallets WHERE user_id = ?")
    .get(userId);
  check(
    "wallet holds the full Pro allowance in the subscription bucket",
    wallet?.subscription_balance === 1500 && wallet?.purchased_balance === 0,
    JSON.stringify(wallet),
  );
  const sub = db
    .prepare("SELECT plan, status FROM subscriptions WHERE user_id = ?")
    .get(userId);
  check(
    "subscription is Pro and active",
    sub.plan === "pro" && sub.status === "active",
    JSON.stringify(sub),
  );
  const user = db.prepare("SELECT plan FROM users WHERE id = ?").get(userId);
  check("user plan updated", user.plan === "pro", JSON.stringify(user));

  // 5. Verification endpoint: paid reference short-circuits; unknown is refused.
  const verifyPaid = await fetch(`${base}/api/billing/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ reference }),
  });
  const verifyPaidBody = await verifyPaid.json();
  check(
    "verify returns the paid reference with the wallet balance (100 daily + 1500 Pro)",
    verifyPaid.status === 200 && verifyPaidBody.ok === true && verifyPaidBody.credits === 1600,
    JSON.stringify(verifyPaidBody),
  );

  const verifyUnknown = await fetch(`${base}/api/billing/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ reference: "does_not_exist" }),
  });
  check(
    "verify refuses a reference that is not the user's",
    verifyUnknown.status === 409,
    `status ${verifyUnknown.status}`,
  );

  // 6. The subscription page renders history and the amount actually charged.
  const page = await fetch(`${base}/dashboard/subscription`, { headers: { Cookie: cookie } });
  const html = await page.text();
  check(
    "subscription page renders payment history",
    page.status === 200 && html.includes(reference) && html.includes("Subscription payments"),
    `status ${page.status}`,
  );
  check("subscription page shows the NGN price", html.includes("₦25,000"), "");
} finally {
  db?.close();
  server.kill("SIGTERM");
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
