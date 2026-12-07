"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileAudio,
  Film,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { Badge, EmptyState, ProgressBar, ProvidersNote, Spinner } from "./ui";
import { ClipGrid, type ClipData } from "./clip-grid";
import { formatDuration, relativeTime } from "@/lib/format";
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
  coverUrl: string | null;
  clipLength: string;
  clipCount: number;
  aspectRatio: string;
  captionPreset: string;
  transcriptMode: string | null;
  createdAt: string;
};

type JobData = { id: string; status: string; stage: string; progress: number; error: string | null } | null;
type ClipApi = ClipData & { settings: Record<string, unknown> };

const STAGES = [
  { id: "importing", label: "Importing source" },
  { id: "analyzing", label: "Analysing video" },
  { id: "transcribing", label: "Transcribing audio" },
  { id: "finding_moments", label: "Finding moments" },
  { id: "rendering", label: "Rendering clips" },
  { id: "completed", label: "Completed" },
];

export function ProjectView({ projectId, providers }: {
  projectId: string;
  providers: { transcription: string; moments: string; workerMode: string };
}) {
  const toast = useToast();
  const [data, setData] = useState<{ project: ProjectData; job: JobData; clips: ClipApi[]; transcript: { provider: string; alignment: string; language: string } | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zipping, setZipping] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}`, { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Could not load this project.");
      }
      const json = (await res.json()) as typeof data;
      setData(json);
      setError(null);
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this project.");
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const next = await load();
      if (cancelled) return;
      const active =
        next && ["queued", "processing", "uploading"].includes(next.project.status);
      timer.current = setTimeout(poll, active ? 2200 : 15000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  async function retry() {
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/retry`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || "Could not restart processing.");
      toast.push({ title: "Processing restarted", tone: "success" });
      await load();
    } catch (err) {
      toast.push({ title: "Retry failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function removeProject() {
    if (!window.confirm("Delete this project and all of its clips? This cannot be undone.")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete the project.");
      window.location.href = "/dashboard/projects";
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
      link.download = `clipflow-${data.project.title.replace(/[^\w-]+/g, "-").slice(0, 40) || "clips"}.zip`;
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
  const active = ["queued", "processing", "uploading"].includes(project.status);
  const failed = project.status === "failed";
  const completed = project.status === "completed";
  const currentStage = job?.stage ?? project.status;
  const stageIndex = STAGES.findIndex((stage) => stage.id === currentStage);
  const progress = job?.progress ?? (completed ? 100 : 0);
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
            <span>{project.sourceType === "url" ? "Imported URL" : "Uploaded file"}</span>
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
              {project.status}
            </Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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

      {active && (
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Loader2 size={17} className="animate-spin text-violet-soft" />
              <h2 className="text-sm font-semibold text-mist">
                {project.status === "queued" ? "Queued for processing" : "Processing your video"}
              </h2>
            </div>
            <span className="text-xs font-semibold text-muted">{Math.round(progress)}%</span>
          </div>
          <ProgressBar value={progress} className="mt-3" />
          <ol className="mt-5 grid gap-2 sm:grid-cols-3">
            {STAGES.slice(0, 5).map((stage, index) => {
              const done = stageIndex > index || completed;
              const current = stageIndex === index && active;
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
