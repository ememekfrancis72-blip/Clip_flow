"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  Loader2,
  Mic,
  Play,
  Pause,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";

type Voice = {
  id: string;
  provider: string;
  name: string;
  gender: string;
  languages: string[];
  accent: string | null;
  styles: string[];
  description: string;
  category: string;
  previewAvailable: boolean;
};
type ProviderGroup = {
  capabilities: {
    provider: string;
    label: string;
    configured: boolean;
    enabled: boolean;
    missingEnv: string[];
    supportsSpeed: boolean;
    supportsStyles: boolean;
    languages: string[];
    notes: string;
  };
  voices: Voice[];
  error?: string;
};
type Segment = {
  id: string;
  idx: number;
  text: string;
  translated_text: string;
  start_sec: number | null;
  end_sec: number | null;
  audio_key: string | null;
  audio_duration: number;
  status: string;
  error: string | null;
};
type Voiceover = {
  id: string;
  mode: string;
  title: string;
  script: string;
  translated_script: string;
  source_language: string | null;
  language: string;
  voice_style: string;
  provider: string | null;
  voice_id: string | null;
  voice_name: string | null;
  speed: number;
  settings: string;
  audio_key: string | null;
  audio_duration: number;
  dubbed_video_key: string | null;
  status: string;
  stage: string;
  progress: number;
  error: string | null;
  credits_charged: number;
  created_at: string;
};

const MODES = [
  { id: "narrator", label: "AI Narrator", hint: "Turn any script into speech" },
  { id: "explainer", label: "AI Video Explainer", hint: "Narrate what happens in a video" },
  { id: "dub", label: "AI Dubbing", hint: "Translate and re-voice a video" },
] as const;

const STYLES = [
  { id: "natural", label: "Natural" },
  { id: "conversational", label: "Conversational" },
  { id: "professional", label: "Professional" },
  { id: "friendly", label: "Friendly" },
  { id: "energetic", label: "Energetic" },
  { id: "calm", label: "Calm" },
  { id: "deep", label: "Deep" },
  { id: "storytelling", label: "Storytelling" },
  { id: "news", label: "News presenter" },
  { id: "documentary", label: "Documentary narrator" },
];

const PRESETS = [
  { id: "engage", label: "Engaging introduction" },
  { id: "explain_video", label: "Explain what happens in this video" },
  { id: "shorts", label: "YouTube Shorts narration" },
  { id: "entertaining", label: "Entertaining narration" },
  { id: "documentary", label: "Documentary-style narration" },
  { id: "conversational", label: "Natural and conversational" },
  { id: "product", label: "Professional product explanation" },
  { id: "educational", label: "Educational narration" },
  { id: "suspense", label: "Suspenseful storytelling" },
];

const EXPLAINER_STYLES = [
  "storytelling",
  "documentary",
  "casual commentary",
  "educational",
  "professional",
  "exciting and energetic",
  "cinematic",
  "social media narration",
  "product explanation",
];

const COMMON_LANGS = [
  "en", "en-NG", "fr", "es", "pt", "de", "it", "ar", "hi", "ja", "ko", "zh",
  "nl", "pl", "ru", "tr", "vi", "id", "th", "yo", "ig", "ha",
];

export function VoiceoverStudio(props: {
  projectId?: string | null;
  clipId?: string | null;
  onAddToTimeline?: (payload: { voiceoverId: string; audioKey: string; url: string; duration: number; volume?: number; startSec?: number }) => void;
  compact?: boolean;
}) {
  const { projectId: initialProjectId, clipId: initialClipId, onAddToTimeline, compact } = props;
  const [mode, setMode] = useState<"narrator" | "explainer" | "dub">("narrator");
  const [projectId, setProjectId] = useState(initialProjectId ?? "");
  const [clipId, setClipId] = useState(initialClipId ?? "");
  const [script, setScript] = useState("");
  const [title, setTitle] = useState("");
  const [provider, setProvider] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [language, setLanguage] = useState("en");
  const [style, setStyle] = useState("natural");
  const [speed, setSpeed] = useState(1);
  const [explainerStyle, setExplainerStyle] = useState("documentary");
  const [tone, setTone] = useState("");
  const [audience, setAudience] = useState("");
  const [durationSec, setDurationSec] = useState(45);
  const [preset, setPreset] = useState("engage");
  const [instructions, setInstructions] = useState("");
  const [topic, setTopic] = useState("");
  const [dubTarget, setDubTarget] = useState("fr");
  const [originalVolume, setOriginalVolume] = useState(0.15);
  const [speechVolume, setSpeechVolume] = useState(1);
  const [keepOriginal, setKeepOriginal] = useState(true);
  const [ducking, setDucking] = useState(false);
  const [musicKey, setMusicKey] = useState<string | null>(null);
  const [musicVolume, setMusicVolume] = useState(0.18);
  const [musicUploading, setMusicUploading] = useState(false);
  const [musicName, setMusicName] = useState<string | null>(null);

  const [providers, setProviders] = useState<ProviderGroup[]>([]);
  const [providerSummary, setProviderSummary] = useState<{ configured: string[]; defaultProvider: string } | null>(null);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [voiceSearch, setVoiceSearch] = useState("");
  const [genderFilter, setGenderFilter] = useState("all");
  const [favSet, setFavSet] = useState<Set<string>>(new Set());

  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [voiceover, setVoiceover] = useState<Voiceover | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [estimate, setEstimate] = useState<{ estimatedSeconds: number; credits: number; available: number; allowed: boolean; error?: string; monthlyCharactersUsed: number; monthlyCharactersLimit: number } | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadVoices = useCallback(async () => {
    setLoadingVoices(true);
    try {
      const res = await fetch("/api/voice/voices", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load voices.");
      setProviders(json.providers ?? []);
      // default provider
      const sumRes = await fetch("/api/voice/providers", { cache: "no-store" });
      const sumJson = await sumRes.json();
      if (sumRes.ok) {
        setProviderSummary({ configured: sumJson.configured, defaultProvider: sumJson.defaultProvider });
        if (!provider) setProvider(sumJson.defaultProvider || (json.providers?.[0]?.capabilities?.provider ?? ""));
      }
      const favRes = await fetch("/api/voice/favourites", { cache: "no-store" });
      const favJson = await favRes.json();
      if (favRes.ok) {
        setFavSet(new Set((favJson.favourites ?? []).map((f: { provider: string; voice_id: string }) => `${f.provider}:${f.voice_id}`)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load voices.");
    } finally {
      setLoadingVoices(false);
    }
  }, [provider]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadVoices();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadVoices]);

  useEffect(() => {
    if (provider && !voiceId) {
      const group = providers.find((p) => p.capabilities.provider === provider);
      if (group?.voices?.length) {
        const pref = group.voices[0];
        const timer = setTimeout(() => {
          setVoiceId(pref.id);
          setLanguage(pref.languages?.[0] ?? "en");
        }, 0);
        return () => clearTimeout(timer);
      }
    }
  }, [provider, providers, voiceId]);

  const selectedVoice = providers.flatMap((p) => p.voices).find((v) => v.provider === provider && v.id === voiceId) ?? null;
  const availableLanguages = selectedVoice?.languages ?? (providers.find((p) => p.capabilities.provider === provider)?.capabilities.languages ?? []);

  const filteredVoices = providers
    .filter((p) => !provider || p.capabilities.provider === provider)
    .flatMap((p) => p.voices)
    .filter((v) => {
      if (voiceSearch && !`${v.name} ${v.description} ${v.accent ?? ""}`.toLowerCase().includes(voiceSearch.toLowerCase())) return false;
      if (genderFilter !== "all" && v.gender !== genderFilter) return false;
      if (language && !v.languages.includes(language) && !v.languages.some((l) => l.split("-")[0] === language.split("-")[0])) return false;
      return true;
    });

  async function refreshEstimate() {
    setError(null);
    try {
      const res = await fetch("/api/voice/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, script, seconds: undefined, speed, characters: script.length }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Estimate failed.");
      setEstimate(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Estimate failed.");
    }
  }

  useEffect(() => {
    if (!script.trim()) {
      const timer = setTimeout(() => setEstimate(null), 0);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => {
      void refreshEstimate();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [script, mode, speed]);

  async function generateScript(kind: "narrator" | "explainer") {
    setError(null);
    setGenerating(true);
    try {
      const body: Record<string, unknown> = {
        mode: kind,
        projectId: projectId || null,
        clipId: clipId || null,
        language,
        durationSec,
        tone,
        audience,
        instructions,
      };
      if (kind === "narrator") {
        body.topic = topic || script;
        body.preset = preset;
      } else {
        body.style = explainerStyle;
      }
      const res = await fetch("/api/voice/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Script generation failed.");
      setScript(json.script ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Script generation failed.");
    } finally {
      setGenerating(false);
    }
  }

  async function generateVoice() {
    if (!provider || !voiceId) {
      setError("Choose a provider and voice first.");
      return;
    }
    if (mode !== "dub" && !script.trim()) {
      setError("Write or generate a script first.");
      return;
    }
    setError(null);
    setGenerating(true);
    setProgress(0);
    setStage("Queued");
    try {
      const idem = `vo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const body: Record<string, unknown> = {
        mode,
        title: title || undefined,
        script: mode === "dub" ? "" : script,
        projectId: projectId || null,
        clipId: clipId || null,
        provider,
        voiceId,
        language,
        style,
        speed,
        idempotencyKey: idem,
        settings: {
          originalVolume,
          speechVolume,
          keepOriginal,
          ducking,
          musicKey: musicKey ?? undefined,
          musicVolume,
        },
      };
      if (mode === "dub") body.language = dubTarget;
      const res = await fetch("/api/voiceovers", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not start generation.");
      const vo = json.voiceover as Voiceover;
      setVoiceover(vo);
      // Poll.
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        try {
          const r = await fetch(`/api/voiceovers/${vo.id}`, { cache: "no-store" });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error ?? "Poll failed.");
          const v = j.voiceover as Voiceover;
          setVoiceover(v);
          setSegments(j.segments ?? []);
          setProgress(v.progress ?? 0);
          setStage(v.stage ?? "");
          if (v.status === "completed" || v.status === "failed") {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
            setGenerating(false);
            if (v.status === "completed" && v.audio_key) {
              fetch(`/api/voice/audio-url?key=${encodeURIComponent(v.audio_key)}`)
                .then((r) => r.json())
                .then((j) => { if (j.url) setAudioUrl(j.url); })
                .catch(() => {});
              setAudioDuration(v.audio_duration ?? 0);
            }
            if (v.status === "failed") setError(v.error ?? "Generation failed.");
          }
        } catch (e) {
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          setGenerating(false);
          setError(e instanceof Error ? e.message : "Poll failed.");
        }
      }, 1500);
    } catch (e) {
      setGenerating(false);
      setError(e instanceof Error ? e.message : "Could not start generation.");
    }
  }

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  // Waveform drawing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !audioUrl) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(audioUrl);
        const buf = await res.arrayBuffer();
        const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (cancelled) return;
        const data = decoded.getChannelData(0);
        const width = canvas.width;
        const height = canvas.height;
        const c = canvas.getContext("2d");
        if (!c) return;
        c.clearRect(0, 0, width, height);
        const step = Math.ceil(data.length / width);
        const amp = height / 2;
        c.fillStyle = "#7c3aed";
        for (let i = 0; i < width; i++) {
          let min = 1.0;
          let max = -1.0;
          for (let j = 0; j < step; j++) {
            const datum = data[i * step + j];
            if (datum < min) min = datum;
            if (datum > max) max = datum;
          }
          c.fillRect(i, (1 + min) * amp, 1, Math.max(1, (max - min) * amp));
        }
        ctx.close();
      } catch {
        /* waveform optional */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [audioUrl]);

  async function togglePlay() {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      await a.play();
      setPlaying(true);
    }
  }

  async function regenerateSeg(seg: Segment) {
    if (!voiceover) return;
    setError(null);
    try {
      const res = await fetch(`/api/voiceovers/${voiceover.id}/segments/${seg.id}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: seg.text, translatedText: seg.translated_text }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Regeneration failed.");
      setSegments(json.segments ?? []);
      setVoiceover(json.voiceover ?? voiceover);
      if (json.voiceover?.audio_key) {
        fetch(`/api/voice/audio-url?key=${encodeURIComponent(json.voiceover.audio_key)}`)
          .then((r) => r.json())
          .then((j) => { if (j.url) setAudioUrl(j.url); })
          .catch(() => {});
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Regeneration failed.");
    }
  }

  async function uploadMusic(file: File) {
    setMusicUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/voice/music", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Music upload failed.");
      setMusicKey(json.key);
      setMusicName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Music upload failed.");
    } finally {
      setMusicUploading(false);
    }
  }

  async function addToTimeline() {
    if (!voiceover?.audio_key) return;
    const res = await fetch(`/api/voice/audio-url?key=${encodeURIComponent(voiceover.audio_key)}`);
    const j = await res.json();
    if (!j.url) return;
    onAddToTimeline?.({
      voiceoverId: voiceover.id,
      audioKey: voiceover.audio_key,
      url: j.url,
      duration: voiceover.audio_duration,
      volume: speechVolume,
      startSec: 0,
    });
  }

  async function downloadAudio() {
    if (!voiceover?.audio_key) return;
    const res = await fetch(`/api/voice/audio-url?key=${encodeURIComponent(voiceover.audio_key)}`);
    const j = await res.json();
    if (j.url) window.open(j.url, "_blank");
  }

  function downloadCaptions() {
    if (!voiceover?.id) return;
    window.open(`/api/voiceovers/${voiceover.id}/captions?format=srt`, "_blank");
  }

  async function exportDubbed() {
    if (!voiceover) return;
    setError(null);
    setGenerating(true);
    setStage("Exporting video");
    try {
      const res = await fetch(`/api/voiceovers/${voiceover.id}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Export failed.");
      window.open(json.url, "_blank");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setGenerating(false);
    }
  }

  function toggleFavourite(v: Voice) {
    const key = `${v.provider}:${v.id}`;
    const next = new Set(favSet);
    const fav = !next.has(key);
    if (fav) next.add(key);
    else next.delete(key);
    setFavSet(next);
    fetch("/api/voice/favourites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: v.provider, voiceId: v.id, favourite: fav }),
    }).catch(() => {});
  }

  const needsConfig = providers.filter((p) => p.capabilities.configured && p.capabilities.enabled).length === 0;

  return (
    <div className={`space-y-5 ${compact ? "" : ""}`}>
      {/* Mode selector */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {MODES.map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            className={`rounded-xl border p-3 text-left transition ${
              mode === m.id ? "border-violet-500 bg-violet-500/10" : "border-white/10 hover:border-white/20"
            }`}
          >
            <div className="font-medium">{m.label}</div>
            <div className="text-xs text-muted">{m.hint}</div>
          </button>
        ))}
      </div>

      {needsConfig && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          No voice provider is configured on the server yet. Add <code>ELEVENLABS_API_KEY</code>, <code>OPENAI_API_KEY</code> or
          <code> GOOGLE_CLOUD_TTS_CREDENTIALS</code> in your hosting environment, then refresh.
        </div>
      )}

      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</div>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Left: script + generation controls */}
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Script</h3>
              <span className="text-xs text-muted">
                {script.length} chars · {script.trim() ? script.trim().split(/\s+/).length : 0} words
              </span>
            </div>
            <textarea
              value={script}
              onChange={(e) => setScript(e.target.value)}
              placeholder={mode === "explainer" ? "Generate an explainer script from your video, or write one here…" : "Write or paste your narration script here…"}
              className="h-48 w-full resize-y rounded-lg border border-white/10 bg-black/30 p-3 text-sm"
            />
            {mode !== "dub" && (
              <div className="mt-3 space-y-2">
                <details className="rounded-lg border border-white/10 p-2">
                  <summary className="cursor-pointer text-xs font-medium text-muted">AI script generator</summary>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Topic or context" value={topic} onChange={(e) => setTopic(e.target.value)} />
                    <select className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={preset} onChange={(e) => setPreset(e.target.value)}>
                      {PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Tone (optional)" value={tone} onChange={(e) => setTone(e.target.value)} />
                    <input className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Target audience (optional)" value={audience} onChange={(e) => setAudience(e.target.value)} />
                    <input type="number" min={10} max={600} className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={durationSec} onChange={(e) => setDurationSec(Number(e.target.value))} />
                    {mode === "explainer" && (
                      <select className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={explainerStyle} onChange={(e) => setExplainerStyle(e.target.value)}>
                        {EXPLAINER_STYLES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    )}
                    <textarea className="sm:col-span-2 rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Additional instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
                  </div>
                  <button
                    onClick={() => generateScript(mode === "explainer" ? "explainer" : "narrator")}
                    disabled={generating}
                    className="mt-2 flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {generating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                    Generate script
                  </button>
                </details>
              </div>
            )}
          </div>

          {mode === "dub" && (
            <div className="rounded-xl border border-white/10 p-4 space-y-3">
              <h3 className="text-sm font-semibold">Dubbing controls</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="text-xs text-muted">
                  Target language
                  <select className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={dubTarget} onChange={(e) => setDubTarget(e.target.value)}>
                    {COMMON_LANGS.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-muted">
                  Original audio volume
                  <input type="range" min={0} max={1} step={0.05} value={originalVolume} onChange={(e) => setOriginalVolume(Number(e.target.value))} className="mt-2 w-full" />
                </label>
                <label className="text-xs text-muted">
                  Translated speech volume
                  <input type="range" min={0} max={2} step={0.05} value={speechVolume} onChange={(e) => setSpeechVolume(Number(e.target.value))} className="mt-2 w-full" />
                </label>
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} />
                  Keep original background audio
                </label>
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={ducking} onChange={(e) => setDucking(e.target.checked)} />
                  Duck original audio while speaking
                </label>
              </div>
              <p className="text-xs text-muted">
                ClipFlow will extract the original audio, transcribe it, translate it and generate new speech. Keep the original audio on for a mix, or turn it off to replace speech.
              </p>
            </div>
          )}

          <div className="rounded-xl border border-white/10 p-4 space-y-3">
            <h3 className="text-sm font-semibold">Voice settings</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-muted">
                Provider
                <select className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={provider} onChange={(e) => { setProvider(e.target.value); setVoiceId(""); }}>
                  {providers.map((p) => (
                    <option key={p.capabilities.provider} value={p.capabilities.provider} disabled={!p.capabilities.configured || !p.capabilities.enabled}>
                      {p.capabilities.label} {p.capabilities.configured ? "" : "(not configured)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-muted">
                Language
                <select className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {(availableLanguages.length ? availableLanguages : COMMON_LANGS).map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-muted">
                Style
                <select className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={style} onChange={(e) => setStyle(e.target.value)}>
                  {STYLES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-muted">
                Speed: {speed.toFixed(2)}x
                <input type="range" min={0.5} max={2} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="mt-2 w-full" />
              </label>
            </div>
            <div className="space-y-2 rounded-lg border border-white/10 p-2">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Background music (optional)</span>
                {musicKey && (
                  <button
                    type="button"
                    onClick={() => { setMusicKey(null); setMusicName(null); }}
                    className="text-red-300 hover:text-red-200"
                  >
                    Remove
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <label className="flex-1 cursor-pointer rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-xs text-muted hover:border-white/20">
                  {musicUploading ? "Uploading…" : musicName ? musicName : "Choose music file"}
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    disabled={musicUploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadMusic(f);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              <label className="text-xs text-muted">
                Music volume: {musicVolume.toFixed(2)}
                <input type="range" min={0} max={1} step={0.01} value={musicVolume} onChange={(e) => setMusicVolume(Number(e.target.value))} className="mt-1 w-full" disabled={!musicKey} />
              </label>
            </div>
            <input className="w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={generateVoice}
              disabled={generating || needsConfig}
              className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
              Generate voice
            </button>
            {estimate && (
              <span className="text-xs text-muted">
                Est. {estimate.estimatedSeconds}s · {estimate.credits} credits · {estimate.available} available
                {estimate.error ? ` · ${estimate.error}` : ""}
              </span>
            )}
          </div>

          {(projectId || clipId) && (
            <div className="text-xs text-muted">
              Source: {clipId ? `clip ${clipId.slice(0, 8)}` : projectId ? `project ${projectId.slice(0, 8)}` : "none"}
            </div>
          )}
          {!initialProjectId && !initialClipId && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Project ID (optional)" value={projectId} onChange={(e) => setProjectId(e.target.value)} />
              <input className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" placeholder="Clip ID (optional)" value={clipId} onChange={(e) => setClipId(e.target.value)} />
            </div>
          )}
        </div>

        {/* Right: voice library + preview */}
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Voice library</h3>
              <button onClick={loadVoices} className="text-muted hover:text-white">
                <RefreshCw className={`h-3.5 w-3.5 ${loadingVoices ? "animate-spin" : ""}`} />
              </button>
            </div>
            <div className="mb-2 flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted" />
                <input className="w-full rounded-lg border border-white/10 bg-black/30 py-2 pl-7 pr-2 text-xs" placeholder="Search voices" value={voiceSearch} onChange={(e) => setVoiceSearch(e.target.value)} />
              </div>
              <select className="rounded-lg border border-white/10 bg-black/30 p-2 text-xs" value={genderFilter} onChange={(e) => setGenderFilter(e.target.value)}>
                <option value="all">All</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="neutral">Neutral</option>
              </select>
            </div>
            <div className="max-h-72 overflow-y-auto space-y-1">
              {filteredVoices.length === 0 && <p className="text-xs text-muted">No voices match. {loadingVoices ? "Loading…" : ""}</p>}
              {filteredVoices.map((v) => (
                <button
                  key={`${v.provider}:${v.id}`}
                  onClick={() => {
                    setProvider(v.provider);
                    setVoiceId(v.id);
                    if (v.languages?.length) setLanguage(v.languages[0]);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg border p-2 text-left text-xs ${
                    provider === v.provider && voiceId === v.id ? "border-violet-500 bg-violet-500/10" : "border-white/5 hover:border-white/15"
                  }`}
                >
                  <div>
                    <div className="font-medium">{v.name}</div>
                    <div className="text-muted">
                      {v.gender} · {v.provider} · {v.languages.slice(0, 3).join(", ")}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        fetch(`/api/voice/preview?provider=${encodeURIComponent(v.provider)}&voiceId=${encodeURIComponent(v.id)}`)
                          .then((r) => r.json())
                          .then((j) => {
                            if (j.url) {
                              const a = new Audio(j.url);
                              a.play().catch(() => {});
                            }
                          })
                          .catch(() => {});
                      }}
                      className="rounded p-1 text-muted hover:text-white"
                      title="Preview"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFavourite(v);
                      }}
                      className={`rounded p-1 ${favSet.has(`${v.provider}:${v.id}`) ? "text-amber-400" : "text-muted hover:text-white"}`}
                      title="Favourite"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Generation progress */}
          {voiceover && (
            <div className="rounded-xl border border-white/10 p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">{voiceover.title || voiceover.id.slice(0, 8)}</span>
                <span className="text-muted">{voiceover.status}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded bg-white/10">
                <div className="h-full bg-violet-500 transition-all" style={{ width: `${voiceover.progress ?? progress}%` }} />
              </div>
              <div className="text-xs text-muted">{voiceover.stage || stage}</div>
              {voiceover.error && <div className="text-xs text-red-300">{voiceover.error}</div>}
            </div>
          )}

          {/* Audio preview */}
          {audioUrl && (
            <div className="rounded-xl border border-white/10 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Preview</h3>
                <span className="text-xs text-muted">{audioDuration.toFixed(1)}s</span>
              </div>
              <canvas ref={canvasRef} width={400} height={60} className="h-16 w-full rounded bg-black/30" />
              <audio ref={audioRef} src={audioUrl} onEnded={() => setPlaying(false)} className="w-full" controls />
              <div className="flex flex-wrap gap-2">
                <button onClick={togglePlay} className="flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs">
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {playing ? "Pause" : "Play"}
                </button>
                <button onClick={downloadAudio} className="flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs">
                  <Download className="h-3.5 w-3.5" /> Download
                </button>
                <button onClick={downloadCaptions} className="flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs">
                  <Download className="h-3.5 w-3.5" /> Captions
                </button>
                {onAddToTimeline && (
                  <button onClick={addToTimeline} className="flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white">
                    <Plus className="h-3.5 w-3.5" /> Add to timeline
                  </button>
                )}
                {mode === "dub" && (
                  <button onClick={exportDubbed} disabled={generating} className="flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs">
                    <Download className="h-3.5 w-3.5" /> Export dubbed video
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Segments */}
          {segments.length > 0 && (
            <div className="rounded-xl border border-white/10 p-4 space-y-2">
              <h3 className="text-sm font-semibold">Segments</h3>
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {segments.map((seg) => (
                  <div key={seg.id} className="rounded-lg border border-white/5 p-2 text-xs">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-muted">#{seg.idx + 1} · {seg.audio_duration.toFixed(1)}s · {seg.status}</span>
                      <button onClick={() => regenerateSeg(seg)} className="text-violet-300 hover:text-white">
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <textarea
                      value={seg.text}
                      onChange={(e) => {
                        const next = segments.map((s) => (s.id === seg.id ? { ...s, text: e.target.value } : s));
                        setSegments(next);
                      }}
                      className="w-full rounded border border-white/10 bg-black/30 p-1.5"
                      rows={2}
                    />
                    {mode === "dub" && (
                      <textarea
                        value={seg.translated_text}
                        onChange={(e) => {
                          const next = segments.map((s) => (s.id === seg.id ? { ...s, translated_text: e.target.value } : s));
                          setSegments(next);
                        }}
                        className="mt-1 w-full rounded border border-white/10 bg-black/30 p-1.5"
                        rows={2}
                      />
                    )}
                    {seg.error && <div className="mt-1 text-red-300">{seg.error}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
