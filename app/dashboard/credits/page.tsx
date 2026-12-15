import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { formatMoney } from "@/lib/pricing";
import {
  getCreditConfig,
  getCreditTransactions,
  getWalletSummary,
  listCreditPackages,
} from "@/lib/credits";
import { listPayments } from "@/lib/billing";
import { CreditWallet } from "@/components/credit-wallet";
import { BillingReturn } from "@/components/billing-return";

export const dynamic = "force-dynamic";

export default async function CreditsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard/credits");
  const wallet = getWalletSummary(user.id);
  const history = getCreditTransactions(user.id, { page: 1, limit: 10 });
  const cfg = getCreditConfig();
  const packages = listCreditPackages(true).map((p) => ({
    id: p.id,
    name: p.name,
    credits: p.credits,
    priceMinor: p.price_minor,
    currency: p.currency,
    priceLabel: formatMoney(p.price_minor, p.currency),
  }));
  const orders = (await import("@/lib/billing")).listCreditOrders(user.id, 10);
  const payments = listPayments(user.id, 6);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <p className="eyebrow">ClipFlow Credits</p>
        <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Your credit wallet.</h1>
        <p className="mt-1 text-sm text-muted">
          Every generation is priced before it starts. Daily, subscription and purchased credits are tracked separately.
        </p>
      </div>
      <Suspense fallback={null}>
        <BillingReturn />
      </Suspense>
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
        paymentsEnabled={Boolean(process.env.PAYSTACK_SECRET_KEY)}
      />
    </div>
  );
}
