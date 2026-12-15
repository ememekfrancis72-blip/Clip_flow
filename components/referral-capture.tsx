"use client";

import { useEffect } from "react";

/** Saves the referral code from /signup?ref=CODE into a secure cookie. */
export function ReferralCapture({ code }: { code: string }) {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await fetch("/api/referral/track", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
          keepalive: true,
        });
      } catch {
        /* attribution is best-effort; signup must never be blocked */
      }
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);
  return null;
}
