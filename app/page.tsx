import Link from "next/link";
import {
  ArrowRight,
  Check,
  Film,
  Play,
  Scissors,
  Sparkles,
  Upload,
} from "lucide-react";
import { HeroForm } from "@/components/hero-form";
import { LivingTimeline } from "@/components/living-timeline";
import { ReframeDemo } from "@/components/reframe-demo";
import { Badge, Logo } from "@/components/ui";
import { ThemeToggle } from "@/components/theme-toggle";
import { PLANS, providerStatus } from "@/lib/config";
import { proPriceLabel } from "@/lib/pricing";
import { getCurrentUser } from "@/lib/auth";
import { startInlineWorker } from "@/lib/queue";

export default async function LandingPage() {
  startInlineWorker();
  const user = await getCurrentUser();
  const status = providerStatus();
  const pro = PLANS.pro;
  const proPrice = proPriceLabel(status.payments === "paystack");

  return (
    <div className="overflow-x-hidden">
      <header className="sticky top-0 z-50 border-b border-line bg-void/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" aria-label="ClipFlow home">
            <Logo />
          </Link>
          <nav className="hidden items-center gap-6 text-sm text-muted md:flex">
            <a href="#features" className="transition hover:text-mist">Features</a>
            <a href="#pricing" className="transition hover:text-mist">Pricing</a>
          </nav>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            {user ? (
              <Link href="/dashboard" className="btn btn-primary btn-sm">
                Dashboard <ArrowRight size={14} />
              </Link>
            ) : (
              <>
                <Link href="/login" className="btn btn-ghost btn-sm hidden sm:inline-flex">
                  Sign in
                </Link>
                <Link href="/signup" className="btn btn-primary btn-sm">
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* HERO */}
        <section className="px-4 pt-20 pb-16 sm:px-6 sm:pt-28">
          <div className="mx-auto max-w-3xl text-center">
            <Badge tone="violet">AI video repurposing</Badge>
            <h1 className="mt-6 text-4xl font-semibold tracking-tight sm:text-6xl">
              Turn long videos into moments worth sharing.
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-base text-muted sm:text-lg">
              AI finds your best moments, reframes them for every platform, and renders captioned
              clips ready to post.
            </p>
            <div className="mt-8 flex justify-center">
              <HeroForm />
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-success" /> Real MP4s</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-success" /> No watermarks</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-success" /> Editable captions</span>
            </div>
          </div>
        </section>

        {/* LIVING TIMELINE */}
        <section className="px-4 py-12 sm:px-6">
          <div className="mx-auto max-w-5xl">
            <LivingTimeline />
          </div>
        </section>

        {/* REFRAME DEMO */}
        <section className="px-4 py-8 sm:px-6">
          <div className="mx-auto max-w-5xl grid gap-4 md:grid-cols-2">
            <ReframeDemo />
            <div className="card p-5 flex flex-col justify-center">
              <p className="eyebrow">Smart reframe</p>
              <h3 className="mt-2 text-lg font-semibold">Landscape to portrait, automatically.</h3>
              <p className="mt-2 text-sm text-muted">
                Face tracking generates a smooth crop path so subjects stay centred in every short.
              </p>
            </div>
          </div>
        </section>

        {/* FEATURES */}
        <section id="features" className="border-t border-line px-4 py-16 sm:px-6">
          <div className="mx-auto max-w-5xl">
            <h2 className="text-2xl font-semibold sm:text-3xl">Everything in one place.</h2>
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { icon: Sparkles, title: "Moment detection", body: "Scores every segment for hooks, emotion and standalone value." },
                { icon: Scissors, title: "Captions & reframe", body: "Word-level captions with presets. 9:16, 1:1, 4:5, 16:9." },
                { icon: Film, title: "Real renders", body: "H.264 MP4, verified on disk before completion." },
                { icon: Upload, title: "Any source", body: "Upload MP4/MOV/WebM or paste a direct URL." },
                { icon: Play, title: "Fast pipeline", body: "Audio, transcript, scoring, render — all visible." },
                { icon: Check, title: "Your media", body: "Signed URLs and per-user storage isolation." },
              ].map((f) => (
                <div key={f.title} className="card p-5">
                  <f.icon size={18} className="text-muted" />
                  <h3 className="mt-3 text-sm font-semibold text-mist">{f.title}</h3>
                  <p className="mt-1.5 text-sm text-muted">{f.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="border-t border-line px-4 py-16 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <h2 className="text-center text-2xl font-semibold sm:text-3xl">Simple pricing.</h2>
            <div className="mt-8 grid gap-4 md:grid-cols-2">
              {[PLANS.free, pro].map((plan) => (
                <div key={plan.id} className="card p-6">
                  <h3 className="text-base font-semibold">{plan.name}</h3>
                  <p className="mt-1 text-sm text-muted">{plan.description}</p>
                  <p className="mt-4 text-3xl font-semibold">
                    {plan.id === "free" ? "$0" : proPrice}
                    <span className="ml-1 text-sm text-muted">/mo</span>
                  </p>
                  <ul className="mt-5 space-y-2 text-sm text-muted">
                    {plan.features.slice(0, 5).map((feature) => (
                      <li key={feature} className="flex gap-2">
                        <Check size={14} className="mt-0.5 shrink-0 text-success" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  <Link
                    href={user ? "/dashboard/subscription" : "/signup"}
                    className={`btn mt-6 w-full ${plan.id === "pro" ? "btn-primary" : "btn-secondary"}`}
                  >
                    {plan.id === "pro" ? "Upgrade" : "Start free"}
                  </Link>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="border-t border-line px-4 py-16 sm:px-6">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-2xl font-semibold sm:text-3xl">Your next clips are in your last video.</h2>
            <div className="mt-6 flex justify-center gap-3">
              <Link href={user ? "/dashboard/create" : "/signup"} className="btn btn-primary">
                {user ? "Create clips" : "Get started"} <ArrowRight size={16} />
              </Link>
              {!user && <Link href="/login" className="btn btn-secondary">Sign in</Link>}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-2 text-xs text-muted sm:flex-row sm:items-center sm:justify-between">
          <Logo />
          <p>© {new Date().getFullYear()} ClipFlow</p>
        </div>
      </footer>
    </div>
  );
}