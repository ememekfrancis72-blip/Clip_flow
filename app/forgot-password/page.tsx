"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Logo, Spinner } from "@/components/ui";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [resetUrl, setResetUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        resetUrl?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not create a reset link.");
      setMessage(data.message ?? "Check your inbox for the reset link.");
      setResetUrl(data.resetUrl ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      <div className="hero-glow" aria-hidden />
      <div className="hero-grid" aria-hidden />
      <div className="w-full max-w-sm animate-fade-up">
        <Link href="/login" className="mb-8 flex w-fit items-center gap-2 text-xs font-medium text-muted hover:text-mist">
          <ArrowLeft size={14} /> Back to sign in
        </Link>
        <Logo />
        <h1 className="mt-5 text-2xl font-bold">Reset your password</h1>
        <p className="mt-1.5 mb-6 text-sm text-muted">
          Enter the email on your account. No email provider is configured here, so in development
          the reset link is shown directly.
        </p>
        <div className="card p-6">
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input
                id="email"
                className="input"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            {error && <p className="rounded-lg border border-red-400/30 bg-red-400/10 p-2.5 text-xs text-red-200">{error}</p>}
            {message && <p className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 p-2.5 text-xs text-emerald-200">{message}</p>}
            {resetUrl && (
              <Link href={resetUrl.replace(/^https?:\/\/[^/]+/, "")} className="btn btn-secondary w-full text-xs">
                Open reset link
              </Link>
            )}
            <button className="btn btn-primary w-full" disabled={busy}>
              {busy && <Spinner />} Send reset link
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
