import Link from "next/link";
import {
  ArrowRight,
  Captions,
  Check,
  Crop,
  FileVideo,
  Gauge,
  Layers,
  Link2,
  Play,
  Scissors,
  ShieldCheck,
  Sparkles,
  Upload,
  Wand2,
  Zap,
} from "lucide-react";
import { HeroForm } from "@/components/hero-form";
import { Badge, Logo } from "@/components/ui";
import { PLANS, providerStatus } from "@/lib/config";
import { getCurrentUser } from "@/lib/auth";
import { startInlineWorker } from "@/lib/queue";

const FEATURES = [
  {
    icon: Sparkles,
    title: "Moment detection",
    body: "Every spoken segment is scored for hook strength, emotional pull, clarity and standalone value — not sliced at random.",
  },
  {
    icon: Captions,
    title: "Word-level captions",
    body: "Active-word highlighting, six professional presets and full control over font size, colour and position.",
  },
  {
    icon: Crop,
    title: "Vertical reframing",
    body: "9:16, 1:1, 4:5 and 16:9 crops with manual x/y positioning so the speaker stays in frame.",
  },
  {
    icon: Scissors,
    title: "Editable in one place",
    body: "Trim, restyle captions, change the background, adjust audio and re-render without leaving the browser.",
  },
  {
    icon: Zap,
    title: "Real FFmpeg exports",
    body: "H.264 MP4 with AAC audio at 720p or 1080p, verified on disk before a clip is ever marked complete.",
  },
  {
    icon: ShieldCheck,
    title: "Your media stays yours",
    body: "Signed, expiring media URLs, per-user storage isolation and server-side API keys only.",
  },
];

const STEPS = [
  { title: "Add the source", body: "Upload MP4, MOV or WebM, or paste a direct video URL. We probe duration, resolution and audio." },
  { title: "Transcribe & analyse", body: "Audio is extracted, transcribed with word timestamps, then every segment is scored for short-form potential." },
  { title: "Render the clips", body: "FFmpeg cuts, reframes, normalises audio and burns in captions. Every file is verified before it appears." },
  { title: "Edit & download", body: "Tune trimming, captions and framing, then download individual clips or a ZIP of the whole set." },
];

const FAQ = [
  {
    q: "How does ClipFlow choose which moments to clip?",
    a: "The transcript is analysed segment by segment for hooks, questions, emotional language, specific data, story markers and resolution. When an AI key is configured, a language model ranks moments with structured JSON output. Without a key, a deterministic scoring engine picks them. Every timestamp is validated against the real video duration before rendering.",
  },
  {
    q: "Does it work without an OpenAI API key?",
    a: "Yes, but transcription is the part that needs a provider. Without OPENAI_API_KEY you can paste an SRT, VTT or plain-text transcript when creating a project. Clip selection then runs in heuristic mode using that transcript, and FFmpeg still renders real captioned clips. The active mode is always shown in the dashboard.",
  },
  {
    q: "Can I import YouTube, Twitch or Kick videos?",
    a: "ClipFlow recognises and verifies links from all three with the platform's own API. Only Twitch clips can be fetched automatically: Twitch's official clip-download endpoint returns them for the channel owner or an authorised editor after you connect that account. YouTube's API never returns the video file, Kick has no public media API, and Twitch VODs only offer manual downloads — for those, attach a copy you own or are authorised to use. Live streams cannot be imported.",
  },
  {
    q: "What are the export formats and sizes?",
    a: "MP4 with H.264 video and AAC audio. Free accounts export at 720p; Pro exports at 1080p. Choose 9:16, 16:9, 1:1 or 4:5.",
  },
  {
    q: "How are credits used?",
    a: "One credit equals one minute of source video, rounded up, charged once when processing starts. A 12-minute video costs 12 credits. Re-rendering a clip after editing does not spend credits.",
  },
  {
    q: "Is the engagement score a guarantee?",
    a: "No. It is an estimate of how well a clip is structured for short-form viewing, not a prediction of views or virality.",
  },
];

const SOURCES = [
  { label: "MP4", ok: true },
  { label: "MOV", ok: true },
  { label: "WebM", ok: true },
  { label: "Direct video URL", ok: true },
  { label: "Twitch clips (authorised)", ok: true },
  { label: "YouTube / Kick links", ok: false },
  { label: "Google Drive", ok: false },
];

export default async function LandingPage() {
  // Inline worker mode: resume any job interrupted by a server restart as soon
  // as the app is visited. External worker mode ignores this.
  startInlineWorker();
  const user = await getCurrentUser();
  const status = providerStatus();
  const pro = PLANS.pro;

  return (
    <div className="overflow-x-hidden">
      <header className="sticky top-0 z-50 border-b border-line/60 bg-[#050811]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link href="/" aria-label="ClipFlow home">
            <Logo />
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-medium text-muted md:flex">
            <a href="#features" className="transition hover:text-mist">Features</a>
            <a href="#how" className="transition hover:text-mist">How it works</a>
            <a href="#pricing" className="transition hover:text-mist">Pricing</a>
            <a href="#faq" className="transition hover:text-mist">FAQ</a>
          </nav>
          <div className="flex items-center gap-2">
            {user ? (
              <Link href="/dashboard" className="btn btn-primary btn-sm sm:px-4">
                Dashboard <ArrowRight size={15} />
              </Link>
            ) : (
              <>
                <Link href="/login" className="btn btn-ghost btn-sm hidden sm:inline-flex">
                  Sign in
                </Link>
                <Link href="/signup" className="btn btn-primary btn-sm sm:px-4">
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* HERO */}
        <section className="relative isolate px-4 pt-14 pb-16 sm:px-6 sm:pt-20 lg:px-8 lg:pt-24">
          <div className="hero-glow" />
          <div className="pointer-events-none absolute inset-0 -z-10 opacity-[0.35]">
            <div className="grid-bg h-full w-full" />
          </div>
          <div className="mx-auto grid max-w-7xl items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="animate-fade-up">
              <span className="inline-flex items-center gap-2 rounded-full border border-violet/40 bg-violet/10 px-3 py-1.5 text-xs font-semibold text-violet-soft">
                <Sparkles size={13} /> AI video repurposing, end to end
              </span>
              <h1 className="mt-5 text-[2.35rem] leading-[1.05] font-extrabold tracking-tight text-mist sm:text-6xl">
                Turn long videos into{" "}
                <span className="grad-text">scroll-stopping short clips.</span>
              </h1>
              <p className="mt-5 max-w-xl text-[0.98rem] leading-relaxed text-muted sm:text-lg">
                Let AI discover your best moments, create engaging short videos, add captions, and
                prepare your content for every social platform.
              </p>
              <div className="mt-8">
                <HeroForm />
              </div>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted">
                <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-success" /> Real rendered MP4s</span>
                <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-success" /> No watermarks on Free</span>
                <span className="inline-flex items-center gap-1.5"><Check size={14} className="text-success" /> Editable captions</span>
              </div>
            </div>

            {/* Hero visual */}
            <div className="relative animate-fade-up" style={{ animationDelay: "120ms" }}>
              <div className="absolute -inset-6 -z-10 rounded-[2rem] bg-[radial-gradient(closest-side,rgba(124,58,237,.28),transparent)] blur-2xl" />
              <div className="card noise relative overflow-hidden p-4 sm:p-5">
                <div className="flex items-center justify-between pb-3">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#f87171]/70" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#fbbf24]/70" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#34d399]/70" />
                  </div>
                  <Badge tone="violet">Pipeline preview</Badge>
                </div>
                <div className="relative aspect-video overflow-hidden rounded-xl border border-line bg-[linear-gradient(135deg,#1b1338,#0b1a30_60%,#062a33)]">
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_30%,rgba(139,92,246,.45),transparent_55%)]" />
                  <div className="absolute inset-x-0 bottom-0 flex items-end gap-2 p-3">
                    <div className="flex items-center gap-2 rounded-full border border-white/10 bg-black/40 px-3 py-1.5 text-[0.68rem] font-medium text-white/90 backdrop-blur">
                      <Play size={11} fill="currentColor" /> 42:18 source · 1080p
                    </div>
                  </div>
                  <div className="absolute inset-0 grid place-items-center">
                    <div className="grid h-14 w-14 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-sm">
                      <Play size={22} fill="currentColor" />
                    </div>
                  </div>
                  <span className="absolute top-3 left-3 rounded-md bg-black/50 px-2 py-1 text-[0.62rem] font-semibold tracking-wide text-cyan-200 uppercase">
                    Landscape input
                  </span>
                </div>

                <div className="my-4 flex items-center gap-2 text-[0.7rem] font-semibold text-muted">
                  <span className="h-px flex-1 bg-line" />
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel-2 px-2.5 py-1 text-violet-soft">
                    <Wand2 size={12} /> AI finds 5 moments
                  </span>
                  <span className="h-px flex-1 bg-line" />
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { score: 92, caption: "nobody tells you this", color: "from-[#3b1d7a] via-[#1b1038] to-[#0b1a30]" },
                    { score: 84, caption: "the 3-second rule", color: "from-[#0c3b52] via-[#0a2233] to-[#08111f]" },
                    { score: 76, caption: "I lost everything", color: "from-[#4a1d3d] via-[#26102a] to-[#0b1220]" },
                  ].map((clip, i) => (
                    <div
                      key={clip.caption}
                      className={`relative aspect-[9/16] overflow-hidden rounded-lg border border-white/10 bg-gradient-to-b ${clip.color}`}
                      style={{ animation: `floaty ${6 + i}s ease-in-out ${i * 0.4}s infinite` }}
                    >
                      <div className="absolute top-1.5 left-1.5 rounded bg-black/45 px-1.5 py-0.5 text-[0.56rem] font-bold text-emerald-300">
                        {clip.score}
                      </div>
                      <div className="absolute inset-x-1 bottom-2 rounded bg-black/45 px-1 py-1 text-center text-[0.5rem] leading-tight font-bold tracking-tight text-white uppercase backdrop-blur-[2px]">
                        {clip.caption}
                      </div>
                      <div className="absolute top-1/2 left-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/20 bg-white/10" />
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex items-center justify-between text-[0.68rem] text-muted">
                  <span className="inline-flex items-center gap-1"><Layers size={11} /> 9:16 · captions burned in</span>
                  <span className="inline-flex items-center gap-1"><FileVideo size={11} /> H.264 · AAC</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FEATURES */}
        <section id="features" className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto max-w-7xl">
            <div className="max-w-2xl">
              <p className="eyebrow">Built for the whole pipeline</p>
              <h2 className="mt-3 text-3xl font-bold sm:text-4xl">
                Everything between “long video” and “postable clip”.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
                No black boxes. Real transcription, real scoring, real FFmpeg renders — and every
                stage is visible while it runs.
              </p>
            </div>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => (
                <div key={feature.title} className="card card-hover p-5">
                  <div className="grid h-10 w-10 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
                    <feature.icon size={19} />
                  </div>
                  <h3 className="mt-4 text-base font-semibold text-mist">{feature.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{feature.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CAPTION STYLES */}
        <section className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto max-w-7xl">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="eyebrow">Example clip styling</p>
                <h2 className="mt-3 text-3xl font-bold sm:text-4xl">Six looks, one click.</h2>
                <p className="mt-3 max-w-xl text-sm text-muted sm:text-base">
                  These are style previews of the caption presets, not generated user results. Your
                  clips are rendered with the same FFmpeg pipeline.
                </p>
              </div>
              <Link href="/dashboard/templates" className="btn btn-secondary btn-sm">
                Try the styles <ArrowRight size={14} />
              </Link>
            </div>
            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { name: "Clean", bg: "from-[#17243c] to-[#0a1120]", color: "text-white", weight: "font-semibold", upper: false },
                { name: "Bold", bg: "from-[#2a1550] to-[#0d0a1d]", color: "text-white", weight: "font-extrabold", upper: true },
                { name: "Minimal", bg: "from-[#1b2334] to-[#0b1018]", color: "text-slate-100", weight: "font-normal", upper: false },
                { name: "Podcast", bg: "from-[#3a2a12] to-[#161007]", color: "text-amber-100", weight: "font-bold", upper: false },
                { name: "Highlight", bg: "from-[#3b1d7a] to-[#120a26]", color: "text-white", weight: "font-extrabold", upper: true },
                { name: "Social", bg: "from-[#4a1533] to-[#190610]", color: "text-white", weight: "font-extrabold", upper: true },
              ].map((preset) => (
                <div key={preset.name} className="group">
                  <div className={`relative aspect-[9/16] overflow-hidden rounded-xl border border-line bg-gradient-to-b ${preset.bg}`}>
                    <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 text-center">
                      <p className={`${preset.color} ${preset.weight} text-[0.72rem] leading-snug drop-shadow-[0_2px_2px_rgba(0,0,0,.9)] ${preset.upper ? "uppercase" : ""}`}>
                        this is the part <span className="text-violet-300">everyone</span> shares
                      </p>
                    </div>
                    <span className="absolute top-2 left-2 rounded bg-black/40 px-1.5 py-0.5 text-[0.54rem] font-bold text-white/80">
                      {preset.name}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section id="how" className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto max-w-7xl">
            <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-start">
              <div>
                <p className="eyebrow">How it works</p>
                <h2 className="mt-3 text-3xl font-bold sm:text-4xl">Four steps. No timeline wrangling.</h2>
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  A processing job runs on the server, persists across refreshes, and reports each
                  stage — from audio extraction to final render.
                </p>
                <div className="mt-6 flex flex-wrap gap-2">
                  <Badge tone={status.mode === "ai" ? "violet" : "warning"}>
                    {status.mode === "ai" ? "AI provider connected" : "Heuristic mode"}
                  </Badge>
                  <Badge>FFmpeg pipeline</Badge>
                  <Badge>Word timestamps</Badge>
                </div>
              </div>
              <div className="space-y-3">
                {STEPS.map((step, i) => (
                  <div key={step.title} className="card flex gap-4 p-4 sm:p-5">
                    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-violet/30 bg-violet/10 text-sm font-bold text-violet-soft">
                      {i + 1}
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-mist sm:text-base">{step.title}</h3>
                      <p className="mt-1 text-sm leading-relaxed text-muted">{step.body}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* SOURCES + LIMITS */}
        <section className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-2">
            <div className="card p-6">
              <div className="flex items-center gap-2">
                <Upload size={18} className="text-violet-soft" />
                <h2 className="text-xl font-bold">Supported sources</h2>
              </div>
              <p className="mt-2 text-sm text-muted">
                Upload from your phone or computer, or point ClipFlow at a direct, publicly
                accessible video URL.
              </p>
              <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {SOURCES.map((source) => (
                  <div
                    key={source.label}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                      source.ok
                        ? "border-line bg-panel-2 text-mist"
                        : "border-line/60 bg-transparent text-muted/70"
                    }`}
                  >
                    {source.ok ? (
                      <Check size={14} className="text-success" />
                    ) : (
                      <Gauge size={14} className="text-muted/60" />
                    )}
                    {source.label}
                    {!source.ok && <span className="ml-auto text-[0.6rem] uppercase">off</span>}
                  </div>
                ))}
              </div>
            </div>
            <div className="card p-6">
              <div className="flex items-center gap-2">
                <Link2 size={18} className="text-cyan" />
                <h2 className="text-xl font-bold">Honest limits</h2>
              </div>
              <ul className="mt-4 space-y-3 text-sm text-muted">
                <li className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan" />
                  Automatic transcription and AI moment ranking need an OpenAI key or local Whisper.
                  Without one you paste a transcript and moments are scored heuristically — the run
                  is labelled heuristic, never shown as AI.
                </li>
                <li className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan" />
                  YouTube, Twitch and Kick links are recognised and checked with each platform&apos;s
                  own API. Only Twitch clips from the connected channel can be downloaded
                  automatically; YouTube returns no video file and Kick has no public media API, so
                  those wait for a copy you attach. Live streams are never recorded.
                </li>
                <li className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan" />
                  Smart face tracking is not enabled. Reframing is a centre crop you nudge with the
                  horizontal and vertical framing controls in the editor.
                </li>
                <li className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan" />
                  B-roll insertion and noise reduction are not in this build. No stock provider or
                  denoise model is connected, so neither is offered as a switch that does nothing.
                </li>
                <li className="flex gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan" />
                  Email is not configured: password-reset links and job notifications appear in the
                  app only.
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto max-w-5xl">
            <div className="text-center">
              <p className="eyebrow">Pricing</p>
              <h2 className="mt-3 text-3xl font-bold sm:text-4xl">Start free. Upgrade when you publish weekly.</h2>
            </div>
            <div className="mt-10 grid gap-4 md:grid-cols-2">
              {[PLANS.free, pro].map((plan) => (
                <div
                  key={plan.id}
                  className={`card relative p-6 ${plan.id === "pro" ? "border-violet/40" : ""}`}
                  style={plan.id === "pro" ? { boxShadow: "0 30px 70px -50px rgba(124,58,237,.9)" } : undefined}
                >
                  {plan.id === "pro" && (
                    <span className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-violet to-cyan px-2.5 py-1 text-[0.62rem] font-bold tracking-wide text-white uppercase">
                      Most popular
                    </span>
                  )}
                  <h3 className="text-lg font-bold">{plan.name}</h3>
                  <p className="mt-1 text-sm text-muted">{plan.description}</p>
                  <p className="mt-5 flex items-baseline gap-1">
                    <span className="text-4xl font-extrabold tracking-tight">
                      {plan.price === 0 ? "$0" : `$${plan.price}`}
                    </span>
                    <span className="text-sm text-muted">/month</span>
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-muted">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex gap-2">
                        <Check size={15} className="mt-0.5 shrink-0 text-success" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  <Link
                    href={user ? "/dashboard/subscription" : "/signup"}
                    className={`btn mt-6 w-full ${plan.id === "pro" ? "btn-primary" : "btn-secondary"}`}
                  >
                    {plan.id === "pro" ? "Upgrade to Pro" : "Start free"}
                  </Link>
                </div>
              ))}
            </div>
            <p className="mt-5 text-center text-xs text-muted">
              1 credit = 1 minute of source video. Payments run through Paystack with
              server-side webhook verification when configured.
            </p>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="border-t border-line/60 px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <div className="mx-auto max-w-3xl">
            <p className="eyebrow text-center">FAQ</p>
            <h2 className="mt-3 text-center text-3xl font-bold sm:text-4xl">Questions, answered plainly.</h2>
            <div className="mt-8 space-y-2.5">
              {FAQ.map((item) => (
                <details key={item.q} className="card group p-4 sm:p-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-mist sm:text-base">
                    {item.q}
                    <span className="text-muted transition group-open:rotate-45" aria-hidden>
                      +
                    </span>
                  </summary>
                  <p className="mt-3 text-sm leading-relaxed text-muted">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="px-4 pb-20 sm:px-6 lg:px-8">
          <div className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl border border-violet/30 bg-[linear-gradient(120deg,rgba(76,29,149,.55),rgba(8,47,73,.6))] px-6 py-12 text-center sm:px-12">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,.08),transparent_50%)]" />
            <h2 className="relative text-3xl font-bold sm:text-4xl">Your next 10 clips are in your last video.</h2>
            <p className="relative mx-auto mt-3 max-w-lg text-sm text-slate-200/80">
              Join ClipFlow and turn one long recording into a week of short-form content.
            </p>
            <div className="relative mt-7 flex flex-wrap justify-center gap-3">
              <Link href={user ? "/dashboard/create" : "/signup"} className="btn btn-primary">
                {user ? "Create clips" : "Get started free"} <ArrowRight size={16} />
              </Link>
              <Link href="/login" className="btn btn-secondary">Sign in</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line/60 px-4 py-10 sm:px-6 lg:px-8">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-xs">
            <Logo />
            <p className="mt-3 text-xs leading-relaxed text-muted">
              AI-assisted repurposing for creators. ClipFlow is an independent product; it is not
              affiliated with any social platform.
            </p>
          </div>
          <div className="flex flex-wrap gap-x-10 gap-y-4 text-xs">
            <div className="space-y-2">
              <p className="font-semibold text-mist">Product</p>
              <a href="#features" className="block text-muted hover:text-mist">Features</a>
              <a href="#pricing" className="block text-muted hover:text-mist">Pricing</a>
              <Link href="/dashboard/help" className="block text-muted hover:text-mist">Help center</Link>
            </div>
            <div className="space-y-2">
              <p className="font-semibold text-mist">Account</p>
              <Link href="/login" className="block text-muted hover:text-mist">Sign in</Link>
              <Link href="/signup" className="block text-muted hover:text-mist">Create account</Link>
              <Link href="/dashboard/settings" className="block text-muted hover:text-mist">Settings</Link>
            </div>
          </div>
        </div>
        <div className="mx-auto mt-8 flex max-w-7xl flex-col gap-2 border-t border-line/60 pt-5 text-[0.7rem] text-muted sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} ClipFlow. All rights reserved.</p>
          <p>Estimated engagement scores are not guarantees of performance.</p>
        </div>
      </footer>
    </div>
  );
}
