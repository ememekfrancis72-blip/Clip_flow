"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertCircle } from "lucide-react";
import { Spinner } from "./ui";

export function GoogleButton({
  next,
  referralCode,
  label = "Continue with Google",
}: {
  next?: string;
  referralCode?: string;
  label?: string;
}) {
  const params = new URLSearchParams();
  if (next) params.set("next", next);
  if (referralCode) params.set("ref", referralCode);
  const query = params.toString();
  const href = `/api/auth/google${query ? `?${query}` : ""}`;
  return (
    <a href={href} className="btn btn-secondary w-full gap-2.5 font-semibold" data-testid="google-signin">
      <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden>
        <path
          fill="#4285F4"
          d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.91c1.7-1.57 2.69-3.88 2.69-6.62Z"
        />
        <path
          fill="#34A853"
          d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.91-2.26c-.81.54-1.84.86-3.05.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18Z"
        />
        <path
          fill="#FBBC05"
          d="M3.96 10.71a5.41 5.41 0 0 1 0-3.42V4.96H.96a9 9 0 0 0 0 8.08l3-2.33Z"
        />
        <path
          fill="#EA4335"
          d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58Z"
        />
      </svg>
      {label}
    </a>
  );
}

export function AuthForm({
  mode,
  next,
  referralCode,
  error,
  googleEnabled,
}: {
  mode: "login" | "signup";
  next?: string;
  referralCode?: string;
  error?: string | null;
  googleEnabled: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSignup = mode === "signup";
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/auth/${isSignup ? "signup" : "login"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isSignup ? { name, email, password } : { email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
      router.push(target);
      router.refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  const message = formError ?? error ?? null;

  return (
    <div className="space-y-4">
      <GoogleButton next={next} referralCode={referralCode} />
      {!googleEnabled && (
        <p className="text-center text-[0.7rem] leading-relaxed text-muted">
          Google sign-in becomes available as soon as the server has its OAuth credentials.
        </p>
      )}

      <div className="flex items-center gap-3 text-[0.7rem] font-semibold uppercase tracking-wider text-muted">
        <span className="h-px flex-1 bg-line" />
        or use email
        <span className="h-px flex-1 bg-line" />
      </div>

      <form onSubmit={submit} className="space-y-4">
        {message && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2.5 text-xs text-red-200"
          >
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>{message}</span>
          </div>
        )}
        {isSignup && (
          <div>
            <label className="label" htmlFor="name">
              Name
            </label>
            <input
              id="name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ada Lovelace"
              autoComplete="name"
            />
          </div>
        )}
        <div>
          <label className="label" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            required
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
          />
        </div>
        <div>
          <div className="flex items-center justify-between">
            <label className="label" htmlFor="password">
              Password
            </label>
            {!isSignup && (
              <Link href="/forgot-password" className="mb-1 text-xs font-medium text-violet-soft hover:text-mist">
                Forgot password?
              </Link>
            )}
          </div>
          <input
            id="password"
            type="password"
            required
            minLength={8}
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={isSignup ? "At least 8 characters" : "Your password"}
            autoComplete={isSignup ? "new-password" : "current-password"}
          />
        </div>
        <button type="submit" className="btn btn-primary w-full" disabled={busy}>
          {busy ? <Spinner /> : null}
          {isSignup ? "Create account" : "Sign in"}
        </button>
      </form>

      <p className="text-center text-[0.7rem] leading-relaxed text-muted">
        By continuing you agree to our{" "}
        <Link href="/terms" className="font-medium text-violet-soft hover:text-mist">
          Terms of Service
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="font-medium text-violet-soft hover:text-mist">
          Privacy Policy
        </Link>
        .
      </p>
      <p className="text-center text-xs text-muted">
        {isSignup ? "Already have an account?" : "New to ClipFlow?"}{" "}
        <Link
          href={`${isSignup ? "/login" : "/signup"}${next ? `?next=${encodeURIComponent(next)}` : ""}`}
          className="font-semibold text-violet-soft hover:text-mist"
        >
          {isSignup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </div>
  );
}
