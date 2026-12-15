"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { useToast } from "./toast";

/**
 * Confirms a Paystack checkout after the redirect. The plan or credits are
 * granted by the signed webhook or by the server-side verification call —
 * never by the URL.
 */
export function BillingReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const reference = params.get("reference") || params.get("trxref") || "";
  const started = useRef(false);
  const [state, setState] = useState<"verifying" | "done" | "error">("verifying");
  const [message, setMessage] = useState("Confirming your payment with Paystack…");

  useEffect(() => {
    if (!reference || started.current) return;
    started.current = true;
    (async () => {
      try {
        const res = await fetch("/api/billing/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reference }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          kind?: string;
          plan?: string;
          credits?: number | null;
        };
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "The payment could not be confirmed yet.");
        }
        setState("done");
        if (data.kind === "credits") {
          setMessage(
            `${(data.credits ?? 0).toLocaleString()} credits were added to your purchased balance.`,
          );
          toast.push({
            title: "Credits added",
            description: "Your credit pack is in your wallet.",
            tone: "success",
          });
        } else {
          const planName = data.plan === "premium" ? "Premium" : data.plan === "pro" ? "Pro" : "your plan";
          setMessage(
            `${planName} is active. Your available balance is now ${(data.credits ?? 0).toLocaleString()} credits.`,
          );
          toast.push({
            title: "Payment confirmed",
            description: `${planName} is active.`,
            tone: "success",
          });
        }
        router.refresh();
      } catch (error) {
        setState("error");
        setMessage(error instanceof Error ? error.message : "The payment could not be confirmed.");
      }
    })();
  }, [reference, router, toast]);

  if (!reference) return null;

  const tone =
    state === "done"
      ? "border-emerald-400/30 text-emerald-200"
      : state === "error"
        ? "border-amber-400/30 text-amber-100"
        : "border-line text-muted";

  return (
    <div role="status" className={`card flex items-start gap-3 p-4 text-xs leading-relaxed ${tone}`}>
      {state === "verifying" ? (
        <Loader2 size={16} className="mt-0.5 shrink-0 animate-spin" />
      ) : state === "done" ? (
        <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
      ) : (
        <TriangleAlert size={16} className="mt-0.5 shrink-0" />
      )}
      <div>
        <p className="font-semibold">{state === "done" ? "Payment confirmed" : state === "error" ? "Not confirmed yet" : "Verifying payment"}</p>
        <p className="mt-0.5">{message}</p>
      </div>
    </div>
  );
}
