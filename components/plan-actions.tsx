"use client";

import { useState } from "react";
import { ArrowUpRight, CreditCard } from "lucide-react";
import { Spinner } from "./ui";
import { useToast } from "./toast";

export function UpgradeButton({ plan, paymentsConfigured }: { plan: string; paymentsConfigured: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function upgrade() {
    setBusy(true);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "pro" }),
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

  if (plan === "pro") {
    return (
      <button type="button" className="btn btn-secondary w-full" disabled>
        <CreditCard size={15} /> Current plan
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
      {paymentsConfigured ? "Upgrade with Paystack" : "Payments not configured"}
    </button>
  );
}
