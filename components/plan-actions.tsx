"use client";

import { useState } from "react";
import { ArrowUpRight, CreditCard } from "lucide-react";
import { Spinner } from "./ui";
import { useToast } from "./toast";

export function UpgradeButton({
  plan,
  targetPlan,
  label,
  paymentsConfigured,
}: {
  /** The user's current plan. */
  plan: string;
  /** Plan to purchase: "pro" or "premium". Defaults to "premium" only when explicitly passed. */
  targetPlan?: "pro" | "premium";
  label?: string;
  paymentsConfigured: boolean;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const target = targetPlan ?? (plan === "pro" ? "premium" : "pro");
  const names: Record<string, string> = { free: "Free", pro: "Pro", premium: "Premium" };
  const current = plan === target;
  const rank: Record<string, number> = { free: 0, pro: 1, premium: 2 };
  const isDowngrade = (rank[plan] ?? 0) > (rank[target] ?? 0);

  async function upgrade() {
    setBusy(true);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: target }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        authorizationUrl?: string;
      };
      if (!res.ok || !data.authorizationUrl) {
        throw new Error(data.error || "Could not start checkout.");
      }
      window.location.href = data.authorizationUrl;
    } catch (error) {
      toast.push({
        title: "Checkout unavailable",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
      setBusy(false);
    }
  }

  if (current) {
    return (
      <button type="button" className="btn btn-secondary w-full" disabled>
        <CreditCard size={15} /> Current plan
      </button>
    );
  }

  if (isDowngrade) {
    return (
      <button type="button" className="btn btn-secondary w-full" disabled>
        Included in your current plan
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={upgrade}
      disabled={busy || !paymentsConfigured}
      className="btn btn-primary w-full"
      title={paymentsConfigured ? undefined : "Paystack keys are not configured on this server"}
    >
      {busy ? <Spinner /> : <ArrowUpRight size={15} />}
      {paymentsConfigured ? label ?? `Upgrade to ${names[target]}` : "Payments not configured"}
    </button>
  );
}
