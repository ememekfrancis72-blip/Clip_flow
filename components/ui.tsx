import type { ReactNode } from "react";

export function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

const MARK_PATH =
  "M53.55 17.47A26 26 0 1 0 53.55 46.53L43.19 39.55A13.5 13.5 0 1 1 43.19 24.45Z";
const MARK_CUT = "M4 60L13 49L50 12L60 4L51 15L16 52Z";

/**
 * ClipFlow brand logo: the gradient C mark with a lightning cut, plus the
 * lowercase wordmark. The mark itself carries the C, so the wordmark reads
 * "lipflow" beside it.
 */
export function Logo({
  compact = false,
  tone = "auto",
  size = "md",
  className,
}: {
  /** Show only the C mark. */
  compact?: boolean;
  /** "auto" uses the purple gradient, "white" is for dark backgrounds, "dark" is for light backgrounds. */
  tone?: "auto" | "white" | "dark";
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const dim = size === "sm" ? 24 : size === "lg" ? 40 : 30;
  const gradId = `cf-mark-${tone}`;
  const cutId = `cf-mark-cut-${tone}`;
  const stops =
    tone === "white"
      ? [["0", "#FFFFFF"], ["1", "#D9CFF2"]]
      : tone === "dark"
        ? [["0", "#A855F7"], ["0.55", "#7C3AED"], ["1", "#4C1D95"]]
        : [["0", "#D8B4FE"], ["0.35", "#A855F7"], ["0.72", "#7C3AED"], ["1", "#4C1D95"]];
  const wordClass =
    size === "sm" ? "text-[0.98rem]" : size === "lg" ? "text-[1.45rem]" : "text-[1.18rem]";
  const wordTone = tone === "white" ? "text-white" : tone === "dark" ? "text-[#2B1459]" : "brand-word";
  return (
    <span className={cx("inline-flex items-center gap-[0.42em] leading-none", className)} role="img" aria-label="ClipFlow">
      <svg width={dim} height={dim} viewBox="0 0 64 64" fill="none" aria-hidden className="shrink-0">
        <defs>
          <linearGradient id={gradId} x1="8" y1="6" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            {stops.map(([offset, color]) => (
              <stop key={offset} offset={offset} stopColor={color} />
            ))}
          </linearGradient>
          <mask id={cutId}>
            <rect width="64" height="64" fill="#fff" />
            <path d={MARK_CUT} fill="#000" />
          </mask>
        </defs>
        <path mask={`url(#${cutId})`} fill={`url(#${gradId})`} d={MARK_PATH} />
      </svg>
      {!compact && (
        <span className={cx("font-extrabold lowercase tracking-[-0.045em]", wordClass, wordTone)}>
          lipflow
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
      ? "linear-gradient(90deg,var(--success))"
      : tone === "cyan"
        ? "linear-gradient(90deg,var(--cyan))"
        : "linear-gradient(90deg,var(--violet),var(--violet-soft))";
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
