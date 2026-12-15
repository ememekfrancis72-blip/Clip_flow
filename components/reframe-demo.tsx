"use client";

export function ReframeDemo() {
  return (
    <div className="relative mx-auto w-full max-w-md overflow-hidden rounded-2xl border border-line bg-panel/70 p-4" aria-hidden>
      <div className="flex items-center justify-between text-[0.68rem] uppercase tracking-wider text-muted">
        <span>Smart reframe</span>
        <span className="rounded-full border border-violet-bright/30 bg-violet/15 px-2 py-0.5 text-[0.6rem] font-semibold text-violet-soft">
          Auto face tracking
        </span>
      </div>
      <div className="relative mt-3 aspect-video w-full overflow-hidden rounded-xl border border-line-soft bg-navy">
        <div className="absolute inset-0 bg-gradient-to-r from-violet/25 via-transparent to-violet-bright/20" />
        <div
          className="absolute inset-0 opacity-50"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.05) 1px, transparent 1px)",
            backgroundSize: "28px 28px",
          }}
        />
        <span className="lt-reframe-box absolute top-1/2 left-4 -translate-y-1/2">
          <span className="block h-3 w-3 rounded-full bg-violet-soft shadow-[0_0_10px_2px_rgba(192,132,252,0.6)]" />
        </span>
        <span className="lt-reframe-box absolute top-0 bottom-0 w-[22%] rounded-lg border-2 border-violet-soft/80 bg-violet/15" />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 text-[0.68rem] text-muted">
        <span>9:16 crop window</span>
        <span>Tracks the active subject</span>
      </div>
    </div>
  );
}
