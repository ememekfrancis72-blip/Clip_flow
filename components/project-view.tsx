"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  FileAudio,
  Film,
  Gamepad2,
  Link2,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Twitch,
  Wand2,
  Youtube,
} from "lucide-react";
import { Badge, EmptyState, ProgressBar, ProvidersNote, Spinner } from "./ui";
import { ClipGrid, type ClipData } from "./clip-grid";
import { AttachSource } from "./attach-source";
import { AiClipPanel } from "./ai-clip-panel";
import { KIND_LABEL, PLATFORM_LABEL, type Platform } from "@/lib/providers/parse";
import { formatDuration, relativeTime, statusLabel } from "@/lib/format";
import { useToast } from "./toast";

type ProjectData = {
  id: string;
  title: string;
  sourceType: string;
  sourceUrl: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  fileSize: number | null;
  status: string;
  error: string | null;
  platform: string | null;
  sourceVideoId: string | null;
  sourceContentType: string | null;
  sourceChannel: string | null;
  sourceThumbnailUrl: string | null;
  sourceDuration: number | null;
  sourceLive: boolean;
  importNote: string | null;
  coverUrl: string | null;
  clipLength: string;
  clipCount: number;
  aspectRatio: string;
  captionPreset: string;
  transcriptMode: string | null;
  aiPrompt: string | null;
  createdAt: string;
};

type JobData = {
  id: string;
  type?: string;
  status: string;
  stage: string;
  progress: number;
  detail?: string | null;
  etaSeconds?: number | null;
  attempts?: number;
  running?: boolean;
  error: string | null;
} | null;
type ClipApi = ClipData & { settings: Record<string, unknown> };

const PLATFORM_ICON: Record<Platform, typeof Youtube> = {
  youtube: Youtube,
  twitch: Twitch,
  kick: Gamepad2,
};

const STAGES = [
  { id: "importing", label: "Importing source" },
  { id: "downloading", label: "Downloading video" },
  { id: "verifying_file", label: "Preparing video" },
  { id: "analyzing", label: "Checking video & cache" },
  { id: "extracting_audio", label: "Extracting audio" },
  { id: "transcribing", label: "Transcribing speech" },
  { id: "analyzing_audio", label: "Analyzing audio & speakers" },
  { id: "finding_moments", label: "Finding interesting moments" },
  { id: "rendering", label: "Generating clips & captions" },
  { id: "finalizing", label: "Finalizing results" },
];

function formatEta(seconds: number) {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s}s left`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s left`;
  return `${Math.floor(m / 60)}h ${m % 60}m left`;
}

export function ProjectView({ projectId, providers, maxUploadMb, aiAgent }: {
  projectId: string;
  maxUploadMb: number;
  aiAgent?: boolean;
  providers: { transcription: string; moments: string; workerMode: string };
}) {
  const toast = useToast();
  const router = useRouter();
  const [data, setData] = useState<{
    project: ProjectData;
    job: JobData;
    clips: ClipApi[];
    transcript: { provider: string; alignment: string; language: string } | null;
    twitch?: { configured: boolean; connected: boolean };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [pollNonce, setPollNonce] = useState(0);
  const [eta, setEta] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const etaSample = useRef<{ progress: number; at: number } | null>(null);

  // ETA from measured progress between polls: only shown once there is a real
  // positive rate, never invented from a fixed guess.
  useEffect(() => {
    const job = data?.job;
    if (!job || !["queued", "processing"].includes(job.status)) {
      etaSample.current = null;
      setEta(null);
      return;
    }
    if (typeof job.etaSeconds === "number" && job.etaSeconds > 0) {
      setEta(job.etaSeconds);
      return;
    }
    const nowMs = Date.now();
    const prev = etaSample.current;
    const progress = job.progress;
    if (!prev || progress < prev.progress) {
      etaSample.current = { progress, at: nowMs };
      return;
    }
    if (progress > prev.progress && nowMs - prev.at > 500) {
      const rate = (progress - prev.progress) / ((nowMs - prev.at) / 1000);
      if (rate > 0) setEta((100 - progress) / rate);
      etaSample.current = { progress, at: nowMs };
    }
  }, [data?.job]);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/projects/${projectId}`, { cache: "no-store", signal });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Could not load this project.");
      }
      const json = (await res.json()) as typeof data;
      if (signal?.aborted) return null;
      setData(json);
      setError(null);
      return json;
    } catch (err) {
      if (signal?.aborted) return null;
      setError(err instanceof Error ? err.message : "Could not load this project.");
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | null = null;
    const ACTIVE_TTL = 2500;
    const HIDDEN_TTL = 12000;

    const clear = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
    const schedule = (ms: number) => {
      clear();
      if (cancelled) return;
      timer.current = setTimeout(() => void poll(), ms);
    };

    const poll = async () => {
      if (cancelled) return;
      // Save data/battery while the tab is in the background.
      if (typeof document !== "undefined" && document.hidden) {
        schedule(HIDDEN_TTL);
        return;
      }
      controller?.abort();
      controller = new AbortController();
      const next = await load(controller.signal);
      if (cancelled) return;
      const status = next?.project.status;
      const active =
        !!status &&
        [
          "queued",
          "processing",
          "uploading",
          "validating_url",
          "retrieving_metadata",
        ].includes(status);
      // Terminal states stop polling entirely; no idle timer keeps running.
      if (active) schedule(ACTIVE_TTL);
    };

    const onVisible = () => {
      if (!document.hidden) {
        clear();
        schedule(0);
      }
    };

    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => {
      cancelled = true;
      clear();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, pollNonce]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const flag = params.get("twitch");
    if (!flag) return;
    const messages: Record<string, { title: string; description: string; tone: "success" | "error" | "info" }> = {
      connected: {
        title: "Twitch connected",
        description: "If this clip belongs to the connected channel, the download and processing have started.",
        tone: "success",
      },
      denied: { title: "Twitch authorisation cancelled", description: "No permission was granted, so nothing was downloaded.", tone: "info" },
      unconfigured: {
        title: "Twitch is not configured here",
        description: "An operator must add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.",
        tone: "error",
      },
      bad_state: { title: "That Twitch link expired", description: "Start the Twitch connection again from this project.", tone: "error" },
      unsupported: { title: "Twitch download not available", description: "Only clips from the channel you own or edit can be downloaded.", tone: "error" },
      error: { title: "Twitch download failed", description: "See the note under the project status for the reason.", tone: "error" },
    };
    const message = messages[flag];
    if (message) toast.push(message);
    params.delete("twitch");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [toast]);

  async function retry() {
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/retry`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || "Could not restart processing.");
      toast.push({ title: "Processing restarted", tone: "success" });
      setPollNonce((n) => n + 1);
      await load();
    } catch (err) {
      toast.push({ title: "Retry failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function cancelProcessing() {
    setCancelling(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/cancel`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok && res.status !== 409) throw new Error(body.error || "Could not cancel processing.");
      toast.push({ title: "Cancellation requested", description: "The job stops at the next safe point." });
      setPollNonce((n) => n + 1);
      await load();
    } catch (err) {
      toast.push({ title: "Cancel failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setCancelling(false);
    }
  }

  async function removeProject() {
    if (!window.confirm("Delete this project and all of its clips? This cannot be undone.")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete the project.");
      router.push("/dashboard/projects");
      router.refresh();
    } catch (err) {
      toast.push({ title: "Delete failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
      setBusy(false);
    }
  }

  async function downloadAll() {
    if (!data?.clips.length) return;
    setZipping(true);
    try {
      const res = await fetch("/api/export/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipIds: data.clips.filter((c) => c.videoUrl).map((c) => c.id) }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Export failed.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `01clip-${data.project.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "clips"}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast.push({ title: "ZIP export failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setZipping(false);
    }
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-2xl">
        <EmptyState
          icon={<AlertTriangle size={20} />}
          title="Project unavailable"
          description={error}
          action={<Link href="/dashboard/projects" className="btn btn-primary btn-sm">Back to projects</Link>}
        />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="h-8 w-1/3 skeleton" />
        <div className="h-40 skeleton" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="aspect-[9/16] skeleton" />)}
        </div>
      </div>
    );
  }

  const { project, job, clips } = data;
  const active = [
    "queued",
    "processing",
    "uploading",
    "validating_url",
    "retrieving_metadata",
  ].includes(project.status);
  const awaitingSource = project.status === "awaiting_authorized_media";
  const failed = project.status === "failed";
  const completed = project.status === "completed";
  const platform = (project.platform && project.platform in PLATFORM_LABEL
    ? project.platform
    : null) as Platform | null;
  const PlatformIcon = platform ? PLATFORM_ICON[platform] : Link2;
  const sourceLabel = platform
    ? `${PLATFORM_LABEL[platform]} ${KIND_LABEL[(project.sourceContentType ?? "video") as keyof typeof KIND_LABEL] ?? "video"}`
    : project.sourceType === "url"
      ? "Imported URL"
      : "Uploaded file";
  const stageAlias: Record<string, string> = {
    queued: "importing",
    preparing: "analyzing",
    searching: "finding_moments",
    processing: "analyzing",
    retrying: job?.stage ?? "analyzing",
    completed: "finalizing",
  };
  const rawStage = job?.stage ?? project.status;
  const currentStage = stageAlias[rawStage] ?? rawStage;
  const stageIndex = Math.max(0, STAGES.findIndex((stage) => stage.id === currentStage));
  const progress = job?.progress ?? (completed ? 100 : 0);
  const cancellingNow = /^cancelling/i.test(project.error ?? "");
  const renderedClips = clips.filter((clip) => clip.videoUrl);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href="/dashboard/projects" className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-mist">
            <ArrowLeft size={13} /> All projects
          </Link>
          <h1 className="mt-2 truncate text-xl font-bold sm:text-2xl">{project.title}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span className="inline-flex items-center gap-1">
              <PlatformIcon size={11} /> {sourceLabel}
            </span>
            {project.sourceUrl && (
              <a
                href={project.sourceUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-violet-soft hover:text-mist"
              >
                Open source <ExternalLink size={10} />
              </a>
            )}
            <span aria-hidden>·</span>
            <span>{formatDuration(project.duration)}</span>
            {project.width && project.height && (
              <>
                <span aria-hidden>·</span>
                <span>{project.width}×{project.height}</span>
              </>
            )}
            <span aria-hidden>·</span>
            <span>{relativeTime(project.createdAt)}</span>
            <Badge
              tone={completed ? "success" : failed ? "danger" : active ? "warning" : "default"}
            >
              {statusLabel(project.status)}
            </Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {active && (
            <button type="button" onClick={cancelProcessing} disabled={cancelling} className="btn btn-secondary btn-sm">
              {cancelling ? <Spinner /> : <AlertTriangle size={14} />} Cancel processing
            </button>
          )}
          {renderedClips.length > 0 && (
            <button type="button" onClick={downloadAll} disabled={zipping} className="btn btn-secondary btn-sm">
              {zipping ? <Spinner /> : <Download size={15} />} Download all
            </button>
          )}
          {(failed || completed) && (
            <button type="button" onClick={retry} disabled={busy} className="btn btn-secondary btn-sm">
              <RefreshCw size={14} /> {completed ? "Re-run analysis" : "Retry"}
            </button>
          )}
          <button type="button" onClick={removeProject} disabled={busy} className="btn btn-ghost btn-icon text-red-300/80" aria-label="Delete project">
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      <div className="card p-3 sm:p-4">
        <ProvidersNote
          transcription={data.transcript?.provider ?? providers.transcription}
          moments={project.transcriptMode === "heuristic" ? "heuristic" : providers.moments}
          workerMode={providers.workerMode}
        />
      </div>

      {awaitingSource && (
        <div className="card p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-violet/30 bg-violet/10 text-violet-soft">
                <Link2 size={18} />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-mist">Waiting for media</h2>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
                  01CLIP checked this {platform ? PLATFORM_LABEL[platform] : "platform"} link with the
                  platform&apos;s own API. The media itself cannot be retrieved through an authorised
                  automated method, so attach a copy you own or are authorised to use to continue.
                </p>
              </div>
            </div>
            <Badge tone="warning">Waiting for source</Badge>
          </div>

          {project.importNote && (
            <p className="mt-4 rounded-lg border border-amber-400/25 bg-amber-400/10 p-3 text-[0.72rem] leading-relaxed whitespace-pre-line text-amber-100">
              {project.importNote}
            </p>
          )}

          <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <div className="overflow-hidden rounded-xl border border-line bg-panel-2/40">
              {project.sourceThumbnailUrl ? (
                <img src={project.sourceThumbnailUrl} alt="" className="aspect-video w-full object-cover" />
              ) : (
                <div className="grid aspect-video place-items-center text-muted">
                  <PlatformIcon size={26} />
                </div>
              )}
              <div className="p-3">
                <p className="line-clamp-2 text-xs font-semibold text-mist">{project.title}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.68rem] text-muted">
                  {project.sourceChannel && <span>{project.sourceChannel}</span>}
                  {project.sourceDuration ? <span>{formatDuration(project.sourceDuration)}</span> : null}
                  {project.sourceLive && <span className="text-emerald-300">Live now</span>}
                  {platform && <span>{PLATFORM_LABEL[platform]}</span>}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              {platform === "twitch" && project.sourceContentType === "clip" && (
                <div className="rounded-xl border border-line/70 bg-panel-2/40 p-3">
                  <p className="text-xs font-semibold text-mist">Twitch clip download</p>
                  <p className="mt-1 text-[0.68rem] leading-relaxed text-muted">
                    Twitch&apos;s official endpoint only returns clips for the channel owner or an
                    authorised editor, so 01CLIP needs your account connection.
                  </p>
                  {data.twitch?.configured ? (
                    <a
                      href={`/api/import/twitch/connect?project=${encodeURIComponent(project.id)}`}
                      className="btn btn-secondary btn-sm mt-2"
                    >
                      <Twitch size={14} /> {data.twitch.connected ? "Reconnect Twitch" : "Connect Twitch"}
                    </a>
                  ) : (
                    <p className="mt-2 text-[0.68rem] text-amber-200/90">
                      Twitch import is not configured on this server (TWITCH_CLIENT_ID /
                      TWITCH_CLIENT_SECRET). Attach the file instead.
                    </p>
                  )}
                </div>
              )}
              <AttachSource projectId={project.id} maxUploadMb={maxUploadMb} onDone={() => void load()} />
            </div>
          </div>

          <p className="mt-3 flex items-start gap-1.5 text-[0.66rem] leading-relaxed text-muted/80">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            Nothing is charged until the file is verified and processing starts. 01CLIP never
            records live streams, bypasses DRM or downloads protected media.
          </p>
        </div>
      )}

      {active && (
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Loader2 size={17} className="animate-spin text-violet-soft" />
              <h2 className="text-sm font-semibold text-mist">
                {project.status === "queued" ? "Queued for processing" : "Processing your video"}
              </h2>
            </div>
            <div className="flex items-center gap-3 text-xs font-semibold text-muted">
              {job?.detail && <span className="font-normal">{job.detail}</span>}
              {eta !== null && progress < 100 && <span className="font-normal">· {formatEta(eta)}</span>}
              <span className="text-mist">{Math.round(progress)}%</span>
            </div>
          </div>
          <ProgressBar value={progress} className="mt-3" />
          <p className="mt-2 text-[0.7rem] text-muted">
            {cancellingNow
              ? "Cancelling — waiting for the current step to stop safely…"
              : project.status === "queued"
                ? "Waiting in the queue. Jobs run in priority order and start automatically."
                : "Live progress from the backend worker. You can leave this page and come back — the job keeps running."}
          </p>
          <ol className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {STAGES.map((stage, index) => {
              // Transcription and audio analysis run at the same time.
              const parallelCurrent = currentStage === "analyzing_audio" && stage.id === "transcribing";
              const done = (stageIndex > index || completed) && !parallelCurrent;
              const current = (stageIndex === index || parallelCurrent) && active;
              return (
                <li
                  key={stage.id}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                    done
                      ? "border-emerald-400/25 bg-emerald-400/5 text-emerald-200"
                      : current
                        ? "border-violet/40 bg-violet/10 text-violet-soft"
                        : "border-line/70 text-muted"
                  }`}
                >
                  {done ? (
                    <CheckCircle2 size={14} />
                  ) : current ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <span className="grid h-3.5 w-3.5 place-items-center rounded-full border border-current text-[0.5rem]">{index + 1}</span>
                  )}
                  {stage.label}
                </li>
              );
            })}
          </ol>
          <p className="mt-4 rounded-lg border border-line/70 bg-panel-2/40 p-3 text-[0.7rem] leading-relaxed text-muted">
            Processing runs in the background and is stored in the database, so refreshing or
            closing this page will not lose progress. Come back any time — the clips appear when
            the files have been rendered and verified.
          </p>
        </div>
      )}

      {failed && (
        <div className="card border-red-400/30 p-5">
          <div className="flex items-start gap-2">
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-300" />
            <div>
              <h2 className="text-sm font-semibold text-red-200">Processing failed</h2>
              <p className="mt-1 text-xs leading-relaxed text-red-200/80">{project.error || "An unknown error occurred."}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={retry} disabled={busy} className="btn btn-secondary btn-sm">
                  <RefreshCw size={14} /> Retry processing
                </button>
                <Link href="/dashboard/help" className="btn btn-ghost btn-sm">Troubleshooting</Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {completed && clips.length > 0 && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-2xl font-bold sm:text-3xl">Your clips are ready!</h2>
              <p className="mt-1 text-sm text-muted">
                {clips.length} clip{clips.length === 1 ? "" : "s"} from {formatDuration(project.duration)} of source ·{" "}
                {project.aspectRatio} · {project.captionPreset} captions
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted">
              <Sparkles size={13} className="text-violet-soft" />
              {project.transcriptMode === "llm" ? "Ranked by AI" : "Ranked by transcript heuristics"}
            </div>
          </div>
          <ClipGrid clips={clips} showProject={false} />
        </>
      )}

      {completed && clips.length === 0 && (
        <EmptyState
          icon={<Film size={20} />}
          title="No clips were produced"
          description="The analysis finished but no usable moments were found. Try a longer clip length or a project with more speech."
          action={<Link href="/dashboard/create" className="btn btn-primary btn-sm"><Wand2 size={15} /> Try another video</Link>}
        />
      )}

      {completed && aiAgent && (
        <AiClipPanel projectId={projectId} initialPrompt={project.aiPrompt} />
      )}

      {active && clips.length > 0 && (
        <div>
          <h2 className="mb-3 text-sm font-semibold text-muted">
            {clips.length} clip{clips.length === 1 ? "" : "s"} rendered so far
          </h2>
          <ClipGrid clips={clips} />
        </div>
      )}

      {data.transcript && (
        <div className="card p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-mist">
            <FileAudio size={14} className="text-violet-soft" /> Transcript
            <Badge>{data.transcript.provider}</Badge>
            <Badge>{data.transcript.alignment} timing</Badge>
            <Badge>{data.transcript.language}</Badge>
          </div>
          <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted">
            The full transcript is stored with this project and used for captions and clip selection.
          </p>
        </div>
      )}
    </div>
  );
}
