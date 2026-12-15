"use client";
import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

type Health = { provider: string; label: string; ok: boolean; message: string };
type Usage = { user_id: string; characters: number; seconds: number; credits: number; provider_cost: number; jobs: number };
type Job = { id: string; voiceover_id: string | null; status: string; stage: string; progress: number; error_message: string | null; created_at: string };
type Voiceover = { id: string; user_id: string; mode: string; status: string; stage: string; provider: string | null; voice_id: string | null; language: string; audio_duration: number; credits_charged: number; error: string | null; created_at: string };

export function AdminVoice() {
  const [data, setData] = useState<{
    config: unknown;
    summary: unknown;
    usage: Usage[];
    jobs: Job[];
    voiceovers: Voiceover[];
    health: Health[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [configText, setConfigText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/voice", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load.");
      setData(json);
      setConfigText(JSON.stringify(json.config, null, 2));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function saveConfig() {
    setSaving(true);
    setError(null);
    try {
      const parsed = JSON.parse(configText);
      const res = await fetch("/api/admin/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_settings", config: parsed }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Save failed.");
      setData((d) => (d ? { ...d, config: json.config } : d));
      setConfigText(JSON.stringify(json.config, null, 2));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading voiceover admin…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</div>}

      <section className="rounded-xl border border-white/10 p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted">Provider health</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {(data?.health ?? []).map((h) => (
            <div key={h.provider} className="rounded-lg border border-white/10 p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium">{h.label}</span>
                <span className={`text-xs ${h.ok ? "text-emerald-400" : "text-amber-400"}`}>{h.ok ? "Ready" : "Not ready"}</span>
              </div>
              <p className="mt-1 text-xs text-muted">{h.message}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-white/10 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">Voiceover settings</h2>
          <button onClick={saveConfig} disabled={saving} className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
            {saving ? "Saving…" : "Save settings"}
          </button>
        </div>
        <textarea
          value={configText}
          onChange={(e) => setConfigText(e.target.value)}
          className="h-80 w-full rounded-lg border border-white/10 bg-black/40 p-3 font-mono text-xs"
        />
      </section>

      <section className="rounded-xl border border-white/10 p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted">Usage by user</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-muted">
              <tr>
                <th className="py-2 text-left">User</th>
                <th className="py-2 text-right">Characters</th>
                <th className="py-2 text-right">Seconds</th>
                <th className="py-2 text-right">Credits</th>
                <th className="py-2 text-right">Provider cost</th>
                <th className="py-2 text-right">Jobs</th>
              </tr>
            </thead>
            <tbody>
              {(data?.usage ?? []).map((u) => (
                <tr key={u.user_id} className="border-t border-white/5">
                  <td className="py-2 font-mono">{u.user_id.slice(0, 8)}</td>
                  <td className="py-2 text-right">{Number(u.characters).toLocaleString()}</td>
                  <td className="py-2 text-right">{Number(u.seconds).toFixed(1)}</td>
                  <td className="py-2 text-right">{Number(u.credits)}</td>
                  <td className="py-2 text-right">${Number(u.provider_cost).toFixed(4)}</td>
                  <td className="py-2 text-right">{Number(u.jobs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-white/10 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">Recent voiceovers</h2>
          <button onClick={load} className="flex items-center gap-1 text-xs text-muted hover:text-white">
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-muted">
              <tr>
                <th className="py-2 text-left">ID</th>
                <th className="py-2 text-left">Mode</th>
                <th className="py-2 text-left">Status</th>
                <th className="py-2 text-left">Provider</th>
                <th className="py-2 text-right">Seconds</th>
                <th className="py-2 text-right">Credits</th>
                <th className="py-2 text-left">Error</th>
              </tr>
            </thead>
            <tbody>
              {(data?.voiceovers ?? []).map((v) => (
                <tr key={v.id} className="border-t border-white/5">
                  <td className="py-2 font-mono">{v.id.slice(0, 8)}</td>
                  <td className="py-2">{v.mode}</td>
                  <td className="py-2">{v.status}</td>
                  <td className="py-2">{v.provider ?? "-"}</td>
                  <td className="py-2 text-right">{Number(v.audio_duration).toFixed(1)}</td>
                  <td className="py-2 text-right">{Number(v.credits_charged)}</td>
                  <td className="py-2 text-red-300">{v.error ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
