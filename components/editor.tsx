"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Captions,
  Download,
  Loader2,
  Music,
  RotateCcw,
  Save,
  Settings2,
  Sparkles,
  Type,
  Volume2,
  Mic,
  Trash2,
} from "lucide-react";
import { Badge, ProgressBar, Spinner, cx } from "./ui";
import { CreditConfirm, CreditEstimator } from "./credit-estimator";
import { VoiceoverStudio } from "./voiceover-studio";
import { formatClock, formatDuration } from "@/lib/format";
import { useToast } from "./toast";

type Settings = {
  trimStart: number;
  trimEnd: number;
  aspectRatio: string;
  resolution: number;
  captionPreset: string;
  captionText: string;
  captionPosition: "top" | "middle" | "bottom";
  captionSize: number;
  captionColor: string;
  highlightColor: string;
  background: "none" | "blur";
  cropX: number;
  cropY: number;
  reframeMode: string;
  reframeSubject: string;
  reframeSensitivity: string;
  reframeCamera: string;
  reframeZoom: number;
  volume: number;
  normalizeAudio: boolean;
  audioTracks: Array<{
    id?: string;
    voiceoverId?: string;
    key: string;
    url?: string;
    label?: string;
    startSec?: number;
    duration?: number;
    trimStart?: number;
    volume?: number;
    fadeIn?: number;
    fadeOut?: number;
    muted?: boolean;
  }>;
  watermark: boolean;
  watermarkPosition: string;
};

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
  thumbnailUrl: string | null;
  downloadUrl: string | null;
  settings: Partial<Settings>;
  project: { id: string; title: string; duration: number | null };
  status: string;
};

const PRESETS = [
  { id: "clean", label: "Clean", preview: "font-semibold" },
  { id: "bold", label: "Bold", preview: "font-extrabold uppercase" },
  { id: "minimal", label: "Minimal", preview: "font-normal" },
  { id: "podcast", label: "Podcast", preview: "font-bold" },
  { id: "highlight", label: "Highlight", preview: "font-extrabold uppercase" },
  { id: "social", label: "Social Media", preview: "font-extrabold uppercase" },
];

const ASPECTS = [
  { id: "9:16", label: "9:16", ratio: "9 / 16" },
  { id: "16:9", label: "16:9", ratio: "16 / 9" },
  { id: "1:1", label: "1:1", ratio: "1 / 1" },
  { id: "4:5", label: "4:5", ratio: "4 / 5" },
];

type Tab = "trim" | "captions" | "layout" | "audio" | "brand";

export function ClipEditor({
  clipId,
  plan,
  presets,
  logoConfigured,
}: {
  clipId: string;
  plan: { id: string; maxExportHeight: number; captionPresets: number };
  presets: string[];
  logoConfigured: boolean;
}) {
  const toast = useToast();
  const [clip, setClip] = useState<ClipPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [title, setTitle] = useState("");
  const [tab, setTab] = useState<Tab>("captions");
  const [voiceoverOpen, setVoiceoverOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [job, setJob] = useState<{ status: string; progress: number; stage: string; error: string | null } | null>(null);
  const [version, setVersion] = useState(0);
  const [reframePreviewUrl, setReframePreviewUrl] = useState<string | null>(null);
  const [reframeStatus, setReframeStatus] = useState<string | null>(null);
  const [reframeLoading, setReframeLoading] = useState(false);
  const [reframeCost, setReframeCost] = useState<number | null>(null);
  const [reframeAvailable, setReframeAvailable] = useState(0);
  const [reframeConfirmOpen, setReframeConfirmOpen] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/clips/${clipId}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        clip?: ClipPayload;
        project?: { id: string; title: string; duration: number | null };
      };
      if (!res.ok || !data.clip) throw new Error(data.error || "Could not load this clip.");
      const incoming = data.clip;
      const base: Settings = {
        trimStart: Number(incoming.settings.trimStart ?? 0),
        trimEnd: Number(incoming.settings.trimEnd ?? 0),
        aspectRatio: String(incoming.settings.aspectRatio ?? "9:16"),
        resolution: Number(incoming.settings.resolution ?? 1080),
        captionPreset: String(incoming.settings.captionPreset ?? "bold"),
        captionText: String(incoming.settings.captionText ?? ""),
        captionPosition: (incoming.settings.captionPosition as Settings["captionPosition"]) ?? "bottom",
        captionSize: Number(incoming.settings.captionSize ?? 1),
        captionColor: String(incoming.settings.captionColor ?? "#FFFFFF"),
        highlightColor: String(incoming.settings.highlightColor ?? "#22D3EE"),
        background: (incoming.settings.background as Settings["background"]) ?? "none",
        cropX: Number(incoming.settings.cropX ?? 0),
        cropY: Number(incoming.settings.cropY ?? 0),
        reframeMode: String(incoming.settings.reframeMode ?? "manual"),
        reframeSubject: String(incoming.settings.reframeSubject ?? "auto"),
        reframeSensitivity: String(incoming.settings.reframeSensitivity ?? "balanced"),
        reframeCamera: String(incoming.settings.reframeCamera ?? "smooth"),
        reframeZoom: Number(incoming.settings.reframeZoom ?? 1),
        volume: Number(incoming.settings.volume ?? 1),
        normalizeAudio: Boolean(incoming.settings.normalizeAudio ?? true),
        audioTracks: Array.isArray(incoming.settings.audioTracks) ? incoming.settings.audioTracks : [],
        watermark: Boolean(incoming.settings.watermark ?? false),
        watermarkPosition: String(incoming.settings.watermarkPosition ?? "bottom-right"),
      };
      setClip({ ...incoming, project: data.project ?? { id: incoming.project?.id ?? "", title: "", duration: null } });
      setSettings(base);
      setTitle(incoming.title);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this clip.");
    }
  }, [clipId]);

  const loadReframe = useCallback(async () => {
    try {
      const res = await fetch(`/api/clips/${clipId}/reframe`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        cost?: number;
        analysis?: { previewUrl?: string | null; trackingConfidence?: number; fallback?: boolean; fallbackReason?: string | null; numFaces?: number; numTracks?: number };
      };
      if (data.analysis) {
        setReframePreviewUrl(data.analysis.previewUrl ?? null);
        const a = data.analysis;
        setReframeStatus(
          `${a.fallback ? `Face tracking unavailable: ${a.fallbackReason ?? "no face"}. Using centre crop.` : `Tracked ${a.numFaces ?? 0} face(s) across ${a.numTracks ?? 0} person(s). Confidence ${Math.round((a.trackingConfidence ?? 0) * 100)}%.`}` +
            (data.cost ? ` ${data.cost} credits used.` : ""),
        );
      } else {
        setReframePreviewUrl(null);
        setReframeStatus(null);
      }
    } catch {
      /* ignore */
    }
  }, [clipId]);

  useEffect(() => {
    // Initial fetch: state updates happen after the awaited request resolves,
    // so this does not cause the cascading render the rule guards against.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    void loadReframe();
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [load, loadReframe]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));

  async function save() {
    if (!settings || !clip) return;
    setSaving(true);
    setJob({ status: "queued", progress: 0, stage: "queued", error: null });
    try {
      const res = await fetch(`/api/clips/${clipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...settings, title }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; jobId?: string };
      if (!res.ok || !data.jobId) throw new Error(data.error || "Could not start rendering.");
      pollJob(data.jobId);
    } catch (err) {
      setSaving(false);
      setJob(null);
      toast.push({ title: "Render failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    }
  }

  function pollJob(jobId: string) {
    const tick = async () => {
      // Don't burn battery polling while the tab is hidden.
      if (typeof document !== "undefined" && document.hidden) {
        pollTimer.current = setTimeout(tick, 5000);
        return;
      }
      try {
        const res = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          job?: { status: string; progress: number; stage: string; error: string | null };
        };
        const current = data.job;
        if (!current) throw new Error("Lost track of the render job.");
        setJob(current);
        if (current.status === "completed") {
          setSaving(false);
          setVersion((v) => v + 1);
          toast.push({ title: "Clip re-rendered", description: "The preview now shows your latest edit.", tone: "success" });
          await load();
          return;
        }
        if (current.status === "failed") {
          setSaving(false);
          toast.push({ title: "Render failed", description: current.error ?? undefined, tone: "error" });
          return;
        }
        pollTimer.current = setTimeout(tick, 1400);
      } catch (err) {
        setSaving(false);
        toast.push({ title: "Render status lost", description: err instanceof Error ? err.message : undefined, tone: "error" });
      }
    };
    void tick();
  }

  async function prepareReframe() {
    try {
      const res = await fetch("/api/credits/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feature: "smartReframe" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        feature?: { credits?: number };
        wallet?: { available?: number };
        error?: string;
      };
      if (!res.ok || !data.feature?.credits) {
        setReframeStatus(`${data.error || "Smart Reframe is not available."} Upgrade to Pro to use Smart Reframe.`);
        return;
      }
      setReframeCost(data.feature.credits);
      setReframeAvailable(data.wallet?.available ?? 0);
      setReframeConfirmOpen(true);
    } catch {
      setReframeStatus("Could not check the Smart Reframe price. Try again.");
    }
  }

  async function runReframeAnalyze() {
    if (!settings) return;
    setReframeConfirmOpen(false);
    setReframeLoading(true);
    setReframeStatus("Analysing faces…");
    try {
      const key =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const res = await fetch(`/api/clips/${clipId}/reframe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({
          aspectRatio: settings.aspectRatio,
          sensitivity: settings.reframeSensitivity,
          camera: settings.reframeCamera,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        cost?: number;
        analysis?: { previewUrl?: string | null; trackingConfidence?: number; fallback?: boolean; fallbackReason?: string | null; numFaces?: number; numTracks?: number };
      };
      if (!res.ok) throw new Error(data.error || "Face tracking failed.");
      if (data.analysis) {
        setReframePreviewUrl(data.analysis.previewUrl ?? null);
        const a = data.analysis;
        setReframeStatus(
          `${a.fallback ? `Face tracking unavailable: ${a.fallbackReason ?? "no face"}. Using centre crop.` : `Tracked ${a.numFaces ?? 0} face(s) across ${a.numTracks ?? 0} person(s). Confidence ${Math.round((a.trackingConfidence ?? 0) * 100)}%.`}` +
            (data.cost ? ` ${data.cost} credits used.` : ""),
        );
      }
      // persist reframe mode/settings via save? settings already has reframeMode; analysis stored server-side.
    } catch (err) {
      setReframeStatus(err instanceof Error ? err.message : "Face tracking failed.");
    } finally {
      setReframeLoading(false);
    }
  }

  if (error) {
    return (
      <div className="card mx-auto max-w-lg border-red-400/30 p-6 text-center">
        <AlertTriangle size={22} className="mx-auto text-red-300" />
        <p className="mt-3 text-sm text-red-200">{error}</p>
        <Link href="/dashboard/clips" className="btn btn-secondary btn-sm mt-4">Back to clips</Link>
      </div>
    );
  }

  if (!clip || !settings) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="h-8 w-1/3 skeleton" />
        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          <div className="aspect-[9/16] skeleton" />
          <div className="h-72 skeleton" />
        </div>
      </div>
    );
  }

  const sourceDuration = clip.duration;
  const effectiveDuration = Math.max(0, sourceDuration - settings.trimStart - settings.trimEnd);
  const sampleCaption =
    (settings.captionText.trim() || clip.transcript).split(/\s+/).slice(0, 9).join(" ") ||
    "Add caption text to see a preview";
  const captionStyle: React.CSSProperties = {
    color: settings.captionColor,
    fontSize: `${Math.min(28, Math.max(9, 13 * settings.captionSize))}px`,
    fontWeight: ["minimal"].includes(settings.captionPreset) ? 400 : 800,
    textTransform: ["bold", "highlight", "social"].includes(settings.captionPreset) ? "uppercase" : "none",
    textShadow:
      settings.captionPreset === "minimal"
        ? "0 1px 3px rgba(0,0,0,.7)"
        : "0 2px 0 rgba(0,0,0,.95), 0 0 10px rgba(0,0,0,.7)",
    background:
      settings.captionPreset === "highlight"
        ? "rgba(31,17,71,.82)"
        : settings.captionPreset === "podcast"
          ? "rgba(17,24,39,.82)"
          : "transparent",
    padding: ["highlight", "podcast"].includes(settings.captionPreset) ? "4px 8px" : "0",
    borderRadius: 4,
  };

  const tabs: Array<{ id: Tab; label: string; icon: typeof Type }> = [
    { id: "captions", label: "Captions", icon: Captions },
    { id: "layout", label: "Layout", icon: Settings2 },
    { id: "audio", label: "Audio", icon: Volume2 },
    { id: "brand", label: "Brand", icon: Sparkles },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/dashboard/clips" className="btn btn-secondary btn-icon shrink-0" aria-label="Back to clips">
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full max-w-md truncate border-none bg-transparent text-lg font-bold text-mist outline-none focus:underline focus:decoration-violet/60 focus:underline-offset-4"
              aria-label="Clip title"
            />
            <div className="flex flex-wrap items-center gap-2 text-[0.7rem] text-muted">
              <span>{clip.project.title || "Project"}</span>
              <span aria-hidden>·</span>
              <span>{formatClock(clip.startTime)} → {formatClock(clip.endTime)}</span>
              <span aria-hidden>·</span>
              <span>Score {Math.round(clip.score)}</span>
              <Badge tone={settings.aspectRatio === "9:16" ? "violet" : "default"}>{settings.aspectRatio}</Badge>
            </div>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {clip.downloadUrl && (
            <a href={clip.downloadUrl} className="btn btn-secondary btn-sm flex-1 sm:flex-none">
              <Download size={15} /> Download
            </a>
          )}
          <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm flex-1 sm:flex-none">
            {saving ? <Spinner /> : <Save size={15} />}
            {saving ? "Rendering…" : "Save & render"}
          </button>
        </div>
      </div>

      {saving && job && (
        <div className="card p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 text-mist">
              <Loader2 size={13} className="animate-spin text-violet-soft" />
              {job.stage === "queued" ? "Queued for rendering" : "Rendering clip with FFmpeg"}
            </span>
            <span className="text-muted">{job.progress}%</span>
          </div>
          <ProgressBar value={job.progress} className="mt-2 h-1.5" />
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[240px_minmax(0,1fr)_360px]">
        {/* LEFT PANEL */}
        <aside className="order-3 space-y-4 lg:order-none lg:sticky lg:top-20 lg:self-start">
          <details className="card p-4">
            <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-mist">
              Transcript
              <span className="text-[0.65rem] font-normal text-muted">Show / hide</span>
            </summary>
            <p className="mt-2 max-h-40 overflow-y-auto text-[0.72rem] leading-relaxed text-muted">
              {clip.transcript || "No transcript yet."}
            </p>
          </details>
          <details className="card p-4">
            <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-mist">
              Assets
              <span className="text-[0.65rem] font-normal text-muted">Show / hide</span>
            </summary>
            <Link href="/dashboard/templates" className="btn btn-ghost btn-sm mt-2 w-full">Brand templates</Link>
          </details>
        </aside>

        {/* PREVIEW (center) */}
        <div className="order-1 lg:order-none lg:sticky lg:top-20 lg:self-start">
          <div className="card overflow-hidden p-3">
            <div
              className="relative mx-auto overflow-hidden rounded-xl bg-black"
              style={{ aspectRatio: ASPECTS.find((a) => a.id === settings.aspectRatio)?.ratio ?? "9 / 16", maxHeight: 480 }}
            >
              {clip.videoUrl ? (
                <video
                  key={version}
                  src={`${clip.videoUrl}${clip.videoUrl.includes("?") ? "&" : "?"}v=${version}`}
                  poster={clip.thumbnailUrl ?? undefined}
                  controls
                  playsInline
                  preload="metadata"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="grid h-full place-items-center text-xs text-white/60">Not rendered yet</div>
              )}
              {settings.background === "blur" && (
                <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
              )}
              <div
                className={cx(
                  "pointer-events-none absolute inset-x-3 flex justify-center text-center leading-tight",
                  settings.captionPosition === "top" && "top-4",
                  settings.captionPosition === "middle" && "top-1/2 -translate-y-1/2",
                  settings.captionPosition === "bottom" && "bottom-14",
                )}
              >
                <span style={captionStyle} className="max-w-full">
                  {sampleCaption}
                </span>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between text-[0.68rem] text-muted">
              <span>Overlay is an approximation</span>
              <span className="inline-flex items-center gap-1"><Sparkles size={11} /> FFmpeg bakes the final captions</span>
            </div>
            <div className="mt-2 flex items-center justify-between rounded-lg border border-line/70 bg-panel-2/50 px-3 py-2 text-xs">
              <span className="text-muted">Output length</span>
              <span className="font-semibold text-mist">{formatDuration(effectiveDuration)}</span>
            </div>
          </div>
        </div>

        {/* CONTROLS (right panel) */}
        <div className="order-2 card overflow-hidden lg:order-none">
          <div className="grid grid-cols-5 border-b border-line bg-panel-2/40 sm:flex sm:overflow-x-auto sm:scroll-thin">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cx(
                  "flex items-center justify-center gap-1.5 border-b-2 px-1 py-3 text-[0.68rem] font-semibold transition sm:shrink-0 sm:px-4 sm:text-xs",
                  tab === item.id
                    ? "border-violet text-mist"
                    : "border-transparent text-muted hover:text-mist",
                )}
              >
                <item.icon size={14} className="hidden sm:block" /> {item.label}
              </button>
            ))}
          </div>

          <div className="space-y-5 p-4 sm:p-5">
            {tab === "captions" && (
              <>
                <div>
                  <span className="label">Caption preset</span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {PRESETS.map((preset, index) => {
                      const locked = index >= plan.captionPresets;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={locked}
                          onClick={() => update("captionPreset", preset.id)}
                          className={cx(
                            "relative rounded-xl border px-3 py-3 text-left transition",
                            settings.captionPreset === preset.id
                              ? "border-violet/60 bg-violet/10"
                              : "border-line hover:border-line/80 hover:bg-panel-2/60",
                            locked && "cursor-not-allowed opacity-45",
                          )}
                        >
                          <span className={cx("block text-[0.72rem] text-white", preset.preview)}>Aa</span>
                          <span className="mt-1 block text-[0.68rem] font-semibold text-muted">{preset.label}</span>
                          {locked && <span className="absolute top-1.5 right-1.5 text-[0.55rem] font-bold text-violet-soft">PRO</span>}
                        </button>
                      );
                    })}
                  </div>
                  {!presets.includes(settings.captionPreset) && (
                    <p className="helper mt-1.5">This project used a preset outside your current plan; choose one above.</p>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Position">
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["top", "middle", "bottom"] as const).map((position) => (
                        <button
                          key={position}
                          type="button"
                          onClick={() => update("captionPosition", position)}
                          className={cx("chip justify-center capitalize", settings.captionPosition === position && "chip-active")}
                        >
                          {position}
                        </button>
                      ))}
                    </div>
                  </Field>
                  <Field label="Size" hint={`${Math.round(settings.captionSize * 100)}%`}>
                    <input
                      type="range"
                      min={0.7}
                      max={1.4}
                      step={0.05}
                      value={settings.captionSize}
                      onChange={(e) => update("captionSize", Number(e.target.value))}
                      className="w-full accent-violet-500"
                    />
                  </Field>
                  <Field label="Text colour">
                    <input
                      type="color"
                      value={settings.captionColor}
                      onChange={(e) => update("captionColor", e.target.value)}
                      className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                    />
                  </Field>
                  <Field label="Highlight colour">
                    <input
                      type="color"
                      value={settings.highlightColor}
                      onChange={(e) => update("highlightColor", e.target.value)}
                      className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                    />
                  </Field>
                </div>

                <div>
                  <label className="label" htmlFor="caption-text">Caption text override</label>
                  <textarea
                    id="caption-text"
                    className="textarea text-xs"
                    rows={5}
                    value={settings.captionText}
                    onChange={(e) => update("captionText", e.target.value)}
                    placeholder="Leave empty to use word-level timings from the transcript."
                  />
                  <p className="helper mt-1.5">
                    Typed text replaces the transcript for captions and is timed evenly across the
                    clip. Clear it to restore word-accurate karaoke highlighting.
                  </p>
                  <div className="mt-1.5 flex gap-2">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => update("captionText", clip.transcript)}
                    >
                      <Type size={12} /> Use transcript
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => update("captionText", "")}>
                      Clear
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === "layout" && (
              <>
                <div>
                  <span className="label">Aspect ratio</span>
                  <div className="grid grid-cols-4 gap-2">
                    {ASPECTS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => update("aspectRatio", option.id)}
                        className={cx("chip justify-center", settings.aspectRatio === option.id && "chip-active")}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                <Field
                  label="Export resolution"
                  hint={plan.maxExportHeight < 1080 ? "720p included in Free" : "Pro plan"}
                >
                  <div className="grid grid-cols-2 gap-2">
                    {[720, 1080].map((height) => {
                      const locked = height > plan.maxExportHeight;
                      return (
                        <button
                          key={height}
                          type="button"
                          disabled={locked}
                          onClick={() => update("resolution", height)}
                          className={cx(
                            "chip justify-center",
                            settings.resolution === height && "chip-active",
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
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "none", label: "Crop to fill" },
                      { id: "blur", label: "Fit + blurred background" },
                    ].map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => update("background", option.id as Settings["background"])}
                        className={cx("chip justify-center", settings.background === option.id && "chip-active")}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                <details className="rounded-xl border border-line/70 bg-panel-2/20">
                  <summary className="cursor-pointer list-none px-3 py-3 text-xs font-semibold text-mist">
                    Advanced framing &amp; smart reframe
                  </summary>
                  <div className="space-y-5 px-3 pb-3">
                  <Field label="Horizontal framing" hint={`${Math.round(settings.cropX * 100)}%`}>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    value={settings.cropX}
                    onChange={(e) => update("cropX", Number(e.target.value))}
                    className="w-full accent-violet-500"
                  />
                </Field>
                <Field label="Vertical framing" hint={`${Math.round(settings.cropY * 100)}%`}>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    value={settings.cropY}
                    onChange={(e) => update("cropY", Number(e.target.value))}
                    className="w-full accent-violet-500"
                  />
                </Field>
                <div className="rounded-xl border border-line/70 bg-panel-2/40 p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-mist">Smart reframe</span>
                    <span className="text-[0.65rem] text-muted">Cloud face tracking</span>
                  </div>
                  <Field label="Reframing mode">
                    <select
                      className="select"
                      value={settings.reframeMode}
                      onChange={(e) => update("reframeMode", e.target.value)}
                    >
                      <option value="manual">Manual position</option>
                      <option value="center">Centre crop</option>
                      <option value="auto">Auto face tracking</option>
                      <option value="speaker">Active speaker</option>
                      <option value="multi">Multi-person</option>
                    </select>
                  </Field>
                  {settings.reframeMode !== "manual" && settings.reframeMode !== "center" && (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Subject">
                          <select
                            className="select"
                            value={settings.reframeSubject}
                            onChange={(e) => update("reframeSubject", e.target.value)}
                          >
                            <option value="auto">Automatic</option>
                            <option value="person1">Person 1</option>
                            <option value="person2">Person 2</option>
                            <option value="person3">Person 3</option>
                          </select>
                        </Field>
                        <Field label="Sensitivity">
                          <select
                            className="select"
                            value={settings.reframeSensitivity}
                            onChange={(e) => update("reframeSensitivity", e.target.value)}
                          >
                            <option value="low">Low</option>
                            <option value="balanced">Balanced</option>
                            <option value="high">High</option>
                          </select>
                        </Field>
                        <Field label="Camera movement">
                          <select
                            className="select"
                            value={settings.reframeCamera}
                            onChange={(e) => update("reframeCamera", e.target.value)}
                          >
                            <option value="smooth">Smooth</option>
                            <option value="normal">Normal</option>
                            <option value="responsive">Responsive</option>
                          </select>
                        </Field>
                        <Field label="Zoom" hint={`${Math.round(settings.reframeZoom * 100)}%`}>
                          <input
                            type="range"
                            min={0.5}
                            max={2}
                            step={0.05}
                            value={settings.reframeZoom}
                            onChange={(e) => update("reframeZoom", Number(e.target.value))}
                            className="w-full accent-violet-500"
                          />
                        </Field>
                      </div>
                      <button
                        type="button"
                        onClick={prepareReframe}
                        disabled={reframeLoading}
                        className="btn btn-secondary btn-sm"
                      >
                        {reframeLoading ? "Analysing…" : "Analyse faces"}
                      </button>
                      {reframeStatus && <p className="helper">{reframeStatus}</p>}
                      {reframePreviewUrl && (
                        <img
                          src={reframePreviewUrl}
                          alt="Face tracking preview"
                          className="w-full rounded-lg border border-line/60"
                        />
                      )}
                    </>
                  )}
                </div>
                  <p className="helper">
                    Manual X/Y controls apply when mode is Manual. Auto modes use the
                    cloud-generated crop path on render.
                  </p>
                  </div>
                </details>
              </>
            )}

            {tab === "audio" && (
              <>
                <button
                  type="button"
                  onClick={() => setVoiceoverOpen(true)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-sm font-medium text-violet-200"
                >
                  <Mic size={16} /> Open AI Voiceover Studio
                </button>
                {Array.isArray(settings.audioTracks) && settings.audioTracks.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-line p-3">
                    <div className="text-xs font-semibold text-muted">AI voiceover tracks</div>
                    {settings.audioTracks.map((t, i) => (
                      <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="flex-1 truncate">{t.label || t.voiceoverId || t.key}</span>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          value={t.volume ?? 1}
                          onChange={(e) => {
                            const next = [...(settings.audioTracks ?? [])];
                            next[i] = { ...next[i], volume: Number(e.target.value) };
                            update("audioTracks", next);
                          }}
                          className="w-24 accent-violet-500"
                        />
                        <input
                          type="number"
                          step="0.1"
                          value={t.startSec ?? 0}
                          onChange={(e) => {
                            const next = [...(settings.audioTracks ?? [])];
                            next[i] = { ...next[i], startSec: Number(e.target.value) };
                            update("audioTracks", next);
                          }}
                          className="w-16 rounded border border-line bg-panel px-1 py-0.5"
                        />
                        <label className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={Boolean(t.muted)}
                            onChange={(e) => {
                              const next = [...(settings.audioTracks ?? [])];
                              next[i] = { ...next[i], muted: e.target.checked };
                              update("audioTracks", next);
                            }}
                          />
                          mute
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            const next = (settings.audioTracks ?? []).filter((_, j) => j !== i);
                            update("audioTracks", next);
                          }}
                          className="text-red-300 hover:text-red-200"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <Field label="Volume" hint={`${Math.round(settings.volume * 100)}%`}>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={settings.volume}
                    onChange={(e) => update("volume", Number(e.target.value))}
                    className="w-full accent-violet-500"
                  />
                </Field>
                <label className="flex items-start gap-3 rounded-xl border border-line p-3">
                  <input
                    type="checkbox"
                    checked={settings.normalizeAudio}
                    onChange={(e) => update("normalizeAudio", e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-violet-500"
                  />
                  <span>
                    <span className="block text-xs font-semibold text-mist">Loudness normalisation</span>
                    <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                      Runs FFmpeg loudnorm (−16 LUFS, −1.5 dBTP) so quiet recordings sit at a
                      consistent level.
                    </span>
                  </span>
                </label>
                <div className="flex items-center gap-2 rounded-xl border border-line/70 bg-panel-2/40 p-3 text-xs text-muted">
                  <Music size={14} className="text-violet-soft" />
                  Noise reduction is not available: no denoise model is wired up yet, so there is no
                  switch here for it rather than one that does nothing.
                </div>
              </>
            )}

            {tab === "brand" && (
              <>
                <label className="flex items-start gap-3 rounded-xl border border-line p-3">
                  <input
                    type="checkbox"
                    checked={settings.watermark}
                    onChange={(e) => update("watermark", e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-violet-500"
                    disabled={!logoConfigured}
                  />
                  <span>
                    <span className="block text-xs font-semibold text-mist">Logo watermark</span>
                    <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                      {logoConfigured
                        ? "Overlays your saved brand logo on the rendered clip."
                        : "Upload a logo in Brand Templates first (Pro feature)."}
                    </span>
                  </span>
                </label>
                <Field label="Watermark position">
                  <select
                    className="select"
                    value={settings.watermarkPosition}
                    onChange={(e) => update("watermarkPosition", e.target.value)}
                    disabled={!settings.watermark}
                  >
                    <option value="top-left">Top left</option>
                    <option value="top-right">Top right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="bottom-right">Bottom right</option>
                  </select>
                </Field>
                <Link href="/dashboard/templates" className="btn btn-secondary btn-sm">
                  <Sparkles size={14} /> Manage brand templates
                </Link>
                <p className="helper">
                  B-roll suggestions and automatic logo animation are not part of this build.
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* BOTTOM: trim + timeline */}
      <div className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-mist">Trim &amp; timing</span>
          <span className="text-[0.68rem] text-muted">Output length: <span className="font-semibold text-mist">{formatDuration(effectiveDuration)}</span></span>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Start trim" hint={`${settings.trimStart.toFixed(1)}s into the clip`}>
            <input
              type="range"
              min={0}
              max={Math.max(0, sourceDuration - settings.trimEnd - 3)}
              step={0.1}
              value={settings.trimStart}
              onChange={(e) => update("trimStart", Number(e.target.value))}
              className="w-full accent-violet-500"
            />
          </Field>
          <Field label="End trim" hint={`${settings.trimEnd.toFixed(1)}s removed from the end`}>
            <input
              type="range"
              min={0}
              max={Math.max(0, sourceDuration - settings.trimStart - 3)}
              step={0.1}
              value={settings.trimEnd}
              onChange={(e) => update("trimEnd", Number(e.target.value))}
              className="w-full accent-violet-500"
            />
          </Field>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>Original clip: {formatClock(sourceDuration)}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              update("trimStart", 0);
              update("trimEnd", 0);
            }}
          >
            <RotateCcw size={13} /> Reset trim
          </button>
        </div>
      </div>

      {/* CREDIT ESTIMATE: live backend pricing for these generation settings */}
      <CreditEstimator
        durationSec={Math.max(1, effectiveDuration)}
        resolution={settings.resolution}
        features={[
          "captions",
          ...(plan.id !== "free" && ["auto", "speaker", "multi"].includes(settings.reframeMode)
            ? ["smartReframe"]
            : []),
        ]}
        title="Estimated cost for a new generation with these settings"
      />

      <p className="text-center text-[0.68rem] text-muted">
        Saving re-renders this existing clip with FFmpeg and does not spend credits. Credits are
        charged when a clip is first generated or when you run Smart Reframe analysis.
      </p>

      <CreditConfirm
        open={reframeConfirmOpen}
        cost={reframeCost ?? 0}
        available={reframeAvailable}
        actionLabel="Run Smart Reframe"
        busy={reframeLoading}
        onConfirm={runReframeAnalyze}
        onCancel={() => setReframeConfirmOpen(false)}
        extra={<p className="mt-1 text-xs text-muted">One face-tracking analysis will run and a crop preview will be saved.</p>}
      />
      {voiceoverOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-line bg-panel p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-semibold">AI Voiceover Studio</h2>
              <button type="button" onClick={() => setVoiceoverOpen(false)} className="text-sm text-muted hover:text-mist">
                Close
              </button>
            </div>
            <VoiceoverStudio
              projectId={clip?.project?.id ?? null}
              clipId={clipId}
              onAddToTimeline={(p) => {
                const next = [
                  ...(settings?.audioTracks ?? []),
                  {
                    voiceoverId: p.voiceoverId,
                    key: p.audioKey,
                    url: p.url,
                    startSec: p.startSec ?? 0,
                    duration: p.duration,
                    volume: p.volume ?? 1,
                    label: "AI voiceover",
                  },
                ];
                update("audioTracks", next);
                setVoiceoverOpen(false);
              }}
              compact
            />
          </div>
        </div>
      )}
    </div>
  );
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
