import { useId, type ReactNode } from "react";

export function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export function Logo({ compact = false }: { compact?: boolean }) {
  // Unique per instance: two logos on one page must not share gradient ids.
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const markId = `cf-mark-${uid}`;
  const playId = `cf-play-${uid}`;
  return (
    <span
      className="inline-flex items-center gap-[0.32rem]"
      role="img"
      aria-label="ClipFlow"
    >
      {/* Brand mark: thick purple C with a near-black play triangle. The C is the C of ClipFlow. */}
      <svg width="33" height="33" viewBox="0 0 32 32" fill="none" aria-hidden className="shrink-0">
        <defs>
          <linearGradient id={markId} x1="26" y1="5" x2="7" y2="27" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#C77DFF" />
            <stop offset="0.55" stopColor="#8A1BFF" />
            <stop offset="1" stopColor="#5E0FD6" />
          </linearGradient>
        </defs>
        <path
          d="M25.2 7.4C22.4 4.6 19.2 3.9 16 3.9C9.4 3.9 4.1 8.8 4.1 16C4.1 23.2 9.4 28.1 16 28.1C19.2 28.1 22.4 27.4 25.2 24.6"
          stroke={`url(#${markId})`}
          strokeWidth="6.8"
          strokeLinecap="round"
        />
        <linearGradient id={playId} x1="12" y1="9" x2="21" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2A1046" />
          <stop offset="1" stopColor="#08070D" />
        </linearGradient>
        <path
          d="M12.3 10 22.4 16 12.3 22Z"
          fill={`url(#${playId})`}
          stroke={`url(#${playId})`}
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (
        <span
          aria-hidden
          className="text-[1.3rem] font-bold leading-none tracking-tight text-mist"
        >
          lip<span className="logo-flow">Flow</span>
        </span>
      )}
    </span>
  );
}

export function Badge({
  children,
  tone = "default",
  className,
}: {
  children: ReactNode;
  tone?: "default" | "violet" | "cyan" | "success" | "danger" | "warning";
  className?: string;
}) {
  const toneClass = tone === "default" ? "" : `badge-${tone}`;
  return <span className={cx("badge", toneClass, className)}>{children}</span>;
}

export function ProgressBar({
  value,
  tone = "violet",
  className,
}: {
  value: number;
  tone?: "violet" | "cyan" | "success";
  className?: string;
}) {
  const v = Math.min(100, Math.max(0, value));
  const gradient =
    tone === "success"
      ? "linear-gradient(90deg,#10b981,#34d399)"
      : tone === "cyan"
        ? "linear-gradient(90deg,#0891b2,#22d3ee)"
        : "linear-gradient(90deg,#7c3aed,#6366f1,#22d3ee)";
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v)}
      className={cx("progress-bar-track h-2 w-full overflow-hidden rounded-full", className)}
    >
      <div
        className="h-full rounded-full transition-[width] duration-500 ease-out"
        style={{ width: `${v}%`, background: gradient }}
      />
    </div>
  );
}

export function ScoreRing({ score, size = 46 }: { score: number; size?: number }) {
  const value = Math.min(100, Math.max(0, Math.round(score)));
  const stroke = 4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - value / 100);
  const color =
    value >= 80 ? "var(--success)" : value >= 60 ? "var(--violet)" : "var(--warning)";
  return (
    <span
      className="relative inline-grid place-items-center rounded-full"
      style={{ width: size, height: size }}
      title={`Estimated engagement score: ${value}/100`}
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} stroke="var(--track)" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span className="absolute text-[0.72rem] font-bold" style={{ color }}>
        {value}
      </span>
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line px-6 py-14 text-center">
      {icon && (
        <div className="mb-4 grid h-12 w-12 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
          {icon}
        </div>
      )}
      <h3 className="text-base font-semibold text-mist">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-muted">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cx("spinner", className)} aria-hidden />;
}

export function StatCard({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted">{label}</p>
        {icon && <span className="text-violet-soft">{icon}</span>}
      </div>
      <p className="mt-2 text-2xl font-bold tracking-tight text-mist sm:text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function ProvidersNote({
  transcription,
  moments,
  workerMode,
}: {
  transcription: string;
  moments: string;
  workerMode: string;
}) {
  const ai = moments === "llm";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <Badge tone={ai ? "violet" : "warning"}>{ai ? "AI mode" : "Heuristic mode"}</Badge>
      <span>
        Transcription:{" "}
        <strong className="font-semibold text-mist">
          {transcription === "openai"
            ? "OpenAI Whisper"
            : transcription === "local-whisper"
              ? "Local Whisper"
              : "Manual transcript"}
        </strong>
      </span>
      <span aria-hidden>·</span>
      <span>
        Moment detection:{" "}
        <strong className="font-semibold text-mist">
          {moments === "llm" ? "AI model" : "Transcript heuristics"}
        </strong>
      </span>
      <span aria-hidden>·</span>
      <span>
        Worker: <strong className="font-semibold text-mist">{workerMode}</strong>
      </span>
    </div>
  );
}
