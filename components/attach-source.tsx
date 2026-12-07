"use client";

import { useRef, useState } from "react";
import { AlertTriangle, FileVideo, Loader2, Upload } from "lucide-react";
import { ProgressBar, cx } from "./ui";
import { formatBytes } from "@/lib/format";
import { useToast } from "./toast";

const CHUNK_SIZE = 6 * 1024 * 1024;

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
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState<string | null>(null);

  function pick(next: File | null) {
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
  }

  async function upload() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setProgress(0);
    try {
      setPhase("Preparing the upload…");
      const initRes = await fetch(`/api/projects/${projectId}/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, size: file.size, mime: file.type }),
      });
      const init = (await initRes.json().catch(() => ({}))) as {
        error?: string;
        uploadId?: string;
        totalChunks?: number;
      };
      if (!initRes.ok || !init.uploadId || !init.totalChunks) {
        throw new Error(init.error || "Could not start the upload.");
      }

      for (let index = 0; index < init.totalChunks; index += 1) {
        const start = index * CHUNK_SIZE;
        const blob = file.slice(start, Math.min(file.size, start + CHUNK_SIZE));
        setPhase(`Uploading part ${index + 1} of ${init.totalChunks}…`);
        const res = await fetch(`/api/uploads/${init.uploadId}?index=${index}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: blob,
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || `Part ${index + 1} failed to upload.`);
        }
        setProgress(Math.round(((index + 1) / init.totalChunks) * 90));
      }

      setPhase("Verifying the video and queueing processing…");
      setProgress(94);
      const doneRes = await fetch(`/api/uploads/${init.uploadId}/complete`, { method: "POST" });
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
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
      setBusy(false);
      setProgress(0);
      setPhase("");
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
          </div>
        </div>
        {busy && (
          <div className="mt-3">
            <div className="flex items-center justify-between text-[0.68rem] text-muted">
              <span>{phase}</span>
              <span>{progress}%</span>
            </div>
            <ProgressBar value={progress} className="mt-1.5 h-1.5" />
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
