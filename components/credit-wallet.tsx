"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Coins,
  CreditCard,
  Loader2,
  Receipt,
  RefreshCw,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { Badge, Spinner } from "./ui";
import { useToast } from "./toast";

type WalletSummary = {
  plan: string;
  planName: string;
  balances: { daily: number; subscription: number; purchased: number; total: number };
  available: number;
  usedThisMonth: number;
  nextRefresh: string | null;
  renewalDate: string | null;
  dailyAllowance: number;
  monthlyAllowance: number;
  hasPaidSubscription: boolean;
};

type TransactionRow = {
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
  status: string;
  created_at: string;
};

type PackageRow = {
  id: string;
  name: string;
  credits: number;
  priceLabel: string;
};

type OrderRow = {
  reference: string;
  credits: number;
  amount: number;
  currency: string;
  status: string;
  created_at: string;
  paid_at: string | null;
};

type PaymentRow = {
  reference: string;
  amount: number;
  currency: string;
  status: string;
  created_at: string;
  paid_at: string | null;
};

type PricingRow = {
  key: string;
  label: string;
  credits: number;
  active: boolean;
  includedInBase: boolean;
  plans: string[];
};

function localTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusTone(status: string) {
  if (status === "completed" || status === "captured") return "success" as const;
  if (status === "released" || status === "refunded") return "default" as const;
  if (status === "reserved" || status === "partial") return "warning" as const;
  return "default" as const;
}

export function CreditWallet({
  initialWallet,
  initialHistory,
  packages,
  orders: initialOrders,
  payments,
  pricing,
  paymentsEnabled,
}: {
  initialWallet: WalletSummary;
  initialHistory: { transactions: TransactionRow[]; page: number; pages: number; total: number };
  packages: PackageRow[];
  orders: OrderRow[];
  payments: PaymentRow[];
  pricing: PricingRow[];
  paymentsEnabled: boolean;
}) {
  const toast = useToast();
  const [wallet, setWallet] = useState(initialWallet);
  const [history, setHistory] = useState(initialHistory);
  const [orders, setOrders] = useState(initialOrders);
  const [page, setPage] = useState(initialHistory.page);
  const [loading, setLoading] = useState(false);
  const [buying, setBuying] = useState<string | null>(null);

  const loadPage = useCallback(
    async (nextPage: number) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/credits?page=${nextPage}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          wallet?: WalletSummary;
          history?: typeof initialHistory;
          orders?: OrderRow[];
          error?: string;
        };
        if (!res.ok || !data.wallet || !data.history) throw new Error(data.error || "Could not load credits.");
        setWallet(data.wallet);
        setHistory({ ...data.history, transactions: data.history.transactions.map((t) => ({ ...t })) });
        setPage(nextPage);
        if (data.orders) setOrders(data.orders.map((o) => ({ ...o })));
      } catch (error) {
        toast.push({
          title: "Could not refresh credits",
          description: error instanceof Error ? error.message : undefined,
          tone: "error",
        });
      } finally {
        setLoading(false);
      }
    },
    [toast],
  );

  async function buy(packageId: string) {
    setBuying(packageId);
    try {
      const res = await fetch("/api/credits/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageId }),
      });
      const data = (await res.json().catch(() => ({}))) as { authorizationUrl?: string; error?: string };
      if (!res.ok || !data.authorizationUrl) throw new Error(data.error || "Could not start checkout.");
      window.location.assign(data.authorizationUrl);
    } catch (error) {
      toast.push({
        title: "Credit checkout unavailable",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
      setBuying(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* BALANCE CARD */}
      <section className="card relative overflow-hidden p-5 sm:p-6">
        <div className="pointer-events-none absolute -top-24 -right-16 h-64 w-64 rounded-full bg-violet/20 blur-3xl" aria-hidden />
        <div className="relative">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="eyebrow">ClipFlow Credits</p>
              <p className="mt-2 flex items-baseline gap-2">
                <span className="text-4xl font-bold tracking-tight text-mist sm:text-5xl">
                  {wallet.available.toLocaleString()}
                </span>
                <span className="text-sm text-muted">credits available</span>
              </p>
              <p className="mt-1 text-xs text-muted">
                Used this month: <span className="font-semibold text-mist">{wallet.usedThisMonth.toLocaleString()}</span>
                <span aria-hidden> · </span>
                Next refresh: <span className="font-semibold text-mist">{localTime(wallet.nextRefresh)}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={wallet.plan === "free" ? "default" : "violet"}>{wallet.planName} plan</Badge>
              <button
                type="button"
                onClick={() => loadPage(page)}
                disabled={loading}
                className="btn btn-secondary btn-sm"
              >
                {loading ? <Spinner /> : <RefreshCw size={14} />} Refresh
              </button>
            </div>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-line bg-panel-2/50 p-3.5">
              <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-muted">Daily free credits</p>
              <p className="mt-1 text-xl font-bold text-mist">{wallet.balances.daily.toLocaleString()}</p>
              <p className="mt-0.5 text-[0.68rem] text-muted">
                Resets daily at midnight UTC · {wallet.dailyAllowance} per day
              </p>
            </div>
            <div className="rounded-xl border border-line bg-panel-2/50 p-3.5">
              <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-muted">Subscription credits</p>
              <p className="mt-1 text-xl font-bold text-mist">{wallet.balances.subscription.toLocaleString()}</p>
              <p className="mt-0.5 text-[0.68rem] text-muted">
                {wallet.hasPaidSubscription
                  ? `Resets on ${localTime(wallet.renewalDate)}`
                  : "Monthly allowance for Pro and Premium"}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-panel-2/50 p-3.5">
              <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-muted">Purchased credits</p>
              <p className="mt-1 text-xl font-bold text-mist">{wallet.balances.purchased.toLocaleString()}</p>
              <p className="mt-0.5 text-[0.68rem] text-muted">Extra packs · never reset by daily refresh</p>
            </div>
          </div>
          <p className="mt-3 text-[0.7rem] leading-relaxed text-muted">
            Spending order: daily free credits first, then subscription credits, then purchased credits.
            {!wallet.hasPaidSubscription && wallet.plan === "free" && (
              <>
                {" "}
                Daily free credits do not roll over.{" "}
                <Link href="/dashboard/subscription" className="font-semibold text-violet-soft hover:text-mist">
                  Compare plans
                </Link>
              </>
            )}
          </p>
        </div>
      </section>

      {/* BUY CREDITS */}
      <section className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
              <Coins size={16} className="text-violet-soft" /> Buy extra credits
            </h2>
            <p className="mt-1 text-xs text-muted">
              Extra credits are added to your purchased balance. They are separate from daily and subscription allowances.
            </p>
          </div>
          <Link href="/dashboard/subscription" className="btn btn-secondary btn-sm">
            <Sparkles size={14} /> Compare plans
          </Link>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {packages.map((pkg) => (
            <div key={pkg.id} className="rounded-xl border border-line bg-panel-2/50 p-4">
              <p className="text-xs font-semibold text-muted">{pkg.name}</p>
              <p className="mt-1 text-2xl font-bold tracking-tight text-mist">
                {pkg.credits.toLocaleString()}
                <span className="ml-1 text-xs font-medium text-muted">credits</span>
              </p>
              <p className="mt-1 text-sm font-semibold text-violet-soft">{pkg.priceLabel}</p>
              <button
                type="button"
                onClick={() => buy(pkg.id)}
                disabled={!paymentsEnabled || buying !== null}
                className="btn btn-primary btn-sm mt-3 w-full"
                title={paymentsEnabled ? undefined : "Paystack keys are not configured on this server"}
              >
                {buying === pkg.id ? <Spinner /> : <CreditCard size={14} />}
                {paymentsEnabled ? "Buy pack" : "Payments not configured"}
              </button>
            </div>
          ))}
        </div>
        {!paymentsEnabled && (
          <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2.5 text-xs text-amber-100">
            Credit pack checkout needs PAYSTACK_SECRET_KEY on the server. The buttons activate once it is set.
          </p>
        )}
      </section>

      {/* TRANSACTION HISTORY */}
      <section className="card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-mist">
            <Receipt size={16} className="text-violet-soft" /> Credit transaction history
          </h2>
          <span className="text-xs text-muted">{history.total.toLocaleString()} transactions</span>
        </div>
        {history.transactions.length ? (
          <div className="scroll-thin mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="text-[0.65rem] uppercase tracking-wide text-muted">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-semibold">Date</th>
                  <th className="py-2 pr-3 font-semibold">Description</th>
                  <th className="py-2 pr-3 font-semibold">Feature</th>
                  <th className="py-2 pr-3 font-semibold">Source</th>
                  <th className="py-2 pr-3 text-right font-semibold">Credits</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 text-right font-semibold">Balance</th>
                </tr>
              </thead>
              <tbody>
                {history.transactions.map((tx) => (
                  <tr key={tx.id} className="border-b border-line/50 last:border-0">
                    <td className="whitespace-nowrap py-2.5 pr-3 text-muted">{localTime(tx.created_at)}</td>
                    <td className="max-w-[240px] py-2.5 pr-3">
                      <span className="line-clamp-2 text-mist">{tx.description}</span>
                      {(tx.project_id || tx.clip_id) && (
                        <span className="mt-0.5 block font-mono text-[0.62rem] text-muted">
                          {tx.clip_id ? `clip ${tx.clip_id.slice(0, 8)}` : `project ${tx.project_id?.slice(0, 8)}`}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-muted">{tx.feature ?? "—"}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3 capitalize text-muted">{tx.source}</td>
                    <td
                      className={`whitespace-nowrap py-2.5 pr-3 text-right font-semibold ${
                        tx.amount > 0 ? "text-emerald-300" : tx.amount < 0 ? "text-red-300" : "text-muted"
                      }`}
                    >
                      {tx.amount > 0 ? "+" : ""}
                      {tx.amount}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3">
                      <Badge tone={statusTone(tx.status)}>{tx.status}</Badge>
                    </td>
                    <td className="whitespace-nowrap py-2.5 text-right text-muted">{tx.balance_after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-dashed border-line p-4 text-xs text-muted">
            No credit activity yet. Your daily credits and every generation will appear here.
          </p>
        )}
        {history.pages > 1 && (
          <div className="mt-4 flex items-center justify-between text-xs text-muted">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loading || page <= 1}
              onClick={() => loadPage(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} of {history.pages}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loading || page >= history.pages}
              onClick={() => loadPage(page + 1)}
            >
              Next <ArrowRight size={13} />
            </button>
          </div>
        )}
      </section>

      {/* PRICING TABLE */}
      <section className="card p-5 sm:p-6">
        <h2 className="text-base font-semibold text-mist">How credits are priced</h2>
        <p className="mt-1 text-xs text-muted">
          Generation cost = duration × quality tier + selected AI features, capped at the per-generation maximum.
          Your exact price is always shown before you generate.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {pricing.map((f) => (
            <div key={f.key} className="rounded-xl border border-line bg-panel-2/50 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-mist">{f.label}</p>
                <span className="text-xs font-bold text-violet-soft">
                  {f.includedInBase ? "Included" : `${f.credits} cr`}
                </span>
              </div>
              <p className="mt-1 text-[0.68rem] text-muted">
                {f.includedInBase
                  ? "Part of every generation package"
                  : f.active
                    ? `Add-on · available on ${f.plans.join(", ")}`
                    : "Pricing configured · not available in the pipeline yet"}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* PURCHASE + PAYMENT HISTORY */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="text-sm font-semibold text-mist">Credit pack purchases</h2>
          {orders.length ? (
            <ul className="mt-3 divide-y divide-line/60 text-xs">
              {orders.map((order) => (
                <li key={order.reference} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="font-semibold text-mist">+{order.credits.toLocaleString()} credits</span>
                  <span className="font-mono text-[0.62rem] break-all text-muted">{order.reference}</span>
                  <Badge tone={order.status === "success" ? "success" : order.status === "pending" ? "warning" : "default"}>
                    {order.status}
                  </Badge>
                  <span className="text-muted">{localTime(order.paid_at || order.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-muted">No credit packs purchased yet.</p>
          )}
        </section>
        <section className="card p-5">
          <h2 className="text-sm font-semibold text-mist">Subscription payments</h2>
          {payments.length ? (
            <ul className="mt-3 divide-y divide-line/60 text-xs">
              {payments.map((payment) => (
                <li key={payment.reference} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="font-mono text-[0.62rem] break-all text-muted">{payment.reference}</span>
                  <Badge tone={payment.status === "success" ? "success" : payment.status === "pending" ? "warning" : "default"}>
                    {payment.status}
                  </Badge>
                  <span className="text-muted">{localTime(payment.paid_at || payment.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-muted">No subscription payments yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}

export function CreditNotice({
  title,
  children,
  tone = "info",
}: {
  title: string;
  children: React.ReactNode;
  tone?: "info" | "success" | "warning";
}) {
  const icon =
    tone === "success" ? (
      <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-300" />
    ) : tone === "warning" ? (
      <TriangleAlert size={16} className="mt-0.5 shrink-0 text-amber-200" />
    ) : (
      <Loader2 size={16} className="mt-0.5 shrink-0 animate-spin" />
    );
  return (
    <div className="card flex items-start gap-3 p-4 text-xs leading-relaxed">
      {icon}
      <div>
        <p className="font-semibold text-mist">{title}</p>
        <div className="mt-0.5 text-muted">{children}</div>
      </div>
    </div>
  );
}
