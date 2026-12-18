"use client";

import { useMemo, useRef, useState, type PointerEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Info,
  Link2,
  Loader2,
  Upload,
} from "lucide-react";
import { cx } from "./ui";
import { useToast } from "./toast";
import {
  cleanPastedUrl,
  detectSource,
  PLATFORMS,
  type DetectedSource,
} from "@/lib/providers/registry";

const STATUS_TONE: Record<DetectedSource["status"], string> = {
  integrated: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  connect: "border-violet/40 bg-violet/10 text-violet-soft",
  metadata: "border-amber-400/25 bg-amber-400/10 text-amber-100",
  planned: "border-line/70 bg-panel-2/40 text-muted",
  unsupported: "border-red-400/25 bg-red-400/10 text-red-200",
};

const KIND_LABEL: Record<DetectedSource["kind"], string> = {
  video: "Video",
  short: "Short",
  live: "Live stream",
  clip: "Clip",
  vod: "Past broadcast",
  channel: "Channel page",
  file: "File",
  post: "Post",
  recording: "Recording",
};

/** The short strip under the field. Cloud storage is its own tab. */
const LINK_SOURCES = PLATFORMS.filter((platform) => platform.group === "social" || platform.id === "direct");

export function ImportLink({
  compact = false,
  getOptions,
  initialUrl,
}: {
  compact?: boolean;
  getOptions?: () => Record<string, unknown>;
  initialUrl?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [url, setUrl] = useState(() => cleanPastedUrl(initialUrl ?? ""));
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const submitting = useRef(false);

  const detection = useMemo(() => (cleanPastedUrl(url) ? detectSource(url) : null), [url]);
  const source = detection?.ok ? detection.source : null;
  const invalid = detection && !detection.ok ? detection.error : null;

  function applyPastedText(raw: string) {
    const cleaned = cleanPastedUrl(raw);
    setUrl(cleaned);
    setError(null);
    setHint(null);
    return cleaned;
  }

  async function pasteFromClipboard() {
    setError(null);
    setHint(null);
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
      setHint("This browser does not let the page read the clipboard. Long-press the field and choose Paste.");
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setHint("The clipboard is empty. Copy the video link first, then press Paste.");
        return;
      }
      applyPastedText(text);
    } catch {
      setHint("Clipboard permission was denied. Long-press the field and choose Paste.");
    }
  }

  async function submit(event?: React.FormEvent) {
    event?.preventDefault();
    if (submitting.current) return;
    const value = cleanPastedUrl(url);
    if (!value) {
      setError("Paste a video link first.");
      return;
    }
    const check = detectSource(value);
    if (!check.ok) {
      setError(check.error);
      return;
    }

    submitting.current = true;
    setBusy(true);
    setError(null);
    setPhase("Checking the link…");
    try {
      const res = await fetch("/api/import/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: value, ...(getOptions ? getOptions() : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        connectUrl?: string;
        project?: { id: string; status: string };
        message?: string;
      };
      if (!res.ok || !data.project) {
        if (data.code === "not_connected" && data.connectUrl) {
          setError(`${data.error} Use the Connect Google Drive button to allow it.`);
          setBusy(false);
          setPhase("");
          return;
        }
        throw new Error(data.error || "That link could not be imported.");
      }
      setPhase("Import accepted — opening the project…");
      toast.push({
        title: "Import started",
        description: data.message?.slice(0, 160),
        tone: "success",
      });
      router.push(`/dashboard/projects/${data.project.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That link could not be imported.");
      setBusy(false);
      setPhase("");
    } finally {
      submitting.current = false;
    }
  }

  function trackGlass(event: PointerEvent<HTMLElement>) {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--glass-x", `${event.clientX - rect.left}px`);
    el.style.setProperty("--glass-y", `${event.clientY - rect.top}px`);
    el.style.setProperty("--glass-glow", "0.95");
    el.style.setProperty("--glass-shift", "0%");
  }

  function restGlass(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.setProperty("--glass-glow", "0.5");
    event.currentTarget.style.setProperty("--glass-shift", "115%");
  }

  return (
    <section className={cx("card relative overflow-hidden", compact ? "p-4 sm:p-5" : "p-5 sm:p-6")}>
      <div className="pointer-events-none absolute -top-20 -right-10 h-48 w-48 rounded-full bg-violet-bright/15 blur-3xl" />
      <div className="relative">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className={cx("font-semibold text-mist", compact ? "text-base" : "text-lg")}>
              Import from link
            </h2>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted sm:text-sm">
              Paste a video link. 01CLIP detects the platform, checks it with the platform&apos;s own
              API, and only starts clipping when an authorised video file is available.
            </p>
          </div>
        </div>

        <form onSubmit={submit} className="mt-4">
          <label className="label" htmlFor="import-url">
            Video link
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div
              className="liquid-glass relative flex flex-1 items-center rounded-[0.85rem]"
              onPointerMove={trackGlass}
              onPointerLeave={restGlass}
            >
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted">
                {source && source.status === "integrated" ? <CheckCircle2 size={16} /> : <Link2 size={16} />}
              </span>
              <input
                id="import-url"
                type="text"
                inputMode="url"
                enterKeyHint="go"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full bg-transparent py-2.5 pr-3 pl-9 text-base text-mist outline-none placeholder:text-muted sm:text-sm"
                placeholder="Paste a video link from YouTube, Twitch, Kick or another supported platform..."
                value={url}
                onChange={(event) => {
                  // Normalise without touching meaningful query parameters.
                  setUrl(event.target.value);
                  setError(null);
                  setHint(null);
                }}
                onPaste={(event) => {
                  const text = event.clipboardData?.getData("text");
                  if (text) {
                    event.preventDefault();
                    applyPastedText(text);
                  }
                }}
                onBlur={() => {
                  if (url.trim()) setUrl(cleanPastedUrl(url));
                }}
                readOnly={busy}
                aria-invalid={Boolean(invalid)}
                aria-describedby="import-url-hint"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-secondary sm:w-auto"
                onClick={pasteFromClipboard}
                disabled={busy}
                title="Paste from the clipboard"
              >
                <ClipboardPaste size={16} />
                <span className="sm:hidden md:inline">Paste</span>
              </button>
              <button type="submit" className="btn btn-primary sm:w-40" disabled={busy || !url.trim()}>
                {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
                {busy ? "Checking…" : "Import video"}
              </button>
            </div>
          </div>

          <div id="import-url-hint" className="mt-2 min-h-[1.25rem] text-[0.7rem] leading-relaxed">
            {source && (
              <span className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cx(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-semibold",
                    STATUS_TONE[source.status],
                  )}
                >
                  {source.label} · {source.statusLabel}
                </span>
                <span className="text-muted">
                  {KIND_LABEL[source.kind]}
                  {source.id ? ` · ${source.id}` : source.channel ? ` · ${source.channel}` : ""}
                </span>
              </span>
            )}
            {!source && invalid && <span className="text-red-300">{invalid}</span>}
            {!detection && (
              <span className="text-muted">
                YouTube, Twitch, Kick, Vimeo, TikTok, Instagram, Facebook, X, Dailymotion, Loom,
                Streamable, Wistia, Vidyard, Google Drive, or a direct .mp4 link.
              </span>
            )}
          </div>

          {source?.note && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-line/60 bg-panel-2/40 p-2.5 text-[0.7rem] leading-relaxed text-muted">
              <Info size={13} className="mt-0.5 shrink-0" /> {source.note}
            </p>
          )}

          {source?.platform === "google-drive" && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.7rem]">
              <span className="text-muted">Drive files download with your Google account, not a public link.</span>
              <Link href="/dashboard/create?tab=cloud" className="font-semibold text-violet-soft">
                Connect Google Drive
              </Link>
            </div>
          )}

          {hint && (
            <p className="mt-2 text-[0.7rem] text-amber-200/90" role="status">
              {hint}
            </p>
          )}

          {busy && phase && (
            <p className="mt-1 flex items-center gap-1.5 text-[0.7rem] text-violet-soft">
              <Loader2 size={12} className="animate-spin" /> {phase}
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 p-3 text-xs leading-relaxed text-red-200"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <div className="flex-1">
                <p>{error}</p>
                <p className="mt-2 text-red-200/80">
                  You can always upload a video file you own or are authorised to use.
                </p>
                <Link href="/dashboard/create?tab=upload" className="btn btn-secondary btn-sm mt-2">
                  <Upload size={13} /> Upload a file instead
                </Link>
              </div>
            </div>
          )}
        </form>

        <div className="mt-4">
          <p className="text-[0.62rem] font-semibold tracking-wide text-muted uppercase">Supported sources</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {LINK_SOURCES.map((platform) => (
              <span
                key={platform.id}
                title={`${platform.statusLabel} — ${platform.urls[0]}`}
                className={cx(
                  "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[0.62rem]",
                  platform.status === "integrated"
                    ? "border-emerald-400/25 text-emerald-200/90"
                    : platform.status === "connect"
                      ? "border-violet/30 text-violet-soft"
                      : "border-line/60 text-muted",
                )}
              >
                {platform.label}
              </span>
            ))}
          </div>
        </div>

        <p className="mt-3 flex items-start gap-1.5 text-[0.66rem] leading-relaxed text-muted/80">
          <Info size={12} className="mt-0.5 shrink-0" />
          01CLIP never bypasses DRM, paywalls, private-video permissions or live-stream access
          controls. Links are checked on the server; unavailable content is reported, not faked.
        </p>
      </div>
    </section>
  );
}
