"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Coins, Info, TriangleAlert } from "lucide-react";

type Estimate = {
  durationSec: number;
  quality: string;
  resolution: string;
  baseCredits: number;
  resolutionMultiplier: number;
  features: Array<{ key: string; label: string; credits: number; included: boolean }>;
  subtotal: number;
  cap: number;
  capped: boolean;
  total: number;
  includedFeatures: string[];
  planId: string;
};

type Response = {
  estimate?: Estimate;
  wallet?: { available: number; nextRefresh: string | null; planName: string };
  remainingAfter?: number;
  shortfall?: number;
  sufficient?: boolean;
  error?: string;
};

export function formatRefresh(iso: string | null | undefined) {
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

/**
 * Live cost estimator backed by /api/credits/estimate. The backend returns the
 * exact price (same engine that charges), so the UI never guesses a number.
 */
export function CreditEstimator({
  durationSec,
  quality,
  resolution,
  features,
  title = "Estimated generation cost",
  className,
}: {
  durationSec: number;
  quality?: string;
  resolution?: number | string;
  features?: string[];
  title?: string;
  className?: string;
}) {
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const featureKey = (features ?? []).join(",");

  useEffect(() => {
    const id = ++seq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch("/api/credits/estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ durationSec, quality, resolution, features }),
        });
        const json = (await res.json().catch(() => ({}))) as Response;
        if (id !== seq.current) return;
        if (!res.ok) {
          setError(json.error || "Could not estimate this generation.");
          setData(null);
          return;
        }
        setError(null);
        setData(json);
      } catch {
        if (id !== seq.current) return;
        setError("Could not estimate this generation.");
      } finally {
        if (id === seq.current) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationSec, quality, resolution, featureKey]);

  const est = data?.estimate;
  const wallet = data?.wallet;

  return (
    <section className={`card p-4 ${className ?? ""}`} aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-mist">
          <Coins size={14} className="text-violet-soft" /> {title}
        </h3>
        {loading ? (
          <span className="text-[0.68rem] text-muted">Calculating…</span>
        ) : est ? (
          <span className="text-lg font-bold text-mist">
            {est.total} <span className="text-[0.68rem] font-medium text-muted">credits</span>
          </span>
        ) : null}
      </div>

      {error && (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2 text-[0.7rem] text-amber-100">
          <TriangleAlert size={13} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {est && wallet && data && (
        <>
          <dl className="mt-2 space-y-1 text-[0.72rem]">
            <div className="flex justify-between gap-2">
              <dt className="text-muted">
                Base ({Math.round(est.durationSec * 10) / 10}s · {est.quality}
                {est.resolutionMultiplier !== 1 ? ` · ${est.resolution}p ×${est.resolutionMultiplier}` : ""})
              </dt>
              <dd className="font-medium text-mist">{est.baseCredits} credits</dd>
            </div>
            {est.features.map((f) => (
              <div key={f.key} className="flex justify-between gap-2">
                <dt className="text-muted">{f.label}</dt>
                <dd className={f.included ? "text-emerald-300" : "font-medium text-mist"}>
                  {f.included ? "Included" : `+${f.credits} credits`}
                </dd>
              </div>
            ))}
            {est.capped && (
              <div className="flex justify-between gap-2 text-violet-soft">
                <dt className="flex items-center gap-1">
                  <Info size={12} /> Per-generation cap
                </dt>
                <dd>−{est.subtotal - est.total} credits</dd>
              </div>
            )}
          </dl>
          {est.capped && (
            <p className="mt-2 rounded-lg border border-violet-bright/25 bg-violet/10 p-2 text-[0.68rem] leading-relaxed text-muted">
              Capped at {est.cap} credits. All your selected options are included:{" "}
              {est.features.map((f) => f.label).join(", ")}.
            </p>
          )}
          <div className="mt-3 space-y-1 border-t border-line pt-2 text-[0.72rem]">
            <div className="flex justify-between gap-2">
              <span className="text-muted">Available now</span>
              <span className="font-semibold text-mist">{wallet.available} credits</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted">Remaining after generation</span>
              <span className={`font-semibold ${!data.sufficient ? "text-amber-200" : "text-mist"}`}>
                {data.sufficient ? `${data.remainingAfter} credits` : "Not enough credits"}
              </span>
            </div>
            <p className="text-[0.66rem] text-muted">Next refresh: {formatRefresh(wallet.nextRefresh)}</p>
          </div>
          {!data.sufficient && (
            <div className="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2.5 text-[0.7rem] leading-relaxed text-amber-100">
              <p className="font-semibold">Not enough credits for this generation.</p>
              <p className="mt-0.5">
                Required {est.total} · Available {wallet.available} · Short by {data.shortfall}.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Link href="/dashboard/credits" className="btn btn-primary btn-sm">Buy credits</Link>
                <Link href="/dashboard/subscription" className="btn btn-secondary btn-sm">Upgrade plan</Link>
              </div>
            </div>
          )}
        </>
      )}
      {loading && !est && (
        <div className="mt-3 space-y-2">
          <div className="h-3 w-2/3 skeleton" />
          <div className="h-3 w-1/2 skeleton" />
        </div>
      )}
    </section>
  );
}

/** Small confirmation dialog used before paid AI actions. */
export function CreditConfirm({
  open,
  cost,
  available,
  actionLabel,
  busy,
  onConfirm,
  onCancel,
  extra,
}: {
  open: boolean;
  cost: number;
  available: number;
  actionLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  extra?: React.ReactNode;
}) {
  if (!open) return null;
  const remaining = Math.max(0, available - cost);
  const short = available < cost;
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/65 p-4 backdrop-blur-sm sm:items-center" role="dialog" aria-modal="true">
      <div className="modal-shell w-full max-w-sm rounded-2xl border border-line bg-panel p-5 shadow-2xl">
        <h3 className="text-base font-semibold text-mist">Confirm generation</h3>
        {short ? (
          <>
            <p className="mt-2 text-sm text-amber-200">Not enough credits for this generation.</p>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Required {cost} credits. You have {available} credits. You are short by {cost - available}.
            </p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <Link href="/dashboard/credits" className="btn btn-primary flex-1">Buy credits</Link>
              <Link href="/dashboard/subscription" className="btn btn-secondary flex-1">Upgrade plan</Link>
            </div>
            <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm mt-2 w-full">Close</button>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-mist">
              You are about to use <strong>{cost} credits</strong>. Your remaining balance will be{" "}
              <strong>{remaining} credits</strong>.
            </p>
            {extra}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={onCancel} disabled={busy} className="btn btn-secondary flex-1">
                Cancel
              </button>
              <button type="button" onClick={onConfirm} disabled={busy} className="btn btn-primary flex-1">
                {busy ? "Starting…" : actionLabel}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
