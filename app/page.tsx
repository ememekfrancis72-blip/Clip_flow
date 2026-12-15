import Link from "next/link";
import {
  ArrowRight,
  Captions,
  Check,
  ChevronDown,
  Crop,
  Film,
  HandCoins,
  Link2,
  Play,
  ScanFace,
  Scissors,
  Share2,
  Sparkles,
  Upload,
  Zap,
} from "lucide-react";
import { HeroForm } from "@/components/hero-form";
import { LivingTimeline } from "@/components/living-timeline";
import { ReframeDemo } from "@/components/reframe-demo";
import { Logo } from "@/components/ui";
import { ThemeToggle } from "@/components/theme-toggle";
import { PLANS, providerStatus } from "@/lib/config";
import { formatMoney } from "@/lib/pricing";
import { getCreditConfig } from "@/lib/credits";
import { getCurrentUser } from "@/lib/auth";
import { startInlineWorker } from "@/lib/queue";

const FEATURES = [
  {
    icon: Sparkles,
    title: "AI moment detection",
    body: "ClipFlow reads the transcript and scores every segment for hooks, emotion and standalone value.",
  },
  {
    icon: Scissors,
    title: "Smart reframe",
    body: "Face tracking, active speaker and multi-person crops turn landscape footage into vertical video.",
  },
  {
    icon: Captions,
    title: "Editable captions",
    body: "Word-level subtitles with clean presets, colours and sizes. Edit any line before you export.",
  },
  {
    icon: Film,
    title: "Real MP4 renders",
    body: "H.264 exports for 9:16, 1:1, 4:5 and 16:9. No watermarks. Every file is checked before delivery.",
  },
  {
    icon: Link2,
    title: "Any source",
    body: "Upload MP4, MOV or WebM files, paste a direct video URL, or import from YouTube, Twitch and Kick.",
  },
  {
    icon: Zap,
    title: "Fast pipeline",
    body: "Audio, transcript, clip scoring and rendering run in one visible pipeline from a single dashboard.",
  },
];

const STEPS = [
  {
    title: "Upload or paste a link",
    body: "Drop in a long recording from your device, or import a video from a supported link.",
  },
  {
    title: "AI finds the best moments",
    body: "ClipFlow transcribes the video, analyses the story and proposes clips with engagement scores.",
  },
  {
    title: "Edit, reframe and export",
    body: "Fine-tune timing, captions and framing in the editor. Download individual MP4s or a ZIP.",
  },
];

const FAQS = [
  {
    q: "How does ClipFlow find the best moments?",
    a: "ClipFlow transcribes your video, then scores each segment for hooks, emotional peaks and standalone meaning. You get suggested clips with start and end times, scores and reasoning. You stay in control and can edit every clip.",
  },
  {
    q: "What video formats can I upload?",
    a: "MP4, MOV and WebM files up to 500 MB. You can also paste a direct video link or import from YouTube, Twitch and Kick. ClipFlow converts sources with FFmpeg.",
  },
  {
    q: "Do the clips have watermarks?",
    a: "No. Rendered clips are clean MP4 files. Pro users can also add their own brand logo as a custom watermark.",
  },
  {
    q: "Can I edit the clips after AI generates them?",
    a: "Yes. The editor lets you trim timing, adjust captions, change aspect ratio, pick a Smart Reframe mode, adjust crop position and zoom, and export again.",
  },
  {
    q: "How does the referral programme work?",
    a: "Every account gets a personal referral link. When someone signs up through your link and pays for a plan, you earn a commission on that payment. Commission rates, validation time and withdrawal minimums are shown in your affiliate dashboard.",
  },
  {
    q: "Can I cancel my subscription at any time?",
    a: "Yes. Your plan stays active until the end of the current billing period. You keep full access to your projects, clips and exports.",
  },
];

export default async function LandingPage() {
  startInlineWorker();
  const user = await getCurrentUser();
  const status = providerStatus();
  const cfg = getCreditConfig();
  const pricingPlans = [PLANS.free, PLANS.pro, PLANS.premium].map((plan) => ({
    ...plan,
    priceLabel:
      plan.id === "free"
        ? "$0"
        : formatMoney(
            plan.id === "premium" ? cfg.planPrices.premiumMinor : cfg.planPrices.proMinor,
            cfg.planPrices.currency,
          ),
  }));
  const startHref = user ? "/dashboard" : "/signup";

  return (
    <div className="min-h-screen overflow-x-clip">
      <header className="header-blur sticky top-0 z-50 border-b border-line">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" aria-label="ClipFlow home" className="shrink-0">
            <Logo />
          </Link>
          <nav className="hidden items-center gap-7 md:flex" aria-label="Main navigation">
            <a href="#features" className="nav-link">Features</a>
            <a href="#how-it-works" className="nav-link">How it works</a>
            <a href="#reframe" className="nav-link">Smart reframe</a>
            <a href="#pricing" className="nav-link">Pricing</a>
            <a href="#referral" className="nav-link">Referrals</a>
            <a href="#faq" className="nav-link">FAQ</a>
          </nav>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <ThemeToggle />
            {user ? (
              <Link href="/dashboard" className="btn btn-primary btn-sm">
                Dashboard <ArrowRight size={14} />
              </Link>
            ) : (
              <>
                <Link href="/login" className="btn btn-ghost btn-sm hidden min-[400px]:inline-flex">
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
        <section className="relative px-4 pt-16 pb-14 sm:px-6 sm:pt-24 sm:pb-20">
          <div className="hero-glow" aria-hidden />
          <div className="hero-grid" aria-hidden />
          <div className="relative mx-auto max-w-4xl text-center">
            <span className="inline-flex items-center gap-2 rounded-full border border-line bg-panel/70 px-3.5 py-1.5 text-xs font-medium text-muted">
              <Sparkles size={13} className="text-violet-soft" />
              AI video repurposing for creators
            </span>
            <h1 className="mx-auto mt-6 max-w-3xl text-4xl font-bold tracking-tight sm:text-6xl lg:text-[4.1rem]">
              Turn long videos into <span className="grad-text">moments worth sharing.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">
              ClipFlow finds your best moments, reframes them for every platform, and renders
              captioned clips ready to post.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link href={startHref} className="btn btn-primary btn-lg">
                Get started free <ArrowRight size={17} />
              </Link>
              {user ? (
                <Link href="/dashboard/create" className="btn btn-secondary btn-lg">
                  <Upload size={16} /> Create a clip
                </Link>
              ) : (
                <Link href="/login" className="btn btn-secondary btn-lg">
                  Sign in
                </Link>
              )}
            </div>
            <div className="mx-auto mt-8 flex max-w-2xl justify-center">
              <HeroForm />
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-violet-soft" /> Real MP4s</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-violet-soft" /> No watermarks</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-violet-soft" /> Editable captions</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-violet-soft" /> Smart reframe</span>
            </div>
          </div>

          {/* PRODUCT PREVIEW */}
          <div className="relative mx-auto mt-14 max-w-5xl">
            <div className="pointer-events-none absolute -inset-x-6 -top-8 bottom-0 rounded-[2rem] bg-violet/10 blur-3xl" aria-hidden />
            <div className="relative rounded-2xl border border-line bg-panel/80 p-1.5 shadow-[0_40px_100px_-50px_var(--shadow-strong)]">
              <div className="rounded-[0.9rem] border border-line-soft bg-navy/60 p-2 sm:p-3">
                <LivingTimeline />
              </div>
            </div>
          </div>
        </section>

        {/* FEATURES */}
        <section id="features" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto max-w-6xl">
            <div className="max-w-2xl">
              <p className="eyebrow">Features</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
                Everything you need, in one workspace.
              </h2>
              <p className="mt-3 text-base text-muted">
                From source video to finished short clips without swapping tools.
              </p>
            </div>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((f) => (
                <article key={f.title} className="card card-hover p-5 sm:p-6">
                  <span className="feature-icon">
                    <f.icon size={19} />
                  </span>
                  <h3 className="mt-4 text-base font-semibold text-mist">{f.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{f.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* SMART REFRAME */}
        <section id="reframe" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto grid max-w-6xl items-center gap-8 lg:grid-cols-2">
            <div>
              <p className="eyebrow">Smart reframe</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
                Landscape to portrait, automatically.
              </h2>
              <p className="mt-3 max-w-lg text-base leading-relaxed text-muted">
                Choose how ClipFlow frames your subject. Every mode keeps the speaker sharp and
                centred, so your clips look like they were shot for vertical from the start.
              </p>
              <ul className="mt-6 grid gap-2.5 text-sm text-mist sm:grid-cols-2">
                {[
                  "Auto face tracking",
                  "Active speaker",
                  "Multi-person framing",
                  "Centre crop",
                  "Manual position",
                  "Crop and zoom controls",
                ].map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-violet/20 text-violet-soft">
                      <Check size={12} />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
              <Link href={startHref} className="btn btn-primary mt-7">
                Try Smart Reframe <ArrowRight size={16} />
              </Link>
            </div>
            <div className="rounded-2xl border border-line bg-panel/60 p-3 sm:p-5">
              <ReframeDemo />
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section id="how-it-works" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto max-w-6xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="eyebrow">How it works</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
                Three steps to your next viral clip.
              </h2>
            </div>
            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {STEPS.map((step, i) => (
                <div key={step.title} className="card p-6">
                  <div className="flex items-center justify-between">
                    <span className="step-num">0{i + 1}</span>
                    <span className="text-xs font-medium text-muted">Step {i + 1}</span>
                  </div>
                  <h3 className="mt-4 text-base font-semibold text-mist">{step.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="eyebrow">Pricing</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Simple credit pricing.</h2>
              <p className="mt-3 text-base text-muted">
                Start free with {cfg.allowances.freeDaily} credits every day. Upgrade when you need more.
                Credit use depends on video duration, output quality, selected AI features and processing complexity.
              </p>
            </div>
            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {pricingPlans.map((plan) => {
                const highlight = plan.id === "pro";
                return (
                  <div
                    key={plan.id}
                    className={
                      highlight
                        ? "relative rounded-2xl border border-violet-bright/45 bg-panel p-6 shadow-[0_24px_60px_-32px_rgba(124,58,237,0.65)] sm:p-7"
                        : "card flex flex-col p-6 sm:p-7"
                    }
                  >
                    {highlight && (
                      <span className="absolute -top-2.5 right-5 rounded-full bg-gradient-to-r from-violet to-violet-bright px-2.5 py-1 text-[0.62rem] font-bold uppercase tracking-wide text-white">
                        Most popular
                      </span>
                    )}
                    <h3 className="text-lg font-semibold">{plan.name}</h3>
                    <p className="mt-1 text-sm text-muted">{plan.description}</p>
                    <p className="mt-5 flex items-baseline gap-1">
                      <span className="text-4xl font-bold tracking-tight">{plan.priceLabel}</span>
                      <span className="text-sm text-muted">/mo</span>
                    </p>
                    <p className="mt-1 text-xs font-semibold text-violet-soft">
                      {plan.id === "free"
                        ? `${cfg.allowances.freeDaily} daily credits`
                        : `${(plan.id === "premium" ? cfg.allowances.premiumMonthly : cfg.allowances.proMonthly).toLocaleString()} monthly credits`}
                    </p>
                    <ul className="mt-5 flex-1 space-y-2.5 text-sm text-muted">
                      {plan.features.slice(0, 6).map((feature) => (
                        <li key={feature} className="flex gap-2.5">
                          <Check size={15} className="mt-0.5 shrink-0 text-violet-soft" />
                          {feature}
                        </li>
                      ))}
                    </ul>
                    <Link
                      href={user ? "/dashboard/subscription" : "/signup"}
                      className={`btn mt-7 w-full ${plan.id !== "free" ? "btn-primary" : "btn-secondary"}`}
                    >
                      {plan.id === "free" ? "Start free" : plan.id === "premium" ? "Go Premium" : "Upgrade to Pro"}
                    </Link>
                  </div>
                );
              })}
            </div>
            <p className="mx-auto mt-6 max-w-3xl text-center text-xs leading-relaxed text-muted">
              Every generation is priced before it starts: duration × quality tier + selected AI features, capped per
              generation. Need more? Extra credit packs are available from your credit wallet.
            </p>
          </div>
        </section>

        {/* REFERRAL */}
        <section id="referral" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto max-w-6xl">
            <div className="relative overflow-hidden rounded-2xl border border-line bg-panel p-6 sm:p-10">
              <div
                className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-violet/20 blur-3xl"
                aria-hidden
              />
              <div className="relative grid items-center gap-8 lg:grid-cols-[1.15fr_0.85fr]">
                <div>
                  <span className="feature-icon">
                    <HandCoins size={19} />
                  </span>
                  <p className="eyebrow mt-5">Referral programme</p>
                  <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
                    Share ClipFlow. Earn on every payment.
                  </h2>
                  <p className="mt-3 max-w-xl text-base leading-relaxed text-muted">
                    Invite creators to ClipFlow with your personal link. When someone you refer
                    upgrades to a paid plan, you earn a commission. Track clicks, earnings and
                    withdrawals in your affiliate dashboard.
                  </p>
                  <div className="mt-7 flex flex-wrap gap-3">
                    <Link href={user ? "/dashboard/affiliate" : "/signup"} className="btn btn-primary">
                      {user ? "Open affiliate dashboard" : "Join the programme"} <ArrowRight size={16} />
                    </Link>
                    {!user && (
                      <Link href="/login" className="btn btn-secondary">
                        I already have an account
                      </Link>
                    )}
                  </div>
                </div>
                <div className="space-y-3">
                  {[
                    { icon: Share2, title: "Share your link", body: "Copy your link and share it anywhere. Every signup is tracked securely." },
                    { icon: HandCoins, title: "Earn commission", body: "Commission is added to your wallet when a referred payment is confirmed." },
                    { icon: Crop, title: "Withdraw when ready", body: "Request a withdrawal once your balance reaches the minimum shown in your dashboard." },
                  ].map((item) => (
                    <div key={item.title} className="flex items-start gap-3 rounded-xl border border-line bg-panel-2/60 p-4">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-violet/15 text-violet-soft">
                        <item.icon size={17} />
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-mist">{item.title}</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted">{item.body}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="mx-auto max-w-3xl">
            <div className="text-center">
              <p className="eyebrow">FAQ</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">
                Questions, answered.
              </h2>
            </div>
            <div className="mt-8 space-y-3">
              {FAQS.map((item) => (
                <details key={item.q} className="faq-item group">
                  <summary>
                    <span>{item.q}</span>
                    <ChevronDown
                      size={17}
                      className="shrink-0 text-muted transition-transform duration-200 group-open:rotate-180 group-open:text-violet-soft"
                    />
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="border-t border-line px-4 py-16 sm:px-6 sm:py-20">
          <div className="relative mx-auto max-w-5xl overflow-hidden rounded-2xl border border-violet-bright/30 bg-gradient-to-br from-violet/25 via-panel to-panel px-6 py-12 text-center sm:px-10 sm:py-16">
            <div className="hero-grid opacity-60" aria-hidden />
            <div className="relative">
              <Play size={22} className="mx-auto text-violet-soft" />
              <h2 className="mx-auto mt-4 max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">
                Your next clips are in your last video.
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-sm text-muted sm:text-base">
                Upload a recording and let ClipFlow find the moments worth sharing.
              </p>
              <div className="mt-7 flex flex-wrap justify-center gap-3">
                <Link href={user ? "/dashboard/create" : "/signup"} className="btn btn-primary btn-lg">
                  {user ? "Create clips" : "Get started free"} <ArrowRight size={17} />
                </Link>
                {!user && (
                  <Link href="/login" className="btn btn-secondary btn-lg">
                    Sign in
                  </Link>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line px-4 py-12 sm:px-6">
        <div className="mx-auto max-w-6xl">
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
            <div>
              <Logo />
              <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted">
                AI video repurposing for creators. Long videos in, shareable clips out.
              </p>
              <p className="mt-4 inline-flex items-center gap-2 text-xs text-muted">
                <ScanFace size={14} className="text-violet-soft" />
                Smart reframe · Captions · MP4 exports
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-mist">Product</p>
              <ul className="mt-3 space-y-2">
                <li><a href="#features" className="footer-link">Features</a></li>
                <li><a href="#how-it-works" className="footer-link">How it works</a></li>
                <li><a href="#pricing" className="footer-link">Pricing</a></li>
                <li><a href="#referral" className="footer-link">Referrals</a></li>
              </ul>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-mist">Account</p>
              <ul className="mt-3 space-y-2">
                <li><Link href={user ? "/dashboard" : "/login"} className="footer-link">{user ? "Dashboard" : "Sign in"}</Link></li>
                <li><Link href={user ? "/dashboard/subscription" : "/signup"} className="footer-link">{user ? "Subscription" : "Create account"}</Link></li>
                <li><Link href="/dashboard/affiliate" className="footer-link">Affiliate dashboard</Link></li>
              </ul>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-mist">Legal</p>
              <ul className="mt-3 space-y-2">
                <li><Link href="/privacy" className="footer-link">Privacy policy</Link></li>
                <li><Link href="/terms" className="footer-link">Terms of service</Link></li>
              </ul>
            </div>
          </div>
          <div className="mt-10 flex flex-col gap-2 border-t border-line pt-6 text-xs text-muted sm:flex-row sm:items-center sm:justify-between">
            <p>© {new Date().getFullYear()} ClipFlow. All rights reserved.</p>
            <p>Made for creators.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
