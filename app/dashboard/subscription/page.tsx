import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Check, CreditCard, Receipt, Sparkles } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PLANS, providerStatus } from "@/lib/config";
import { formatMoney, proPriceLabel } from "@/lib/pricing";
import { listPayments } from "@/lib/billing";
import { formatDate } from "@/lib/format";
import { Badge } from "@/components/ui";
import { BillingReturn } from "@/components/billing-return";
import { UpgradeButton } from "@/components/plan-actions";

export const dynamic = "force-dynamic";

export default async function SubscriptionPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const subscription = db
    .prepare("SELECT * FROM subscriptions WHERE user_id = ?")
    .get(user.id) as
    | { plan: string; status: string; credits_remaining: number; renewal_date: string | null }
    | undefined;
  const ledger = db
    .prepare("SELECT delta, balance, reason, created_at FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 8")
    .all(user.id) as Array<{ delta: number; balance: number; reason: string; created_at: string }>;
  const status = providerStatus();
  const paymentsConfigured = status.payments === "paystack";
  const current = PLANS[user.plan === "pro" ? "pro" : "free"];
  const payments = listPayments(user.id);
  const proPrice = proPriceLabel(paymentsConfigured);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <p className="eyebrow">Subscription</p>
        <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Your plan and credits.</h1>
        <p className="mt-1 text-sm text-muted">Credits are spent when a video starts processing: 1 credit per minute, rounded up.</p>
      </div>

      <Suspense fallback={null}>
        <BillingReturn />
      </Suspense>

      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold">{current.name} plan</h2>
              <Badge tone={user.plan === "pro" ? "violet" : "default"}>{subscription?.status ?? "active"}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted">{current.description}</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-extrabold">{subscription?.credits_remaining ?? user.credits}</p>
            <p className="text-xs text-muted">credits remaining</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Monthly allowance</p>
            <p className="mt-1 text-sm font-semibold text-mist">{current.credits} credits</p>
          </div>
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Renews</p>
            <p className="mt-1 text-sm font-semibold text-mist">{formatDate(subscription?.renewal_date)}</p>
          </div>
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Export quality</p>
            <p className="mt-1 text-sm font-semibold text-mist">{current.maxExportHeight}p MP4</p>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {[PLANS.free, PLANS.pro].map((plan) => (
          <div
            key={plan.id}
            className={`card relative p-5 ${plan.id === "pro" ? "border-violet/40" : ""}`}
          >
            {plan.id === "pro" && (
              <span className="absolute -top-2.5 right-5 rounded-full bg-gradient-to-r from-violet to-violet-bright px-2.5 py-0.5 text-[0.58rem] font-bold tracking-wide text-white uppercase">
                Best value
              </span>
            )}
            <div className="flex items-baseline justify-between">
              <h3 className="text-base font-bold">{plan.name}</h3>
              <p className="text-xl font-extrabold">
                {plan.id === "free" ? "$0" : proPrice}
                <span className="text-xs font-medium text-muted">/mo</span>
              </p>
            </div>
            <ul className="mt-4 space-y-2 text-xs text-muted">
              {plan.features.map((feature) => (
                <li key={feature} className="flex gap-2">
                  <Check size={13} className="mt-0.5 shrink-0 text-success" /> {feature}
                </li>
              ))}
            </ul>
            <div className="mt-4">
              {plan.id === "free" ? (
                <Link href="/dashboard/create" className="btn btn-secondary w-full btn-sm">
                  <Sparkles size={14} /> Create clips
                </Link>
              ) : (
                <UpgradeButton plan={user.plan} paymentsConfigured={paymentsConfigured} />
              )}
            </div>
          </div>
        ))}
      </div>

      {!paymentsConfigured && (
        <div className="card border-amber-400/30 p-4 text-xs leading-relaxed text-amber-100/90">
          <p className="flex items-center gap-2 font-semibold text-amber-200">
            <CreditCard size={14} /> Payments are not configured on this deployment
          </p>
          <p className="mt-1">
            Pro checkout requires <code className="rounded bg-panel-2 px-1">PAYSTACK_SECRET_KEY</code>.
            The backend initialises a real Paystack transaction and only upgrades an account after a
            signature-verified <code className="rounded bg-panel-2 px-1">charge.success</code> webhook —
            a successful redirect alone never grants a plan. Set the key and the button activates.
          </p>
        </div>
      )}

      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <CreditCard size={15} className="text-violet-soft" /> Payment history
        </h2>
        {payments.length ? (
          <ul className="mt-3 divide-y divide-line/70 text-xs">
            {payments.map((payment) => (
              <li key={payment.reference} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.68rem] text-muted">
                  {payment.reference}
                </span>
                <span className="font-semibold text-mist">
                  {formatMoney(payment.amount, payment.currency)}
                </span>
                <Badge tone={payment.status === "success" ? "success" : "warning"}>
                  {payment.status}
                </Badge>
                <span className="w-16 text-right text-muted">{formatDate(payment.paid_at || payment.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted">No payments yet. Pro checkout records appear here once Paystack confirms them.</p>
        )}
      </div>

      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <Receipt size={15} className="text-violet-soft" /> Credit activity
        </h2>
        {ledger.length ? (
          <ul className="mt-3 divide-y divide-line/70 text-xs">
            {ledger.map((entry, index) => (
              <li key={index} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0 flex-1 truncate text-muted">{entry.reason}</span>
                <span className={entry.delta > 0 ? "font-semibold text-emerald-300" : "font-semibold text-red-300"}>
                  {entry.delta > 0 ? "+" : ""}{entry.delta}
                </span>
                <span className="w-16 text-right text-muted">{formatDate(entry.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted">No credit activity yet. Processing a video will show up here.</p>
        )}
      </div>
    </div>
  );
}
