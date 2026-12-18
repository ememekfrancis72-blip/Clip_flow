"use client";

import { useRef, useState } from "react";
import { AlertTriangle, FileVideo, Loader2, Upload, X } from "lucide-react";
import { ProgressBar, cx } from "./ui";
import { formatBytes } from "@/lib/format";
import {
  formatEta,
  formatSpeed,
  isAbortError,
  resumableUpload,
  validateVideoForUpload,
} from "@/lib/client-upload";
import { useToast } from "./toast";

/**
 * Uploads an authorised copy of an imported video and hands it to the normal
 * pipeline. Used when a platform's official API cannot return the media file.
 */
export function AttachSource({
  projectId,
  maxUploadMb,
  onDone,
}: {
  projectId: string;
  maxUploadMb: number;
  onDone: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const uploadIdRef = useRef<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [eta, setEta] = useState<number | null>(null);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);

  function pick(next: File | null) {
    setError(null);
    if (!next) return;
    setFile(next);
  }

  function cancel() {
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

  async function upload() {
    if (!file || busy) return;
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
          const initRes = await fetch(`/api/projects/${projectId}/attach`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fileName: file.name, size: file.size, mime: file.type }),
            signal: controller.signal,
          });
          const init = (await initRes.json().catch(() => ({}))) as {
            error?: string;
            uploadId?: string;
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

      setPhase("Verifying the video and queueing processing…");
      setProgress(98);
      const doneRes = await fetch(`/api/uploads/${uploadId}/complete`, { method: "POST", signal: controller.signal });
      const done = (await doneRes.json().catch(() => ({}))) as { error?: string };
      if (!doneRes.ok) throw new Error(done.error || "Upload could not be finalized.");
      setProgress(100);
      toast.push({
        title: "Source attached",
        description: "Processing is queued. You can close this tab.",
        tone: "success",
      });
      setBusy(false);
      setFile(null);
      uploadIdRef.current = null;
      abortRef.current = null;
      if (input.current) input.current.value = "";
      onDone();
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
  }

  return (
    <div>
      <div
        className={cx(
          "rounded-xl border border-dashed p-4 transition",
          dragging ? "border-violet bg-violet/5" : "border-line",
        )}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          pick(event.dataTransfer.files?.[0] ?? null);
        }}
      >
        <input
          ref={input}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
          className="sr-only"
          onChange={(event) => pick(event.target.files?.[0] ?? null)}
        />
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
            {file ? <FileVideo size={18} /> : <Upload size={18} />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-mist">
              {file ? file.name : "Attach a video you own or are authorised to use"}
            </p>
            <p className="mt-0.5 text-[0.68rem] text-muted">
              {file ? `${formatBytes(file.size)} · ${file.type || "video"}` : `MP4, MOV or WebM · up to ${maxUploadMb} MB`}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => input.current?.click()}
              disabled={busy}
            >
              {file ? "Replace" : "Choose file"}
            </button>
            {file && (
              <button type="button" className="btn btn-primary btn-sm" onClick={upload} disabled={busy}>
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {busy ? "Uploading…" : "Attach & process"}
              </button>
            )}
            {busy && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancel} aria-label="Cancel upload">
                <X size={14} /> Cancel
              </button>
            )}
          </div>
        </div>
        {busy && (
          <div className="mt-3">
            <div className="flex items-center justify-between gap-2 text-[0.68rem] text-muted">
              <span className="truncate">{phase}</span>
              <span>{Math.round(progress)}%</span>
            </div>
            <ProgressBar value={progress} className="mt-1.5 h-1.5" />
            <div className="mt-1 flex items-center justify-between text-[0.65rem] text-muted">
              <span>{speed > 0 ? formatSpeed(speed) : ""}</span>
              <span>{formatEta(eta)}</span>
            </div>
          </div>
        )}
      </div>
      {error && (
        <p className="mt-2 flex items-start gap-1.5 text-[0.7rem] text-red-300">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
    </div>
  );
}
