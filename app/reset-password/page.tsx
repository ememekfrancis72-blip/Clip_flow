"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Logo, Spinner } from "@/components/ui";
import { PasswordInput } from "@/components/password-input";

function ResetForm() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not reset the password.");
      setDone(true);
      setTimeout(() => router.push("/login"), 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <p className="text-sm text-muted">
        This reset link is missing its token.{" "}
        <Link href="/forgot-password" className="font-semibold text-violet-soft">Request a new one</Link>.
      </p>
    );
  }

  if (done) {
    return (
      <p className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 p-3 text-sm text-emerald-200">
        Password updated. Redirecting you to sign in…
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="password">New password</label>
        <PasswordInput
          id="password"
          minLength={8}
          required
          value={password}
          onChange={setPassword}
          placeholder="At least 8 characters"
          autoComplete="new-password"
        />
      </div>
      {error && <p className="rounded-lg border border-red-400/30 bg-red-400/10 p-2.5 text-xs text-red-200">{error}</p>}
      <button className="btn btn-primary w-full" disabled={busy}>
        {busy && <Spinner />} Update password
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
      <div className="hero-glow" aria-hidden />
      <div className="hero-grid" aria-hidden />
      <div className="w-full max-w-sm animate-fade-up">
        <Link href="/login" className="mb-8 flex w-fit items-center gap-2 text-xs font-medium text-muted hover:text-mist">
          <ArrowLeft size={14} /> Back to sign in
        </Link>
        <Logo />
        <h1 className="mt-5 text-2xl font-bold">Choose a new password</h1>
        <div className="card mt-6 p-6">
          <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
            <ResetForm />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
