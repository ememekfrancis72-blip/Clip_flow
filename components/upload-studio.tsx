"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Captions,
  ChevronDown,
  Cloud,
  CloudUpload,
  FileVideo,
  Info,
  Link2,
  Loader2,
  Scissors,
  Sparkles,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { Badge, ProgressBar, Spinner, cx } from "./ui";
import { ImportLink } from "./import-link";
import { CloudStorage } from "./cloud-storage";
import { VideoTimeline } from "./video-timeline";
import { formatBytes } from "@/lib/format";
import {
  formatEta,
  formatSpeed,
  isAbortError,
  resumableUpload,
  validateVideoForUpload,
} from "@/lib/client-upload";
import { CAPTION_PRESETS } from "@/lib/subtitles";
import { useToast } from "./toast";

type Providers = { transcription: string; moments: string; mode: string };

type Props = {
  providers: Providers;
  plan: { id: string; maxClips: number; captionPresets: number; maxExportHeight: number };
  maxUploadMb: number;
  credits: number;
  initialUrl?: string;
  drive: { configured: boolean; connected: boolean };
  features: { aiAgent: boolean };
};

const ASPECTS = [
  { id: "9:16", label: "9:16", hint: "Reels · Shorts · TikTok" },
  { id: "16:9", label: "16:9", hint: "Landscape" },
  { id: "1:1", label: "1:1", hint: "Square" },
  { id: "4:5", label: "4:5", hint: "Portrait feed" },
];

const PRESETS = ["clean", "bold", "minimal", "podcast", "highlight", "social", "neon", "retro", "cinematic", "comic"];

const CLIP_DURATIONS = [
  { id: "10-30", label: "10–30 seconds" },
  { id: "15-30", label: "15–30 seconds" },
  { id: "30-60", label: "30–60 seconds" },
  { id: "60-90", label: "60–90 seconds" },
  { id: "90-120", label: "90–120 seconds" },
  { id: "90-180", label: "90–180 seconds" },
  { id: "120-180", label: "120–180 seconds" },
];


type Recipe = {
  id: string;
  name: string;
  description: string;
  icon: string;
  available: boolean;
};

const RECIPES: Recipe[] = [
  { id: "clip-long", name: "Clip long video", description: "Find engaging moments and create multiple short clips.", icon: "✂️", available: true },
  { id: "auto-edit", name: "Auto-edit talking videos", description: "Detect useful speech segments and automatically edit them.", icon: "🎙️", available: true },
  { id: "captions", name: "Add captions", description: "Generate and style subtitles for an existing video.", icon: "💬", available: true },
  { id: "reframe", name: "Reframe", description: "Reframe video into supported aspect ratios.", icon: "📐", available: true },
  { id: "social", name: "Social edits", description: "Prepare video content for supported social media formats.", icon: "📱", available: true },
  { id: "broll", name: "AI B-roll", description: "Add relevant supporting footage.", icon: "🎞️", available: false },
  { id: "cleanup", name: "Clean up recording", description: "Remove silences and filler words where supported.", icon: "🧹", available: true },
  { id: "translate", name: "Translate & dub", description: "Translate speech and generate dubbed audio.", icon: "🌐", available: false },
];

type ImportTab = "link" | "cloud" | "upload";

function secondsToTime(total: number): string {
  const s = Math.max(0, Math.round(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

function timeToSeconds(t: string): number | null {
  const s = t.trim();
  if (!s) return null;
  const parts = s.split(":").map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

export function UploadStudio({ providers, plan, maxUploadMb, credits, initialUrl, drive, features }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const uploadIdRef = useRef<string | null>(null);

  const [tab, setTab] = useState<ImportTab>(() => {
    const fromQuery = params.get("tab");
    if (fromQuery === "cloud" || fromQuery === "link" || fromQuery === "upload") return fromQuery;
    return initialUrl ? "link" : "upload";
  });
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [clipLength, setClipLength] = useState("auto");
  const [clipCount, setClipCount] = useState(Math.min(5, plan.maxClips));
  const [aspect, setAspect] = useState("9:16");
  const [preset, setPreset] = useState("bold");
  const [transcript, setTranscript] = useState("");
  const [preserveOriginalLanguage, setPreserveOriginalLanguage] = useState(true);
  const [autoTranslate, setAutoTranslate] = useState(false);
  const [autoDub, setAutoDub] = useState(false);
  const [captionLanguage, setCaptionLanguage] = useState("auto");
  const [prompt, setPrompt] = useState("");
  const [showTranscript, setShowTranscript] = useState(providers.transcription === "manual");
  const [selectedRecipe, setSelectedRecipe] = useState<string>("clip-long");

  const [rangeMode, setRangeMode] = useState<"entire" | "custom">("entire");
  const [analysisStart, setAnalysisStart] = useState("00:00:00");
  const [analysisEnd, setAnalysisEnd] = useState("");
  const [videoDuration, setVideoDuration] = useState(0);
  const [clipDurMode, setClipDurMode] = useState<"preset" | "exact" | "range">("preset");
  const [clipDurPreset, setClipDurPreset] = useState("30-60");
  const [exactDuration, setExactDuration] = useState(30);
  const [minDur, setMinDur] = useState(30);
  const [maxDur, setMaxDur] = useState(60);

  const [clippingOpen, setClippingOpen] = useState(true);
  const [editingOpen, setEditingOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [eta, setEta] = useState<number | null>(null);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const counts = useMemo(
    () => [3, 5, 10, 15].filter((n) => n <= plan.maxClips),
    [plan.maxClips],
  );
  const presets = PRESETS.slice(0, plan.captionPresets)
    .map((id) => CAPTION_PRESETS.find((p) => p.id === id))
    .filter((p): p is (typeof CAPTION_PRESETS)[number] => Boolean(p));

  function applyRecipe(id: string) {
    setSelectedRecipe(id);
    switch (id) {
      case "clip-long":
        setClipLength("auto");
        setClipCount(Math.min(5, plan.maxClips));
        setAspect("9:16");
        setPreset("bold");
        setPrompt("");
        setClipDurMode("preset");
        setClipDurPreset("30-60");
        break;
      case "auto-edit":
        setClipLength("30-60");
        setClipCount(Math.min(5, plan.maxClips));
        setAspect("16:9");
        setPreset("clean");
        setPrompt("Detect useful speech segments and automatically edit them into concise clips.");
        setClipDurMode("preset");
        setClipDurPreset("30-60");
        break;
      case "captions":
        setClipLength("30-60");
        setAspect("9:16");
        setPreset("bold");
        setPrompt("Generate and style subtitles for this video.");
        setClipDurMode("preset");
        setClipDurPreset("30-60");
        break;
      case "reframe":
        setAspect("9:16");
        setPreset("clean");
        setPrompt("Reframe into vertical format with subject tracking.");
        break;
      case "social":
        setClipLength("15-30");
        setClipCount(Math.min(5, plan.maxClips));
        setAspect("9:16");
        setPreset("social");
        setPrompt("Prepare short clips for social media platforms.");
        setClipDurMode("preset");
        setClipDurPreset("15-30");
        break;
      case "cleanup":
        setClipLength("30-60");
        setAspect("16:9");
        setPreset("clean");
        setPrompt("Clean up the recording: remove silences and filler words where supported.");
        setClipDurMode("preset");
        setClipDurPreset("30-60");
        break;
      default:
        break;
    }
  }

  function pickFile(next: File | null) {
    setError(null);
    if (!next) return;
    if (!/\.(mp4|mov|webm)$/i.test(next.name)) {
      setError("Unsupported file type. Choose an MP4, MOV or WebM video.");
      return;
    }
    if (next.size > maxUploadMb * 1024 * 1024) {
      setError(`That file is larger than the ${maxUploadMb} MB limit.`);
      return;
    }
    setFile(next);
    if (!title) setTitle(next.name.replace(/\.[^.]+$/, "").slice(0, 90));
    setRangeMode("entire");
    setAnalysisStart("00:00:00");
    setAnalysisEnd("");
    setVideoDuration(0);
  }

  function removeFile() {
    setFile(null);
    setRangeMode("entire");
    setAnalysisStart("00:00:00");
    setAnalysisEnd("");
    setVideoDuration(0);
    if (fileInput.current) fileInput.current.value = "";
  }

  function applyTimelineRange(startSec: number, endSec: number) {
    setRangeMode("custom");
    setAnalysisStart(secondsToTime(startSec));
    setAnalysisEnd(secondsToTime(endSec));
  }

  function optionsPayload() {
    const aStart = rangeMode === "custom" ? timeToSeconds(analysisStart) : null;
    const aEnd = rangeMode === "custom" ? timeToSeconds(analysisEnd) : null;
    let min: number | null = null;
    let max: number | null = null;
    let exact = false;
    if (clipDurMode === "exact") {
      min = exactDuration;
      max = exactDuration;
      exact = true;
    } else if (clipDurMode === "range") {
      min = minDur;
      max = maxDur;
    } else {
      const presetMap: Record<string, [number, number]> = {
        "10-30": [10, 30],
        "15-30": [15, 30],
        "30-60": [30, 60],
        "60-90": [60, 90],
        "90-120": [90, 120],
        "90-180": [90, 180],
        "120-180": [120, 180],
      };
      const r = presetMap[clipDurPreset];
      if (r) {
        min = r[0];
        max = r[1];
      }
    }
    const effectiveClipLength = clipDurMode === "preset" ? clipDurPreset : "custom";
    const effectivePrompt = features.aiAgent ? prompt.trim() : "";
    return {
      title: title.trim(),
      clipLength: effectiveClipLength,
      clipCount,
      aspectRatio: aspect,
      captionPreset: preset,
      transcript: transcript.trim() || undefined,
      aiPrompt: effectivePrompt || undefined,
      aiSettings: effectivePrompt
        ? JSON.stringify({
            durationRange: min && max ? "custom" : clipLength === "auto" ? "30-60" : clipLength,
            clipCount,
            selectionPreference: "balanced",
            aspectRatio: aspect,
            quickCategories: [],
            minClipDuration: min,
            maxClipDuration: max,
            customMin: min ?? undefined,
            customMax: max ?? undefined,
            language: {
              preserveOriginalLanguage,
              autoTranslate,
              autoDub,
              captionLanguage,
            },
          })
        : JSON.stringify({
            language: {
              preserveOriginalLanguage,
              autoTranslate,
              autoDub,
              captionLanguage,
            },
          }),
      analysisStart: aStart,
      analysisEnd: aEnd,
      minClipDuration: min,
      maxClipDuration: max,
      clipDurationExact: exact,
      preserveOriginalLanguage,
      autoTranslate,
      autoDub,
      captionLanguage,
    };
  }

  function cancelUpload() {
    abortRef.current?.abort();
    abortRef.current = null;
    const uploadId = uploadIdRef.current;
    uploadIdRef.current = null;
    if (uploadId) {
      void fetch(`/api/uploads/${uploadId}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
    }
    setBusy(false);
    setProgress(0);
    setSpeed(0);
    setEta(null);
    setPhase("");
    setError("Upload cancelled. You can try again.");
  }

  async function startUpload() {
    if (!file) {
      setError("Choose a video file first.");
      return;
    }
    // Validate the file on the device before any bytes are sent.
    const invalid = await validateVideoForUpload(file, maxUploadMb);
    if (invalid) {
      setError(invalid);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setProgress(0);
    setSpeed(0);
    setEta(null);
    try {
      // Parallel, resumable chunks streamed straight to storage. A dropped
      // connection resumes from the missing chunks only.
      const { uploadId } = await resumableUpload({
        file,
        signal: controller.signal,
        onPhase: setPhase,
        onStats: (stats) => {
          setProgress(stats.percent);
          setSpeed(stats.speedBps);
          setEta(stats.etaSeconds);
        },
        init: async () => {
          const initRes = await fetch("/api/uploads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              fileName: file.name,
              size: file.size,
              mime: file.type,
              ...optionsPayload(),
            }),
            signal: controller.signal,
          });
          const init = (await initRes.json().catch(() => ({}))) as {
            error?: string;
            uploadId?: string;
            projectId?: string;
            totalChunks?: number;
            chunkSize?: number;
            uploadUrl?: string;
            token?: string;
            concurrency?: number;
          };
          if (!initRes.ok || !init.uploadId || !init.totalChunks) {
            throw new Error(init.error || "Could not start the upload.");
          }
          return init;
        },
      });
      uploadIdRef.current = uploadId;

      setPhase("Verifying video and queueing processing…");
      setProgress(98);
      const doneRes = await fetch(`/api/uploads/${uploadId}/complete`, { method: "POST", signal: controller.signal });
      const done = (await doneRes.json().catch(() => ({}))) as { error?: string; projectId?: string };
      if (!doneRes.ok || !done.projectId) throw new Error(done.error || "Upload could not be finalized.");
      setProgress(100);
      setPhase("Upload complete");
      toast.push({ title: "Upload complete", description: "Your video is queued for analysis.", tone: "success" });
      router.push(`/dashboard/projects/${done.projectId}`);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Upload failed.");
      setBusy(false);
      setProgress(0);
      setSpeed(0);
      setEta(null);
      setPhase("");
      abortRef.current = null;
    }
    abortRef.current = null;
  }

  const timelineStart = rangeMode === "custom" ? Math.max(0, timeToSeconds(analysisStart) ?? 0) : 0;
  const timelineEnd = rangeMode === "custom" ? timeToSeconds(analysisEnd) : null;

  const rangeSeconds = (() => {
    if (rangeMode === "custom") {
      const s = timelineStart;
      const e = timelineEnd ?? videoDuration;
      return Math.max(0, e - s);
    }
    return videoDuration;
  })();
  const estimatedCredits = videoDuration > 0 ? Math.max(1, Math.ceil(rangeSeconds / 60)) : null;
  const shortfall = estimatedCredits !== null ? Math.max(0, estimatedCredits - credits) : 0;

  const clipLengthValue = clipDurMode === "preset" ? clipDurPreset : clipDurMode;
  function onClipLengthChange(value: string) {
    if (value === "exact" || value === "range") {
      setClipDurMode(value);
      setClipLength("custom");
    } else {
      setClipDurMode("preset");
      setClipDurPreset(value);
      setClipLength(value);
    }
  }

  function onStartInput(value: string) {
    setRangeMode("custom");
    setAnalysisStart(value);
  }

  function onEndInput(value: string) {
    setRangeMode("custom");
    setAnalysisEnd(value);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 pb-40 sm:pb-8">
      <div className="flex items-center gap-3">
        <Link
          href="/dashboard"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line bg-panel-2/60 text-mist transition hover:bg-panel-2"
          aria-label="Back to dashboard"
        >
          <ArrowLeft size={17} />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-bold sm:text-2xl">Create clips</h1>
        </div>
        <Badge tone={providers.mode === "ai" ? "violet" : "warning"}>
          {providers.mode === "ai" ? "AI mode" : "Heuristic mode"}
        </Badge>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 p-3 text-xs leading-relaxed text-red-200">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3 text-xs text-amber-100">
          <Info size={15} className="mt-0.5 shrink-0" /> {notice}
        </div>
      )}

      {/* Video source */}
      <section className="card p-4 sm:p-5">
        {tab === "upload" ? (
          file ? (
            <>
              <div className="flex items-center gap-2.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-panel-2 text-violet-soft">
                  <FileVideo size={17} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-mist">{file.name}</p>
                  <p className="text-[0.68rem] text-muted">
                    {formatBytes(file.size)} · {file.type || "video"}
                  </p>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-mist">
                  Adjust range
                  <Info size={13} className="text-muted" />
                </span>
                <span className="text-xs font-medium text-violet-soft">
                  {rangeMode === "custom" ? "Custom range" : "Entire video"}
                </span>
              </div>

              <div className="mt-2.5">
                <VideoTimeline
                  key={`${file.name}-${file.size}-${file.lastModified}`}
                  file={file}
                  start={timelineStart}
                  end={timelineEnd}
                  onChange={applyTimelineRange}
                  onDuration={setVideoDuration}
                  disabled={busy}
                  hideReadout
                />
              </div>

              <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                <input
                  aria-label="Analysis start (HH:MM:SS)"
                  className="input h-12 rounded-xl bg-panel-2/70 text-center text-sm font-semibold"
                  value={rangeMode === "custom" ? analysisStart : "00:00:00"}
                  onChange={(e) => onStartInput(e.target.value)}
                  disabled={busy}
                />
                <span className="px-1 text-xs text-muted">
                  {videoDuration > 0 ? secondsToTime(videoDuration) : "--:--:--"}
                </span>
                <input
                  aria-label="Analysis end (HH:MM:SS)"
                  className="input h-12 rounded-xl bg-panel-2/70 text-center text-sm font-semibold"
                  value={
                    rangeMode === "custom"
                      ? analysisEnd
                      : videoDuration > 0
                        ? secondsToTime(videoDuration)
                        : ""
                  }
                  onChange={(e) => onEndInput(e.target.value)}
                  disabled={busy}
                />
              </div>

              <button
                type="button"
                onClick={removeFile}
                disabled={busy}
                className="btn btn-secondary mt-4 w-full rounded-xl text-mist"
              >
                Remove video
              </button>
              <p className="mt-3 text-center text-[0.68rem] text-muted">
                By continuing, you confirm you have rights to use this video.
              </p>
            </>
          ) : (
            <div
              className={cx(
                "flex flex-col items-center justify-center rounded-xl border border-dashed border-line px-4 py-10 text-center transition",
                dragging ? "border-violet bg-violet/5" : "",
                busy ? "pointer-events-none opacity-50" : "",
              )}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                pickFile(e.dataTransfer.files?.[0] ?? null);
              }}
            >
              <div className="grid h-12 w-12 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
                <CloudUpload size={22} />
              </div>
              <p className="mt-3 text-sm font-semibold text-mist">Drop a video here, or choose one</p>
              <p className="mt-1 max-w-xs text-xs text-muted">
                MP4, MOV or WebM · up to {maxUploadMb} MB. Uploaded in parallel 6 MB parts with resume, so a dropped connection continues where it stopped.
              </p>
              <button type="button" className="btn btn-primary btn-sm mt-4" onClick={() => fileInput.current?.click()}>
                <Upload size={15} /> Choose video
              </button>
            </div>
          )
        ) : tab === "cloud" ? (
          <div className="-m-4 sm:-m-5">
            <CloudStorage drive={drive} getOptions={optionsPayload} />
          </div>
        ) : (
          <div className="-m-4 sm:-m-5">
            <ImportLink getOptions={optionsPayload} initialUrl={initialUrl} />
          </div>
        )}

        <input
          ref={fileInput}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
          className="sr-only"
          onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        />

        <div className="mt-4 flex items-center gap-1 border-t border-line/70 pt-3">
          <button
            type="button"
            onClick={() => setTab("upload")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition",
              tab === "upload" ? "bg-panel-2 text-mist" : "text-muted hover:text-mist",
            )}
          >
            <Upload size={14} /> Upload
          </button>
          <button
            type="button"
            onClick={() => setTab("link")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition",
              tab === "link" ? "bg-panel-2 text-mist" : "text-muted hover:text-mist",
            )}
          >
            <Link2 size={14} /> Link
          </button>
          <button
            type="button"
            onClick={() => setTab("cloud")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition",
              tab === "cloud" ? "bg-panel-2 text-mist" : "text-muted hover:text-mist",
            )}
          >
            <Cloud size={14} /> Cloud storage
          </button>
        </div>
      </section>

      {/* Recipe */}
      <section className="card flex items-center gap-3 p-4">
        <label htmlFor="recipe" className="shrink-0 text-sm font-semibold text-mist">
          Recipe
        </label>
        <div className="min-w-0 flex-1">
          <select
            id="recipe"
            className="select rounded-xl bg-panel-2/70 font-medium"
            value={selectedRecipe}
            onChange={(e) => applyRecipe(e.target.value)}
            disabled={busy}
          >
            {RECIPES.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.available}>
                {r.name}
                {r.available ? "" : " (coming soon)"}
              </option>
            ))}
          </select>
        </div>
      </section>

      <p className="px-1 text-xs text-muted">Recipe settings</p>

      {/* Clipping */}
      <section className="card overflow-hidden">
        <button
          type="button"
          onClick={() => setClippingOpen((v) => !v)}
          className="flex w-full items-center gap-3 p-4 text-left"
          aria-expanded={clippingOpen}
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-panel-2 text-mist">
            <Scissors size={15} />
          </span>
          <span className="flex-1 text-sm font-semibold text-mist">Clipping</span>
          <ChevronDown size={16} className={cx("text-muted transition", clippingOpen && "rotate-180")} />
        </button>
        {clippingOpen && (
          <div className="space-y-4 px-4 pb-4">
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs text-muted">
                Clip length
                <select
                  className="select mt-1 rounded-xl bg-panel-2/70"
                  value={clipLengthValue}
                  onChange={(e) => onClipLengthChange(e.target.value)}
                  disabled={busy}
                >
                  {CLIP_DURATIONS.map((d) => (
                    <option key={d.id} value={d.id}>{d.label}</option>
                  ))}
                  <option value="exact">Exact length…</option>
                  <option value="range">Custom min–max…</option>
                </select>
              </label>
              <label className="text-xs text-muted">
                Number of clips
                <select
                  className="select mt-1 rounded-xl bg-panel-2/70"
                  value={clipCount}
                  onChange={(e) => setClipCount(Number(e.target.value))}
                  disabled={busy}
                >
                  {counts.map((count) => (
                    <option key={count} value={count}>
                      {count === plan.maxClips ? `${count} (plan max)` : `${count} clips`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {clipDurMode === "exact" && (
              <label className="block text-xs text-muted">
                Exact duration (seconds)
                <input
                  type="number"
                  min={5}
                  max={600}
                  className="input mt-1 rounded-xl bg-panel-2/70"
                  value={exactDuration}
                  onChange={(e) => setExactDuration(Number(e.target.value))}
                  disabled={busy}
                />
              </label>
            )}
            {clipDurMode === "range" && (
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs text-muted">
                  Minimum (sec)
                  <input
                    type="number"
                    min={5}
                    max={600}
                    className="input mt-1 rounded-xl bg-panel-2/70"
                    value={minDur}
                    onChange={(e) => setMinDur(Number(e.target.value))}
                    disabled={busy}
                  />
                </label>
                <label className="text-xs text-muted">
                  Maximum (sec)
                  <input
                    type="number"
                    min={5}
                    max={600}
                    className="input mt-1 rounded-xl bg-panel-2/70"
                    value={maxDur}
                    onChange={(e) => setMaxDur(Number(e.target.value))}
                    disabled={busy}
                  />
                </label>
              </div>
            )}

            {features.aiAgent && (
              <label className="block">
                <span className="flex items-center justify-between text-xs text-muted">
                  <span>Moments to include (optional)</span>
                  <span className="inline-flex items-center gap-1">
                    How to prompt <Info size={12} />
                  </span>
                </span>
                <textarea
                  className="input mt-1.5 min-h-[52px] resize-y rounded-xl bg-panel-2/70 text-sm"
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Example: find moments when we talked about the playoffs"
                  disabled={busy}
                />
              </label>
            )}
          </div>
        )}
      </section>

      {/* Editing */}
      <section className="card overflow-hidden">
        <button
          type="button"
          onClick={() => setEditingOpen((v) => !v)}
          className="flex w-full items-center gap-3 p-4 text-left"
          aria-expanded={editingOpen}
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-panel-2 text-mist">
            <Captions size={15} />
          </span>
          <span className="flex-1 text-sm font-semibold text-mist">Editing</span>
          <ChevronDown size={16} className={cx("text-muted transition", editingOpen && "rotate-180")} />
        </button>
        {editingOpen && (
          <div className="space-y-4 px-4 pb-4">
            <div>
              <p className="text-xs font-medium text-muted">Captions</p>
              <div className="scroll-thin mt-2 flex gap-3 overflow-x-auto pb-2">
                {presets.map((p) => {
                  const active = preset === p.id;
                  const sample = "Started";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPreset(p.id)}
                      disabled={busy}
                      aria-pressed={active}
                      className="w-[118px] shrink-0 text-left"
                    >
                      <span
                        className={cx(
                          "flex h-[74px] items-center justify-center rounded-xl border px-2 text-center text-[0.82rem] leading-tight",
                          active ? "border-white ring-2 ring-white/70" : "border-line/80",
                        )}
                        style={{
                          background: p.box ? p.boxColor : "var(--panel-2)",
                          color: p.primary,
                          fontWeight: p.bold ? 800 : 500,
                          textTransform: p.uppercase ? "uppercase" : "none",
                          fontFamily: p.font.includes("Serif") ? "Georgia, serif" : undefined,
                        }}
                      >
                        <span>
                          {p.uppercase ? sample : sample}{" "}
                          <span style={{ color: p.highlight }}>now</span>
                        </span>
                      </span>
                      <span
                        className={cx(
                          "mt-1.5 block text-center text-[0.68rem]",
                          active ? "font-semibold text-mist" : "text-muted",
                        )}
                      >
                        {p.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="helper">{CAPTION_PRESETS.find((p) => p.id === preset)?.description}</p>
            </div>

            <div>
              <p className="text-xs font-medium text-muted">Reframe</p>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {ASPECTS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setAspect(option.id)}
                    className={cx("chip justify-center rounded-xl", aspect === option.id && "chip-active")}
                    disabled={busy}
                    aria-pressed={aspect === option.id}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="helper mt-1.5">{ASPECTS.find((a) => a.id === aspect)?.hint}</p>
            </div>

            <div>
              <label className="block text-xs text-muted" htmlFor="title">
                Project title
              </label>
              <input
                id="title"
                className="input mt-1.5 rounded-xl bg-panel-2/70"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tab === "upload" ? "e.g. Founder interview — raw cut" : "e.g. Podcast episode 42"}
                disabled={busy}
              />
            </div>

            {providers.transcription === "manual" && (
              <div>
                <label className="block text-xs text-muted" htmlFor="transcript-manual">
                  Transcript (required — no transcription provider)
                </label>
                <textarea
                  id="transcript-manual"
                  className="input mt-1.5 min-h-[96px] resize-y rounded-xl bg-panel-2/70 text-xs"
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder={"Paste SRT, VTT or plain text.\n\n00:00:01,000 --> 00:00:04,500\nThis is the moment everything changed..."}
                  disabled={busy}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* Optional transcript for provider users */}
      {providers.transcription !== "manual" && (
        <section className="card px-4 py-3">
          <button
            type="button"
            onClick={() => setShowTranscript((v) => !v)}
            className="flex w-full items-center justify-between text-left"
          >
            <span>
              <span className="block text-xs font-semibold text-mist">Transcript</span>
              <span className="block text-[0.68rem] text-muted">Optional override</span>
            </span>
            <ChevronDown size={15} className={cx("text-muted transition", showTranscript && "rotate-180")} />
          </button>
          {showTranscript && (
            <div className="mt-2.5">
              <textarea
                className="input min-h-[120px] resize-y rounded-xl bg-panel-2/70 text-xs"
                rows={6}
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
                placeholder={"Paste SRT, VTT or plain text.\n\n00:00:01,000 --> 00:00:04,500\nThis is the moment everything changed..."}
                disabled={busy}
              />
              <p className="helper mt-1.5">
                Leaving this empty uses the transcription provider. Pasting a transcript skips speech-to-text and its timestamps drive clip boundaries.
              </p>
            </div>
          )}
        </section>
      )}

      <section className="card px-4 py-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-mist">Language settings</span>
          <span className="text-[0.68rem] text-muted">Preserve original by default</span>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={preserveOriginalLanguage} onChange={(e) => setPreserveOriginalLanguage(e.target.checked)} disabled={busy} />
            Preserve original language
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={autoTranslate} onChange={(e) => setAutoTranslate(e.target.checked)} disabled={busy} />
            Automatic translation
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={autoDub} onChange={(e) => setAutoDub(e.target.checked)} disabled={busy} />
            AI dubbing
          </label>
          <label className="block text-xs text-muted">
            Caption language
            <select
              className="input mt-1 rounded-xl bg-panel-2/70 text-xs"
              value={captionLanguage}
              onChange={(e) => setCaptionLanguage(e.target.value)}
              disabled={busy}
            >
              <option value="auto">Original / Auto-detect</option>
              <option value="en">English</option>
              <option value="fr">French</option>
              <option value="es">Spanish</option>
              <option value="pt">Portuguese</option>
            </select>
          </label>
        </div>
      </section>

      <div className="rounded-xl border border-line/70 bg-panel-2/40 px-4 py-3 text-[0.68rem] leading-relaxed text-muted">
        <p className="font-semibold text-mist">
          Plan: {plan.id === "pro" ? "Pro" : "Free"} · up to {plan.maxClips} clips · {plan.maxExportHeight}p exports · {plan.captionPresets} caption styles
        </p>
        <p className="mt-1">
          Processing costs 1 credit per minute of analyzed video, rounded up. Jobs continue server-side if you close this tab.
        </p>
      </div>

      {/* Sticky action bar for uploads */}
      {tab === "upload" && (
        <div className="sticky bottom-20 z-30 rounded-2xl border border-line bg-panel/95 p-3 shadow-2xl shadow-black/40 backdrop-blur lg:bottom-4">
          {busy && (
            <div className="mb-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2 font-medium text-mist">
                  <Loader2 size={13} className="shrink-0 animate-spin text-violet-soft" />
                  <span className="truncate">{phase || "Working…"}</span>
                </span>
                <span className="shrink-0 font-semibold text-muted">{Math.round(progress)}%</span>
              </div>
              <ProgressBar value={progress} className="mt-2" />
              <div className="mt-1.5 flex items-center justify-between text-[0.68rem] text-muted">
                <span>{speed > 0 ? formatSpeed(speed) : ""}</span>
                <span>{formatEta(eta)}</span>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-mist">
              <Zap size={14} className="fill-warning text-warning" />
              {estimatedCredits !== null ? `${estimatedCredits} credit${estimatedCredits === 1 ? "" : "s"}` : "1 credit per minute"}
            </span>
            <span className="text-muted">You have {credits.toLocaleString()} credit{credits === 1 ? "" : "s"}</span>
          </div>
          {shortfall > 0 && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
              <span className="inline-flex items-center gap-1.5">
                <Zap size={13} className="fill-warning text-warning" />
                Not enough credits. You need {shortfall} more.
              </span>
              <Link href="/dashboard/credits" className="btn btn-secondary btn-sm shrink-0 bg-white text-black hover:bg-white/90">
                Add credits
              </Link>
            </div>
          )}
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              onClick={startUpload}
              disabled={busy || !file}
              className="btn btn-primary flex-1 rounded-xl"
            >
              {busy ? <Spinner /> : <Sparkles size={16} />}
              Upload &amp; generate clips
            </button>
            {busy && (
              <button type="button" onClick={cancelUpload} className="btn btn-secondary rounded-xl" aria-label="Cancel upload">
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
