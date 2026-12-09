"use client";

import { AlertTriangle, RotateCcw } from "lucide-react";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-lg py-12 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl border border-red-400/30 bg-red-400/10 text-red-300">
        <AlertTriangle size={22} />
      </div>
      <h1 className="mt-4 text-lg font-semibold text-mist">Something went wrong</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        This screen could not load. Your projects and clips are safe — try again, and if it keeps
        happening, contact support.
      </p>
      {error.digest && (
        <p className="mt-2 text-[0.68rem] text-muted/70">Reference: {error.digest}</p>
      )}
      <button type="button" onClick={reset} className="btn btn-primary btn-sm mt-5">
        <RotateCcw size={14} /> Try again
      </button>
    </div>
  );
}
