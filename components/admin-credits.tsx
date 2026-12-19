"use client";

import { useMemo, useState } from "react";
import { GlassSelect } from "@/components/glass";
import {
  Activity,
  BarChart3,
  Coins,
  Package,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import { Badge, Spinner } from "./ui";
import { useToast } from "./toast";

type AnyRecord = Record<string, unknown>;
type Overview = {
  settings: AnyRecord;
  packages: Array<AnyRecord>;
  wallets: Array<AnyRecord>;
  transactions: Array<AnyRecord>;
  reservations: Array<AnyRecord>;
  auditLogs: Array<AnyRecord>;
  analytics: AnyRecord;
};

type TabId = "overview" | "plans" | "pricing" | "features" | "spending" | "packages" | "users" | "logs";

const TABS: Array<{ id: TabId; label: string; icon: typeof BarChart3 }> = [
  { id: "overview", label: "Overview", icon: BarChart3 },
  { id: "plans", label: "Allowances & plans", icon: SlidersHorizontal },
  { id: "pricing", label: "Generation pricing", icon: Coins },
  { id: "features", label: "Features & quality", icon: Settings2 },
  { id: "spending", label: "Debit / refund policy", icon: ShieldCheck },
  { id: "packages", label: "Credit packs", icon: Package },
  { id: "users", label: "Users & adjustments", icon: Users },
  { id: "logs", label: "Activity & audit", icon: Activity },
];

const planList = ["free", "pro", "premium"] as const;

function fmt(n: unknown) {
  return Number(n ?? 0).toLocaleString();
}

function when(v: unknown) {
  if (!v) return "—";
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function NumInput({
  label,
  value,
  onChange,
  hint,
  min,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  hint?: string;
  min?: number;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        type="number"
        className="input"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        onChange={(e) => onChange(Math.round(Number(e.target.value) || 0))}
      />
      {hint && <span className="helper mt-1 block">{hint}</span>}
    </label>
  );
}

function TextInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-mist">
      <input type="checkbox" className="h-4 w-4 accent-violet-500" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function PlanChecks({ plans, onChange }: { plans: string[]; onChange: (p: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-3">
      {planList.map((p) => (
        <Toggle
          key={p}
          label={p}
          checked={plans.includes(p)}
          onChange={(on) => onChange(on ? [...new Set([...plans, p])] : plans.filter((x) => x !== p))}
        />
      ))}
    </div>
  );
}

export function AdminCreditsPanel({ initial }: { initial: Overview }) {
  const toast = useToast();
  const [tab, setTab] = useState<TabId>("overview");
  const [data, setData] = useState(initial);
  const [settings, setSettings] = useState<AnyRecord>(() => JSON.parse(JSON.stringify(initial.settings)) as AnyRecord);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const cfg = settings as {
    allowances: { freeDaily: number; proMonthly: number; premiumMonthly: number };
    maxGenerationCost: number;
    planMaxGeneration: Record<string, number>;
    subscriptionPeriodDays: number;
    planPrices: { currency: string; proMinor: number; premiumMinor: number };
    qualityBase: Record<string, Array<{ seconds: number; credits: number }>>;
    resolutionMultipliers: Record<string, number>;
    qualities: Array<{ id: string; label: string; plans: string[]; available: boolean }>;
    features: Array<{ key: string; label: string; credits: number; plans: string[]; includedInBase: boolean; available: boolean }>;
    spendingPriority: string[];
    upgradePolicy: string;
    refundPolicy: { failed: string; partialSuccess: string; cancelled: string };
    purchaseExpiryDays: number;
    abandonedReservationMinutes: number;
  };

  const [adjust, setAdjust] = useState({ userId: "", source: "purchased", amount: 0, reason: "" });
  const [adjusting, setAdjusting] = useState(false);
  const [pkgForm, setPkgForm] = useState({ id: "", name: "", credits: 500, priceMajor: 7500, currency: "NGN", active: true, sort: 0 });
  const [pkgBusy, setPkgBusy] = useState(false);

  const a = data.analytics;
  const walletUsers = useMemo(() => data.wallets.map((w) => ({ id: String(w.user_id), email: String(w.email ?? ""), name: String(w.name ?? "") })), [data.wallets]);

  function edit(mutator: (draft: typeof cfg) => void) {
    setSettings((prev) => {
      const draft = JSON.parse(JSON.stringify(prev)) as typeof cfg;
      mutator(draft);
      return draft as unknown as AnyRecord;
    });
    setDirty(true);
  }

  async function reload() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/admin/credits", { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as Partial<Overview> & { error?: string };
      if (!res.ok || !json.settings) throw new Error(json.error || "Could not load credit data.");
      const next = json as Overview;
      setData(next);
      setSettings(JSON.parse(JSON.stringify(next.settings)) as AnyRecord);
      setDirty(false);
    } catch (e) {
      toast.push({ title: "Refresh failed", description: e instanceof Error ? e.message : undefined, tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }

  async function post(body: AnyRecord) {
    const res = await fetch("/api/admin/credits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as AnyRecord & { error?: string };
    if (!res.ok) throw new Error(json.error || "Request failed.");
    return json;
  }

  async function saveSettings() {
    setSaving(true);
    try {
      await post({ action: "save_settings", settings });
      toast.push({ title: "Credit settings saved", description: "New prices and allowances apply to the next request.", tone: "success" });
      setDirty(false);
      await reload();
    } catch (e) {
      toast.push({ title: "Save failed", description: e instanceof Error ? e.message : undefined, tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function saveAdjust() {
    setAdjusting(true);
    try {
      await post({ action: "adjust", ...adjust });
      toast.push({ title: "Adjustment recorded", description: `${adjust.amount > 0 ? "+" : ""}${adjust.amount} credits (${adjust.source}).`, tone: "success" });
      setAdjust({ userId: "", source: adjust.source, amount: 0, reason: "" });
      await reload();
    } catch (e) {
      toast.push({ title: "Adjustment failed", description: e instanceof Error ? e.message : undefined, tone: "error" });
    } finally {
      setAdjusting(false);
    }
  }

  async function savePackage() {
    setPkgBusy(true);
    try {
      await post({
        action: "save_package",
        package: {
          id: pkgForm.id || undefined,
          name: pkgForm.name,
          credits: pkgForm.credits,
          priceMinor: Math.round(pkgForm.priceMajor * 100),
          currency: pkgForm.currency,
          active: pkgForm.active,
          sort: pkgForm.sort,
        },
      });
      toast.push({ title: "Credit pack saved", tone: "success" });
      setPkgForm({ id: "", name: "", credits: 500, priceMajor: 7500, currency: "NGN", active: true, sort: 0 });
      await reload();
    } catch (e) {
      toast.push({ title: "Could not save pack", description: e instanceof Error ? e.message : undefined, tone: "error" });
    } finally {
      setPkgBusy(false);
    }
  }

  async function removePackage(id: string) {
    if (!window.confirm("Remove this credit pack? Existing purchases stay in the ledger.")) return;
    setPkgBusy(true);
    try {
      await post({ action: "delete_package", id });
      toast.push({ title: "Credit pack removed", tone: "success" });
      await reload();
    } catch (e) {
      toast.push({ title: "Could not remove pack", description: e instanceof Error ? e.message : undefined, tone: "error" });
    } finally {
      setPkgBusy(false);
    }
  }

  function movePriority(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= cfg.spendingPriority.length) return;
    edit((d) => {
      const arr = [...d.spendingPriority];
      [arr[index], arr[next]] = [arr[next], arr[index]];
      d.spendingPriority = arr;
    });
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Admin</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Credit management</h1>
          <p className="mt-1 text-sm text-muted">
            Every allowance, price and policy below is live server configuration. Nothing is hardcoded in the app.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={reload} disabled={refreshing} className="btn btn-secondary btn-sm">
            {refreshing ? <Spinner /> : <RefreshCw size={14} />} Refresh
          </button>
          <button type="button" onClick={saveSettings} disabled={saving || !dirty} className="btn btn-primary btn-sm">
            {saving ? <Spinner /> : <Save size={14} />} {dirty ? "Save changes" : "Saved"}
          </button>
        </div>
      </div>

      <div className="scroll-thin flex gap-1.5 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
              tab === t.id ? "border-violet-bright/50 bg-violet/20 text-mist" : "border-line text-muted hover:text-mist"
            }`}
          >
            <t.icon size={13} /> {t.label}
          </button>
        ))}
      </div>

      {dirty && (
        <p className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
          You have unsaved settings. Press <strong>Save changes</strong> to apply them to the live engine.
        </p>
      )}

      {tab === "overview" && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Credits issued (30d)", value: fmt(a.issued), icon: <Coins size={15} /> },
              { label: "Credits consumed (30d)", value: fmt(a.consumed), icon: <Wallet size={15} /> },
              { label: "Credits refunded (30d)", value: fmt(a.refunded), icon: <RefreshCw size={15} /> },
              { label: "Active users (30d)", value: `${fmt(a.mau)} MAU · ${fmt(a.dau)} DAU`, icon: <Users size={15} /> },
              { label: "Avg credits / user", value: fmt(a.avgCreditsPerUser), icon: <BarChart3 size={15} /> },
              { label: "Avg credits / clip", value: fmt(a.avgCreditsPerClip), icon: <Activity size={15} /> },
              {
                label: "Generation success rate",
                value: a.successRate === null || a.successRate === undefined ? "No jobs yet" : `${a.successRate}%`,
                icon: <ShieldCheck size={15} />,
              },
              {
                label: "Pack revenue / refunds (30d)",
                value: `${(Number(a.packageRevenueMinor ?? 0) / 100).toLocaleString()} / ${(Number(a.packageRefundMinor ?? 0) / 100).toLocaleString()}`,
                icon: <Package size={15} />,
              },
            ].map((card) => (
              <div key={card.label} className="card p-4">
                <p className="flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-wide text-muted">
                  <span className="text-violet-soft">{card.icon}</span> {card.label}
                </p>
                <p className="mt-1.5 text-xl font-bold text-mist">{card.value}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card p-4">
              <h2 className="text-sm font-semibold">Feature usage (30 days)</h2>
              {Array.isArray(a.featureUsage) && (a.featureUsage as AnyRecord[]).length ? (
                <ul className="mt-3 space-y-1.5 text-xs">
                  {(a.featureUsage as AnyRecord[]).map((row) => (
                    <li key={String(row.feature)} className="flex justify-between border-b border-line/50 pb-1.5">
                      <span className="text-mist">{String(row.feature)}</span>
                      <span className="text-muted">
                        {fmt(row.uses)} uses · {fmt(row.credits)} credits
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted">No usage recorded in the last 30 days.</p>
              )}
            </div>
            <div className="card p-4">
              <h2 className="text-sm font-semibold">Provider cost signals</h2>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Recorded AI provider estimate (30d):{" "}
                <strong className="text-mist">${(Number(a.providerCostMinor ?? 0) / 100).toFixed(2)}</strong>. This is
                what the analysis pipeline stored as estimated provider cost. Credits are not a fixed cash value;
                adjust pack and plan prices from this tab when provider costs change.
              </p>
              <p className="mt-2 text-xs text-muted">
                Jobs completed: {fmt(a.jobsCompleted)} · failed: {fmt(a.jobsFailed)} · clips charged: {fmt(a.clipsCharged)}
              </p>
            </div>
          </div>
        </div>
      )}

      {tab === "plans" && (
        <div className="card space-y-4 p-5">
          <h2 className="text-base font-semibold">Allowances & plan prices</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <NumInput label="Free daily credits" value={cfg.allowances.freeDaily} min={0} onChange={(n) => edit((d) => void (d.allowances.freeDaily = n))} />
            <NumInput label="Pro monthly credits" value={cfg.allowances.proMonthly} min={0} onChange={(n) => edit((d) => void (d.allowances.proMonthly = n))} />
            <NumInput label="Premium monthly credits" value={cfg.allowances.premiumMonthly} min={0} onChange={(n) => edit((d) => void (d.allowances.premiumMonthly = n))} />
            <NumInput label="Max credits per generation (global)" value={cfg.maxGenerationCost} min={1} onChange={(n) => edit((d) => void (d.maxGenerationCost = n))} />
            <NumInput label="Free plan per-generation cap" value={cfg.planMaxGeneration.free} min={1} onChange={(n) => edit((d) => void (d.planMaxGeneration.free = n))} />
            <NumInput label="Pro plan per-generation cap" value={cfg.planMaxGeneration.pro} min={1} onChange={(n) => edit((d) => void (d.planMaxGeneration.pro = n))} />
            <NumInput label="Premium plan per-generation cap" value={cfg.planMaxGeneration.premium} min={1} onChange={(n) => edit((d) => void (d.planMaxGeneration.premium = n))} />
            <NumInput label="Subscription period (days)" value={cfg.subscriptionPeriodDays} min={1} onChange={(n) => edit((d) => void (d.subscriptionPeriodDays = n))} />
            <NumInput label="Purchased-credit expiry (days, 0 = never)" value={cfg.purchaseExpiryDays} min={0} onChange={(n) => edit((d) => void (d.purchaseExpiryDays = n))} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <TextInput label="Currency code" value={cfg.planPrices.currency} onChange={(v) => edit((d) => void (d.planPrices.currency = v.toUpperCase().slice(0, 3)))} />
            <NumInput label="Pro price (minor units, e.g. kobo)" value={cfg.planPrices.proMinor} min={0} onChange={(n) => edit((d) => void (d.planPrices.proMinor = n))} />
            <NumInput label="Premium price (minor units)" value={cfg.planPrices.premiumMinor} min={0} onChange={(n) => edit((d) => void (d.planPrices.premiumMinor = n))} />
          </div>
          <p className="helper">
            Plan prices are displayed on the pricing and subscription pages. Paystack subscriptions use these amounts at checkout.
          </p>
        </div>
      )}

      {tab === "pricing" && (
        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-base font-semibold">Duration base prices (credits)</h2>
            <p className="mt-1 text-xs text-muted">
              Linear interpolation between the duration points. Clips longer than the last point scale up proportionally.
            </p>
            <div className="mt-3 space-y-3">
              {(["standard", "high", "premium"] as const).map((q) => (
                <div key={q} className="rounded-xl border border-line bg-panel-2/40 p-3">
                  <p className="text-xs font-semibold capitalize text-mist">{q} quality</p>
                  <div className="mt-2 grid grid-cols-3 gap-3">
                    {(cfg.qualityBase[q] ?? []).map((row, i) => (
                      <div key={i} className="grid grid-cols-2 gap-2">
                        <NumInput label="Seconds" value={row.seconds} min={1} onChange={(n) => edit((d) => void (d.qualityBase[q][i].seconds = n))} />
                        <NumInput label="Credits" value={row.credits} min={0} onChange={(n) => edit((d) => void (d.qualityBase[q][i].credits = n))} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="card p-5">
            <h2 className="text-base font-semibold">Resolution multipliers</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {Object.keys(cfg.resolutionMultipliers).map((r) => (
                <label key={r} className="block">
                  <span className="label">{r}p multiplier</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0.1}
                    className="input"
                    value={cfg.resolutionMultipliers[r]}
                    onChange={(e) => edit((d) => void (d.resolutionMultipliers[r] = Math.max(0.1, Number(e.target.value) || 1)))}
                  />
                </label>
              ))}
            </div>
            <p className="helper mt-2">Base cost = interpolated duration price × resolution multiplier. Rounded up to whole credits.</p>
          </div>
        </div>
      )}

      {tab === "features" && (
        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-base font-semibold">Processing quality options</h2>
            <p className="mt-1 text-xs text-muted">
              Only options marked available are offered or charged. Premium processing stays hidden until the pipeline can deliver it.
            </p>
            <div className="mt-3 space-y-2.5">
              {cfg.qualities.map((q, i) => (
                <div key={q.id} className="grid gap-2 rounded-xl border border-line bg-panel-2/40 p-3 sm:grid-cols-[1fr_auto_auto] sm:items-center">
                  <input className="input" value={q.label} onChange={(e) => edit((d) => void (d.qualities[i].label = e.target.value))} aria-label="Quality label" />
                  <PlanChecks plans={q.plans} onChange={(plans) => edit((d) => void (d.qualities[i].plans = plans))} />
                  <Toggle label="Available" checked={q.available} onChange={(v) => edit((d) => void (d.qualities[i].available = v))} />
                </div>
              ))}
            </div>
          </div>
          <div className="card p-5">
            <h2 className="text-base font-semibold">Feature costs</h2>
            <p className="mt-1 text-xs text-muted">“Included in base” features never add a second charge on top of a generation.</p>
            <div className="mt-3 space-y-2.5">
              {cfg.features.map((f, i) => (
                <div key={f.key} className="space-y-2 rounded-xl border border-line bg-panel-2/40 p-3">
                  <div className="grid gap-2 sm:grid-cols-[1fr_110px_auto_auto] sm:items-center">
                    <input className="input" value={f.label} onChange={(e) => edit((d) => void (d.features[i].label = e.target.value))} aria-label="Feature label" />
                    <label className="flex items-center gap-1.5 text-xs text-muted">
                      <input
                        type="number"
                        min={0}
                        className="input"
                        value={f.credits}
                        onChange={(e) => edit((d) => void (d.features[i].credits = Math.max(0, Math.round(Number(e.target.value) || 0))))}
                      />
                      cr
                    </label>
                    <Toggle label="Included in base" checked={f.includedInBase} onChange={(v) => edit((d) => void (d.features[i].includedInBase = v))} />
                    <Toggle label="Available" checked={f.available} onChange={(v) => edit((d) => void (d.features[i].available = v))} />
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-[0.68rem] text-muted">Plans:</span>
                    <PlanChecks plans={f.plans} onChange={(plans) => edit((d) => void (d.features[i].plans = plans))} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "spending" && (
        <div className="card space-y-5 p-5">
          <div>
            <h2 className="text-base font-semibold">Credit spending priority</h2>
            <p className="mt-1 text-xs text-muted">
              Credits are always spent from the first bucket first. Daily refresh and subscription refresh only touch their own bucket.
            </p>
            <ul className="mt-3 space-y-2">
              {cfg.spendingPriority.map((source, i) => (
                <li key={source} className="flex items-center justify-between rounded-xl border border-line bg-panel-2/40 px-3 py-2 text-sm">
                  <span className="text-mist">
                    <span className="mr-2 text-muted">{i + 1}.</span>
                    <span className="capitalize">{source}</span>
                  </span>
                  <span className="flex gap-1.5">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => movePriority(i, -1)} disabled={i === 0}>
                      Up
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => movePriority(i, 1)} disabled={i === cfg.spendingPriority.length - 1}>
                      Down
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label">Upgrade policy</span>
              <GlassSelect
                value={cfg.upgradePolicy}
                options={[
                  { value: "replace", label: "Replace — old unused subscription credits expire, grant new allowance" },
                  { value: "stack", label: "Stack — add the full new allowance on top of remaining" },
                  { value: "prorate", label: "Prorate — grant only the difference (new allowance − previous plan allowance)" },
                ]}
                onChange={(value) => edit((d) => void (d.upgradePolicy = value))}
              />
              <span className="helper mt-1 block">Applies when a user changes plan mid-cycle.</span>
            </label>
            <label className="block">
              <span className="label">Abandoned reservation expiry (minutes)</span>
              <input
                type="number"
                min={5}
                className="input"
                value={cfg.abandonedReservationMinutes}
                onChange={(e) => edit((d) => void (d.abandonedReservationMinutes = Math.max(5, Math.round(Number(e.target.value) || 180))))}
              />
              <span className="helper mt-1 block">Unsettled holds older than this are released and refunded on the next refresh.</span>
            </label>
            <label className="block">
              <span className="label">Failed generation</span>
              <GlassSelect
                value={cfg.refundPolicy.failed}
                options={[
                  { value: "full", label: "Full refund" },
                  { value: "none", label: "No refund" },
                ]}
                onChange={(value) => edit((d) => void (d.refundPolicy.failed = value))}
              />
            </label>
            <label className="block">
              <span className="label">Partial success (multi-clip)</span>
              <GlassSelect
                value={cfg.refundPolicy.partialSuccess}
                options={[
                  { value: "proportional", label: "Refund the unrendered clips proportionally" },
                  { value: "none", label: "Charge the full reservation" },
                ]}
                onChange={(value) => edit((d) => void (d.refundPolicy.partialSuccess = value))}
              />
            </label>
          </div>
        </div>
      )}

      {tab === "packages" && (
        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-base font-semibold">{pkgForm.id ? "Edit credit pack" : "Add a credit pack"}</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <TextInput label="Name" value={pkgForm.name} onChange={(v) => setPkgForm({ ...pkgForm, name: v })} />
              <NumInput label="Credits" value={pkgForm.credits} min={1} onChange={(n) => setPkgForm({ ...pkgForm, credits: n })} />
              <label className="block">
                <span className="label">Price ({pkgForm.currency})</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="input"
                  value={pkgForm.priceMajor}
                  onChange={(e) => setPkgForm({ ...pkgForm, priceMajor: Number(e.target.value) || 0 })}
                />
              </label>
              <TextInput label="Currency" value={pkgForm.currency} onChange={(v) => setPkgForm({ ...pkgForm, currency: v.toUpperCase().slice(0, 3) })} />
              <NumInput label="Sort order" value={pkgForm.sort} onChange={(n) => setPkgForm({ ...pkgForm, sort: n })} />
              <div className="flex items-end pb-2">
                <Toggle label="Active (visible to users)" checked={pkgForm.active} onChange={(v) => setPkgForm({ ...pkgForm, active: v })} />
              </div>
            </div>
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={savePackage} disabled={pkgBusy || !pkgForm.name || pkgForm.credits <= 0} className="btn btn-primary btn-sm">
                {pkgBusy ? <Spinner /> : <Save size={14} />} {pkgForm.id ? "Update pack" : "Add pack"}
              </button>
              {pkgForm.id && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPkgForm({ id: "", name: "", credits: 500, priceMajor: 7500, currency: "NGN", active: true, sort: 0 })}
                >
                  Cancel edit
                </button>
              )}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {data.packages.map((p) => (
              <div key={String(p.id)} className="card flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold">{String(p.name)}</p>
                  <Badge tone={p.active ? "success" : "default"}>{p.active ? "active" : "hidden"}</Badge>
                </div>
                <p className="mt-1 text-xl font-bold">{fmt(p.credits)} <span className="text-xs font-medium text-muted">credits</span></p>
                <p className="mt-1 text-xs text-violet-soft">
                  {(Number(p.price_minor) / 100).toLocaleString()} {String(p.currency)}
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm flex-1"
                    onClick={() =>
                      setPkgForm({
                        id: String(p.id),
                        name: String(p.name),
                        credits: Number(p.credits),
                        priceMajor: Number(p.price_minor) / 100,
                        currency: String(p.currency),
                        active: Boolean(p.active),
                        sort: Number(p.sort) || 0,
                      })
                    }
                  >
                    Edit
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm text-red-300" onClick={() => removePackage(String(p.id))} aria-label="Delete package">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "users" && (
        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-base font-semibold">Manual credit adjustment</h2>
            <p className="mt-1 text-xs text-muted">Every adjustment is written to the immutable ledger and audit log with your admin identity and reason. A wallet can never go below zero.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block">
                <span className="label">User</span>
                <select className="input" value={adjust.userId} onChange={(e) => setAdjust({ ...adjust, userId: e.target.value })}>
                  <option value="">Choose a user…</option>
                  {walletUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.email || u.name || u.id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="label">Credit source</span>
                <GlassSelect
                  value={adjust.source}
                  options={[
                    { value: "purchased", label: "Purchased" },
                    { value: "subscription", label: "Subscription" },
                    { value: "daily", label: "Daily" },
                  ]}
                  onChange={(value) => setAdjust({ ...adjust, source: value })}
                />
              </label>
              <NumInput label="Amount (negative removes)" value={adjust.amount} onChange={(n) => setAdjust({ ...adjust, amount: n })} />
              <TextInput label="Reason (required)" value={adjust.reason} onChange={(v) => setAdjust({ ...adjust, reason: v })} />
            </div>
            <button
              type="button"
              onClick={saveAdjust}
              disabled={adjusting || !adjust.userId || !adjust.amount || adjust.reason.trim().length < 3}
              className="btn btn-primary btn-sm mt-4"
            >
              {adjusting ? <Spinner /> : <Coins size={14} />} Apply adjustment
            </button>
          </div>
          <div className="card p-5">
            <h2 className="text-base font-semibold">User credit balances</h2>
            <div className="scroll-thin mt-3 overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="text-[0.65rem] uppercase tracking-wide text-muted">
                  <tr className="border-b border-line">
                    <th className="py-2 pr-3">User</th>
                    <th className="py-2 pr-3">Plan</th>
                    <th className="py-2 pr-3 text-right">Daily</th>
                    <th className="py-2 pr-3 text-right">Subscription</th>
                    <th className="py-2 pr-3 text-right">Purchased</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2">Renewal</th>
                  </tr>
                </thead>
                <tbody>
                  {data.wallets.map((w) => (
                    <tr key={String(w.user_id)} className="border-b border-line/50 last:border-0">
                      <td className="py-2 pr-3 text-mist">{String(w.email ?? w.name ?? w.user_id)}</td>
                      <td className="py-2 pr-3 capitalize text-muted">{String(w.plan ?? "free")}</td>
                      <td className="py-2 pr-3 text-right">{fmt(w.daily_balance)}</td>
                      <td className="py-2 pr-3 text-right">{fmt(w.subscription_balance)}</td>
                      <td className="py-2 pr-3 text-right">{fmt(w.purchased_balance)}</td>
                      <td className="py-2 pr-3 text-right font-semibold text-mist">
                        {fmt(Number(w.daily_balance) + Number(w.subscription_balance) + Number(w.purchased_balance))}
                      </td>
                      <td className="py-2 text-muted">{when(w.renewal_date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "logs" && (
        <div className="space-y-4">
          <div className="card p-5">
            <h2 className="text-base font-semibold">Recent reservations</h2>
            <p className="mt-1 text-xs text-muted">Reserved holds that failed, expired or were released appear here with their amounts.</p>
            <div className="scroll-thin mt-3 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="text-[0.65rem] uppercase tracking-wide text-muted">
                  <tr className="border-b border-line">
                    <th className="py-2 pr-3">When</th>
                    <th className="py-2 pr-3">User</th>
                    <th className="py-2 pr-3">Description</th>
                    <th className="py-2 pr-3 text-right">Amount</th>
                    <th className="py-2 pr-3 text-right">Captured</th>
                    <th className="py-2 pr-3 text-right">Released</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reservations.map((r) => (
                    <tr key={String(r.id)} className="border-b border-line/50 last:border-0">
                      <td className="whitespace-nowrap py-2 pr-3 text-muted">{when(r.created_at)}</td>
                      <td className="py-2 pr-3 text-mist">{String(r.email ?? r.user_id)}</td>
                      <td className="max-w-[240px] py-2 pr-3 text-muted">{String(r.description ?? r.feature ?? "—")}</td>
                      <td className="py-2 pr-3 text-right">{fmt(r.amount)}</td>
                      <td className="py-2 pr-3 text-right">{fmt(r.captured_amount)}</td>
                      <td className="py-2 pr-3 text-right">{fmt(r.released_amount)}</td>
                      <td className="py-2">
                        <Badge
                          tone={
                            r.status === "captured"
                              ? "success"
                              : r.status === "failed" || r.status === "expired"
                                ? "danger"
                                : r.status === "released" || r.status === "refunded"
                                  ? "default"
                                  : "warning"
                          }
                        >
                          {String(r.status)}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card p-5">
            <h2 className="text-base font-semibold">Latest ledger transactions</h2>
            <div className="scroll-thin mt-3 max-h-[420px] overflow-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="text-[0.65rem] uppercase tracking-wide text-muted">
                  <tr className="border-b border-line">
                    <th className="py-2 pr-3">When</th>
                    <th className="py-2 pr-3">User</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Source</th>
                    <th className="py-2 pr-3">Description</th>
                    <th className="py-2 pr-3 text-right">Amount</th>
                    <th className="py-2 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.transactions.map((t) => (
                    <tr key={String(t.id)} className="border-b border-line/50 last:border-0">
                      <td className="whitespace-nowrap py-2 pr-3 text-muted">{when(t.created_at)}</td>
                      <td className="py-2 pr-3 text-mist">{String(t.email ?? t.user_id)}</td>
                      <td className="py-2 pr-3 capitalize text-muted">{String(t.type)}</td>
                      <td className="py-2 pr-3 capitalize text-muted">{String(t.source)}</td>
                      <td className="max-w-[220px] py-2 pr-3 text-muted">{String(t.description)}</td>
                      <td className={`py-2 pr-3 text-right font-semibold ${Number(t.amount) > 0 ? "text-emerald-300" : "text-red-300"}`}>
                        {Number(t.amount) > 0 ? "+" : ""}
                        {fmt(t.amount)}
                      </td>
                      <td className="py-2 text-right text-muted">{fmt(t.balance_after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card p-5">
            <h2 className="text-base font-semibold">Admin audit log</h2>
            {data.auditLogs.length ? (
              <ul className="mt-3 divide-y divide-line/50 text-xs">
                {data.auditLogs.map((log) => (
                  <li key={String(log.id)} className="py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-mist">{String(log.action)}</span>
                      <span className="text-muted">{when(log.created_at)}</span>
                    </div>
                    <p className="mt-0.5 text-muted">
                      {String(log.actor_email ?? log.actor_user_id ?? "system")}
                      {log.target_user_id ? ` → ${String(log.target_user_id)}` : ""}
                      {log.reason ? ` · ${String(log.reason)}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-muted">No admin actions logged yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
