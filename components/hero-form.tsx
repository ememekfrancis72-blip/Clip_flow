"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, Link2, Upload } from "lucide-react";

export function HeroForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = url.trim();
    if (!value) {
      router.push("/dashboard/create");
      return;
    }
    let host = "";
    try {
      host = new URL(value).hostname;
    } catch {
      setNotice("Paste a complete link, for example https://example.com/video.mp4");
      return;
    }
    if (/youtube\.com|youtu\.be/i.test(host)) {
      setNotice(
        "YouTube links are not supported: ClipFlow will not bypass platform access controls. Upload your own copy of the video instead.",
      );
      return;
    }
    if (/drive\.google\.com|docs\.google\.com/i.test(host)) {
      setNotice(
        "Google Drive import needs an OAuth connection, which is not configured in this build. Download the file and upload it instead.",
      );
      return;
    }
    setNotice(null);
    router.push(`/dashboard/create?url=${encodeURIComponent(value)}`);
  }

  return (
    <div className="w-full max-w-2xl">
      <form
        onSubmit={submit}
        className="flex flex-col gap-2 rounded-2xl border border-line bg-panel/90 p-2 shadow-[0_20px_60px_-30px_var(--shadow-strong)] backdrop-blur sm:flex-row sm:items-center sm:rounded-full sm:p-1.5"
      >
        <div className="flex flex-1 items-center gap-2 px-3 py-2 sm:py-0">
          <Link2 size={17} className="shrink-0 text-muted" />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Paste your video link here..."
            className="w-full bg-transparent text-sm text-mist outline-none placeholder:text-muted/70"
            aria-label="Video URL"
          />
        </div>
        <button type="submit" className="btn btn-primary sm:rounded-full">
          Generate AI Clips
          <ArrowRight size={16} />
        </button>
      </form>
      {notice && (
        <p className="mt-2 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
          {notice}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <button
          type="button"
          onClick={() => router.push("/dashboard/create?tab=upload")}
          className="inline-flex items-center gap-1.5 font-semibold text-mist transition hover:text-violet-soft"
        >
          <Upload size={14} /> Upload a Video
        </button>
        <span className="hidden sm:inline" aria-hidden>
          ·
        </span>
        <span>MP4, MOV, WebM · up to 500 MB · direct video links</span>
      </div>
    </div>
  );
}
