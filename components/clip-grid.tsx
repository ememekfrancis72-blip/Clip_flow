"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Download, Film, Pencil, Play, RefreshCw, Trash2, X } from "lucide-react";
import { Badge, ScoreRing, Spinner, cx } from "./ui";
import { formatClock, formatDuration } from "@/lib/format";
import { useToast } from "./toast";

export type ClipData = {
  id: string;
  projectId: string;
  projectTitle: string | null;
  title: string;
  description: string;
  startTime: number;
  endTime: number;
  duration: number;
  transcript: string;
  score: number;
  reason: string;
  status: string;
  thumbnailUrl: string | null;
  videoUrl: string | null;
  downloadUrl: string | null;
  createdAt: string;
};

type Props = {
  clips: ClipData[];
  selectable?: boolean;
  showProject?: boolean;
  onDeleted?: (id: string) => void;
  onRegenerated?: (clip: ClipData) => void;
};

export function ClipGrid({ clips, selectable = true, showProject = false, onDeleted, onRegenerated }: Props) {
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<ClipData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [zipping, setZipping] = useState(false);
  const pollers = useRef<Set<ReturnType<typeof setInterval>>>(new Set());

  // Never leave a re-render poll running after the grid unmounts.
  useEffect(() => {
    const active = pollers.current;
    return () => {
      active.forEach((id) => clearInterval(id));
      active.clear();
    };
  }, []);

  async function downloadSelected() {
    if (!selected.size) return;
    setZipping(true);
    try {
      const res = await fetch("/api/export/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipIds: Array.from(selected) }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Could not build the ZIP.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `clipflow-export-${Date.now()}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.push({ title: "ZIP downloaded", tone: "success" });
    } catch (error) {
      toast.push({
        title: "ZIP export failed",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setZipping(false);
    }
  }

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  async function remove(clip: ClipData) {
    if (!window.confirm(`Delete “${clip.title}”? This removes the rendered file.`)) return;
    setBusyId(clip.id);
    try {
      const res = await fetch(`/api/clips/${clip.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || "Could not delete the clip.");
      }
      setHidden((prev) => new Set(prev).add(clip.id));
      onDeleted?.(clip.id);
      toast.push({ title: "Clip deleted", tone: "success" });
    } catch (error) {
      toast.push({
        title: "Delete failed",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function regenerate(clip: ClipData) {
    setBusyId(clip.id);
    try {
      const res = await fetch(`/api/clips/${clip.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; jobId?: string };
      if (!res.ok) throw new Error(data.error || "Could not start the re-render.");
      toast.push({ title: "Re-render queued", description: "Refresh in a moment to see the updated file." });
      if (data.jobId) {
        const jobId = data.jobId;
        const poll = setInterval(async () => {
          // Pause polling in a background tab to save battery and requests.
          if (typeof document !== "undefined" && document.hidden) return;
          const jobRes = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
          const job = (await jobRes.json().catch(() => ({}))) as { job?: { status: string; error?: string } };
          if (job.job?.status === "completed") {
            clearInterval(poll);
            pollers.current.delete(poll);
            toast.push({ title: "Clip re-rendered", tone: "success" });
            onRegenerated?.(clip);
          } else if (job.job?.status === "failed") {
            clearInterval(poll);
            pollers.current.delete(poll);
            toast.push({ title: "Re-render failed", description: job.job.error, tone: "error" });
          }
        }, 1600);
        pollers.current.add(poll);
      }
    } catch (error) {
      toast.push({
        title: "Re-render failed",
        description: error instanceof Error ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setBusyId(null);
    }
  }

  const visible = clips.filter((clip) => !hidden.has(clip.id));

  return (
    <>
      {selectable && visible.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <button
            type="button"
            className="chip"
            onClick={() =>
              setSelected((prev) =>
                prev.size === visible.length ? new Set() : new Set(visible.map((c) => c.id)),
              )
            }
          >
            {selected.size === visible.length ? "Clear selection" : "Select all"}
          </button>
          <span>{selected.size} selected</span>
          {selected.size > 0 && (
            <button type="button" onClick={downloadSelected} disabled={zipping} className="chip chip-active">
              {zipping ? <Spinner /> : <Download size={12} />} Download ZIP
            </button>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {visible.map((clip, i) => {
          const isSelected = selected.has(clip.id);
          const rendering = clip.status === "rendering";
          return (
            <div
              key={clip.id}
              className={cx(
                "card card-hover group overflow-hidden stagger-enter",
                isSelected && "border-violet/70 ring-1 ring-violet/40",
              )}
              style={{ animationDelay: `${Math.min(i, 8) * 0.06}s` }}
            >
              <div className="relative aspect-[9/16] overflow-hidden bg-[#080f1d]">
                {clip.thumbnailUrl ? (
                  <img
                    src={clip.thumbnailUrl}
                    alt={clip.title}
                    width={360}
                    height={640}
                    decoding="async"
                    className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                    loading="lazy"
                  />
                ) : (
                  <div className="grid h-full place-items-center text-muted">
                    <Film size={26} />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20" />

                {selectable && (
                  <button
                    type="button"
                    onClick={() => toggle(clip.id)}
                    aria-label={isSelected ? "Deselect clip" : "Select clip"}
                    className={cx(
                      "absolute top-2 left-2 z-10 grid h-6 w-6 place-items-center rounded-md border text-white transition",
                      isSelected ? "border-violet bg-violet" : "border-white/40 bg-black/40 hover:bg-black/60",
                    )}
                  >
                    {isSelected && (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                        <path d="M5 12l5 5 9-10" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </button>
                )}

                <span className="absolute top-2 right-2 z-10 rounded-full bg-black/45 p-0.5 backdrop-blur">
                  <ScoreRing score={clip.score} size={34} />
                </span>

                <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[0.65rem] font-semibold text-white">
                  {formatClock(clip.duration)}
                </span>

                <button
                  type="button"
                  onClick={() => setPlaying(clip)}
                  className="absolute inset-0 grid place-items-center opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100"
                  aria-label={`Play ${clip.title}`}
                >
                  <span className="grid h-11 w-11 place-items-center rounded-full border border-white/30 bg-white/15 text-white backdrop-blur-sm">
                    <Play size={18} fill="currentColor" />
                  </span>
                </button>

                {rendering && (
                  <div className="absolute inset-0 grid place-items-center bg-black/60">
                    <div className="flex flex-col items-center gap-2 text-xs text-white">
                      <Spinner />
                      Rendering
                    </div>
                  </div>
                )}
              </div>

              <div className="p-3">
                {showProject && clip.projectTitle && (
                  <p className="mb-1 truncate text-[0.62rem] font-semibold tracking-wide text-violet-soft uppercase">
                    {clip.projectTitle}
                  </p>
                )}
                <h3 className="line-clamp-2 min-h-[2.2rem] text-[0.82rem] leading-snug font-semibold text-mist">
                  {clip.title}
                </h3>
                <p className="mt-1 flex items-center gap-1.5 text-[0.66rem] text-muted">
                  <span>{formatDuration(clip.startTime)} → {formatDuration(clip.endTime)}</span>
                  {clip.status === "failed" && <Badge tone="danger">failed</Badge>}
                </p>
                <div className="mt-2.5 flex items-center gap-1">
                  <Link
                    href={`/dashboard/editor/${clip.id}`}
                    className="btn btn-secondary btn-sm min-w-0 flex-1 px-2 text-[0.7rem]"
                  >
                    <Pencil size={12} /> Edit
                  </Link>
                  {clip.downloadUrl ? (
                    <a
                      href={clip.downloadUrl}
                      className="btn btn-ghost btn-icon shrink-0 p-1.5 sm:p-2"
                      title="Download MP4"
                      aria-label={`Download ${clip.title}`}
                    >
                      <Download size={15} />
                    </a>
                  ) : (
                    <span className="btn btn-ghost btn-icon shrink-0 p-1.5 opacity-40 sm:p-2" title="Not rendered yet">
                      <Download size={15} />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => regenerate(clip)}
                    disabled={busyId === clip.id}
                    className="btn btn-ghost btn-icon hidden shrink-0 p-1.5 sm:inline-flex sm:p-2"
                    title="Re-render with current settings"
                    aria-label="Re-render clip"
                  >
                    {busyId === clip.id ? <Spinner /> : <RefreshCw size={15} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(clip)}
                    disabled={busyId === clip.id}
                    className="btn btn-ghost btn-icon shrink-0 p-1.5 text-red-300/80 hover:text-red-300 sm:p-2"
                    title="Delete clip"
                    aria-label="Delete clip"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {playing && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm modal-shell">
          <div className="w-full max-w-md">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">{playing.title}</h3>
                <p className="text-xs text-white/60">
                  {formatClock(playing.startTime)}–{formatClock(playing.endTime)} · score {Math.round(playing.score)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPlaying(null)}
                className="rounded-lg border border-white/20 p-1.5 text-white/80 hover:bg-white/10"
                aria-label="Close player"
              >
                <X size={16} />
              </button>
            </div>
            <div className="overflow-hidden rounded-xl border border-white/15 bg-black">
              {playing.videoUrl ? (
                <video
                  src={playing.videoUrl}
                  poster={playing.thumbnailUrl ?? undefined}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  className="max-h-[70vh] w-full"
                />
              ) : (
                <p className="p-8 text-center text-sm text-white/70">This clip has not been rendered yet.</p>
              )}
            </div>
            <div className="mt-2 flex gap-2">
              <a
                href={playing.downloadUrl ?? "#"}
                className={cx("btn btn-primary btn-sm flex-1", !playing.downloadUrl && "pointer-events-none opacity-50")}
              >
                <Download size={14} /> Download MP4
              </a>
              <Link href={`/dashboard/editor/${playing.id}`} className="btn btn-secondary btn-sm">
                <Pencil size={14} /> Edit
              </Link>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
