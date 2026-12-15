"use client";

import { Sparkles } from "lucide-react";

export function LivingTimeline() {
  const markers = [18, 34, 52, 71, 86];
  const cards = [
    { title: "Hook", sub: "0:03 – 0:18", score: 92 },
    { title: "Story", sub: "0:21 – 0:46", score: 84 },
    { title: "Punchline", sub: "0:52 – 1:05", score: 96 },
  ];

  return (
    <div
      className="relative mx-auto w-full max-w-5xl overflow-hidden rounded-2xl border border-line bg-panel/70 p-4 sm:p-6"
      aria-hidden
    >
      <div className="flex items-center justify-between text-[0.68rem] uppercase tracking-wider text-muted">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles size={12} className="text-violet-soft" /> Living timeline
        </span>
        <span>1 long video → 3 clips</span>
      </div>

      <div className="lt-strip relative mt-4 h-16 w-full overflow-hidden rounded-xl border border-line/70 bg-navy">
        <div className="absolute inset-0 bg-gradient-to-r from-violet/25 via-violet-bright/10 to-violet/25" />
        <div className="absolute inset-y-0 left-0 right-0 flex items-center px-4">
          <div className="h-1.5 w-full rounded-full bg-line/80" />
        </div>
        {markers.map((m, i) => (
          <span
            key={m}
            className="lt-marker absolute top-1/2 -translate-y-1/2"
            style={{ left: `${m}%`, animationDelay: `${i * 0.15}s` }}
          >
            <span className="block h-5 w-0.5 rounded-full bg-violet-soft shadow-[0_0_8px_1px_rgba(192,132,252,0.55)]" />
          </span>
        ))}
        <span className="timeline-scan" />
      </div>

      <div className="mt-5 grid grid-cols-3 gap-3">
        {cards.map((c, i) => (
          <div
            key={c.title}
            className="lt-card rounded-xl border border-line bg-panel-2 p-3"
            style={{ animationDelay: `${0.4 + i * 0.15}s` }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-mist">{c.title}</span>
              <span className="text-[0.62rem] font-semibold text-violet-soft">{c.score}</span>
            </div>
            <p className="mt-1 text-[0.62rem] text-muted">{c.sub}</p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line/60">
              <div className="h-full rounded-full bg-violet" style={{ width: `${c.score}%` }} />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-5 flex items-center gap-4">
        <div className="lt-vertical relative h-40 w-24 shrink-0 overflow-hidden rounded-xl border border-line bg-black">
          <div className="absolute inset-0 bg-gradient-to-b from-violet-bright/40 via-violet/15 to-black" />
          <div className="absolute inset-x-2 bottom-6 rounded-md bg-black/60 px-2 py-1 text-center">
            <span className="lt-caption block text-[0.55rem] font-bold uppercase tracking-wide text-white">
              This is the moment
            </span>
          </div>
          <div className="absolute inset-0 grid place-items-center">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-white/20 backdrop-blur">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-mist">Landscape → 9:16</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            The scanner finds high-engagement moments, splits them into clips, reframes to vertical
            and burns word-level captions — automatically.
          </p>
        </div>
      </div>
    </div>
  );
}
