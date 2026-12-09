"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  CloudUpload,
  FileVideo,
  Film,
  Info,
  Link2,
  Loader2,
  Lock,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { Badge, ProgressBar, Spinner, cx } from "./ui";
import { ImportLink } from "./import-link";
import { formatBytes } from "@/lib/format";
import { useToast } from "./toast";

type Providers = { transcription: string; moments: string; mode: string };

type Props = {
  providers: Providers;
  plan: { id: string; maxClips: number; captionPresets: number; maxExportHeight: number };
  maxUploadMb: number;
  initialUrl?: string;
};

const CLIP_LENGTHS = [
  { id: "auto", label: "Automatic" },
  { id: "15-30", label: "15–30 seconds" },
  { id: "30-60", label: "30–60 seconds" },
  { id: "60-90", label: "60–90 seconds" },
  { id: "90-180", label: "90–180 seconds" },
];

const ASPECTS = [
  { id: "9:16", label: "9:16", hint: "Reels · Shorts · TikTok" },
  { id: "16:9", label: "16:9", hint: "Landscape" },
  { id: "1:1", label: "1:1", hint: "Square" },
  { id: "4:5", label: "4:5", hint: "Portrait feed" },
];

const PRESETS = ["clean", "bold", "minimal", "podcast", "highlight", "social"];

const CHUNK_SIZE = 6 * 1024 * 1024;

async function retry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 700 * (i + 1)));
    }
  }
  throw lastError;
}

export function UploadStudio({ providers, plan, maxUploadMb, initialUrl }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<"upload" | "link">(
    params.get("tab") === "link" || initialUrl ? "link" : "upload",
  );
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [url, setUrl] = useState(initialUrl ?? "");
  const [title, setTitle] = useState("");
  const [clipLength, setClipLength] = useState("30-60");
  const [clipCount, setClipCount] = useState(Math.min(5, plan.maxClips));
  const [aspect, setAspect] = useState("9:16");
  const [preset, setPreset] = useState("bold");
  const [transcript, setTranscript] = useState("");
  const [prompt, setPrompt] = useState("");
  const [showOptions, setShowOptions] = useState(false);

  // Customize your clips: analysis range + clip duration
  const [rangeMode, setRangeMode] = useState<"entire" | "custom">("entire");
  const [analysisStart, setAnalysisStart] = useState("00:00:00");
  const [analysisEnd, setAnalysisEnd] = useState("");
  const [clipDurMode, setClipDurMode] = useState<"preset" | "exact" | "range">("preset");
  const [clipDurPreset, setClipDurPreset] = useState("30-60");
  const [exactDuration, setExactDuration] = useState(30);
  const [minDur, setMinDur] = useState(30);
  const [maxDur, setMaxDur] = useState(60);
  const [showClipSettings, setShowClipSettings] = useState(false);
  const [showTranscript, setShowTranscript] = useState(providers.transcription === "manual");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const counts = useMemo(
    () => [3, 5, 10, 15].filter((n) => n <= plan.maxClips),
    [plan.maxClips],
  );
  const presets = PRESETS.slice(0, plan.captionPresets);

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
      // preset: map clipDurPreset to min/max via known presets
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
    const effectiveClipLength =
      clipDurMode === "preset" ? clipDurPreset : "custom";
    return {
      title: title.trim(),
      clipLength: effectiveClipLength,
      clipCount,
      aspectRatio: aspect,
      captionPreset: preset,
      transcript: transcript.trim() || undefined,
      aiPrompt: prompt.trim() || undefined,
      aiSettings: prompt.trim()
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
          })
        : undefined,
      analysisStart: aStart,
      analysisEnd: aEnd,
      minClipDuration: min,
      maxClipDuration: max,
      clipDurationExact: exact,
    };
  }

  async function startUpload() {
    if (!file) {
      setError("Choose a video file first.");
      return;
    }
    setBusy(true);
    setError(null);
    setProgress(0);
    try {
      setPhase("Creating upload session…");
      const initRes = await fetch("/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          size: file.size,
          mime: file.type,
          ...optionsPayload(),
        }),
      });
      const init = (await initRes.json().catch(() => ({}))) as {
        error?: string;
        uploadId?: string;
        projectId?: string;
        totalChunks?: number;
        chunkSize?: number;
      };
      if (!initRes.ok || !init.uploadId || !init.totalChunks) {
        throw new Error(init.error || "Could not start the upload.");
      }

      const totalChunks = init.totalChunks;
      for (let i = 0; i < totalChunks; i += 1) {
        const start = i * CHUNK_SIZE;
        const blob = file.slice(start, Math.min(file.size, start + CHUNK_SIZE));
        setPhase(`Uploading part ${i + 1} of ${totalChunks}`);
        await retry(async () => {
          const res = await fetch(`/api/uploads/${init.uploadId}?index=${i}`, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: blob,
          });
          if (!res.ok) {
            const data = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(data.error || `Part ${i + 1} failed to upload.`);
          }
        });
        setProgress(Math.round(((i + 1) / totalChunks) * 92));
      }

      setPhase("Verifying video and queueing processing…");
      setProgress(96);
      const doneRes = await fetch(`/api/uploads/${init.uploadId}/complete`, { method: "POST" });
      const done = (await doneRes.json().catch(() => ({}))) as { error?: string; projectId?: string };
      if (!doneRes.ok || !done.projectId) throw new Error(done.error || "Upload could not be finalized.");
      setProgress(100);
      toast.push({ title: "Upload complete", description: "Your video is queued for analysis.", tone: "success" });
      router.push(`/dashboard/projects/${done.projectId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
      setBusy(false);
      setProgress(0);
      setPhase("");
    }
  }

  async function startLink() {
    const value = url.trim();
    if (!value) {
      setError("Paste a direct video URL first.");
      return;
    }
    let host = "";
    try {
      host = new URL(value).hostname;
    } catch {
      setError("That is not a valid URL. Include https://…");
      return;
    }
    if (/youtube\.com|youtu\.be/i.test(host)) {
      setError(
        "YouTube, Twitch and Kick links go through the Import video from link box above, which checks them with the platform's API and explains what can be retrieved.",
      );
      return;
    }
    if (/drive\.google\.com|docs\.google\.com/i.test(host)) {
      setError(
        "Google Drive import needs an OAuth connection that is not configured. Download the file from Drive and upload it here.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setPhase("Queueing import…");
    setProgress(15);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceType: "url", url: value, ...optionsPayload() }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; projectId?: string; project?: { id: string } };
      if (!res.ok) throw new Error(data.error || "Could not import that URL.");
      const id = data.projectId ?? data.project?.id;
      if (!id) throw new Error("The server did not return a project.");
      setProgress(100);
      router.push(`/dashboard/projects/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
      setBusy(false);
      setPhase("");
      setProgress(0);
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Create clips</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Feed ClipFlow a long video.</h1>
          <p className="mt-1 max-w-xl text-sm text-muted">
            We transcribe the audio, score every spoken segment, cut the best moments and render
            captioned vertical clips.
          </p>
        </div>
        <Badge tone={providers.mode === "ai" ? "violet" : "warning"}>
          {providers.mode === "ai" ? "AI mode" : "Heuristic mode"}
        </Badge>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-1 rounded-xl border border-line bg-panel p-1 sm:max-w-md">
        <button
          type="button"
          onClick={() => {
            setTab("upload");
            setNotice(null);
          }}
          className={cx(
            "flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition",
            tab === "upload" ? "bg-panel-2 text-mist shadow" : "text-muted hover:text-mist",
          )}
        >
          <Upload size={15} /> Upload file
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("link");
            setNotice(null);
          }}
          className={cx(
            "flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition",
            tab === "link" ? "bg-panel-2 text-mist shadow" : "text-muted hover:text-mist",
          )}
        >
          <Link2 size={15} /> Video URL
        </button>
      </div>

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 p-3 text-xs leading-relaxed text-red-200">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {notice && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3 text-xs text-amber-100">
          <Info size={15} className="mt-0.5 shrink-0" /> {notice}
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="space-y-4">
          {tab === "upload" ? (
            <div
                              className={cx(
                "card relative flex min-h-[240px] flex-col items-center justify-center border-dashed p-6 text-center transition",
                dragging ? "border-violet bg-violet/5" : "",
                busy ? "opacity-50 pointer-events-none" : "",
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
              <input
                ref={fileInput}
                type="file"
                accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                className="sr-only"
                onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
              />
              {file ? (
                <>
                  <div className="grid h-14 w-14 place-items-center rounded-2xl border border-violet/30 bg-violet/10 text-violet-soft">
                    <FileVideo size={24} />
                  </div>
                  <p className="mt-4 max-w-full truncate text-sm font-semibold text-mist">{file.name}</p>
                  <p className="mt-1 text-xs text-muted">
                    {formatBytes(file.size)} · {file.type || "video"} ·{" "}
                    {Math.max(1, Math.round(file.size / CHUNK_SIZE))} parts
                  </p>
                  <div className="mt-4 flex gap-2">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current?.click()}>
                      Replace
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setFile(null);
                        if (fileInput.current) fileInput.current.value = "";
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid h-14 w-14 place-items-center rounded-2xl border border-line bg-panel-2 text-violet-soft">
                    <CloudUpload size={25} />
                  </div>
                  <p className="mt-4 text-sm font-semibold text-mist">
                    Drag a video here, or choose from your device
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-muted">
                    MP4, MOV or WebM · up to {maxUploadMb} MB. Uploaded in 6 MB parts, so a dropped
                    connection does not restart the whole file.
                  </p>
                  <button type="button" className="btn btn-primary btn-sm mt-4" onClick={() => fileInput.current?.click()}>
                    <Upload size={15} /> Choose video
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <ImportLink compact />
              <div className="card p-5">
              <label className="label" htmlFor="video-url">Direct video URL</label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="video-url"
                  className="input"
                  placeholder="https://example.com/my-video.mp4"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={busy}
                />
              </div>
              <p className="helper mt-2">
                The link must point directly at an MP4, MOV or WebM file that you own or are
                authorized to process. HTML page links and platform watch pages are rejected.
              </p>
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {[
                  { id: "youtube", label: "YouTube link", hint: "Use the import box above" },
                  { id: "gdrive", label: "Google Drive file", hint: "Needs OAuth setup" },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setNotice(
                        item.id === "youtube"
                          ? "Paste YouTube, Twitch or Kick links in the import box above: it verifies them with the platform's API. YouTube never returns the video file, so you will attach your own copy."
                          : "Google Drive import requires a Google OAuth client, which is not configured for this deployment. Download the file and upload it here.",
                      )
                    }
                    className="flex items-center justify-between rounded-xl border border-line/70 bg-panel-2/40 px-3 py-2.5 text-left"
                  >
                    <span>
                      <span className="block text-xs font-semibold text-muted">{item.label}</span>
                      <span className="block text-[0.66rem] text-muted/70">{item.hint}</span>
                    </span>
                    <Lock size={14} className="text-muted/60" />
                  </button>
                ))}
              </div>
              </div>
            </div>
          )}

          <div className="card p-4 border-violet-soft/30">
            <label className="label inline-flex items-center gap-2" htmlFor="aiPrompt">
              <Sparkles size={14} className="text-violet-soft" /> Tell the AI what to clip
            </label>
            <textarea
              id="aiPrompt"
              className="input min-h-[96px] resize-y"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Find the moments where the founder talks about pricing and growth, 30–60s clips"
              disabled={busy}
            />
            <p className="mt-2 text-xs text-muted">
              Optional. When provided, the AI analyses the whole video and surfaces ranked candidates for review before rendering.
            </p>
          </div>

          <div className="card p-4">
            <label className="label" htmlFor="title">Project title</label>
            <input
              id="title"
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tab === "upload" ? "e.g. Founder interview — raw cut" : "e.g. Podcast episode 42"}
              disabled={busy}
            />
          </div>
        </div>

        <div className="card h-fit p-4">
          <button
            type="button"
            onClick={() => setShowOptions((v) => !v)}
            className="flex w-full items-center justify-between text-sm font-semibold text-mist"
          >
            <span className="inline-flex items-center gap-2"><Sparkles size={15} className="text-violet-soft" /> Clip options</span>
            <ChevronDown size={16} className={cx("text-muted transition", showOptions && "rotate-180")} />
          </button>
          <div className={cx("mt-3 space-y-3", !showOptions && "hidden")}>
            <div>
              <label className="label" htmlFor="clip-length">Clip length</label>
              <select id="clip-length" className="select" value={clipLength} onChange={(e) => setClipLength(e.target.value)} disabled={busy}>
                {CLIP_LENGTHS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="clip-count">Number of clips</label>
              <select id="clip-count" className="select" value={clipCount} onChange={(e) => setClipCount(Number(e.target.value))} disabled={busy}>
                {counts.map((count) => (
                  <option key={count} value={count}>{count === plan.maxClips ? `${count} (plan maximum)` : `${count} clips`}</option>
                ))}
              </select>
            </div>
            <div>
              <span className="label">Aspect ratio</span>
              <div className="grid grid-cols-2 gap-2">
                {ASPECTS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setAspect(option.id)}
                    className={cx("chip justify-center", aspect === option.id && "chip-active")}
                    disabled={busy}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="helper mt-1.5">{ASPECTS.find((a) => a.id === aspect)?.hint}</p>
            </div>
            <div>
              <label className="label" htmlFor="captions">Caption style</label>
              <select id="captions" className="select" value={preset} onChange={(e) => setPreset(e.target.value)} disabled={busy}>
                {presets.map((id) => (
                  <option key={id} value={id}>{id.charAt(0).toUpperCase() + id.slice(1)}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-4 border-t border-line/70 pt-4">
            <button
              type="button"
              onClick={() => setShowTranscript((v) => !v)}
              className="flex w-full items-center justify-between text-left"
            >
              <span>
                <span className="block text-xs font-semibold text-mist">Transcript</span>
                <span className="block text-[0.68rem] text-muted">
                  {providers.transcription === "manual" ? "Required: no transcription provider" : "Optional override"}
                </span>
              </span>
              <ChevronDown size={15} className={cx("text-muted transition", showTranscript && "rotate-180")} />
            </button>
            {showTranscript && (
              <div className="mt-2.5">
                <textarea
                  className="textarea text-xs"
                  rows={6}
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder={"Paste SRT, VTT or plain text.\n\n00:00:01,000 --> 00:00:04,500\nThis is the moment everything changed..."}
                  disabled={busy}
                />
                <p className="helper mt-1.5">
                  {providers.transcription === "manual"
                    ? "Automatic speech-to-text is not configured. Add OPENAI_API_KEY on the server for automatic transcription, or paste a transcript here. SRT/VTT keeps exact timings; plain text is aligned proportionally."
                    : "Leaving this empty uses the transcription provider. Pasting a transcript skips speech-to-text and its timestamps drive clip boundaries."}
                </p>
              </div>
            )}
          </div>

          <div className="mt-4 rounded-lg border border-line/70 bg-panel-2/40 p-3 text-[0.68rem] leading-relaxed text-muted">
            <p className="flex items-center gap-1.5 font-semibold text-mist">
              <Film size={12} /> Plan: {plan.id === "pro" ? "Pro" : "Free"}
            </p>
            <ul className="mt-1.5 space-y-1">
              <li className="flex gap-1.5"><Check size={11} className="mt-0.5 shrink-0 text-success" /> Up to {plan.maxClips} clips per project</li>
              <li className="flex gap-1.5"><Check size={11} className="mt-0.5 shrink-0 text-success" /> {plan.maxExportHeight}p exports</li>
              <li className="flex gap-1.5"><Check size={11} className="mt-0.5 shrink-0 text-success" /> {plan.captionPresets} caption presets</li>
            </ul>
          </div>
        </div>
      </div>

      <div className="mt-4 card p-4">
        <button
          type="button"
          onClick={() => setShowClipSettings((v) => !v)}
          className="flex w-full items-center justify-between text-sm font-semibold text-mist"
        >
          <span className="inline-flex items-center gap-2"><Sparkles size={15} className="text-violet-soft" /> Customize your clips</span>
          <ChevronDown size={16} className={cx("text-muted transition", showClipSettings && "rotate-180")} />
        </button>
        <p className="mt-1 text-[0.68rem] text-muted">Optional. Control which part of the video is analyzed and how long each clip should be.</p>
        {showClipSettings && (
          <div className="mt-3 space-y-4">
            <div>
              <span className="label">Analyze video range</span>
              <div className="mt-1 flex flex-wrap gap-2">
                <button type="button" onClick={() => setRangeMode("entire")} className={cx("chip", rangeMode === "entire" && "chip-active")}>Entire video</button>
                <button type="button" onClick={() => { setRangeMode("custom"); setAnalysisStart("00:00:00"); setAnalysisEnd("00:05:00"); }} className={cx("chip", rangeMode === "custom" && "chip-active")}>Custom range</button>
                <button type="button" onClick={() => { setRangeMode("custom"); setAnalysisStart("00:00:00"); setAnalysisEnd("00:05:00"); }} className="chip">First 5 min</button>
                <button type="button" onClick={() => { setRangeMode("custom"); setAnalysisStart("00:00:00"); setAnalysisEnd("00:10:00"); }} className="chip">First 10 min</button>
                <button type="button" onClick={() => { setRangeMode("custom"); setAnalysisStart("00:00:00"); setAnalysisEnd("00:30:00"); }} className="chip">First 30 min</button>
              </div>
              {rangeMode === "custom" && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-xs text-muted">
                    Start (HH:MM:SS)
                    <input className="input mt-1" value={analysisStart} onChange={(e) => setAnalysisStart(e.target.value)} disabled={busy} />
                  </label>
                  <label className="text-xs text-muted">
                    End (HH:MM:SS)
                    <input className="input mt-1" value={analysisEnd} onChange={(e) => setAnalysisEnd(e.target.value)} disabled={busy} />
                  </label>
                </div>
              )}
            </div>

            <div>
              <span className="label">Clip duration</span>
              <div className="mt-1 flex flex-wrap gap-2">
                {[
                  { id: "preset", label: "Preset" },
                  { id: "exact", label: "Exact" },
                  { id: "range", label: "Custom range" },
                ].map((m) => (
                  <button key={m.id} type="button" onClick={() => setClipDurMode(m.id as typeof clipDurMode)} className={cx("chip", clipDurMode === m.id && "chip-active")}>{m.label}</button>
                ))}
              </div>
              {clipDurMode === "preset" && (
                <select className="select mt-2" value={clipDurPreset} onChange={(e) => setClipDurPreset(e.target.value)} disabled={busy}>
                  <option value="10-30">10–30 seconds</option>
                  <option value="15-30">15–30 seconds</option>
                  <option value="30-60">30–60 seconds</option>
                  <option value="60-90">60–90 seconds</option>
                  <option value="90-120">90–120 seconds</option>
                  <option value="90-180">90–180 seconds</option>
                  <option value="120-180">120–180 seconds</option>
                </select>
              )}
              {clipDurMode === "exact" && (
                <label className="mt-2 block text-xs text-muted">
                  Exact duration (seconds)
                  <input type="number" min={5} max={600} className="input mt-1" value={exactDuration} onChange={(e) => setExactDuration(Number(e.target.value))} disabled={busy} />
                </label>
              )}
              {clipDurMode === "range" && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-xs text-muted">
                    Minimum (sec)
                    <input type="number" min={5} max={600} className="input mt-1" value={minDur} onChange={(e) => setMinDur(Number(e.target.value))} disabled={busy} />
                  </label>
                  <label className="text-xs text-muted">
                    Maximum (sec)
                    <input type="number" min={5} max={600} className="input mt-1" value={maxDur} onChange={(e) => setMaxDur(Number(e.target.value))} disabled={busy} />
                  </label>
                </div>
              )}
              <div className="mt-2">
                <label className="text-xs text-muted">
                  Preferred length slider
                  <input
                    type="range"
                    min={5}
                    max={300}
                    value={clipDurMode === "exact" ? exactDuration : clipDurMode === "range" ? Math.round((minDur + maxDur) / 2) : 45}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (clipDurMode === "exact") setExactDuration(v);
                      else if (clipDurMode === "range") { setMinDur(Math.max(5, v - 15)); setMaxDur(v + 15); }
                      else setClipDurPreset("30-60");
                    }}
                    className="mt-1 w-full"
                    disabled={busy}
                  />
                </label>
                <p className="text-[0.68rem] text-muted">
                  Selected: {clipDurMode === "exact" ? `${exactDuration}s` : clipDurMode === "range" ? `${minDur}–${maxDur}s` : clipDurPreset.replace("-", "–") + "s"}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-5 card p-4 animate-fade-up">
        {busy && (
          <div className="mb-3">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-medium text-mist">
                <Loader2 size={13} className="animate-spin text-violet-soft" /> {phase || "Working…"}
              </span>
              <span className="font-semibold text-muted">{progress}%</span>
            </div>
            <ProgressBar value={progress} className="mt-2" />
          </div>
        )}
        <button
          type="button"
          onClick={tab === "upload" ? startUpload : startLink}
          disabled={busy || (tab === "upload" ? !file : !url.trim())}
          className="btn btn-primary w-full"
        >
          {busy ? <Spinner /> : <Sparkles size={16} />}
          {tab === "upload" ? "Upload & generate clips" : "Import & generate clips"}
        </button>
        <p className="mt-2 text-center text-[0.68rem] text-muted">
          Processing costs 1 credit per minute of source video, rounded up. Jobs continue
          server-side if you close this tab.
        </p>
      </div>
    </div>
  );
}
