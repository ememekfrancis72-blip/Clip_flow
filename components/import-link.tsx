"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Gamepad2,
  Info,
  Link2,
  Loader2,
  Twitch,
  Upload,
  Youtube,
} from "lucide-react";
import { cx } from "./ui";
import { useToast } from "./toast";
import {
  KIND_LABEL,
  PLATFORM_LABEL,
  looksLikeDirectVideo,
  parseSourceUrl,
  type Platform,
} from "@/lib/providers/parse";

const PLATFORM_ICON: Record<Platform, typeof Youtube> = {
  youtube: Youtube,
  twitch: Twitch,
  kick: Gamepad2,
};

const PLATFORM_TONE: Record<Platform, string> = {
  youtube: "border-red-400/30 bg-red-400/10 text-red-200",
  twitch: "border-violet/40 bg-violet/10 text-violet-soft",
  kick: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
};

export function ImportLink({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);

  const detection = useMemo(() => {
    const value = url.trim();
    if (!value) return null;
    if (looksLikeDirectVideo(value)) return { direct: true as const };
    const parsed = parseSourceUrl(value);
    return parsed.ok ? { direct: false as const, link: parsed.link } : { direct: false as const, error: parsed.error };
  }, [url]);

  const detected = detection && !detection.direct && "link" in detection ? detection.link : null;
  const invalid = detection && !detection.direct && "error" in detection ? detection.error : null;
  const direct = detection?.direct === true;
  const Icon = detected ? PLATFORM_ICON[detected.platform] : Link2;

  async function submit(event?: React.FormEvent) {
    event?.preventDefault();
    const value = url.trim();
    if (!value || busy) return;
    if (direct) {
      setError("That is a direct video file link. Open the upload tab and paste it in the direct URL field.");
      return;
    }
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    setPhase("Validating the link with the platform…");
    try {
      const res = await fetch("/api/import/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: value }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        project?: { id: string; status: string };
        message?: string;
      };
      if (!res.ok || !data.project) {
        throw new Error(data.error || "That link could not be imported.");
      }
      setPhase("Link accepted — opening the project…");
      toast.push({
        title: data.project.status === "queued" ? "Import started" : "Link recognised",
        description: data.message?.slice(0, 160),
        tone: data.project.status === "queued" ? "success" : "info",
      });
      router.push(`/dashboard/projects/${data.project.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That link could not be imported.");
      setBusy(false);
      setPhase("");
    }
  }

  return (
    <section className={cx("card relative overflow-hidden", compact ? "p-4 sm:p-5" : "p-5 sm:p-6")}>
      <div className="pointer-events-none absolute -top-20 -right-10 h-48 w-48 rounded-full bg-cyan/15 blur-3xl" />
      <div className="relative">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className={cx("font-semibold text-mist", compact ? "text-base" : "text-lg")}>
              Import video from link
            </h2>
            <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted sm:text-sm">
              Paste a YouTube, Twitch or Kick link. ClipFlow checks it with the platform&apos;s own
              API, then runs the same transcription, moment detection and rendering pipeline as an
              upload.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(["youtube", "twitch", "kick"] as Platform[]).map((platform) => {
              const PlatformIcon = PLATFORM_ICON[platform];
              return (
                <span
                  key={platform}
                  className={cx(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[0.62rem] font-semibold",
                    platform === "youtube"
                      ? "border-line/70 text-muted"
                      : platform === "twitch"
                        ? "border-violet/30 text-violet-soft"
                        : "border-emerald-400/25 text-emerald-200/80",
                  )}
                >
                  <PlatformIcon size={11} /> {PLATFORM_LABEL[platform]}
                </span>
              );
            })}
          </div>
        </div>

        <form onSubmit={submit} className="mt-4">
          <label className="label" htmlFor="import-url">
            Video link
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted">
                <Icon size={16} />
              </span>
              <input
                id="import-url"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                className="input pl-9"
                placeholder="Paste a YouTube, Twitch or Kick link..."
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setError(null);
                }}
                disabled={busy}
                aria-invalid={Boolean(invalid)}
                aria-describedby="import-url-hint"
              />
            </div>
            <button type="submit" className="btn btn-primary sm:w-44" disabled={busy || !url.trim()}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
              {busy ? "Checking…" : "Import video"}
            </button>
          </div>

          <div id="import-url-hint" className="mt-2 min-h-[1.25rem] text-[0.7rem] leading-relaxed">
            {detected && (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span
                  className={cx(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-semibold",
                    PLATFORM_TONE[detected.platform],
                  )}
                >
                  <Icon size={11} /> {PLATFORM_LABEL[detected.platform]}
                </span>
                <span className="text-muted">
                  {KIND_LABEL[detected.kind]}
                  {detected.id ? ` · ${detected.id}` : detected.channel ? ` · ${detected.channel}` : ""}
                </span>
                {detected.kind === "channel" && (
                  <span className="inline-flex items-center gap-1 text-amber-200/90">
                    <AlertTriangle size={11} /> Channel page — open a single video or clip for a
                    full import
                  </span>
                )}
                {detected.platform === "kick" && (
                  <span className="text-amber-200/90">
                    Kick has no authorised media API; you will upload the file after the link is
                    checked
                  </span>
                )}
                {detected.platform === "twitch" && detected.kind === "clip" && (
                  <span className="text-muted">Clip imports need a Twitch account connection</span>
                )}
              </span>
            )}
            {!detected && direct && (
              <span className="inline-flex items-center gap-1 text-amber-200/90">
                <AlertTriangle size={11} /> Direct video file link — use the upload tab&apos;s direct
                URL field
              </span>
            )}
            {!detected && invalid && !direct && <span className="text-red-300">{invalid}</span>}
            {!detection && (
              <span className="text-muted">
                Supported: youtube.com/watch, youtu.be, Shorts, live · twitch.tv channel, VOD or clip
                · kick.com channel, video or clip
              </span>
            )}
          </div>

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

        {!compact && (
          <ul className="mt-4 grid gap-2 text-[0.68rem] leading-relaxed text-muted sm:grid-cols-3">
            <li className="rounded-lg border border-line/60 bg-panel-2/40 p-2.5">
              <span className="flex items-center gap-1 font-semibold text-mist"><Youtube size={12} /> YouTube</span>
              Metadata via the official Data API (or oEmbed). The API cannot return the file, so you
              attach your own copy — no stream ripping.
            </li>
            <li className="rounded-lg border border-line/60 bg-panel-2/40 p-2.5">
              <span className="flex items-center gap-1 font-semibold text-mist"><Twitch size={12} /> Twitch clips</span>
              Downloaded through Twitch&apos;s official clip-download endpoint after you connect the
              channel account. VODs only offer manual download.
            </li>
            <li className="rounded-lg border border-line/60 bg-panel-2/40 p-2.5">
              <span className="flex items-center gap-1 font-semibold text-mist"><Gamepad2 size={12} /> Kick</span>
              Detection and validation only: Kick&apos;s public API has no VOD or clip media
              endpoints. Download from your Kick dashboard and attach it.
            </li>
          </ul>
        )}

        <p className="mt-3 flex items-start gap-1.5 text-[0.66rem] leading-relaxed text-muted/80">
          <Info size={12} className="mt-0.5 shrink-0" />
          ClipFlow never bypasses DRM, paywalls, private-video permissions or live-stream access
          controls. Links are validated server-side; private or unavailable content is reported, not
          faked.
        </p>
        {detected && (
          <p className="mt-1.5 flex items-center gap-1 text-[0.66rem] text-emerald-300/80">
            <CheckCircle2 size={12} /> Format recognised
          </p>
        )}
      </div>
    </section>
  );
}
