import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Check, CreditCard, Sparkles } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { providerStatus, PLAN_IDS, planFor } from "@/lib/config";
import { formatMoney } from "@/lib/pricing";
import { listCreditOrders, listPayments } from "@/lib/billing";
import {
  getCreditConfig,
  getCreditTransactions,
  getWalletSummary,
  listCreditPackages,
} from "@/lib/credits";
import { Badge } from "@/components/ui";
import { BillingReturn } from "@/components/billing-return";
import { UpgradeButton } from "@/components/plan-actions";
import { CreditWallet } from "@/components/credit-wallet";

export const dynamic = "force-dynamic";

export default async function SubscriptionPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const wallet = getWalletSummary(user.id);
  const cfg = getCreditConfig();
  const history = getCreditTransactions(user.id, { page: 1, limit: 10 });
  const packages = listCreditPackages(true).map((p) => ({
    id: p.id,
    name: p.name,
    credits: p.credits,
    priceMinor: p.price_minor,
    currency: p.currency,
    priceLabel: formatMoney(p.price_minor, p.currency),
  }));
  const orders = listCreditOrders(user.id, 10);
  const payments = listPayments(user.id, 6);
  const status = providerStatus(user.id);
  const paymentsConfigured = status.payments === "paystack";
  const current = planFor(wallet.plan);

  const plans = PLAN_IDS.map((id) => {
    const plan = planFor(id);
    const amount =
      id === "pro" ? cfg.planPrices.proMinor : id === "premium" ? cfg.planPrices.premiumMinor : 0;
    return {
      ...plan,
      priceLabel: id === "free" ? "$0" : formatMoney(amount, cfg.planPrices.currency),
      creditsLabel:
        id === "free"
          ? `${cfg.allowances.freeDaily} daily credits`
          : `${(id === "pro" ? cfg.allowances.proMonthly : cfg.allowances.premiumMonthly).toLocaleString()} monthly credits`,
    };
  });

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <p className="eyebrow">Subscription</p>
        <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Your plan and credits.</h1>
        <p className="mt-1 text-sm text-muted">
          Credits are spent per generation. The price depends on video duration, output quality, selected AI features
          and processing complexity — and you always see the exact cost before you generate.
        </p>
      </div>

      <Suspense fallback={null}>
        <BillingReturn />
      </Suspense>

      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold">{current.name} plan</h2>
              <Badge tone={wallet.plan !== "free" ? "violet" : "default"}>
                {wallet.hasPaidSubscription ? "active" : wallet.plan === "free" ? "free daily credits" : "expired"}
              </Badge>
            </div>
            <p className="mt-1 text-sm text-muted">{current.description}</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-extrabold">{wallet.available.toLocaleString()}</p>
            <p className="text-xs text-muted">credits available</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Current allowance</p>
            <p className="mt-1 text-sm font-semibold text-mist">{current.credits.toLocaleString()} credits</p>
          </div>
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Next credit refresh</p>
            <p className="mt-1 text-sm font-semibold text-mist">
              {wallet.nextRefresh
                ? new Date(wallet.nextRefresh).toLocaleString(undefined, {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-panel-2/50 p-3">
            <p className="text-[0.68rem] font-semibold tracking-wide text-muted uppercase">Export quality</p>
            <p className="mt-1 text-sm font-semibold text-mist">{current.maxExportHeight}p MP4</p>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {plans.map((plan) => (
          <div
            key={plan.id}
            className={`card relative flex flex-col p-5 ${
              plan.id === "premium"
                ? "border-violet-bright/45 shadow-[0_24px_60px_-36px_rgba(124,58,237,0.65)]"
                : plan.id === wallet.plan
                  ? "border-violet/40"
                  : ""
            }`}
          >
            {plan.id === wallet.plan && (
              <span className="absolute -top-2.5 right-5 rounded-full bg-gradient-to-r from-violet to-violet-bright px-2.5 py-0.5 text-[0.58rem] font-bold tracking-wide text-white uppercase">
                Your plan
              </span>
            )}
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-base font-bold">{plan.name}</h3>
              <p className="text-xl font-extrabold">
                {plan.priceLabel}
                <span className="text-xs font-medium text-muted">/mo</span>
              </p>
            </div>
            <p className="mt-1 text-xs font-semibold text-violet-soft">{plan.creditsLabel}</p>
            <ul className="mt-3 flex-1 space-y-2 text-xs text-muted">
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
                <UpgradeButton plan={wallet.plan} targetPlan={plan.id} paymentsConfigured={paymentsConfigured} />
              )}
            </div>
          </div>
        ))}
      </div>

      <p className="rounded-xl border border-line bg-panel-2/40 p-3 text-xs leading-relaxed text-muted">
        Paid credits refresh on your subscription renewal date after a verified payment. Upgrading replaces unused
        subscription credits with the new plan allowance — allowances do not stack. Daily free credits reset every day
        at midnight UTC and do not roll over. Purchased credit packs stay separate from both.
      </p>

      {!paymentsConfigured && (
        <div className="card border-amber-400/30 p-4 text-xs leading-relaxed text-amber-100/90">
          <p className="flex items-center gap-2 font-semibold text-amber-200">
            <CreditCard size={14} /> Payments are not configured on this deployment
          </p>
          <p className="mt-1">
            Checkout and credit pack purchases require <code className="rounded bg-panel-2 px-1">PAYSTACK_SECRET_KEY</code>.
            The backend initialises a real Paystack transaction and only grants a plan or credits after a
            signature-verified <code className="rounded bg-panel-2 px-1">charge.success</code> webhook — a successful
            redirect alone never grants anything. Set the key and the buttons activate.
          </p>
        </div>
      )}

      <CreditWallet
        initialWallet={wallet}
        initialHistory={{ ...history, transactions: history.transactions.map((t) => ({ ...t })) }}
        packages={packages}
        orders={orders.map((o) => ({
          reference: o.reference,
          credits: o.credits,
          amount: o.amount,
          currency: o.currency,
          status: o.status,
          created_at: o.created_at,
          paid_at: o.paid_at,
        }))}
        payments={payments.map((p) => ({ ...p }))}
        pricing={cfg.features.map((f) => ({
          key: f.key,
          label: f.label,
          credits: f.credits,
          active: f.available,
          includedInBase: f.includedInBase,
          plans: f.plans,
        }))}
        paymentsEnabled={paymentsConfigured}
      />
    </div>
  );
}
