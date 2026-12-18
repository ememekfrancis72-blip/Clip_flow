"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { cx } from "./ui";

type Props = {
  file: File;
  /** Range start in seconds. */
  start: number;
  /** Range end in seconds, or null for the end of the video. */
  end: number | null;
  onChange: (start: number, end: number) => void;
  onDuration?: (duration: number) => void;
  disabled?: boolean;
  /** Hide the start/end readout row when the parent shows its own time fields. */
  hideReadout?: boolean;
};

const FRAME_COUNT = 12;
const THUMB_WIDTH = 160;
const THUMB_HEIGHT = 90;
const MIN_GAP = 1;

function formatTime(total: number) {
  const s = Math.max(0, Math.round(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

export function VideoTimeline({ file, start, end, onChange, onDuration, disabled, hideReadout }: Props) {
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [duration, setDuration] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<"start" | "end" | null>(null);

  useEffect(() => {
    let cancelled = false;
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    const wait = (event: string, ms: number) =>
      new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          video.removeEventListener(event, onEvent);
          video.removeEventListener("error", onError);
          window.clearTimeout(timer);
        };
        const onEvent = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("media error"));
        };
        const timer = window.setTimeout(() => {
          cleanup();
          reject(new Error("timeout"));
        }, ms);
        video.addEventListener(event, onEvent, { once: true });
        video.addEventListener("error", onError, { once: true });
      });

    (async () => {
      try {
        await wait("loadedmetadata", 10000);
        const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        if (!d) throw new Error("no duration");
        if (cancelled) return;
        setDuration(d);
        onDuration?.(d);

        await wait("loadeddata", 10000);
        if (cancelled) return;

        const canvas = document.createElement("canvas");
        canvas.width = THUMB_WIDTH;
        canvas.height = THUMB_HEIGHT;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no canvas");
        const vw = video.videoWidth || THUMB_WIDTH;
        const vh = video.videoHeight || THUMB_HEIGHT;

        const frames: string[] = [];
        for (let i = 0; i < FRAME_COUNT; i += 1) {
          if (cancelled) return;
          const target = Math.min(d * ((i + 0.5) / FRAME_COUNT), Math.max(0, d - 0.05));
          try {
            if (Math.abs(video.currentTime - target) > 0.02) {
              const seeked = wait("seeked", 6000);
              video.currentTime = target;
              await seeked;
            } else {
              await new Promise((resolve) => window.setTimeout(resolve, 40));
            }
            if (cancelled) return;
            // Center-crop the frame to 16:9 so the filmstrip stays even.
            const targetRatio = THUMB_WIDTH / THUMB_HEIGHT;
            const sourceRatio = vw / vh;
            let sx = 0;
            let sy = 0;
            let sw = vw;
            let sh = vh;
            if (sourceRatio > targetRatio) {
              sw = vh * targetRatio;
              sx = (vw - sw) / 2;
            } else {
              sh = vw / targetRatio;
              sy = (vh - sh) / 2;
            }
            ctx.drawImage(video, sx, sy, sw, sh, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
            frames.push(canvas.toDataURL("image/jpeg", 0.6));
          } catch {
            /* skip a frame that cannot be decoded */
          }
        }

        if (cancelled) return;
        if (frames.length === 0) throw new Error("no frames");
        setThumbs(frames);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setError("This browser cannot preview the video frames for this file. Set the range with the time fields in Customize your clips.");
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [file, onDuration]);

  if (loading) {
    return (
      <div className="flex h-20 items-center justify-center gap-2 rounded-lg border border-line bg-panel-2/50 text-xs text-muted sm:h-24">
        <Loader2 size={14} className="animate-spin text-violet-soft" /> Extracting video frames…
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-line bg-panel-2/50 px-3 py-3 text-xs text-muted">{error}</div>
    );
  }

  const safeDuration = Math.max(duration, 0.1);
  const minGap = Math.min(MIN_GAP, safeDuration);
  const rawEnd = end !== null && Number.isFinite(end) && end > 0 ? end : safeDuration;
  const endSec = Math.max(minGap, Math.min(rawEnd, safeDuration));
  const startSec = Math.max(0, Math.min(start, endSec - minGap));
  const startPct = (startSec / safeDuration) * 100;
  const endPct = (endSec / safeDuration) * 100;
  const step = Math.max(0.1, safeDuration / 200);

  function beginDrag(which: "start" | "end", e: React.PointerEvent<HTMLButtonElement>) {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = which;
  }

  function moveDrag(e: React.PointerEvent<HTMLButtonElement>) {
    const which = dragging.current;
    const rect = trackRef.current?.getBoundingClientRect();
    if (!which || !rect || rect.width === 0) return;
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const t = Math.round(pos * safeDuration * 10) / 10;
    if (which === "start") {
      onChange(Math.max(0, Math.min(t, endSec - minGap)), endSec);
    } else {
      onChange(startSec, Math.min(safeDuration, Math.max(t, startSec + minGap)));
    }
  }

  function endDrag() {
    dragging.current = null;
  }

  function keyStep(which: "start" | "end", e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const delta = step * (e.shiftKey ? 5 : 1) * dir;
    if (which === "start") {
      onChange(Math.max(0, Math.min(startSec + delta, endSec - minGap)), endSec);
    } else {
      onChange(startSec, Math.min(safeDuration, Math.max(endSec + delta, startSec + minGap)));
    }
  }

  return (
    <div>
      <div
        ref={trackRef}
        className="relative h-20 overflow-hidden rounded-lg border border-line bg-panel-2 select-none sm:h-24"
      >
        <div className="flex h-full w-full">
          {thumbs.map((src, i) => (
            <img
              key={i}
              src={src}
              alt=""
              draggable={false}
              className="h-full min-w-0 flex-1 object-cover"
            />
          ))}
        </div>

        {/* Dimmed areas outside the selected range */}
        <div className="pointer-events-none absolute inset-y-0 left-0 bg-black/60" style={{ width: `${startPct}%` }} />
        <div className="pointer-events-none absolute inset-y-0 right-0 bg-black/60" style={{ width: `${100 - endPct}%` }} />

        {/* Selected range outline */}
        <div
          className="pointer-events-none absolute inset-y-0 border-x-2 border-violet"
          style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}
        />

        <button
          type="button"
          role="slider"
          aria-label="Analysis start"
          aria-valuemin={0}
          aria-valuemax={Math.round(safeDuration)}
          aria-valuenow={Math.round(startSec)}
          aria-valuetext={formatTime(startSec)}
          disabled={disabled}
          onPointerDown={(e) => beginDrag("start", e)}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={(e) => keyStep("start", e)}
          className={cx(
            "absolute top-0 bottom-0 z-10 flex w-4 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center focus:outline-none",
            disabled && "cursor-not-allowed opacity-60",
          )}
          style={{ left: `${startPct}%` }}
        >
          <span className="flex h-full w-2 items-center justify-center rounded-sm bg-violet shadow ring-1 ring-white/40">
            <span className="h-4 w-0.5 rounded bg-white/80" />
          </span>
        </button>

        <button
          type="button"
          role="slider"
          aria-label="Analysis end"
          aria-valuemin={0}
          aria-valuemax={Math.round(safeDuration)}
          aria-valuenow={Math.round(endSec)}
          aria-valuetext={formatTime(endSec)}
          disabled={disabled}
          onPointerDown={(e) => beginDrag("end", e)}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={(e) => keyStep("end", e)}
          className={cx(
            "absolute top-0 bottom-0 z-10 flex w-4 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center focus:outline-none",
            disabled && "cursor-not-allowed opacity-60",
          )}
          style={{ left: `${endPct}%` }}
        >
          <span className="flex h-full w-2 items-center justify-center rounded-sm bg-violet shadow ring-1 ring-white/40">
            <span className="h-4 w-0.5 rounded bg-white/80" />
          </span>
        </button>
      </div>

      {!hideReadout && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[0.68rem] text-muted">
          <span>
            Start <span className="font-semibold text-mist">{formatTime(startSec)}</span> · End{" "}
            <span className="font-semibold text-mist">{formatTime(endSec)}</span>
          </span>
          <span>
            Range {formatTime(endSec - startSec)} of {formatTime(safeDuration)}
          </span>
        </div>
      )}
    </div>
  );
}
