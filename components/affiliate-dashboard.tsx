"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  Clock,
  Copy,
  Link2,
  Mail,
  Share2,
  Users,
  Wallet,
} from "lucide-react";
import { Badge, cx } from "./ui";
import { useToast } from "./toast";

type Wallet = {
  currency: string;
  pending_minor: number;
  available_minor: number;
  total_earned_minor: number;
  reversed_minor: number;
};

type ReferralRow = {
  id: string;
  code: string;
  date: string;
  joinedAt: string;
  user: string;
  plan: string;
  rewardMinor: number;
  currency: string;
  status: string | null;
};

type WithdrawalRow = {
  id: string;
  amount_minor: number;
  currency: string;
  method: string;
  destination: string;
  status: string;
  reason: string | null;
  payout_reference: string | null;
  created_at: string;
  paid_at: string | null;
};

type CommissionRow = {
  id: string;
  payment_reference: string;
  amount_minor: number;
  currency: string;
  kind: string;
  status: string;
  flagged_reason: string | null;
  available_at: string;
  created_at: string;
};

export type AffiliateDashboardData = {
  affiliate: { code: string; status: string; link: string };
  settings: {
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
  wallets: Wallet[];
  stats: {
    referrals: number;
    signups: number;
    paying: number;
    conversionRate: number;
  };
  referrals: ReferralRow[];
  pagination: { page: number; pageSize: number; hasMore: boolean };
  withdrawals: WithdrawalRow[];
  recentCommissions: CommissionRow[];
};

const METHOD_LABELS: Record<string, string> = {
  bank_transfer: "Bank transfer",
  paystack_transfer: "Paystack transfer",
  other: "Other",
};

function money(minor: number, currency: string) {
  const value = minor / 100;
  const code = (currency || "NGN").toUpperCase();
  try {
    return new Intl.NumberFormat(code === "NGN" ? "en-NG" : "en-US", {
      style: "currency",
      currency: code,
      maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return `${code} ${value.toLocaleString("en-US")}`;
  }
}

function shortDate(iso: string | null | undefined) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function statusTone(status: string | null): "success" | "warning" | "danger" | "default" {
  if (!status) return "default";
  if (status === "approved" || status === "paid") return "success";
  if (status === "pending" || status === "flagged") return "warning";
  if (status === "reversed" || status === "rejected") return "danger";
  return "default";
}

export function AffiliateDashboard({ data }: { data: AffiliateDashboardData }) {
  const router = useRouter();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [currency, setCurrency] = useState(
    data.settings.payoutCurrency in data.settings.minWithdrawal
      ? data.settings.payoutCurrency
      : (Object.keys(data.settings.minWithdrawal)[0] ?? "NGN"),
  );
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState(data.settings.payoutMethods[0] ?? "bank_transfer");
  const [destination, setDestination] = useState("");

  const link = useMemo(() => {
    if (!origin) return data.affiliate.link;
    return `${origin}/signup?ref=${encodeURIComponent(data.affiliate.code)}`;
  }, [origin, data.affiliate.code, data.affiliate.link]);

  const shareText = encodeURIComponent(
    "Try ClipFlow — turn long videos into short, captioned clips with AI.",
  );
  const shareUrl = encodeURIComponent(link);

  const wallets = data.wallets;
  const totals = wallets.reduce(
    (acc, wallet) => {
      acc.pending += wallet.pending_minor;
      acc.available += wallet.available_minor;
      acc.earned += wallet.total_earned_minor;
      acc.reversed += wallet.reversed_minor;
      return acc;
    },
    { pending: 0, available: 0, earned: 0, reversed: 0 },
  );
  const primaryCurrency =
    wallets.find((w) => w.available_minor > 0 || w.total_earned_minor > 0)?.currency ??
    data.settings.payoutCurrency;
  const primaryWallet = wallets.find((w) => w.currency === primaryCurrency);
  const minForCurrency = data.settings.minWithdrawal[currency] ?? 0;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.push({ title: "Link copied", tone: "success" });
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.push({ title: "Could not copy", description: "Long-press the link to copy it.", tone: "error" });
    }
  }

  function mountOrigin(node: HTMLInputElement | null) {
    if (node && !origin) setOrigin(window.location.origin);
  }

  async function submitWithdrawal(event: React.FormEvent) {
    event.preventDefault();
    setWithdrawing(true);
    try {
      const minor = Math.round(Number(amount) * 100);
      const res = await fetch("/api/affiliate/withdrawals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: minor, currency, method, destination }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || "Could not submit the request.");
      toast.push({ title: "Withdrawal requested", description: "An administrator will review it.", tone: "success" });
      setAmount("");
      setDestination("");
      router.refresh();
    } catch (error) {
      toast.push({
        title: "Request failed",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setWithdrawing(false);
    }
  }

  const ratePercent = data.settings.commissionRateBps / 100;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Affiliate programme</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Refer creators. Earn rewards.</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Share your link. When someone signs up and pays for Pro, you earn{" "}
            <span className="font-semibold text-mist">{ratePercent}%</span>{" "}
            {data.settings.commissionType === "recurring"
              ? `for up to ${data.settings.commissionDurationMonths} months`
              : "on their first payment"}
            . Commissions stay pending for {data.settings.validationPeriodDays} days before they can be withdrawn.
          </p>
        </div>
        <Badge tone={data.affiliate.status === "active" ? "success" : "danger"}>
          {data.affiliate.status === "active" ? "Active" : "Suspended"}
        </Badge>
      </div>

      {/* Referral link */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
            <Link2 size={15} className="text-violet-soft" /> Your referral link
          </h2>
          <span className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 font-mono text-xs font-semibold text-mist">
            {data.affiliate.code}
          </span>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            ref={mountOrigin}
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            className="input min-w-0 flex-1 font-mono text-xs"
            aria-label="Referral link"
          />
          <button type="button" onClick={copy} className="btn btn-primary btn-sm shrink-0">
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <a
            href={`https://wa.me/?text=${shareText}%20${shareUrl}`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            <Share2 size={14} /> WhatsApp
          </a>
          <a
            href={`https://www.facebook.com/sharer/sharer.php?u=${shareUrl}`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            <Share2 size={14} /> Facebook
          </a>
          <a
            href={`https://twitter.com/intent/tweet?text=${shareText}&url=${shareUrl}`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            <Share2 size={14} /> X
          </a>
          <a
            href={`https://t.me/share/url?url=${shareUrl}&text=${shareText}`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            <Share2 size={14} /> Telegram
          </a>
          <a
            href={`mailto:?subject=Try%20ClipFlow&body=${shareText}%20${shareUrl}`}
            className="btn btn-secondary btn-sm"
          >
            <Mail size={14} /> Email
          </a>
        </div>
        <p className="helper mt-2">
          Attribution lasts {data.settings.attributionDays} days. Self-referrals are not allowed.
        </p>
      </div>

      {/* Overview */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat icon={<Users size={14} />} label="Total referrals" value={String(data.stats.referrals)} />
        <Stat label="Successful sign-ups" value={String(data.stats.signups)} />
        <Stat label="Paying customers" value={String(data.stats.paying)} />
        <Stat label="Conversion rate" value={`${data.stats.conversionRate}%`} />
        <Stat icon={<Clock size={14} />} label="Pending" value={money(totals.pending, primaryCurrency)} />
        <Stat
          icon={<Wallet size={14} />}
          label="Available"
          value={money(totals.available, primaryCurrency)}
          highlight
        />
      </div>

      {/* Earnings */}
      <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="card p-5">
          <h2 className="text-sm font-semibold text-mist">Earnings</h2>
          {wallets.length === 0 ? (
            <p className="mt-2 text-xs text-muted">No earnings yet. Share your link to get started.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[0.68rem] uppercase tracking-wide text-muted">
                  <tr>
                    <th className="pb-2 font-semibold">Currency</th>
                    <th className="pb-2 font-semibold">Pending</th>
                    <th className="pb-2 font-semibold">Available</th>
                    <th className="pb-2 font-semibold">Total earned</th>
                    <th className="pb-2 font-semibold">Reversed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {wallets.map((wallet) => (
                    <tr key={wallet.currency}>
                      <td className="py-2 font-semibold text-mist">{wallet.currency}</td>
                      <td className="py-2 text-muted">{money(wallet.pending_minor, wallet.currency)}</td>
                      <td className="py-2 font-semibold text-mist">
                        {money(wallet.available_minor, wallet.currency)}
                      </td>
                      <td className="py-2 text-muted">{money(wallet.total_earned_minor, wallet.currency)}</td>
                      <td className="py-2 text-muted">{money(wallet.reversed_minor, wallet.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 grid gap-2 rounded-xl border border-line/70 bg-panel-2/40 p-3 text-[0.68rem] leading-relaxed text-muted sm:grid-cols-2">
            <p>
              <span className="font-semibold text-mist">First payment:</span>{" "}
              {data.settings.firstPaymentEnabled ? `${data.settings.firstPaymentRateBps / 100}%` : "off"}
              {data.settings.fixedRewardMinor > 0
                ? ` + ${money(data.settings.fixedRewardMinor, data.settings.payoutCurrency)} fixed bonus`
                : ""}
            </p>
            <p>
              <span className="font-semibold text-mist">Renewals:</span>{" "}
              {data.settings.recurringEnabled && data.settings.commissionType === "recurring"
                ? `${data.settings.recurringRateBps / 100}% for ${data.settings.commissionDurationMonths} months`
                : "off"}
            </p>
            <p>
              <span className="font-semibold text-mist">Credit reward:</span>{" "}
              {data.settings.creditReward > 0
                ? `${data.settings.creditReward} credits on the first payment`
                : "not set"}
            </p>
            <p>
              <span className="font-semibold text-mist">Refunded payment:</span> commission is reversed.
            </p>
          </div>
        </div>

        {/* Withdrawal */}
        <div className="card p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
            <Wallet size={15} className="text-violet-soft" /> Request a withdrawal
          </h2>
          <p className="mt-1 text-xs text-muted">
            Available:{" "}
            <span className="font-semibold text-mist">
              {money(primaryWallet?.available_minor ?? 0, primaryCurrency)}
            </span>
            {minForCurrency > 0 ? ` · minimum ${money(minForCurrency, currency)}` : ""}
          </p>
          <form onSubmit={submitWithdrawal} className="mt-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label" htmlFor="wd-currency">Currency</label>
                <select
                  id="wd-currency"
                  className="select"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  {Object.keys(data.settings.minWithdrawal).map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="wd-amount">Amount ({currency})</label>
                <input
                  id="wd-amount"
                  type="number"
                  min={0}
                  step="0.01"
                  className="input"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder={String((minForCurrency || 0) / 100)}
                  required
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="wd-method">Payout method</label>
              <select
                id="wd-method"
                className="select"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                {data.settings.payoutMethods.map((id) => (
                  <option key={id} value={id}>{METHOD_LABELS[id] ?? id}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="wd-destination">Payout details</label>
              <textarea
                id="wd-destination"
                className="textarea text-xs"
                rows={2}
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="Bank name, account name and account number"
                required
              />
              <p className="helper mt-1">Only administrators can see these details.</p>
            </div>
            <button type="submit" className="btn btn-primary btn-sm w-full" disabled={withdrawing}>
              {withdrawing ? "Submitting…" : "Request withdrawal"}
            </button>
          </form>
        </div>
      </div>

      {/* Referral history */}
      <div className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Referral history</h2>
        {data.referrals.length === 0 ? (
          <p className="mt-2 text-xs text-muted">No referrals yet. Share your link to start earning.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-xs">
              <thead className="text-[0.68rem] uppercase tracking-wide text-muted">
                <tr>
                  <th className="pb-2 font-semibold">User</th>
                  <th className="pb-2 font-semibold">Date</th>
                  <th className="pb-2 font-semibold">Plan</th>
                  <th className="pb-2 font-semibold">Reward</th>
                  <th className="pb-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {data.referrals.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2.5 font-mono text-[0.68rem] text-mist">{row.user}</td>
                    <td className="py-2.5 text-muted">{shortDate(row.date)}</td>
                    <td className="py-2.5">
                      <Badge tone={row.plan === "pro" ? "violet" : "default"}>{row.plan}</Badge>
                    </td>
                    <td className="py-2.5 text-mist">{money(row.rewardMinor, row.currency)}</td>
                    <td className="py-2.5">
                      <Badge tone={statusTone(row.status)}>{row.status ?? "signed up"}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(data.pagination.page > 1 || data.pagination.hasMore) && (
          <div className="mt-3 flex items-center justify-between text-xs">
            <Link
              href={`/dashboard/affiliate?page=${Math.max(1, data.pagination.page - 1)}`}
              className={cx("btn btn-ghost btn-sm", data.pagination.page <= 1 && "pointer-events-none opacity-40")}
            >
              Previous
            </Link>
            <span className="text-muted">Page {data.pagination.page}</span>
            <Link
              href={`/dashboard/affiliate?page=${data.pagination.page + 1}`}
              className={cx("btn btn-ghost btn-sm", !data.pagination.hasMore && "pointer-events-none opacity-40")}
            >
              Next <ArrowRight size={13} />
            </Link>
          </div>
        )}
      </div>

      {/* Withdrawals */}
      <div className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Withdrawal requests</h2>
        {data.withdrawals.length === 0 ? (
          <p className="mt-2 text-xs text-muted">No withdrawal requests yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line/70 text-xs">
            {data.withdrawals.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="font-semibold text-mist">{money(row.amount_minor, row.currency)}</span>
                <span className="text-muted">{METHOD_LABELS[row.method] ?? row.method}</span>
                <Badge tone={statusTone(row.status)}>{row.status}</Badge>
                <span className="text-muted">{shortDate(row.created_at)}</span>
                {row.reason && <span className="w-full text-[0.68rem] text-muted">Note: {row.reason}</span>}
                {row.payout_reference && (
                  <span className="w-full font-mono text-[0.65rem] text-muted">
                    Payout ref: {row.payout_reference}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  highlight,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className={cx("card p-3.5", highlight && "border-violet/40")}>
      <p className="flex items-center gap-1.5 text-[0.65rem] font-semibold uppercase tracking-wide text-muted">
        {icon}
        {label}
      </p>
      <p className="mt-1.5 text-base font-extrabold text-mist sm:text-lg">{value}</p>
    </div>
  );
}
