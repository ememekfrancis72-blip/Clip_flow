"use client";

export function ReframeDemo() {
  return (
    <div className="relative mx-auto w-full max-w-md overflow-hidden rounded-2xl border border-line bg-panel/60 p-4" aria-hidden>
      <div className="text-[0.68rem] uppercase tracking-wider text-muted">Smart reframe</div>
      <div className="relative mt-3 aspect-video w-full overflow-hidden rounded-xl border border-line/70 bg-navy">
        <div className="absolute inset-0 bg-gradient-to-r from-violet/15 via-transparent to-cyan/15" />
        <span className="lt-reframe-box absolute top-1/2 left-4 -translate-y-1/2">
          <span className="block h-3 w-3 rounded-full bg-cyan shadow-[0_0_10px_2px_rgba(103,232,249,.6)]" />
        </span>
        <span className="lt-reframe-box absolute top-0 bottom-0 w-[22%] border-2 border-violet-soft/80 bg-violet/10" />
      </div>
      <p className="mt-3 text-xs text-muted">
        A 9:16 crop window tracks the active subject across the frame.
      </p>
    </div>
  );
}
