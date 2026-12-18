import type { ReactNode } from "react";

export function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

/**
 * 01CLIP brand mark: a purple rounded tile with a geometric "01" monogram.
 * The wordmark uses custom bold letterforms so the logo looks the same in
 * every browser and on every screen.
 */
export function Logo({
  compact = false,
  size = "md",
  className,
}: {
  /** Show only the 01 tile mark. */
  compact?: boolean;
  size?: "md" | "lg";
  className?: string;
}) {
  const dim = size === "lg" ? 42 : 30;
  const wordHeight = size === "lg" ? 31 : 24;
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-[0.28em] leading-none", className)} role="img" aria-label="01CLIP">
      <span
        aria-hidden
        className="inline-grid shrink-0 place-items-center"
        style={{
          width: dim,
          height: dim,
          borderRadius: dim * 0.235,
          background: "linear-gradient(135deg, #D8B4FE 0%, #A855F7 38%, #7C3AED 78%, #5B21B6 100%)",
        }}
      >
        <svg width={dim} height={dim} viewBox="0 0 64 64" fill="none" aria-hidden className="shrink-0">
          <rect x="19.5" y="16.5" width="11" height="31" rx="5.5" fill="none" stroke="#FFFFFF" strokeWidth="5" />
          <path d="M36.5 25 47.5 15.5V50H42V24.5Z" fill="#FFFFFF" />
        </svg>
      </span>
      {!compact && (
        <svg
          viewBox="0 0 196 54"
          height={wordHeight}
          aria-hidden
          className="w-auto shrink-0"
          style={{ height: wordHeight }}
        >
          <g fill="var(--brand-01-solid)">
            <rect x="7" y="10" width="20" height="34" rx="8" fill="none" stroke="var(--brand-01-solid)" strokeWidth="10" />
            <path d="M36 24 44 5H48V49H38V24L36 27Z" />
          </g>
          <g fill="var(--mist)">
            <path d="M90 15H76Q66 15 66 27Q66 39 76 39H90V49H74Q56 49 56 27Q56 5 74 5H90Z" />
            <path d="M98 5H108V39H130V49H98Z" />
            <rect x="138" y="5" width="10" height="44" rx="2" />
            <path
              fillRule="evenodd"
              d="M156 5H176C186 5 192 10 192 20C192 30 186 35 176 35H166V49H156ZM166 15V25H174C179 25 182 23 182 20C182 17 179 15 174 15Z"
            />
          </g>
        </svg>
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
