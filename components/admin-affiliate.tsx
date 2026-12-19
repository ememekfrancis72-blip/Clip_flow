"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Search, Settings2, ShieldAlert, Wallet } from "lucide-react";
import { Badge, cx } from "./ui";
import { GlassSelect } from "./glass";
import { useToast } from "./toast";

type Row = Record<string, unknown>;

type Settings = {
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

export type AdminAffiliateData = {
  settings: Settings;
  affiliates: Row[];
  withdrawals: Row[];
  commissions: Row[];
  auditLogs: Row[];
};

function text(row: Row, key: string, fallback = "") {
  const value = row[key];
  return value === null || value === undefined ? fallback : String(value);
}
function number(row: Row, key: string) {
  return Number(row[key]) || 0;
}
function money(minor: number, currency: string) {
  const value = minor / 100;
  try {
    return new Intl.NumberFormat((currency || "NGN") === "NGN" ? "en-NG" : "en-US", {
      style: "currency",
      currency: (currency || "NGN").toUpperCase(),
      maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toLocaleString("en-US")}`;
  }
}
function shortDate(iso: string) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
function tone(status: string): "success" | "warning" | "danger" | "default" {
  if (status === "active" || status === "approved" || status === "paid") return "success";
  if (status === "pending" || status === "flagged") return "warning";
  if (status === "reversed" || status === "rejected" || status === "suspended") return "danger";
  return "default";
}

export function AdminAffiliatePanel({ data }: { data: AdminAffiliateData }) {
  const router = useRouter();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const s = data.settings;
  const [form, setForm] = useState({
    enabled: s.enabled,
    commissionType: s.commissionType,
    firstPaymentEnabled: s.firstPaymentEnabled,
    recurringEnabled: s.recurringEnabled,
    firstPercent: s.firstPaymentRateBps / 100,
    recurringPercent: s.recurringRateBps / 100,
    durationMonths: s.commissionDurationMonths,
    fixedReward: s.fixedRewardMinor / 100,
    creditReward: s.creditReward,
    attributionDays: s.attributionDays,
    validationDays: s.validationPeriodDays,
    payoutCurrency: s.payoutCurrency,
    minGNgn: (s.minWithdrawal.NGN ?? 0) / 100,
    minUsd: (s.minWithdrawal.USD ?? 0) / 100,
    methods: s.payoutMethods,
  });

  const filteredAffiliates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return data.affiliates;
    return data.affiliates.filter((row) =>
      `${text(row, "email")} ${text(row, "name")} ${text(row, "referral_code")}`
        .toLowerCase()
        .includes(q),
    );
  }, [data.affiliates, query]);

  async function call(key: string, url: string, method: string, body: unknown) {
    setBusy(key);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Request failed.");
      toast.push({ title: "Saved", tone: "success" });
      router.refresh();
    } catch (error) {
      toast.push({
        title: "Action failed",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setBusy(null);
    }
  }

  async function saveSettings(event: React.FormEvent) {
    event.preventDefault();
    await call("settings", "/api/admin/affiliate/settings", "PATCH", {
      enabled: form.enabled,
      commissionType: form.commissionType,
      firstPaymentEnabled: form.firstPaymentEnabled,
      recurringEnabled: form.recurringEnabled,
      commissionRateBps: Math.round(Number(form.firstPercent) * 100),
      firstPaymentRateBps: Math.round(Number(form.firstPercent) * 100),
      recurringRateBps: Math.round(Number(form.recurringPercent) * 100),
      commissionDurationMonths: Math.round(Number(form.durationMonths)),
      fixedRewardMinor: Math.round(Number(form.fixedReward) * 100),
      creditReward: Math.round(Number(form.creditReward)),
      attributionDays: Math.round(Number(form.attributionDays)),
      validationPeriodDays: Math.round(Number(form.validationDays)),
      payoutCurrency: form.payoutCurrency.toUpperCase(),
      minWithdrawal: {
        NGN: Math.round(Number(form.minGNgn) * 100),
        USD: Math.round(Number(form.minUsd) * 100),
      },
      payoutMethods: form.methods,
    });
  }

  async function reviewWithdrawal(row: Row, action: "approve" | "reject" | "paid") {
    const id = text(row, "id");
    let reason: string | undefined;
    let payoutReference: string | undefined;
    if (action === "reject") {
      reason = window.prompt("Reason for rejecting this request?") ?? undefined;
      if (!reason) return;
    }
    if (action === "paid") {
      payoutReference = window.prompt("Payout reference (bank transfer ID / receipt):") ?? undefined;
      if (!payoutReference) return;
    }
    await call(`wd:${id}`, "/api/admin/affiliate/withdrawals", "POST", {
      id,
      action,
      reason,
      payoutReference,
    });
  }

  async function toggleAffiliate(row: Row) {
    const userId = text(row, "user_id");
    const next = text(row, "status") === "active" ? "suspended" : "active";
    await call(`aff:${userId}`, "/api/admin/affiliate/affiliates", "PATCH", { userId, status: next });
  }

  async function reverseCommission(row: Row) {
    const id = text(row, "id");
    const reason = window.prompt("Reason for reversing this commission?") ?? "Administrator review";
    await call(`com:${id}`, "/api/admin/affiliate/commissions", "POST", { id, reason });
  }

  const input = "input";
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Administration</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Affiliate management</h1>
          <p className="mt-1 text-sm text-muted">
            Configure rewards, review withdrawals and audit commissions.
          </p>
        </div>
        <a href="/api/admin/affiliate/export" className="btn btn-secondary btn-sm">
          <Download size={14} /> Export CSV
        </a>
      </div>

      {/* Settings */}
      <form onSubmit={saveSettings} className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <Settings2 size={15} className="text-violet-soft" /> Programme settings
        </h2>
        <p className="mt-1 text-xs text-muted">
          Changes apply immediately and to future payments only. Commission is stored in minor units
          and calculated on the server with integer maths.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex items-center gap-2 text-xs font-semibold text-mist">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="h-4 w-4 accent-violet-500"
            />
            Programme enabled
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold text-mist">
            <input
              type="checkbox"
              checked={form.firstPaymentEnabled}
              onChange={(e) => setForm({ ...form, firstPaymentEnabled: e.target.checked })}
              className="h-4 w-4 accent-violet-500"
            />
            First-payment commission
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold text-mist">
            <input
              type="checkbox"
              checked={form.recurringEnabled}
              onChange={(e) => setForm({ ...form, recurringEnabled: e.target.checked })}
              className="h-4 w-4 accent-violet-500"
            />
            Recurring commission
          </label>
          <div>
            <label className="label" htmlFor="commission-type">Commission type</label>
            <GlassSelect
              id="commission-type"
              value={form.commissionType}
              options={[
                { value: "recurring", label: "Recurring" },
                { value: "first_only", label: "First payment only" },
              ]}
              onChange={(value) =>
                setForm({ ...form, commissionType: value as "first_only" | "recurring" })
              }
            />
          </div>
          <Field label="First-payment rate (%)">
            <input
              type="number"
              min={0}
              max={100}
              step="0.1"
              className={input}
              value={form.firstPercent}
              onChange={(e) => setForm({ ...form, firstPercent: Number(e.target.value) })}
            />
          </Field>
          <Field label="Recurring rate (%)">
            <input
              type="number"
              min={0}
              max={100}
              step="0.1"
              className={input}
              value={form.recurringPercent}
              onChange={(e) => setForm({ ...form, recurringPercent: Number(e.target.value) })}
            />
          </Field>
          <Field label="Commission duration (months)">
            <input
              type="number"
              min={0}
              className={input}
              value={form.durationMonths}
              onChange={(e) => setForm({ ...form, durationMonths: Number(e.target.value) })}
            />
          </Field>
          <Field label="Fixed reward (major units)">
            <input
              type="number"
              min={0}
              step="0.01"
              className={input}
              value={form.fixedReward}
              onChange={(e) => setForm({ ...form, fixedReward: Number(e.target.value) })}
            />
          </Field>
          <Field label="Credit reward (credits)">
            <input
              type="number"
              min={0}
              className={input}
              value={form.creditReward}
              onChange={(e) => setForm({ ...form, creditReward: Number(e.target.value) })}
            />
          </Field>
          <Field label="Attribution window (days)">
            <input
              type="number"
              min={1}
              max={365}
              className={input}
              value={form.attributionDays}
              onChange={(e) => setForm({ ...form, attributionDays: Number(e.target.value) })}
            />
          </Field>
          <Field label="Pending validation (days)">
            <input
              type="number"
              min={0}
              max={180}
              className={input}
              value={form.validationDays}
              onChange={(e) => setForm({ ...form, validationDays: Number(e.target.value) })}
            />
          </Field>
          <Field label="Payout currency">
            <input
              className={input}
              value={form.payoutCurrency}
              onChange={(e) => setForm({ ...form, payoutCurrency: e.target.value })}
            />
          </Field>
          <Field label="Minimum withdrawal (NGN)">
            <input
              type="number"
              min={0}
              step="0.01"
              className={input}
              value={form.minGNgn}
              onChange={(e) => setForm({ ...form, minGNgn: Number(e.target.value) })}
            />
          </Field>
          <Field label="Minimum withdrawal (USD)">
            <input
              type="number"
              min={0}
              step="0.01"
              className={input}
              value={form.minUsd}
              onChange={(e) => setForm({ ...form, minUsd: Number(e.target.value) })}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          {["bank_transfer", "paystack_transfer", "other"].map((method) => (
            <label key={method} className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={form.methods.includes(method)}
                onChange={(e) =>
                  setForm({
                    ...form,
                    methods: e.target.checked
                      ? [...form.methods, method]
                      : form.methods.filter((m) => m !== method),
                  })
                }
                className="h-4 w-4 accent-violet-500"
              />
              {method.replace("_", " ")}
            </label>
          ))}
        </div>
        <button
          type="submit"
          className="btn btn-primary btn-sm mt-4"
          disabled={busy === "settings"}
        >
          {busy === "settings" ? "Saving…" : "Save settings"}
        </button>
      </form>

      {/* Affiliates */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-mist">Affiliates</h2>
          <div className="relative w-full sm:w-64">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="input pl-8 text-xs"
              placeholder="Search email or code"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search affiliates"
            />
          </div>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-[0.66rem] uppercase tracking-wide text-muted">
              <tr>
                <th className="pb-2 font-semibold">Affiliate</th>
                <th className="pb-2 font-semibold">Code</th>
                <th className="pb-2 font-semibold">Referrals</th>
                <th className="pb-2 font-semibold">Paying</th>
                <th className="pb-2 font-semibold">Earned</th>
                <th className="pb-2 font-semibold">Available</th>
                <th className="pb-2 font-semibold">Status</th>
                <th className="pb-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {filteredAffiliates.map((row) => (
                <tr key={text(row, "user_id")}>
                  <td className="py-2.5">
                    <p className="font-semibold text-mist">{text(row, "name") || "—"}</p>
                    <p className="text-[0.66rem] text-muted">{text(row, "email")}</p>
                  </td>
                  <td className="py-2.5 font-mono text-[0.68rem] text-mist">
                    {text(row, "referral_code")}
                  </td>
                  <td className="py-2.5 text-muted">{number(row, "referrals")}</td>
                  <td className="py-2.5 text-muted">{number(row, "paying")}</td>
                  <td className="py-2.5 text-mist">
                    {money(number(row, "earned_minor"), s.payoutCurrency)}
                  </td>
                  <td className="py-2.5 text-mist">
                    {money(number(row, "available_minor"), s.payoutCurrency)}
                  </td>
                  <td className="py-2.5">
                    <Badge tone={tone(text(row, "status"))}>{text(row, "status")}</Badge>
                  </td>
                  <td className="py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleAffiliate(row)}
                      disabled={busy === `aff:${text(row, "user_id")}`}
                      className="btn btn-ghost btn-sm"
                    >
                      {text(row, "status") === "active" ? "Suspend" : "Activate"}
                    </button>
                  </td>
                </tr>
              ))}
              {filteredAffiliates.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-4 text-center text-muted">
                    No affiliates found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Withdrawals */}
      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <Wallet size={15} className="text-violet-soft" /> Withdrawal requests
        </h2>
        {data.withdrawals.length === 0 ? (
          <p className="mt-2 text-xs text-muted">No withdrawal requests yet.</p>
        ) : (
          <div className="mt-3 space-y-2">
            {data.withdrawals.map((row) => {
              const status = text(row, "status");
              const id = text(row, "id");
              return (
                <div
                  key={id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 bg-panel-2/30 p-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-mist">
                      {money(number(row, "amount_minor"), text(row, "currency"))} ·{" "}
                      {text(row, "method").replace("_", " ")}
                    </p>
                    <p className="text-[0.66rem] text-muted">
                      {text(row, "email")} · {shortDate(text(row, "created_at"))}
                    </p>
                    <p className="mt-1 break-words text-[0.68rem] text-muted">
                      Payout to: {text(row, "destination")}
                    </p>
                    {text(row, "payout_reference") && (
                      <p className="font-mono text-[0.64rem] text-muted">
                        Ref: {text(row, "payout_reference")}
                      </p>
                    )}
                    {text(row, "reason") && (
                      <p className="text-[0.66rem] text-muted">Note: {text(row, "reason")}</p>
                    )}
                  </div>
                  <Badge tone={tone(status)}>{status}</Badge>
                  <div className="flex flex-wrap gap-1.5">
                    {status === "pending" && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy === `wd:${id}`}
                        onClick={() => reviewWithdrawal(row, "approve")}
                      >
                        Approve
                      </button>
                    )}
                    {(status === "pending" || status === "approved") && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy === `wd:${id}`}
                        onClick={() => reviewWithdrawal(row, "reject")}
                      >
                        Reject
                      </button>
                    )}
                    {(status === "approved" || status === "pending") && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy === `wd:${id}`}
                        onClick={() => reviewWithdrawal(row, "paid")}
                      >
                        Mark paid
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Commissions */}
      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <ShieldAlert size={15} className="text-violet-soft" /> Commission ledger
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="text-[0.66rem] uppercase tracking-wide text-muted">
              <tr>
                <th className="pb-2 font-semibold">Affiliate</th>
                <th className="pb-2 font-semibold">Referred</th>
                <th className="pb-2 font-semibold">Payment ref</th>
                <th className="pb-2 font-semibold">Amount</th>
                <th className="pb-2 font-semibold">Status</th>
                <th className="pb-2 font-semibold">Available at</th>
                <th className="pb-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {data.commissions.map((row) => {
                const id = text(row, "id");
                const status = text(row, "status");
                return (
                  <tr key={id}>
                    <td className="py-2.5 text-mist">{text(row, "affiliate_email")}</td>
                    <td className="py-2.5 text-muted">{text(row, "referred_email")}</td>
                    <td className="max-w-[160px] truncate py-2.5 font-mono text-[0.64rem] text-muted">
                      {text(row, "payment_reference")}
                    </td>
                    <td className="py-2.5 text-mist">
                      {money(number(row, "amount_minor"), text(row, "currency"))}
                    </td>
                    <td className="py-2.5">
                      <Badge tone={tone(status)}>{status}</Badge>
                      {text(row, "flagged_reason") && (
                        <p className="mt-1 text-[0.62rem] text-amber-200">
                          {text(row, "flagged_reason").replaceAll("_", " ")}
                        </p>
                      )}
                    </td>
                    <td className="py-2.5 text-muted">{shortDate(text(row, "available_at"))}</td>
                    <td className="py-2.5 text-right">
                      {status !== "reversed" && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy === `com:${id}`}
                          onClick={() => reverseCommission(row)}
                        >
                          Reverse
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {data.commissions.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-muted">
                    No commissions yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Audit */}
      {data.auditLogs.length > 0 && (
        <div className="card p-5">
          <h2 className="text-sm font-semibold text-mist">Recent audit log</h2>
          <ul className="mt-3 divide-y divide-line/70 text-[0.68rem]">
            {data.auditLogs.slice(0, 12).map((row) => (
              <li key={text(row, "id")} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-semibold text-mist">{text(row, "action")}</span>
                <span className="text-muted">{text(row, "target")}</span>
                <span className="text-muted">{shortDate(text(row, "created_at"))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="label">{label}</span>
      {children}
    </div>
  );
}

/* keeps cx import used if class helpers change later */
void cx;
