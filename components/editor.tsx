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
import { ReframeLivePreview } from "./reframe-live-preview";
import { formatClock, formatDuration } from "@/lib/format";
import { cropAtTime, type CropKeyframe } from "@/lib/reframe-compose";
import { useToast } from "./toast";

type ReframeAnalysisState = {
  previewUrl?: string | null;
  trackingMode?: string;
  trackingConfidence?: number;
  fallback?: boolean;
  fallbackReason?: string | null;
  numFaces?: number;
  numTracks?: number;
  keyframes?: CropKeyframe[];
  diagnostics?: {
    effectiveMode?: string;
    subjectSwitches?: number;
    speakerSwitches?: number;
    speakerConfidence?: number;
    speechTimingAvailable?: boolean;
    zoomCapped?: boolean;
    trackedSamples?: number;
    sampleCount?: number;
    fallbackSegments?: unknown[];
  } | null;
};

function describeReframe(a: ReframeAnalysisState, cost?: number): string {
  const extra = cost ? ` ${cost} credits used.` : "";
  if (a.fallbackReason === "selected_subject_not_found") {
    return `The selected subject was not found in this clip. Using automatic framing.${extra}`;
  }
  if (a.fallbackReason === "speaker_uncertain_fallback") {
    return `Speaker identity was uncertain, so the crop stays on the primary person. This uses mouth-motion evidence only, not audio diarization.${extra}`;
  }
  if (a.fallback) {
    return `Tracking confidence was low (${a.fallbackReason ?? "no reliable subject"}). Using safe framing.${extra}`;
  }
  const modeLabel =
    a.trackingMode === "active_speaker_visual_only"
      ? "Active speaker"
      : a.trackingMode === "multi_person"
        ? "Multi-person"
        : a.trackingMode === "center_crop"
          ? "Centre crop"
          : "Auto face tracking";
  const parts = [
    `${modeLabel}: ${a.numTracks ?? 0} tracked person(s), confidence ${Math.round((a.trackingConfidence ?? 0) * 100)}%.`,
  ];
  if (a.trackingMode === "active_speaker_visual_only") {
    parts.push(
      a.diagnostics?.speechTimingAvailable
        ? "Speaker is chosen from mouth motion, transcript timing and tracked identity. This is visual evidence, not audio diarization."
        : "Speaker is chosen from mouth motion and tracked identity. No word timing or audio diarization is available.",
    );
  }
  if (a.trackingMode === "multi_person" && a.diagnostics?.subjectSwitches) {
    parts.push(`${a.diagnostics.subjectSwitches} subject switch(es).`);
  }
  if (a.diagnostics?.speakerSwitches) parts.push(`${a.diagnostics.speakerSwitches} speaker switch(es).`);
  if (a.diagnostics?.zoomCapped) parts.push("Zoom was capped to keep the subject in frame.");
  return parts.join(" ") + extra;
}

function reframeSettingsPayload(s: Settings, preview = true) {
  return {
    aspectRatio: s.aspectRatio,
    sensitivity: s.reframeSensitivity,
    camera: s.reframeCamera,
    trackingMode: s.reframeMode,
    subject: s.reframeSubject,
    zoom: s.reframeZoom,
    lock: s.reframeLock,
    cropX: s.cropX,
    cropY: s.cropY,
    manualKeyframes: s.reframeKeyframes,
    trimStart: s.trimStart,
    trimEnd: s.trimEnd,
    preview,
  };
}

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
  reframeLock: boolean;
  reframeKeyframes: Array<{ time: number; x: number; y: number }>;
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
  sourceVideoUrl: string | null;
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
  { id: "neon", label: "Neon", preview: "font-extrabold uppercase" },
  { id: "retro", label: "Retro", preview: "font-bold" },
  { id: "cinematic", label: "Cinematic", preview: "font-normal" },
  { id: "comic", label: "Comic", preview: "font-extrabold" },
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
  voiceoverEnabled = true,
}: {
  clipId: string;
  plan: { id: string; maxExportHeight: number; captionPresets: number };
  presets: string[];
  logoConfigured: boolean;
  voiceoverEnabled?: boolean;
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
  const [reframeAnalysis, setReframeAnalysis] = useState<ReframeAnalysisState | null>(null);
  const [rawAvailable, setRawAvailable] = useState(false);
  const [reframeComposing, setReframeComposing] = useState(false);
  const [reframeStatus, setReframeStatus] = useState<string | null>(null);
  const [reframeLoading, setReframeLoading] = useState(false);
  const lastComposedKey = useRef<string | null>(null);
  const [reframeCost, setReframeCost] = useState<number | null>(null);
  const [reframeAvailable, setReframeAvailable] = useState(0);
  const [reframeConfirmOpen, setReframeConfirmOpen] = useState(false);
  const [reframeModeOpen, setReframeModeOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [previewTime, setPreviewTime] = useState(0);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/clips/${clipId}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        clip?: ClipPayload;
        project?: { id: string; title: string; duration: number | null };
        sourceVideoUrl?: string | null;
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
        reframeZoom: Math.max(1, Number(incoming.settings.reframeZoom ?? 1)),
        reframeLock: Boolean(incoming.settings.reframeLock ?? false),
        reframeKeyframes: Array.isArray(incoming.settings.reframeKeyframes) ? incoming.settings.reframeKeyframes : [],
        volume: Number(incoming.settings.volume ?? 1),
        normalizeAudio: Boolean(incoming.settings.normalizeAudio ?? true),
        audioTracks: Array.isArray(incoming.settings.audioTracks) ? incoming.settings.audioTracks : [],
        watermark: Boolean(incoming.settings.watermark ?? false),
        watermarkPosition: String(incoming.settings.watermarkPosition ?? "bottom-right"),
      };
      setClip({ ...incoming, sourceVideoUrl: data.sourceVideoUrl ?? null, project: data.project ?? { id: incoming.project?.id ?? "", title: "", duration: null } });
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
        available?: boolean;
        reason?: string | null;
        rawAvailable?: boolean;
        analysis?: ReframeAnalysisState | null;
      };
      setRawAvailable(Boolean(data.rawAvailable));
      if (data.available === false && data.reason) {
        setReframeStatus(`Smart Reframe engine is not available: ${data.reason}`);
      } else if (data.analysis) {
        setReframeAnalysis(data.analysis);
        setReframePreviewUrl(data.analysis.previewUrl ?? null);
        setReframeStatus(describeReframe(data.analysis));
      } else {
        setReframeAnalysis(null);
        setReframePreviewUrl(null);
        if (data.available !== false) setReframeStatus(null);
      }
    } catch {
      /* ignore */
    }
  }, [clipId]);

  const trackedMode = Boolean(
    settings && ["auto", "speaker", "multi"].includes(settings.reframeMode),
  );
  const composeKey = settings
    ? JSON.stringify({
        mode: settings.reframeMode,
        aspect: settings.aspectRatio,
        zoom: settings.reframeZoom,
        camera: settings.reframeCamera,
        sensitivity: settings.reframeSensitivity,
        subject: settings.reframeSubject,
        lock: settings.reframeLock,
        cropX: settings.cropX,
        cropY: settings.cropY,
        keys: settings.reframeKeyframes,
        trimStart: settings.trimStart,
        trimEnd: settings.trimEnd,
      })
    : "";

  // Recompute the crop path from cached detections when framing controls change.
  // No Python runs and no credits are charged here.
  useEffect(() => {
    if (!settings || !rawAvailable || !trackedMode) return;
    if (lastComposedKey.current === composeKey) return;
    let cancelled = false;
    setReframeComposing(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/clips/${clipId}/reframe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            composeOnly: true,
            ...reframeSettingsPayload(settings, false),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          needsTracking?: boolean;
          analysis?: ReframeAnalysisState;
        };
        if (cancelled) return;
        if (res.status === 409 && data.needsTracking) {
          setRawAvailable(false);
          setReframeStatus("No cached tracking for this clip yet. Run Analyse faces to start tracking.");
          return;
        }
        if (!res.ok || !data.analysis) {
          setReframeStatus(data.error || "Could not update the crop path.");
          return;
        }
        lastComposedKey.current = composeKey;
        setRawAvailable(true);
        setReframeAnalysis(data.analysis);
        setReframePreviewUrl(data.analysis.previewUrl ?? null);
        setReframeStatus(describeReframe(data.analysis));
      } catch {
        if (!cancelled) setReframeStatus("Could not update the crop path.");
      } finally {
        if (!cancelled) setReframeComposing(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clipId, composeKey, rawAvailable, settings, trackedMode]);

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

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !settings) return;
    v.volume = Math.max(0, Math.min(1, settings.volume ?? 1));
  }, [settings?.volume]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !settings) return;
    // Tracked modes draw the exact crop in the canvas preview, so the manual
    // CSS transform must not move the hidden source video.
    if (["auto", "speaker", "multi"].includes(settings.reframeMode)) {
      v.style.transform = "none";
      return;
    }
    const x = settings.cropX ?? 0;
    const y = settings.cropY ?? 0;
    const z = settings.reframeZoom ?? 1;
    v.style.transform = `translate(${x * 10}%, ${y * 10}%) scale(${z})`;
    v.style.transformOrigin = "center center";
  }, [settings?.cropX, settings?.cropY, settings?.reframeZoom, settings?.reframeMode]);

  const attachVideo = useCallback((v: HTMLVideoElement | null) => {
    videoRef.current = v;
  }, []);
  const handlePreviewTime = useCallback((t: number) => {
    setPreviewTime(t);
  }, []);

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
        body: JSON.stringify(reframeSettingsPayload(settings, true)),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        cost?: number;
        reusedTracking?: boolean;
        analysis?: ReframeAnalysisState;
      };
      if (!res.ok) throw new Error(data.error || "Face tracking failed.");
      if (data.analysis) {
        lastComposedKey.current = composeKey;
        setRawAvailable(true);
        setReframeAnalysis(data.analysis);
        setReframePreviewUrl(data.analysis.previewUrl ?? null);
        setReframeStatus(describeReframe(data.analysis, data.cost));
      }
      // Settings are saved with Save & render; the analysis is stored server-side.
    } catch (err) {
      setReframeStatus(err instanceof Error ? err.message : "Face tracking failed.");
    } finally {
      setReframeLoading(false);
    }
  }

  function addKeyframeAtPlayhead() {
    if (!settings || !clip) return;
    const clipTime = Math.max(0, Math.min(clip.duration, previewTime - clip.startTime));
    const kfs = reframeAnalysis?.keyframes ?? [];
    const current = kfs.length ? cropAtTime(kfs, clipTime) : null;
    const x = current ? current.x : Math.min(1, Math.max(0, 0.5 + (settings.cropX || 0) * 0.25));
    const y = current ? current.y : Math.min(1, Math.max(0, 0.5 + (settings.cropY || 0) * 0.25));
    const kept = (settings.reframeKeyframes ?? []).filter((k) => Math.abs(k.time - clipTime) > 0.12);
    const next = [...kept, { time: Math.round(clipTime * 100) / 100, x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }]
      .sort((a, b) => a.time - b.time)
      .slice(0, 60);
    update("reframeKeyframes", next);
  }

  function updateKeyframe(index: number, patch: Partial<{ x: number; y: number }>) {
    if (!settings) return;
    const next = (settings.reframeKeyframes ?? []).map((k, i) => (i === index ? { ...k, ...patch } : k));
    update("reframeKeyframes", next);
  }

  function removeKeyframe(index: number) {
    if (!settings) return;
    update(
      "reframeKeyframes",
      (settings.reframeKeyframes ?? []).filter((_, i) => i !== index),
    );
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
  const liveKeyframes = reframeAnalysis?.keyframes ?? [];
  const showLivePreview = trackedMode && liveKeyframes.length >= 2 && Boolean(clip.sourceVideoUrl);
  const cameraValue =
    settings.reframeCamera === "normal" ? "dynamic" : settings.reframeCamera === "responsive" ? "fast" : settings.reframeCamera;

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
              {showLivePreview && clip.sourceVideoUrl ? (
                <ReframeLivePreview
                  src={clip.sourceVideoUrl}
                  clipStart={clip.startTime}
                  clipEnd={clip.endTime}
                  trimStart={settings.trimStart}
                  trimEnd={settings.trimEnd}
                  aspectRatio={settings.aspectRatio}
                  keyframes={liveKeyframes}
                  onVideo={attachVideo}
                  onTime={handlePreviewTime}
                />
              ) : clip.videoUrl || clip.sourceVideoUrl ? (
                <video
                  ref={videoRef}
                  key={version}
                  src={
                    clip.sourceVideoUrl
                      ? clip.sourceVideoUrl
                      : `${clip.videoUrl!}${clip.videoUrl!.includes("?") ? "&" : "?"}v=${version}`
                  }
                  poster={clip.thumbnailUrl ?? undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={() => {
                    const v = videoRef.current;
                    if (!v || !clip.sourceVideoUrl) return;
                    const start = (clip.startTime ?? 0) + (settings?.trimStart ?? 0);
                    try { v.currentTime = start; } catch {}
                  }}
                  onTimeUpdate={(e) => {
                    setPreviewTime(e.currentTarget.currentTime);
                    const v = e.currentTarget;
                    if (!clip.sourceVideoUrl) return;
                    const end = (clip.endTime ?? clip.duration ?? 0) - (settings?.trimEnd ?? 0);
                    if (end > 0 && v.currentTime >= end) {
                      const start = (clip.startTime ?? 0) + (settings?.trimStart ?? 0);
                      try { v.currentTime = start; } catch {}
                    }
                  }}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="grid h-full place-items-center text-xs text-white/60">Not rendered yet</div>
              )}
              {settings.background === "blur" && (
                <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
              )}
              {clip.sourceVideoUrl && (
                <div
                  className="pointer-events-none absolute inset-x-0 flex justify-center px-3"
                  style={{
                    top: settings.captionPosition === "top" ? "8%" : settings.captionPosition === "middle" ? "45%" : undefined,
                    bottom: settings.captionPosition === "bottom" ? "8%" : undefined,
                    transform: settings.captionPosition === "middle" ? "translateY(-50%)" : undefined,
                  }}
                >
                  <div
                    style={{
                      fontSize: `${Math.round((settings.captionSize ?? 1) * 14)}px`,
                      color: settings.captionColor || "#ffffff",
                      textShadow: "0 2px 6px rgba(0,0,0,0.8)",
                      lineHeight: 1.2,
                      textAlign: "center",
                      maxWidth: "90%",
                    }}
                    className="rounded-md bg-black/40 px-2 py-1 font-semibold"
                  >
                    {(() => {
                      const text = settings.captionText || clip.transcript || "Sample caption text";
                      const words = text.split(/\s+/).filter(Boolean);
                      if (words.length === 0) return "Sample caption text";
                      const chunkSize = 6;
                      const chunks: string[] = [];
                      for (let i = 0; i < words.length; i += chunkSize) chunks.push(words.slice(i, i + chunkSize).join(" "));
                      const dur = Math.max(1, clip.duration || 1);
                      const elapsed = Math.max(0, Math.min(dur, previewTime - (clip.sourceVideoUrl ? clip.startTime : 0)));
                      const idx = Math.min(chunks.length - 1, Math.floor((elapsed / dur) * chunks.length));
                      return chunks[idx];
                    })()}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 text-[0.68rem] text-muted">
              <span>
                {showLivePreview
                  ? reframeComposing
                    ? "Updating crop path from cached tracking…"
                    : "Preview shows the tracked crop path. Captions are baked on render."
                  : "Captions are baked into the rendered video"}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1"><Sparkles size={11} /> FFmpeg bakes the final captions</span>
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
                  <Field label="Focal point: horizontal" hint={`${Math.round(settings.cropX * 100)}%`}>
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
                <Field label="Focal point: vertical" hint={`${Math.round(settings.cropY * 100)}%`}>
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
                    <span className="text-xs font-semibold text-mist">Smart reframe 2.0</span>
                    <span className="text-[0.65rem] text-muted">Server-side face + person tracking</span>
                  </div>
                  <Field label="Reframing mode">
                    <div className="relative">
                      <button
                        type="button"
                        className="select flex items-center justify-between gap-2 text-left"
                        onClick={() => setReframeModeOpen((v) => !v)}
                        aria-haspopup="listbox"
                        aria-expanded={reframeModeOpen}
                      >
                        <span>
                          {
                            (
                              {
                                manual: "Manual position",
                                center: "Centre crop",
                                auto: "Auto face tracking",
                                speaker: "Active speaker",
                                multi: "Multi-person",
                              } as Record<string, string>
                            )[settings.reframeMode] ?? settings.reframeMode
                          }
                        </span>
                        <span className="text-muted">{reframeModeOpen ? "▴" : "▾"}</span>
                      </button>
                      {reframeModeOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-40"
                            onClick={() => setReframeModeOpen(false)}
                          />
                          <div
                            role="listbox"
                            className="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-line bg-panel p-1 shadow-2xl"
                          >
                            {(
                              [
                                ["manual", "Manual position"],
                                ["center", "Centre crop"],
                                ["auto", "Auto face tracking"],
                                ["speaker", "Active speaker"],
                                ["multi", "Multi-person"],
                              ] as [string, string][]
                            ).map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                role="option"
                                aria-selected={settings.reframeMode === value}
                                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${
                                  settings.reframeMode === value
                                    ? "bg-violet-500/20 text-mist"
                                    : "text-mist hover:bg-panel-2"
                                }`}
                                onClick={() => {
                                  update("reframeMode", value);
                                  setReframeModeOpen(false);
                                }}
                              >
                                <span>{label}</span>
                                {settings.reframeMode === value && <span className="text-violet-300">✓</span>}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  </Field>
                  {trackedMode && (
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
                            value={cameraValue}
                            onChange={(e) => update("reframeCamera", e.target.value)}
                          >
                            <option value="smooth">Smooth</option>
                            <option value="dynamic">Dynamic</option>
                            <option value="fast">Fast</option>
                            <option value="cinematic">Cinematic</option>
                          </select>
                        </Field>
                        <Field label="Zoom" hint={`${Math.round(settings.reframeZoom * 100)}%`}>
                          <input
                            type="range"
                            min={1}
                            max={2}
                            step={0.05}
                            value={settings.reframeZoom}
                            onChange={(e) => update("reframeZoom", Number(e.target.value))}
                            className="w-full accent-violet-500"
                          />
                        </Field>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-mist">
                        <input
                          type="checkbox"
                          checked={settings.reframeLock}
                          onChange={(e) => update("reframeLock", e.target.checked)}
                          className="h-4 w-4 accent-violet-500"
                        />
                        Lock the selected subject (use Person 1/2/3 to pick a subject; Automatic locks the primary person)
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={prepareReframe}
                          disabled={reframeLoading || reframeComposing}
                          className="btn btn-secondary btn-sm"
                        >
                          {reframeLoading ? "Analysing…" : rawAvailable ? "Re-analyse faces" : "Analyse faces"}
                        </button>
                        <span className="text-[0.65rem] text-muted">
                          {rawAvailable
                            ? "Tracking data is cached. Mode, aspect, zoom and smoothing changes recompose it without a new charge."
                            : "The first analysis costs credits once. Later changes reuse cached tracking data."}
                        </span>
                      </div>
                      {reframeComposing && (
                        <p className="helper text-violet-200">Updating crop path from cached tracking…</p>
                      )}
                      {reframeStatus && <p className="helper">{reframeStatus}</p>}
                      <div className="space-y-2 rounded-lg border border-line/70 bg-panel/40 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-mist">Manual crop keyframes</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={addKeyframeAtPlayhead}
                              className="btn btn-ghost btn-sm"
                              disabled={!rawAvailable || reframeComposing}
                            >
                              + Add at playhead
                            </button>
                            {settings.reframeKeyframes.length > 0 && (
                              <button
                                type="button"
                                onClick={() => update("reframeKeyframes", [])}
                                className="btn btn-ghost btn-sm"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                        </div>
                        {settings.reframeKeyframes.length === 0 ? (
                          <p className="helper">
                            Automatic path. Pause on a moment, add a keyframe, then adjust X/Y to
                            correct the crop there. The correction blends back to automatic tracking.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {settings.reframeKeyframes.map((k, i) => (
                              <div key={i} className="space-y-1.5 rounded-lg border border-line/60 p-2 text-[0.68rem]">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-mist">Keyframe at {k.time.toFixed(2)}s</span>
                                  <button
                                    type="button"
                                    aria-label={`Remove keyframe at ${k.time.toFixed(2)} seconds`}
                                    onClick={() => removeKeyframe(i)}
                                    className="text-muted hover:text-red-300"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </div>
                                <label className="flex items-center gap-2 text-muted">
                                  X
                                  <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={k.x}
                                    onChange={(e) => updateKeyframe(i, { x: Number(e.target.value) })}
                                    className="min-w-0 flex-1 accent-violet-500"
                                  />
                                  <span className="w-9 text-right">{Math.round(k.x * 100)}%</span>
                                </label>
                                <label className="flex items-center gap-2 text-muted">
                                  Y
                                  <input
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={k.y}
                                    onChange={(e) => updateKeyframe(i, { y: Number(e.target.value) })}
                                    className="min-w-0 flex-1 accent-violet-500"
                                  />
                                  <span className="w-9 text-right">{Math.round(k.y * 100)}%</span>
                                </label>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      {!showLivePreview && rawAvailable && (
                        <p className="helper">
                          The live tracked preview appears in the main preview when the source video is ready.
                        </p>
                      )}
                      {!showLivePreview && reframePreviewUrl && (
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
                    Focal point X/Y shifts the framing in every mode. In auto modes it offsets the
                    tracked subject. Zoom above 100% crops closer. Auto modes use the generated crop
                    path in the preview, saved project and final export.
                  </p>
                  </div>
                </details>
              </>
            )}

            {tab === "audio" && (
              <>
                {voiceoverEnabled && (
                  <button
                    type="button"
                    onClick={() => setVoiceoverOpen(true)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-sm font-medium text-violet-200"
                  >
                    <Mic size={16} /> Open AI Voiceover Studio
                  </button>
                )}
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

      {/* Mobile sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 z-40 border-t border-line bg-navy/95 p-3 backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-6xl gap-2">
          {clip.downloadUrl && (
            <a href={clip.downloadUrl} className="btn btn-secondary btn-sm flex-1">
              <Download size={15} /> Download
            </a>
          )}
          <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm flex-1">
            {saving ? <Spinner /> : <Save size={15} />}
            {saving ? "Rendering…" : "Save & render"}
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
        extra={<p className="mt-1 text-xs text-muted">Face and person tracking will run on this clip. The raw tracks are cached, so later mode, aspect, zoom and smoothing changes do not cost credits.</p>}
      />
      {voiceoverEnabled && voiceoverOpen && (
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
