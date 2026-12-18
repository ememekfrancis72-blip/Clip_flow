"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { Spinner } from "./ui";

const CODE_LENGTH = 8;

export function VerifyEmailForm({ initialEmail }: { initialEmail?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const emailFromUrl = searchParams.get("email") || initialEmail || "";
  const [email, setEmail] = useState(emailFromUrl);
  const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(""));
  const [formError, setFormError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  function setDigit(index: number, value: string) {
    const next = [...digits];
    next[index] = value;
    setDigits(next);
  }

  async function verify(code: string) {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    setFormError(null);
    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, token: code }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Verification failed.");
      router.push("/dashboard");
      router.refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Verification failed.");
      setDigits(Array(CODE_LENGTH).fill(""));
      inputs.current[0]?.focus();
    } finally {
      setBusy(false);
      submittingRef.current = false;
    }
  }

  function handleChange(index: number, raw: string) {
    const value = raw.replace(/\D/g, "").slice(-1);
    setDigit(index, value);
    if (value && index < CODE_LENGTH - 1) {
      inputs.current[index + 1]?.focus();
    }
    const next = [...digits];
    next[index] = value;
    if (next.every((d) => d) && next.join("").length === CODE_LENGTH) {
      void verify(next.join(""));
    }
  }

  function handleKeyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, CODE_LENGTH);
    if (!pasted) return;
    const next = Array(CODE_LENGTH).fill("");
    for (let i = 0; i < pasted.length; i++) next[i] = pasted[i];
    setDigits(next);
    const focusIndex = Math.min(pasted.length, CODE_LENGTH - 1);
    inputs.current[focusIndex]?.focus();
    if (pasted.length === CODE_LENGTH) {
      void verify(pasted);
    }
  }

  async function resend() {
    if (countdown > 0 || resending) return;
    setResending(true);
    setFormError(null);
    setInfo(null);
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new Error(data.error || "Could not resend the code.");
      setInfo(data.message || "A new code has been sent.");
      setCountdown(60);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not resend the code.");
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="space-y-5">
      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2.5 text-xs text-red-200"
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <span>{formError}</span>
        </div>
      )}
      {info && (
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5 text-xs text-emerald-200">
          {info}
        </div>
      )}

      <div>
        <label className="label" htmlFor="verify-email">
          Email
        </label>
        <input
          id="verify-email"
          type="email"
          className="input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
        />
      </div>

      <div>
        <p className="label mb-2">Verification code</p>
        <div className="flex justify-between gap-2">
          {digits.map((d, i) => (
            <input
              key={i}
              ref={(el) => {
                inputs.current[i] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={1}
              value={d}
              onChange={(e) => handleChange(i, e.target.value)}
              onKeyDown={(e) => handleKeyDown(i, e)}
              onPaste={handlePaste}
              autoFocus={i === 0}
              className="input h-12 w-10 text-center text-lg font-bold sm:h-14 sm:w-12"
              aria-label={`Digit ${i + 1}`}
              disabled={busy}
            />
          ))}
        </div>
      </div>

      <button
        type="button"
        className="btn btn-primary w-full"
        onClick={() => verify(digits.join(""))}
        disabled={busy || digits.some((d) => !d)}
      >
        {busy ? <Spinner /> : null}
        Verify email
      </button>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          className="text-xs font-medium text-violet-soft hover:text-mist disabled:opacity-50"
          onClick={resend}
          disabled={resending || countdown > 0}
        >
          {resending
            ? "Sending..."
            : countdown > 0
              ? `Resend code in ${countdown}s`
              : "Resend code"}
        </button>
        <Link href="/signup" className="text-xs font-medium text-muted hover:text-mist">
          Change email
        </Link>
      </div>

      <p className="text-center text-xs text-muted">
        Already verified?{" "}
        <Link href="/login" className="font-semibold text-violet-soft hover:text-mist">
          Sign in
        </Link>
      </p>
    </div>
  );
}