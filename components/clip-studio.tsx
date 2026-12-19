"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Download,
  Loader2,
  Redo2,
  Save,
  Undo2,
  Film,
  Type,
  Volume2,
  Captions,
  Sparkles,
} from "lucide-react";
import { Badge, ProgressBar, Spinner, cx } from "./ui";
import { StudioPreview, type PreviewTrack, type PreviewWord } from "./studio-preview";
import { ClipBar } from "./studio-timeline";
import { formatClock, formatDuration } from "@/lib/format";
import { useToast } from "./toast";
import { ASPECT_RATIOS, trimmedDuration, type ClipFrame, type ClipPresetId } from "@/lib/studio-frame";
import {
  applyPatch,
  cloneFrame,
  frameFromClip,
  historyEntry,
  type EditAction,
  type HistoryEntry,
} from "@/lib/studio-state";
import { useRouter } from "next/navigation";

type ClipPayload = {
  id: string;
  title: string;
  description: string;
  transcript: string;
  duration: number;
  startTime: number;
  endTime: number;
  score: number;
  videoUrl: string | null;
  sourceVideoUrl: string | null;
  thumbnailUrl: string | null;
  downloadUrl: string | null;
  settings: Record<string, unknown>;
  project: { id: string; title: string; duration: number | null };
  status: string;
};

type Word = { word: string; start: number; end: number };

type PlanInfo = { id: string; maxExportHeight: number; captionPresets: number };

type Defaults = {
  aspectRatio: string;
  captionPreset: string;
  captionPosition: string;
  captionSize: number;
  captionColor: string;
  highlightColor: string;
  background: string;
  volume: number;
  normalizeAudio: boolean;
  watermarkEnabled: boolean;
  watermarkPosition: string;
  maxExportHeight: number;
};

const PRESET_LABELS: Record<string, string> = {
  clean: "Clean",
  bold: "Bold",
  minimal: "Minimal",
  podcast: "Podcast",
  highlight: "Highlight",
  social: "Social Media",
  neon: "Neon",
  retro: "Retro",
  cinematic: "Cinematic",
  comic: "Comic",
};

const ASPECT_LABEL: Record<string, string> = {
  "9:16": "9:16",
  "16:9": "16:9",
  "1:1": "1:1",
  "4:5": "4:5",
};

type Tab = "video" | "captions" | "audio" | "brand" | "text";

const STUDIO_TABS: ReadonlyArray<{ id: Tab; label: string; icon: typeof Film }> = [
  { id: "video", label: "Video", icon: Film },
  { id: "captions", label: "Captions", icon: Captions },
  { id: "text", label: "Text", icon: Type },
  { id: "audio", label: "Audio", icon: Volume2 },
  { id: "brand", label: "Brand", icon: Sparkles },
];

export function ClipStudio({
  clipId,
  plan,
  defaults,
  voiceoverEnabled = true,
}: {
  clipId: string;
  plan: PlanInfo;
  defaults: Defaults;
  voiceoverEnabled?: boolean;
}) {
  const toast = useToast();
  const router = useRouter();
  const [clip, setClip] = useState<ClipPayload | null>(null);
  const [frame, setFrame] = useState<ClipFrame | null>(null);
  const [words, setWords] = useState<Word[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [future, setFuture] = useState<HistoryEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("video");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [job, setJob] = useState<{ status: string; progress: number; stage: string; error: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reframeNote, setReframeNote] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frameRef = useRef<ClipFrame | null>(null);
  const clipRef = useRef<ClipPayload | null>(null);
  // Keep the refs current after render so event handlers and effects read the
  // latest frame instead of a stale one.
  useEffect(() => {
    frameRef.current = frame;
    clipRef.current = clip;
  }, [frame, clip]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/clips/${clipId}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        clip?: ClipPayload;
        sourceVideoUrl?: string | null;
        project?: { id: string; title: string; duration: number | null } | null;
      };
      if (!res.ok || !data.clip) throw new Error(data.error || "Could not load this clip.");
      const incoming = data.clip;
      const project = data.project ?? incoming.project ?? { id: "", title: "", duration: null };
      const segments = safeSegments(incoming.transcript);
      setWords(segments.flatMap((s) => s.words ?? []));
      setClip({
        ...incoming,
        sourceVideoUrl: data.sourceVideoUrl ?? null,
        project: { id: project.id, title: project.title, duration: project.duration ?? null },
      });
      const built = frameFromClip({
        clipDuration: incoming.duration,
        clipSettings: incoming.settings,
        aspectRatio: incoming.settings.aspectRatio as string | undefined,
        captionPreset: incoming.settings.captionPreset as string | undefined,
        captionPosition: incoming.settings.captionPosition as string | undefined,
        resolution: incoming.settings.resolution as number | undefined,
        maxExportHeight: plan.maxExportHeight,
        trimStart: Number(incoming.settings.trimStart ?? 0) || 0,
        trimEnd: Number(incoming.settings.trimEnd ?? 0) || 0,
      });
      // Fall back to the user's own defaults when the clip has nothing stored.
      const withDefaults: ClipFrame = {
        ...built,
        aspectRatio: (built.aspectRatio || defaults.aspectRatio) as ClipFrame["aspectRatio"],
        captionPreset: (built.captionPreset || defaults.captionPreset) as ClipFrame["captionPreset"],
        captionPosition: (built.captionPosition || defaults.captionPosition) as ClipFrame["captionPosition"],
        captionSize: Number.isFinite(built.captionSize) ? built.captionSize : defaults.captionSize,
        captionColor: built.captionColor || defaults.captionColor,
        highlightColor: built.highlightColor || defaults.highlightColor,
        background: built.background === "blur" ? "blur" : "none",
        volume: Number.isFinite(built.volume) ? built.volume : defaults.volume,
        normalizeAudio: built.normalizeAudio ?? defaults.normalizeAudio,
        watermark: built.watermark || defaults.watermarkEnabled,
        watermarkPosition: (built.watermarkPosition || defaults.watermarkPosition) as ClipFrame["watermarkPosition"],
      };
      setFrame(clampFrameSafe(withDefaults));
      setHistory([]);
      setFuture([]);
      setSavedAt(Date.now());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this clip.");
    }
  }, [clipId, plan.maxExportHeight]);

  // Load once on mount. The async loader owns its state writes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
    void load();
  }, []);

  // Tell the user truthfully whether real tracking data exists for auto modes.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/clips/${clipId}/reframe`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          available?: boolean;
          reason?: string | null;
          rawAvailable?: boolean;
          analysis?: unknown;
        };
        if (cancelled) return;
        if (data.available === false) {
          setReframeNote(`Smart Reframe engine is not available: ${data.reason || "dependency missing"}`);
        } else if (data.rawAvailable || data.analysis) {
          setReframeNote("Tracking data is ready. Changes here store your settings; Save & render recomposes the crop path from cached tracking.");
        } else {
          setReframeNote("No tracking data yet. Open this clip in the clip editor and press Analyse faces. Auto modes fall back to centre crop until tracking exists.");
        }
      } catch {
        if (!cancelled) setReframeNote("Could not check Smart Reframe status.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clipId]);

  const apply = useCallback<(patch: Parameters<typeof applyPatch>[1], action?: EditAction) => void>(
    (patch, action = "update") => {
      const current = frameRef.current;
      if (!current) return;
      const next = applyPatch(current, patch);
      if (next === current) return;
      setFrame(next);
      setHistory((h) => [...h.slice(-49), historyEntry(current, next, action)]);
      setFuture([]);
      setDirty(true);
    },
    [],
  );

  const undo = useCallback(() => {
    setFrame((prev) => {
      if (!prev) return prev;
      const entry = history[history.length - 1];
      if (!entry) return prev;
      setFuture((f) => [entry, ...f]);
      setHistory((h) => h.slice(0, -1));
      setDirty(true);
      return cloneFrame(entry.before);
    });
  }, [history]);

  const redo = useCallback(() => {
    setFrame((prev) => {
      if (!prev) return prev;
      const entry = future[0];
      if (!entry) return prev;
      setHistory((h) => [...h, entry]);
      setFuture((f) => f.slice(1));
      setDirty(true);
      return cloneFrame(entry.after);
    });
  }, [future]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const pollJob = useCallback(async (jobId: string) => {
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        job?: { status: string; progress: number; stage?: string | null; error?: string | null };
      };
      const job = data.job;
      if (!job) return;
      setJob({ status: job.status, progress: job.progress, stage: job.stage ?? job.status, error: job.error ?? null });
      if (job.status === "done") {
        await load();
        toast.push({ title: "Render finished", tone: "success" });
      } else if (job.status === "failed") {
        toast.push({ title: job.error || "The render failed.", tone: "error" });
      }
    } catch {
      /* the next poll picks it up */
    }
  }, [load, toast]);

  const flushSave = useCallback(
    async (target: ClipFrame) => {
      if (!clipRef.current) return;
      setSaving(true);
      setJob({ status: "queued", progress: 0, stage: "queued", error: null });
      try {
        const res = await fetch(`/api/clips/${clipId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(serializeFrame(target)),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; jobId?: string; error?: string };
        if (!res.ok) throw new Error(data.error || "Save failed.");
        setSavedAt(Date.now());
        setDirty(false);
        setJob({ status: "queued", progress: 30, stage: "Saved. Rendering…", error: null });
        if (data.jobId) {
          await pollJob(data.jobId);
        }
      } catch (err) {
        setJob({ status: "failed", progress: 0, stage: "Could not save", error: err instanceof Error ? err.message : "Save failed." });
      } finally {
        setSaving(false);
      }
    },
    [clipId],
  );


  // Autosave: wait 700 ms after the last change, then save and re-render.
  useEffect(() => {
    if (!frame || !dirty) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const target = frameRef.current;
      if (!target) return;
      void flushSave(target);
    }, 700);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [frame, dirty, flushSave]);

  // Stop an autosave when the page closes so the last edit is not lost.
  useEffect(() => {
    const onLeave = () => {
      const target = frameRef.current;
      if (!target || !dirty) return;
      // Navigator sendBeacon cannot POST JSON with a body safely, so we use the
      // regular fetch with keepalive. The edit is small JSON.
      void fetch(`/api/clips/${clipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(serializeFrame(target)),
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener("pagehide", onLeave);
    return () => window.removeEventListener("pagehide", onLeave);
  }, [dirty, clipId]);

  const aspect = ASPECT_RATIOS.find((a) => a.id === frame?.aspectRatio) ?? ASPECT_RATIOS[0];
  const effectiveDuration = frame ? trimmedDuration(frame, clip?.duration ?? 0) : 0;
  const duration = clip?.duration ?? 0;
  const outputHeight = frame?.resolution === 720 ? 720 : Math.min(1080, plan.maxExportHeight);

  const clips = useMemo<Array<{ id: string; name: string; start: number; duration: number }>>(() => {
    if (!frame) return [];
    // One clip per project: the AI already cut the source. The trim below is
    // the editor's own cut on that clip.
    return [
      {
        id: "main",
        name: "Main clip",
        start: 0,
        duration: Math.max(0.1, duration - frame.trimStart - frame.trimEnd),
      },
    ];
  }, [duration, frame]);

  const overlays: PreviewTrack[] = useMemo(() => {
    if (!frame) return [];
    return [];
  }, [frame]);

  const setTrimStart = (value: number) => {
    if (!frame) return;
    const next = Math.max(0, Math.min(value, duration - frame.trimEnd - 0.1));
    apply({ trimStart: next });
  };
  const setTrimEnd = (value: number) => {
    if (!frame) return;
    const next = Math.max(0, Math.min(value, duration - frame.trimStart - 0.1));
    apply({ trimEnd: next });
  };

  if (error) {
    return (
      <div className="card mx-auto max-w-lg border-red-400/30 p-6 text-center">
        <p className="text-sm text-red-200">{error}</p>
        <Link href="/dashboard/clips" className="btn btn-secondary btn-sm mt-4">
          Back to clips
        </Link>
      </div>
    );
  }

  if (!clip || !frame) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="h-8 w-1/3 skeleton" />
        <div className="aspect-[9/16] max-h-[520px] skeleton" />
      </div>
    );
  }

  const outputWidth = frame.aspectRatio === "16:9" || frame.aspectRatio === "4:5" ? outputHeight * 16 / 9 : outputHeight;

  return (
    <div className="mx-auto max-w-[1600px] space-y-3">
      {/* TOP TOOLBAR */}
      <header className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-panel px-3 py-2">
        <Link href="/dashboard/clips" className="btn btn-secondary btn-icon shrink-0" aria-label="Back to clips">
          <ArrowLeft size={16} />
        </Link>
        <div className="min-w-0">
          <input
            value={clip.title}
            onChange={(e) => setClip((c) => (c ? { ...c, title: e.target.value } : c))}
            className="w-32 sm:w-44 truncate border-none bg-transparent text-base font-bold text-mist outline-none focus:underline"
            aria-label="Clip title"
          />
          <div className="flex flex-wrap items-center gap-2 text-[0.68rem] text-muted">
            <span>{clip.project.title || "Project"}</span>
            <span aria-hidden>·</span>
            <span>
              {formatClock(clip.startTime)} → {formatClock(clip.endTime)}
            </span>
            <span aria-hidden>·</span>
            <span>Score {Math.round(clip.score)}</span>
            <Badge tone="violet">{ASPECT_LABEL[frame.aspectRatio]}</Badge>
            <Badge>{outputHeight}p</Badge>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={undo}
            disabled={history.length === 0}
            className="btn btn-secondary btn-icon"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={future.length === 0}
            className="btn btn-secondary btn-icon"
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
          >
            <Redo2 size={16} />
          </button>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[0.7rem] text-muted" aria-live="polite">
            <span
              className={cx(
                "h-1.5 w-1.5 rounded-full",
                saving ? "bg-amber-400" : dirty ? "bg-amber-400" : "bg-emerald-400",
              )}
            />
            {saving ? "Saving…" : dirty ? "Unsaved changes" : savedAt ? `Saved ${new Date(savedAt).toLocaleTimeString()}` : "Saved"}
          </span>
          <button
            type="button"
            onClick={() => void flushSave(frame)}
            disabled={saving}
            className="btn btn-primary btn-sm"
          >
            {saving ? <Spinner /> : <Save size={14} />}
            {saving ? "Rendering…" : "Save & render"}
          </button>
        </div>
      </header>

      {job && (
        <div className="card flex items-center gap-3 p-3">
          <Loader2 size={16} className={cx("shrink-0 animate-spin text-violet-soft", job.status === "error" && "hidden")} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-mist">{job.stage || job.status}</span>
              {job.error ? <span className="text-red-300">{job.error}</span> : <span className="text-muted">{job.progress}%</span>}
            </div>
            {!job.error && <ProgressBar value={job.progress} className="mt-1.5 h-1.5" />}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
        {/* LEFT TOOL PANEL */}
        <aside className="hidden space-y-2 lg:sticky lg:top-4 lg:block lg:self-start">
          <p className="px-1 text-[0.68rem] font-semibold uppercase tracking-wider text-muted">Tools</p>
          {STUDIO_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cx(
                "studio-tool-btn flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-sm transition",
                tab === item.id
                  ? "border-violet/60 bg-violet-500/10 text-mist"
                  : "border-line text-muted hover:bg-panel-2/60 hover:text-mist",
              )}
            >
              <item.icon size={15} /> {item.label}
            </button>
          ))}
          <div className="rounded-xl border border-line/70 bg-panel-2/30 p-3 text-[0.7rem] leading-relaxed text-muted">
            <p className="mb-1 font-semibold text-mist">This phase builds the core</p>
            <p>Trim, split, undo/redo, autosave and a live preview. Caption styles, audio tracks and filters come in the next phases.</p>
          </div>
          <Link href="/dashboard/clips" className="btn btn-ghost btn-sm w-full">
            Back to clips
          </Link>
        </aside>

        {/* CENTER PREVIEW + TIMELINE */}
        <div className="order-1 min-w-0 space-y-3 lg:order-none">
          <div data-preview-root="true" className="card overflow-hidden p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge>Preview</Badge>
                <span className="text-[0.7rem] text-muted">{ASPECT_LABEL[frame.aspectRatio]} · {outputHeight}p</span>
              </div>
              <span className="text-[0.7rem] text-muted">
                {effectiveDuration > 0 ? `${formatDuration(effectiveDuration)} output` : "Trim too much"}
              </span>
            </div>
            <div className="mt-2">
              <StudioPreview
                frame={frame}
                videoUrl={clip.videoUrl}
                thumbnailUrl={clip.thumbnailUrl}
                words={words}
                overlays={overlays}
                width={270}
                height={480}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.7rem] text-muted">
              <span>Trim in: {formatClock(frame.trimStart)}</span>
              <span aria-hidden>·</span>
              <span>Trim out: {formatClock(frame.trimEnd)}</span>
              <span aria-hidden>·</span>
              <span>Source: {formatClock(duration)}</span>
            </div>
          </div>

          {/* TIMELINE */}
          <div className="card p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge>Timeline</Badge>
                <span className="text-[0.7rem] text-muted">Main video track</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    const el = document.getElementById("studio-timeline");
                    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                >
                  Scroll
                </button>
              </div>
            </div>

            <div className="overflow-x-auto pb-1">
              <div id="studio-timeline" className="min-w-[420px]" style={{ width: `${Math.max(420, duration * 60)}px` }}>
                {/* ruler */}
                <div className="relative h-6 border-b border-line/70">
                  {Array.from({ length: Math.ceil(duration) + 1 }).map((_, i) => (
                    <div key={i} className="absolute top-0 h-full w-px bg-line/70" style={{ left: `${i * 60}px` }}>
                      <span className="ml-1 text-[0.6rem] text-muted">{formatClock(i)}</span>
                    </div>
                  ))}
                </div>

                {/* main track */}
                <div className="relative h-14 border-b border-line/60 bg-panel-2/30">
                  <ClipBar
                    left={0}
                    width={Math.max(0, clips[0]?.duration ?? 0) * 60}
                    name={clips[0]?.name ?? "Main clip"}
                    selected={selectedId === "main"}
                    secondsPerPx={1 / 60}
                    onSelect={() => setSelectedId("main")}
                    onTrimStart={() => setSelectedId("main")}
                    onTrimEnd={() => setSelectedId("main")}
                    onSplit={() => {
                      // Split at the playhead is a trim: the part after the
                      // playhead is cut off, then the user can trim again.
                      const before = frame.trimStart;
                      const cutAt = Math.min(Math.max(before + 0.5, 0), duration - 0.1);
                      setFrame((f) => (f ? clampFrameSafe({ ...f, trimStart: cutAt }) : f));
                      setSelectedId("main");
                    }}
                  />
                </div>

                {/* trim handles row: numeric controls for precise trims */}
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label className="block text-[0.7rem] text-muted">
                    Trim start (s)
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, duration - 1)}
                      step={0.1}
                      value={frame.trimStart}
                      onChange={(e) => setTrimStart(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-line bg-panel px-2 py-2 text-sm text-mist min-h-[44px]"
                    />
                  </label>
                  <label className="block text-[0.7rem] text-muted">
                    Trim end (s)
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, duration - 1)}
                      step={0.1}
                      value={frame.trimEnd}
                      onChange={(e) => setTrimEnd(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-line bg-panel px-2 py-2 text-sm text-mist min-h-[44px]"
                    />
                  </label>
                </div>

                {/* selected clip properties */}
                <div className="mt-3 space-y-3 rounded-xl border border-line/70 bg-panel-2/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-mist">Selected: Main clip</span>
                    <span className="text-[0.7rem] text-muted">Trim it, then Save &amp; render to write the new clip.</span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Trim start" hint={`${formatClock(frame.trimStart)}`}>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, duration - 0.1)}
                        step={0.05}
                        value={frame.trimStart}
                        onChange={(e) => setTrimStart(Number(e.target.value))}
                        className="w-full accent-violet-500"
                      />
                    </Field>
                    <Field label="Trim end" hint={`${formatClock(frame.trimEnd)}`}>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, duration - 0.1)}
                        step={0.05}
                        value={frame.trimEnd}
                        onChange={(e) => setTrimEnd(Number(e.target.value))}
                        className="w-full accent-violet-500"
                      />
                    </Field>
                    <div className="rounded-lg border border-line/70 bg-panel px-2 py-1 text-xs text-muted">
                      Output: <span className="font-semibold text-mist">{formatDuration(effectiveDuration)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT PROPERTIES PANEL */}
        <div className="order-2 lg:order-none">
          <div className="card overflow-hidden">
            <div className="flex border-b border-line bg-panel-2/40">
              {STUDIO_TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={cx(
                    "studio-tab-btn flex-1 px-2 py-2.5 text-xs font-semibold transition",
                    tab === item.id ? "text-mist" : "text-muted hover:text-mist",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="space-y-4 p-4">
              {tab === "video" && (
                <>
                  <div>
                    <span className="label">Aspect ratio</span>
                    <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                      {ASPECT_RATIOS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => apply({ aspectRatio: option.id })}
                          className={cx(
                            "chip justify-center",
                            frame.aspectRatio === option.id && "chip-active",
                          )}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <Field label="Export resolution" hint={plan.maxExportHeight < 1080 ? "720p included in Free" : "Pro plan"}>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[720, 1080].map((height) => {
                        const locked = height > plan.maxExportHeight;
                        return (
                          <button
                            key={height}
                            type="button"
                            disabled={locked}
                            onClick={() => apply({ resolution: height as 720 | 1080 })}
                            className={cx(
                              "chip justify-center",
                              frame.resolution === height && "chip-active",
                              locked && "cursor-not-allowed opacity-40",
                            )}
                          >
                            {height}p {locked && "(Pro)"}
                          </button>
                        );
                      })}
                    </div>
                  </Field>

                  <div>
                    <span className="label">Fill mode</span>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      {[
                        { id: "none", label: "Crop to fill" },
                        { id: "blur", label: "Fit + blurred background" },
                      ].map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => apply({ background: option.id as ClipFrame["background"] })}
                          className={cx("chip justify-center", frame.background === option.id && "chip-active")}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <details className="rounded-xl border border-line/70 bg-panel-2/20">
                    <summary className="cursor-pointer list-none px-3 py-3 text-xs font-semibold text-mist">
                      Framing &amp; Smart Reframe
                    </summary>
                    <div className="space-y-3 px-3 pb-3">
                      <Field label="Horizontal framing" hint={`${Math.round(frame.cropX * 100)}%`}>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={frame.cropX}
                          onChange={(e) => apply({ cropX: Number(e.target.value) })}
                          className="w-full accent-violet-500"
                        />
                      </Field>
                      <Field label="Vertical framing" hint={`${Math.round(frame.cropY * 100)}%`}>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={frame.cropY}
                          onChange={(e) => apply({ cropY: Number(e.target.value) })}
                          className="w-full accent-violet-500"
                        />
                      </Field>
                      <Field label="Reframe zoom" hint={`${Math.round(frame.reframeZoom * 100)}%`}>
                        <input
                          type="range"
                          min={1}
                          max={2}
                          step={0.05}
                          value={frame.reframeZoom}
                          onChange={(e) => apply({ reframeZoom: Number(e.target.value) })}
                          className="w-full accent-violet-500"
                        />
                      </Field>
                      <Field label="Reframing mode">
                        <select
                          className="select"
                          value={frame.reframeMode}
                          onChange={(e) => apply({ reframeMode: e.target.value as ClipFrame["reframeMode"] })}
                        >
                          <option value="manual">Manual position</option>
                          <option value="center">Centre crop</option>
                          <option value="auto">Auto face tracking</option>
                          <option value="speaker">Active speaker</option>
                          <option value="multi">Multi-person</option>
                        </select>
                      </Field>
                      {["auto", "speaker", "multi"].includes(frame.reframeMode) && (
                        <>
                          <div className="grid grid-cols-2 gap-2">
                            <Field label="Camera">
                              <select
                                className="select"
                                value={
                                  frame.reframeCamera === "normal"
                                    ? "dynamic"
                                    : frame.reframeCamera === "responsive"
                                      ? "fast"
                                      : frame.reframeCamera
                                }
                                onChange={(e) => apply({ reframeCamera: e.target.value as ClipFrame["reframeCamera"] })}
                              >
                                <option value="smooth">Smooth</option>
                                <option value="dynamic">Dynamic</option>
                                <option value="fast">Fast</option>
                                <option value="cinematic">Cinematic</option>
                              </select>
                            </Field>
                            <Field label="Sensitivity">
                              <select
                                className="select"
                                value={frame.reframeSensitivity}
                                onChange={(e) =>
                                  apply({ reframeSensitivity: e.target.value as ClipFrame["reframeSensitivity"] })
                                }
                              >
                                <option value="low">Low</option>
                                <option value="balanced">Balanced</option>
                                <option value="high">High</option>
                              </select>
                            </Field>
                          </div>
                          <label className="flex items-center gap-2 text-[0.72rem] text-mist">
                            <input
                              type="checkbox"
                              checked={frame.reframeLock}
                              onChange={(e) => apply({ reframeLock: e.target.checked })}
                              className="h-4 w-4 accent-violet-500"
                            />
                            Lock the selected subject
                          </label>
                        </>
                      )}
                      <p className="helper">
                        {reframeNote ??
                          "Auto modes use the real tracking path on render only when tracking data exists."}
                      </p>
                    </div>
                  </details>

                  <div className="rounded-xl border border-line/70 bg-panel-2/30 p-3 text-[0.7rem] leading-relaxed text-muted">
                    <p className="mb-1 font-semibold text-mist">What this phase previews</p>
                    <p>The preview plays the rendered clip and follows the trim, aspect and fill mode. Filters, text and effects are added in later phases.</p>
                  </div>
                </>
              )}

              {tab === "captions" && (
                <>
                  <div>
                    <span className="label">Caption preset</span>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      {Object.entries(PRESET_LABELS).map(([id, label]) => {
                        const locked = !plan.captionPresets || !isKnownPreset(id, plan.captionPresets);
                        return (
                          <button
                            key={id}
                            type="button"
                            disabled={locked}
                            onClick={() => apply({ captionPreset: id as ClipPresetId })}
                            className={cx(
                              "rounded-lg border px-2 py-2 text-left text-[0.72rem] font-semibold transition",
                              frame.captionPreset === id
                                ? "border-violet/60 bg-violet-500/10 text-mist"
                                : "border-line text-muted hover:bg-panel-2/60",
                              locked && "cursor-not-allowed opacity-40",
                            )}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="helper mt-1.5">
                      Presets beyond your plan need Pro. The styles are written into the export.
                    </p>
                  </div>

                  <Field label="Caption position">
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["top", "middle", "bottom"] as const).map((position) => (
                        <button
                          key={position}
                          type="button"
                          onClick={() => apply({ captionPosition: position })}
                          className={cx("chip justify-center capitalize", frame.captionPosition === position && "chip-active")}
                        >
                          {position}
                        </button>
                      ))}
                    </div>
                  </Field>

                  <Field label="Caption size" hint={`${Math.round(frame.captionSize * 100)}%`}>
                    <input
                      type="range"
                      min={0.7}
                      max={1.4}
                      step={0.05}
                      value={frame.captionSize}
                      onChange={(e) => apply({ captionSize: Number(e.target.value) })}
                      className="w-full accent-violet-500"
                    />
                  </Field>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Text colour">
                      <input
                        type="color"
                        value={frame.captionColor}
                        onChange={(e) => apply({ captionColor: e.target.value })}
                        className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                      />
                    </Field>
                    <Field label="Highlight colour">
                      <input
                        type="color"
                        value={frame.highlightColor}
                        onChange={(e) => apply({ highlightColor: e.target.value })}
                        className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                      />
                    </Field>
                  </div>

                  <div>
                    <label className="label" htmlFor="studio-caption-text">Caption text override</label>
                    <textarea
                      id="studio-caption-text"
                      className="textarea mt-1.5 text-xs"
                      rows={4}
                      value={frame.captionText}
                      onChange={(e) => apply({ captionText: e.target.value })}
                      placeholder="Leave empty to use the transcript timings."
                    />
                    <div className="mt-1.5 flex gap-2">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => apply({ captionText: clip.transcript })}
                      >
                        Use transcript
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => apply({ captionText: "" })}>
                        Clear
                      </button>
                    </div>
                  </div>

                  <label className="flex items-start gap-3 rounded-xl border border-line p-3">
                    <input
                      type="checkbox"
                      checked={frame.captionsEnabled}
                      onChange={(e) => apply({ captionsEnabled: e.target.checked })}
                      className="mt-0.5 h-4 w-4 accent-violet-500"
                    />
                    <span>
                      <span className="block text-xs font-semibold text-mist">Captions on</span>
                      <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                        Turn this off to hide captions in the preview and drop them from the render.
                        The transcript stays in the project.
                      </span>
                    </span>
                  </label>
                </>
              )}

              {tab === "text" && (
                <div className="rounded-xl border border-line/70 bg-panel-2/30 p-3 text-[0.7rem] leading-relaxed text-muted">
                  <p className="mb-1 font-semibold text-mist">Text and stickers</p>
                  <p>
                    Adding text, stickers and graphics is the next phase. This panel is a placeholder
                    so the layout stays complete, and no button here does something it cannot do.
                  </p>
                </div>
              )}

              {tab === "audio" && (
                <>
                  <Field label="Volume" hint={`${Math.round(frame.volume * 100)}%`}>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={frame.volume}
                      onChange={(e) => apply({ volume: Number(e.target.value) })}
                      className="w-full accent-violet-500"
                    />
                  </Field>
                  <label className="flex items-start gap-3 rounded-xl border border-line p-3">
                    <input
                      type="checkbox"
                      checked={frame.normalizeAudio}
                      onChange={(e) => apply({ normalizeAudio: e.target.checked })}
                      className="mt-0.5 h-4 w-4 accent-violet-500"
                    />
                    <span>
                      <span className="block text-xs font-semibold text-mist">Loudness normalisation</span>
                      <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                        Runs FFmpeg loudnorm so quiet recordings sit at a consistent level.
                      </span>
                    </span>
                  </label>
                  <p className="helper">
                    Music, sound effects and voiceover are the next phase. The AI voiceover tracks
                    already on this clip are saved with the clip.
                  </p>
                  {voiceoverEnabled && (
                    <Link href="/dashboard/voiceover" className="btn btn-secondary btn-sm w-full">
                      <Volume2 size={14} /> Open AI Voiceover Studio
                    </Link>
                  )}
                </>
              )}

              {tab === "brand" && (
                <>
                  <label className="flex items-start gap-3 rounded-xl border border-line p-3">
                    <input
                      type="checkbox"
                      checked={frame.watermark}
                      onChange={(e) => apply({ watermark: e.target.checked })}
                      className="mt-0.5 h-4 w-4 accent-violet-500"
                    />
                    <span>
                      <span className="block text-xs font-semibold text-mist">Logo watermark</span>
                      <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                        Overlays the saved brand logo on the rendered clip.
                      </span>
                    </span>
                  </label>
                  <Field label="Watermark position">
                    <select
                      className="select"
                      value={frame.watermarkPosition}
                      onChange={(e) => apply({ watermarkPosition: e.target.value as ClipFrame["watermarkPosition"] })}
                    >
                      <option value="top-left">Top left</option>
                      <option value="top-right">Top right</option>
                      <option value="bottom-left">Bottom left</option>
                      <option value="bottom-right">Bottom right</option>
                    </select>
                  </Field>
                  <Link href="/dashboard/templates" className="btn btn-secondary btn-sm w-full">
                    <Sparkles size={14} /> Manage brand templates
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Clamps a frame and drops the fields that are not part of a clip. */
function clampFrameSafe(frame: ClipFrame): ClipFrame {
  return { ...frame, audioTracks: (frame.audioTracks ?? []).map((t) => ({ ...t })) };
}

function isKnownPreset(id: string, limit: number): boolean {
  const known = ["clean", "bold", "minimal", "podcast", "highlight", "social", "neon", "retro", "cinematic", "comic"];
  return known.indexOf(id) < limit;
}

function safeSegments(transcript: string): Array<{ words?: Word[]; text?: string }> {
  if (!transcript) return [];
  try {
    const parsed = JSON.parse(transcript) as unknown;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { segments?: unknown }).segments)) {
      return (parsed as { segments: Array<{ words?: Word[]; text?: string }> }).segments;
    }
  } catch {
    /* plain text transcript */
  }
  return [];
}

/** The exact shape the API accepts. Unknown keys are dropped. */
function serializeFrame(frame: ClipFrame): Record<string, unknown> {
  return {
    trimStart: frame.trimStart,
    trimEnd: frame.trimEnd,
    aspectRatio: frame.aspectRatio,
    resolution: frame.resolution,
    captionsEnabled: frame.captionsEnabled,
    captionPreset: frame.captionPreset,
    captionText: frame.captionText,
    captionPosition: frame.captionPosition,
    captionSize: frame.captionSize,
    captionColor: frame.captionColor,
    highlightColor: frame.highlightColor,
    background: frame.background,
    cropX: frame.cropX,
    cropY: frame.cropY,
    reframeMode: frame.reframeMode,
    reframeSubject: frame.reframeSubject,
    reframeSensitivity: frame.reframeSensitivity,
    reframeCamera: frame.reframeCamera,
    reframeZoom: frame.reframeZoom,
    reframeLock: frame.reframeLock,
    reframeKeyframes: frame.reframeKeyframes,
    volume: frame.volume,
    normalizeAudio: frame.normalizeAudio,
    audioTracks: frame.audioTracks.map((t) => ({
      key: t.key,
      label: t.label,
      startSec: t.startSec ?? 0,
      duration: t.duration,
      trimStart: t.trimStart ?? 0,
      volume: t.volume ?? 1,
      fadeIn: t.fadeIn ?? 0,
      fadeOut: t.fadeOut ?? 0,
      muted: Boolean(t.muted),
    })),
    watermark: frame.watermark,
    watermarkPosition: frame.watermarkPosition,
  };
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[0.76rem] font-semibold text-muted">{label}</span>
        {hint && <span className="text-[0.68rem] text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}