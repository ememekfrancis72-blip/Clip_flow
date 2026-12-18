"use client";

import { useRouter } from "next/navigation";
import { useState, type PointerEvent } from "react";
import { ArrowRight, Link2, Upload } from "lucide-react";
import { cleanPastedUrl, detectSource } from "@/lib/providers/registry";

function trackGlass(event: PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  const rect = el.getBoundingClientRect();
  el.style.setProperty("--glass-x", `${event.clientX - rect.left}px`);
  el.style.setProperty("--glass-y", `${event.clientY - rect.top}px`);
  el.style.setProperty("--glass-glow", "0.95");
  el.style.setProperty("--glass-shift", "0%");
}

function restGlass(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.setProperty("--glass-glow", "0.5");
  event.currentTarget.style.setProperty("--glass-shift", "115%");
}

export function HeroForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = cleanPastedUrl(url);
    if (!value) {
      router.push("/dashboard/create");
      return;
    }
    const detected = detectSource(value);
    if (!detected.ok) {
      setNotice(detected.error);
      return;
    }
    setNotice(null);
    router.push(`/dashboard/create?tab=link&url=${encodeURIComponent(value)}`);
  }

  return (
    <div className="w-full max-w-2xl">
      <form
        onSubmit={submit}
        onPointerMove={trackGlass}
        onPointerLeave={restGlass}
        className="liquid-glass flex flex-col gap-2 overflow-hidden rounded-2xl p-2 sm:flex-row sm:items-center sm:rounded-full sm:p-1.5"
      >
        <div className="flex flex-1 items-center gap-2 px-3 py-2 sm:py-0">
          <Link2 size={17} className="shrink-0 text-muted" />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onPaste={(e) => {
              const text = e.clipboardData?.getData("text");
              if (text) {
                e.preventDefault();
                setUrl(cleanPastedUrl(text));
                setNotice(null);
              }
            }}
            type="text"
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste your video link here..."
            className="w-full bg-transparent text-base text-mist outline-none placeholder:text-muted sm:text-sm"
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
        <span>MP4, MOV, WebM · up to 500 MB · platform links and direct video links</span>
      </div>
    </div>
  );
}
