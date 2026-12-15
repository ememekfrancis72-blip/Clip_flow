"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  Sparkles,
  Wand2,
  Check,
  X,
  Play,
  Download,
} from "lucide-react";
import { Badge, EmptyState, ProgressBar, cx } from "./ui";
import { CreditConfirm } from "./credit-estimator";
import { useToast } from "./toast";

type Candidate = {
  id: string;
  start: number;
  end: number;
  title: string;
  description: string;
  reason: string;
  promptMatch: number;
  engagement: number;
  emotional: number;
  storytelling: number;
  hook: number;
  context: number;
  visual: number;
  overall: number;
  selected: boolean;
  clipId: string | null;
};

type Analysis = {
  id: string;
  projectId: string;
  prompt: string;
  settings: Record<string, unknown>;
  status: string;
  stage: string;
  progress: number;
  error: string | null;
  model: string | null;
  tokenUsage: number;
  costEstimate: number;
};

const CATEGORIES = ["Funny", "Viral Potential", "Hype", "Controversial", "Emotional", "Motivational", "Educational", "Interesting Facts", "Storytelling", "Reactions", "Debates", "Gaming Highlights"];

const DURATIONS = [
  { id: "15-30", label: "15–30s" },
  { id: "30-60", label: "30–60s" },
  { id: "60-90", label: "60–90s" },
  { id: "90-180", label: "90–180s" },
];

const PREFS = [
  { id: "balanced", label: "Balanced" },
  { id: "relevance", label: "Most relevant" },
  { id: "engagement", label: "Highest engagement" },
  { id: "storytelling", label: "Best storytelling" },
  { id: "entertainment", label: "Most entertaining" },
];

function fmt(s: number) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

export function AiClipPanel({ projectId, initialPrompt }: { projectId: string; initialPrompt?: string | null }) {
  const toast = useToast();
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [cats, setCats] = useState<string[]>([]);
  const [duration, setDuration] = useState("30-60");
  const [count, setCount] = useState(5);
  const [pref, setPref] = useState("balanced");
  const [aspect, setAspect] = useState("9:16");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [generating, setGenerating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [costInfo, setCostInfo] = useState<{ cost: number; available: number } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const poll = useCallback(async (id: string) => {
    const res = await fetch(`/api/ai/analysis/${id}`);
    if (!res.ok) return;
    const data = (await res.json()) as { analysis: Analysis; candidates: Candidate[] };
    setAnalysis(data.analysis);
    setCandidates(data.candidates);
  }, []);

  // Load any pre-computed analysis for this project (e.g. from a prompt supplied
  // at creation time).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/ai/analysis?projectId=${encodeURIComponent(projectId)}`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { analysis: Analysis | null; candidates: Candidate[] };
        if (data.analysis && !cancelled) {
          setAnalysis(data.analysis);
          setCandidates(data.candidates ?? []);
          if (data.analysis.prompt) setPrompt(data.analysis.prompt);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  useEffect(() => {
    if (!analysis || analysis.status === "completed" || analysis.status === "failed") return;
    const t = setInterval(() => poll(analysis.id), 2000);
    return () => clearInterval(t);
  }, [analysis, poll]);

  async function run() {
    const fullPrompt = [prompt.trim(), cats.length ? `Focus on: ${cats.join(", ")}.` : ""].filter(Boolean).join(" ").trim();
    if (!fullPrompt) {
      toast.push({ title: "Describe what you want", description: "Enter a prompt or pick a category.", tone: "info" });
      return;
    }
    setBusy(true);
    setAnalysis(null);
    setCandidates([]);
    try {
      const res = await fetch("/api/ai/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          prompt: fullPrompt,
          durationRange: duration,
          clipCount: count,
          selectionPreference: pref,
          aspectRatio: aspect,
          quickCategories: cats,
        }),
      });
      const data = (await res.json()) as { analysisId?: string; jobId?: string; error?: string };
      if (!res.ok || !data.analysisId) throw new Error(data.error || "Could not start analysis.");
      await poll(data.analysisId);
    } catch (e) {
      toast.push({ title: "Analysis failed to start", description: e instanceof Error ? e.message : "Error", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  function toggleCat(c: string) {
    setCats((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  }

  async function updateTimes(id: string, start: number, end: number) {
    if (!analysis) return;
    await fetch(`/api/ai/analysis/${analysis.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId: id, start, end }),
    });
    setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, start, end } : c)));
  }

  async function toggleSelect(id: string) {
    if (!analysis) return;
    await fetch(`/api/ai/analysis/${analysis.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId: id }),
    });
    setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, selected: !c.selected } : c)));
  }

  async function selectAll(v: boolean) {
    if (!analysis) return;
    await fetch(`/api/ai/analysis/${analysis.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ selectAll: v }),
    });
    setCandidates((prev) => prev.map((c) => ({ ...c, selected: v })));
  }

  // Backend-priced estimate for the selected clips (never calculated in the browser).
  useEffect(() => {
    if (!analysis || analysis.status !== "completed") return;
    const selected = candidates.filter((c) => c.selected);
    if (!selected.length) {
      const clear = setTimeout(() => setCostInfo(null), 0);
      return () => clearTimeout(clear);
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/credits/estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clips: selected.map((c) => ({ durationSec: Math.max(1, c.end - c.start) })) }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          total?: number;
          wallet?: { available?: number };
        };
        if (!cancelled && res.ok && typeof data.total === "number") {
          setCostInfo({ cost: data.total, available: data.wallet?.available ?? 0 });
        }
      } catch {
        /* the confirm step still validates on the server */
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [analysis, candidates]);

  function generate() {
    if (!analysis) return;
    const selected = candidates.filter((c) => c.selected);
    if (!selected.length) {
      toast.push({ title: "Select at least one moment", tone: "info" });
      return;
    }
    setConfirmOpen(true);
  }

  async function confirmGenerate() {
    if (!analysis) return;
    const selected = candidates.filter((c) => c.selected);
    if (!selected.length) return;
    setGenerating(true);
    try {
      const key =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const res = await fetch(`/api/ai/analysis/${analysis.id}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      });
      const data = (await res.json()) as {
        created?: string[];
        errors?: string[];
        total?: number;
        cost?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Generation failed.");
      toast.push({
        title: "Clips queued",
        description: `${data.created?.length ?? 0} of ${data.total ?? 0} clip(s) queued · ${data.cost ?? 0} credits reserved.`,
        tone: "success",
      });
      setConfirmOpen(false);
      window.location.reload();
    } catch (e) {
      toast.push({ title: "Generation failed", description: e instanceof Error ? e.message : "Error", tone: "error" });
    } finally {
      setGenerating(false);
    }
  }

  const isRunning = analysis && analysis.status !== "completed" && analysis.status !== "failed";

  return (
    <div className="card mt-6 p-5">
      <div className="flex items-center gap-2">
        <Sparkles size={18} className="text-violet" />
        <h2 className="text-lg font-semibold">Tell AI what to clip</h2>
        <Badge tone="violet">AI</Badge>
      </div>
      <p className="mt-1 text-xs text-muted">
        Describe the moments you want in plain language. The AI analyses the whole video and ranks the best sections.
      </p>

      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder='Describe the moments you want to find... e.g. "Find the funniest moments, unexpected reactions and hilarious conversations."'
        rows={3}
        className="mt-4 w-full rounded-xl border border-line bg-panel-2 px-4 py-3 text-sm text-mist placeholder:text-muted/60 focus:border-violet focus:outline-none"
      />

      <div className="mt-3 flex flex-wrap gap-2">
        {CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => toggleCat(c)}
            className={cx(
              "rounded-full border px-3 py-1 text-xs font-medium transition",
              cats.includes(c) ? "border-violet bg-violet/15 text-violet" : "border-line text-muted hover:text-mist",
            )}
          >
            {c}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={() => setShowAdvanced((v) => !v)}
        className="mt-4 flex items-center gap-1 text-xs font-medium text-muted hover:text-mist"
      >
        <Wand2 size={13} /> {showAdvanced ? "Hide" : "Show"} clip settings
      </button>

      {showAdvanced && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs text-muted">
            Clip duration
            <select value={duration} onChange={(e) => setDuration(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-sm text-mist">
              {DURATIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted">
            Number of clips
            <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-sm text-mist">
              {[3, 5, 10, 15].map((n) => <option key={n} value={n}>{n} clips</option>)}
              <option value={999}>Find all</option>
            </select>
          </label>
          <label className="text-xs text-muted">
            Selection preference
            <select value={pref} onChange={(e) => setPref(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-sm text-mist">
              {PREFS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted">
            Output format
            <select value={aspect} onChange={(e) => setAspect(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-sm text-mist">
              <option value="9:16">9:16 Vertical</option>
              <option value="16:9">16:9 Landscape</option>
              <option value="1:1">1:1 Square</option>
              <option value="4:5">4:5 Portrait</option>
            </select>
          </label>
        </div>
      )}

      <button
        type="button"
        onClick={run}
        disabled={busy || !!isRunning}
        className="mt-4 inline-flex items-center gap-2 rounded-xl bg-violet px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-violet/90 disabled:opacity-50"
      >
        {busy || isRunning ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
        {isRunning ? "Analysing…" : "Find Moments"}
      </button>

      {analysis && (
        <div className="mt-5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>{analysis.stage.replace(/_/g, " ")}</span>
            <span>{analysis.progress}%</span>
          </div>
          <ProgressBar value={analysis.progress} className="mt-1" />
          {isRunning && (
            <div className="timeline-track mt-3 h-6 w-full rounded-lg border border-line/70 bg-panel-2/40">
              <span className="timeline-scan" />
              <div className="absolute inset-0 flex items-center px-2 text-[0.62rem] text-muted">
                {analysis.stage.replace(/_/g, " ")} · scanning transcript…
              </div>
            </div>
          )}
          {analysis.error && (
            <div className="mt-2 rounded-lg border border-red-400/30 bg-red-400/10 p-2 text-xs text-red-200">{analysis.error}</div>
          )}
          {analysis.status === "completed" && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>{candidates.length} moments found</span>
              {analysis.model && <span>Model: {analysis.model}</span>}
              <span>Tokens: {analysis.tokenUsage.toLocaleString()}</span>
              <span>Est. cost: ${analysis.costEstimate.toFixed(4)}</span>
            </div>
          )}
        </div>
      )}

      {analysis?.status === "completed" && candidates.length > 0 && (
        <div className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold">Your AI-selected moments</h3>
            <div className="flex gap-2">
              <button type="button" onClick={() => selectAll(true)} className="text-xs text-muted hover:text-mist">Select all</button>
              <button type="button" onClick={() => selectAll(false)} className="text-xs text-muted hover:text-mist">Clear</button>
            </div>
          </div>
          <div className="mt-3 grid gap-3">
            {candidates.map((c) => (
              <div
                key={c.id}
                className={cx(
                  "rounded-xl border p-4 transition",
                  c.selected ? "border-violet bg-violet/5" : "border-line bg-panel-2",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-mist">{c.title}</span>
                      <Badge tone="violet">Match {c.promptMatch}</Badge>
                      <span className="text-xs text-muted">{fmt(c.start)} – {fmt(c.end)} · {Math.round(c.end - c.start)}s</span>
                    </div>
                    <p className="mt-1 text-sm text-mist/90">{c.description}</p>
                    <p className="mt-1 text-xs text-muted">Why: {c.reason}</p>
                    <div className="mt-2 flex items-center gap-2 text-[11px] text-muted">
                      <button type="button" onClick={() => setEditingId(editingId === c.id ? null : c.id)} className="text-violet hover:underline">
                        {editingId === c.id ? "Done" : "Edit times"}
                      </button>
                      <span>{Math.round(c.end - c.start)}s</span>
                    </div>
                    {editingId === c.id && (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label className="text-xs text-muted">
                          Start (s)
                          <input
                            type="number"
                            className="input mt-1"
                            defaultValue={c.start}
                            onBlur={(e) => updateTimes(c.id, Number(e.target.value), c.end)}
                          />
                        </label>
                        <label className="text-xs text-muted">
                          End (s)
                          <input
                            type="number"
                            className="input mt-1"
                            defaultValue={c.end}
                            onBlur={(e) => updateTimes(c.id, c.start, Number(e.target.value))}
                          />
                        </label>
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-muted">
                      <span>Engagement {c.engagement}</span>
                      <span>Emotion {c.emotional}</span>
                      <span>Story {c.storytelling}</span>
                      <span>Hook {c.hook}</span>
                      <span>Context {c.context}</span>
                      <span>Overall {c.overall}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleSelect(c.id)}
                    className={cx(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition",
                      c.selected ? "border-violet bg-violet text-white" : "border-line text-muted hover:text-mist",
                    )}
                    aria-label={c.selected ? "Deselect" : "Select"}
                  >
                    {c.selected ? <Check size={16} /> : <X size={16} />}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={generate}
              disabled={generating || !candidates.some((c) => c.selected)}
              className="inline-flex items-center gap-2 rounded-xl bg-violet px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-violet/90 disabled:opacity-50"
            >
              {generating ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
              Generate selected clips
            </button>
            <span className="text-xs text-muted">
              {candidates.filter((c) => c.selected).length} selected
              {costInfo ? (
                <>
                  {" "}· Estimated cost: <strong className="font-semibold text-mist">{costInfo.cost} credits</strong>{" "}
                  · Available: {costInfo.available} credits
                </>
              ) : null}
            </span>
          </div>
          <CreditConfirm
            open={confirmOpen}
            cost={costInfo?.cost ?? 0}
            available={costInfo?.available ?? 0}
            actionLabel="Generate clips"
            busy={generating}
            onConfirm={confirmGenerate}
            onCancel={() => setConfirmOpen(false)}
            extra={
              <p className="mt-1 text-xs text-muted">
                {candidates.filter((c) => c.selected).length} clip(s) will be queued. Credits are reserved now and refunded for any clip that fails.
              </p>
            }
          />
        </div>
      )}

      {analysis?.status === "completed" && candidates.length === 0 && (
        <EmptyState
          title="No moments found"
          description="Try a different prompt or broader categories."
        />
      )}
    </div>
  );
}