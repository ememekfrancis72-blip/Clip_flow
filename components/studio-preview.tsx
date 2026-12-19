"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Pause, Play } from "lucide-react";
import { cx } from "./ui";
import type { ClipFrame } from "@/lib/studio-frame";

export type PreviewTrack = {
  id: string;
  label: string;
  startSec: number;
  durationSec: number;
  kind: "text" | "caption" | "audio";
};

export type PreviewWord = { word: string; start: number; end: number };

type Props = {
  frame: ClipFrame;
  /** Rendered clip URL. It is the same file the export uses. */
  videoUrl: string | null;
  thumbnailUrl: string | null;
  /** Word timings from the transcript, used for the live caption preview. */
  words?: PreviewWord[];
  /** Text and sticker overlays. They are drawn on the canvas while the clip plays. */
  overlays?: PreviewTrack[];
  width: number;
  height: number;
  onReady?: (video: HTMLVideoElement | null) => void;
};

export function StudioPreview({
  frame,
  videoUrl,
  thumbnailUrl,
  words = [],
  overlays = [],
  width,
  height,
  onReady,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const frameRef = useRef<ClipFrame>(frame);
  frameRef.current = frame;

  // Size the canvas to match the chosen aspect ratio so the preview stays sharp
  // and the draw routine never bails out on a mismatched canvas.
  const [aw, ah] = (frame.aspectRatio ?? "9:16").split(":").map(Number);
  const portrait = ah >= aw;
  const canvasW = portrait ? 270 : Math.round(270 * aw / ah);
  const canvasH = portrait ? Math.round(270 * ah / aw) : 270;
  const aspectCss = `${aw} / ${ah}`;
  // Cap the height at 520px without breaking the aspect ratio.
  const maxPreviewWidth = Math.floor((520 * aw) / ah);

  const draw = useCallback(
    (time: number): void => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const aspect = frameRef.current.aspectRatio ?? "9:16";
      const [aw, ah] = aspect.split(":").map(Number);
      const target = aw / ah;
      const cw = Math.round(canvas.width);
      const ch = Math.round((canvas.width * ah) / aw);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (cw !== canvas.width || ch !== canvas.height) return;

      if (video && video.readyState >= 2 && Number.isFinite(video.duration) && video.duration > 0) {
        // Draw the current frame of the clip. This is the same source the export
        // uses, so what you see is what will be written.
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      } else if (thumbnailUrl) {
        const img = new Image();
        img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        img.src = thumbnailUrl;
        return;
      } else {
        ctx.fillStyle = "#0b0914";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#8b85a0";
        ctx.font = "600 16px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("No rendered clip yet", canvas.width / 2, canvas.height / 2);
        return;
      }

      const f = frameRef.current;
      const canvasW = canvas.width;
      const canvasH = canvas.height;

      // Fill mode: fit the clip inside the frame, or fill it and crop the edges.
      if (f.background === "blur") {
        // A soft plate behind the video. The export uses a blurred background too,
        // so the preview stays close to the result.
        ctx.fillStyle = "rgba(9, 8, 17, 0.55)";
        ctx.fillRect(0, 0, canvasW, canvasH);
      }

      // Simple framing preview: the clip is drawn inside the canvas. The
      // transform (cropX/cropY/reframeZoom) is applied on export; the preview
      // shows the source framing so the controls react immediately.
      if (f.cropX !== 0 || f.cropY !== 0 || f.reframeZoom !== 1) {
        ctx.save();
        ctx.translate(canvasW / 2, canvasH / 2);
        ctx.scale(f.reframeZoom, f.reframeZoom);
        ctx.translate(-canvasW / 2 - f.cropX * canvasW * 0.5, -canvasH / 2 - f.cropY * canvasH * 0.5);
        ctx.drawImage(video as HTMLVideoElement, -canvasW / 2, -canvasH / 2, canvasW, canvasH);
        ctx.restore();
      } else {
        ctx.drawImage(video as HTMLVideoElement, 0, 0, canvasW, canvasH);
      }

      // Captions follow the word timings when they exist, and the caption text
      // when the user typed it.
      if (f.captionsEnabled) {
        const text = f.captionText?.trim();
        let caption = "";
        if (text) {
          caption = text;
        } else {
          const sourceTime = time + (f.trimStart ?? 0);
          const active = words.filter((w) => sourceTime >= w.start && sourceTime <= w.end);
          if (active.length) caption = active.map((w) => w.word).join(" ");
        }
        if (caption) {
          ctx.save();
          ctx.font = "700 34px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const margin = canvasH * 0.08;
          const y = f.captionPosition === "top" ? margin : f.captionPosition === "middle" ? canvasH / 2 : canvasH - margin;
          // Outline first, then fill. Two strokes, no extra DOM layer.
          ctx.lineWidth = 6;
          ctx.strokeStyle = "rgba(0,0,0,0.75)";
          ctx.strokeText(caption, canvasW / 2, y);
          ctx.fillStyle = f.captionColor || "#FFFFFF";
          ctx.fillText(caption, canvasW / 2, y);
          ctx.restore();
        }
      }

      // Text overlays are drawn in the same pass as the video.
      for (const overlay of overlays) {
        if (time < overlay.startSec || time > overlay.startSec + overlay.durationSec) continue;
        ctx.save();
        ctx.font = "700 26px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(0,0,0,0.6)";
        ctx.strokeText(overlay.label, canvasW / 2, canvasH / 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(overlay.label, canvasW / 2, canvasH / 2);
        ctx.restore();
      }

      // Playhead line so the preview shows where the clip is.
      const videoDuration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : f.duration;
      const duration = Math.max(0.1, videoDuration);
      const x = Math.min(canvasW, (time / duration) * canvasW);
      ctx.fillStyle = "rgba(168, 85, 247, 0.9)";
      ctx.fillRect(x - 1, 0, 2, canvasH);
    },
    [thumbnailUrl],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const notify = () => onReady?.(video);
    const tick = () => {
      if (!video.paused) {
        setCurrentTime(video.currentTime);
        draw(video.currentTime);
      }
      requestAnimationFrame(tick);
    };
    video.addEventListener("loadedmetadata", notify);
    if (video.readyState >= 1) notify();
    const raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener("loadedmetadata", notify);
    };
  }, [draw, onReady]);

  // Re-draw when the edit changes while the video is paused (or before it starts).
  useEffect(() => {
    const video = videoRef.current;
    if (video && !video.paused && video.readyState >= 2) {
      draw(video.currentTime);
    } else {
      draw(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, draw]);

  const toggle = async () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      try {
        await video.play();
        setPlaying(true);
      } catch {
        setFeedback("The browser blocked playback. Press play once more.");
      }
    } else {
      video.pause();
      setPlaying(false);
    }
  };

  return (
    <div className="space-y-2">
      <div
        className="relative mx-auto overflow-hidden rounded-xl bg-black"
        style={{ aspectRatio: aspectCss, width: `min(100%, ${maxPreviewWidth}px)` }}
        role="group"
        aria-label="Video preview"
      >
        <video
          ref={videoRef}
          src={videoUrl ?? undefined}
          poster={thumbnailUrl ?? undefined}
          playsInline
          preload="metadata"
          muted
          className="absolute inset-0 h-full w-full object-contain"
        />
        <canvas
          ref={canvasRef}
          width={canvasW}
          height={canvasH}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
          aria-hidden
        />
        <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
        {!videoUrl && (
          <div className="absolute inset-0 grid place-items-center text-xs text-white/60">
            Render the clip to see the preview.
          </div>
        )}
        <button
          type="button"
          onClick={toggle}
          className="absolute bottom-2 left-2 grid h-11 w-11 place-items-center rounded-full bg-black/70 text-white ring-1 ring-white/20 transition hover:bg-black/90"
          aria-label={playing ? "Pause preview" : "Play preview"}
        >
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <div className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/60 px-2 py-1 text-[0.66rem] text-white/80">
          {formatClock(currentTime)} / {formatClock(Math.max(0, frame.duration))}
        </div>
        <button
          type="button"
          aria-label="Fullscreen preview"
          className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-md bg-black/60 text-white/80 ring-1 ring-white/20 transition hover:bg-black/90"
          onClick={() => {
            const el = document.querySelector('[data-preview-root="true"]') as HTMLElement | null;
            if (!el) return;
            if (document.fullscreenElement) void document.exitFullscreen();
            else void el.requestFullscreen?.();
          }}
        >
          <Maximize2 size={15} />
        </button>
      </div>
      <div className="flex items-center justify-between text-[0.68rem] text-muted">
        <span>
          {frame.captionsEnabled ? "Captions are drawn live on the preview" : "Captions are off for this preview"}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className={cx("h-1.5 w-1.5 rounded-full", playing ? "bg-emerald-400" : "bg-violet-400")} />
          {playing ? "Playing" : "Paused"}
        </span>
      </div>
      {feedback && <p className="helper text-amber-300">{feedback}</p>}
    </div>
  );
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}