"use client";

import { useState } from "react";
import { GlassSelect } from "@/components/glass";
import { Check, KeyRound, Save, ShieldCheck, User } from "lucide-react";
import { GoogleButton } from "./auth-form";
import { Spinner } from "./ui";
import { PasswordInput } from "./password-input";
import { useToast } from "./toast";

type Settings = {
  defaultAspect: string;
  defaultCaption: string;
  defaultResolution: number;
  captionPosition: string;
  captionSize: number;
  captionColor: string;
  highlightColor: string;
  background: string;
  normalizeAudio: boolean;
  volume: number;
  notifyOnComplete: boolean;
};

export function SettingsForm({
  user,
  settings,
  storage,
  providers,
}: {
  user: {
    name: string;
    email: string;
    plan: string;
    credits: number;
    joined: string;
    avatarUrl: string;
    googleLinked: boolean;
    hasPassword: boolean;
  };
  settings: Settings;
  storage: { projects: number; clips: number; bytes: string };
  providers: { transcription: string; moments: string; mode: string; payments: string };
}) {
  const toast = useToast();
  const [form, setForm] = useState({ name: user.name, ...settings });
  const [saving, setSaving] = useState(false);
  const [password, setPassword] = useState({ current: "", next: "" });
  const [changing, setChanging] = useState(false);

  const update = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not save settings.");
      toast.push({ title: "Settings saved", tone: "success" });
    } catch (error) {
      toast.push({ title: "Save failed", description: error instanceof Error ? error.message : undefined, tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    setChanging(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password.current, newPassword: password.next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not change your password.");
      setPassword({ current: "", next: "" });
      toast.push({ title: "Password updated", description: "You have been signed out of other devices.", tone: "success" });
    } catch (error) {
      toast.push({ title: "Password change failed", description: error instanceof Error ? error.message : undefined, tone: "error" });
    } finally {
      setChanging(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Settings</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Account and defaults.</h1>
          <p className="mt-1 text-sm text-muted">Changes apply to new projects; existing clips keep their saved edit.</p>
        </div>
        <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">
          {saving ? <Spinner /> : <Save size={15} />} Save changes
        </button>
      </div>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <User size={15} className="text-violet-soft" /> Profile
        </h2>
        <div className="mt-4 flex items-center gap-3">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt=""
              width={44}
              height={44}
              referrerPolicy="no-referrer"
              className="h-11 w-11 rounded-full object-cover ring-1 ring-white/15"
            />
          ) : (
            <span className="grid h-11 w-11 place-items-center rounded-full bg-gradient-to-br from-violet-bright to-violet-deep text-sm font-bold text-white">
              {(user.name || user.email).slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="text-xs text-muted">
            <p className="font-semibold text-mist">{user.googleLinked ? "Google account connected" : "Email account"}</p>
            <p className="mt-0.5">
              {user.googleLinked
                ? "Your name and picture come from Google. Signing in again never overwrites edits you make here."
                : "Google sign-in can be linked with the same verified email address."}
            </p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="name">Display name</label>
            <input id="name" className="input" value={form.name} onChange={(e) => update("name", e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" className="input opacity-70" value={user.email} readOnly />
            <p className="helper mt-1">Email changes require support verification.</p>
          </div>
        </div>
        <div className="mt-4 grid gap-2 text-xs text-muted sm:grid-cols-3">
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2">
            Plan <span className="ml-1 font-semibold text-mist capitalize">{user.plan}</span>
          </div>
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2">
            Credits <span className="ml-1 font-semibold text-mist">{user.credits}</span>
          </div>
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2">
            Joined <span className="ml-1 font-semibold text-mist">{user.joined}</span>
          </div>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Video defaults</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <span className="label">Default aspect ratio</span>
            <div className="grid grid-cols-4 gap-1.5">
              {["9:16", "16:9", "1:1", "4:5"].map((aspect) => (
                <button
                  key={aspect}
                  type="button"
                  onClick={() => update("defaultAspect", aspect)}
                  className={`chip justify-center ${form.defaultAspect === aspect ? "chip-active" : ""}`}
                >
                  {aspect}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="caption">Default caption preset</label>
            <GlassSelect
              id="caption"
              value={form.defaultCaption}
              options={["clean", "bold", "minimal", "podcast", "highlight", "social"].map((preset) => ({
                value: preset,
                label: preset.charAt(0).toUpperCase() + preset.slice(1),
                badge: user.plan !== "pro" && ["podcast", "highlight", "social"].includes(preset) ? "Pro" : undefined,
                disabled: user.plan !== "pro" && ["podcast", "highlight", "social"].includes(preset),
              }))}
              onChange={(value) => update("defaultCaption", value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="resolution">Export preference</label>
            <GlassSelect
              id="resolution"
              value={String(form.defaultResolution)}
              options={[
                { value: "720", label: "720p" },
                {
                  value: "1080",
                  label: "1080p",
                  badge: user.plan !== "pro" ? "Pro" : undefined,
                  disabled: user.plan !== "pro",
                },
              ]}
              onChange={(value) => update("defaultResolution", Number(value))}
            />
          </div>
          <div>
            <label className="label" htmlFor="position">Caption position</label>
            <GlassSelect
              id="position"
              value={form.captionPosition}
              options={[
                { value: "top", label: "Top" },
                { value: "middle", label: "Middle" },
                { value: "bottom", label: "Bottom" },
              ]}
              onChange={(value) => update("captionPosition", value)}
            />
          </div>
          <div>
            <span className="label">Fill mode</span>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { id: "none", label: "Crop to fill" },
                { id: "blur", label: "Blurred fit" },
              ].map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => update("background", mode.id)}
                  className={`chip justify-center ${form.background === mode.id ? "chip-active" : ""}`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="label">Caption size: {Math.round(form.captionSize * 100)}%</span>
            <input
              type="range"
              min={0.7}
              max={1.4}
              step={0.05}
              value={form.captionSize}
              onChange={(e) => update("captionSize", Number(e.target.value))}
              className="mt-2 w-full accent-violet-500"
            />
          </div>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Audio and export</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="flex items-start gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={form.normalizeAudio}
              onChange={(e) => update("normalizeAudio", e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-violet-500"
            />
            Normalise audio loudness on every render
          </label>
          <div>
            <span className="label">Default volume: {Math.round(form.volume * 100)}%</span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={form.volume}
              onChange={(e) => update("volume", Number(e.target.value))}
              className="w-full accent-violet-500"
            />
          </div>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Storage and usage</h2>
        <div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2.5">
            Projects <span className="float-right font-semibold text-mist">{storage.projects}</span>
          </div>
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2.5">
            Clips <span className="float-right font-semibold text-mist">{storage.clips}</span>
          </div>
          <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2.5">
            Files <span className="float-right font-semibold text-mist">{storage.bytes}</span>
          </div>
        </div>
        <p className="helper mt-2">
          Source videos are kept for editor re-renders. Deleting a project removes its source and
          rendered clip files from disc.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold text-mist">Notifications</h2>
        <label className="mt-3 flex items-start gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={form.notifyOnComplete}
            onChange={(e) => update("notifyOnComplete", e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-violet-500"
          />
          Mark that I want a notification when processing completes
        </label>
        <p className="helper mt-1">
          Stored as a preference. No email or push provider is configured in this environment, so
          nothing is sent yet — the dashboard shows live job status instead.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-mist">
          <ShieldCheck size={15} className="text-violet-soft" /> Account security
        </h2>
        <p className="mt-1 text-xs text-muted">Sign-in is handled by Supabase Auth. Sessions use signed, http-only cookies.</p>
        {!user.hasPassword && (
          <div className="mt-4 rounded-xl border border-line bg-panel-2/40 p-3 text-xs text-muted">
            <p className="font-semibold text-mist">This account signs in with Google</p>
            <p className="mt-1">
              No password is set, so there is nothing to change here. Continue with Google from the
              sign-in page, or use Forgot password to add a password for this email address.
            </p>
            <div className="mt-3 max-w-[15rem]">
              <GoogleButton label="Continue with Google" />
            </div>
          </div>
        )}
        {user.hasPassword && (
        <form onSubmit={changePassword} className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="current">Current password</label>
            <PasswordInput
              id="current"
              required
              value={password.current}
              onChange={(value) => setPassword((p) => ({ ...p, current: value }))}
              autoComplete="current-password"
            />
          </div>
          <div>
            <label className="label" htmlFor="next">New password</label>
            <PasswordInput
              id="next"
              required
              minLength={8}
              value={password.next}
              onChange={(value) => setPassword((p) => ({ ...p, next: value }))}
              autoComplete="new-password"
            />
          </div>
          <div className="sm:col-span-2">
            <button type="submit" disabled={changing} className="btn btn-secondary btn-sm">
              {changing ? <Spinner /> : <KeyRound size={14} />} Update password
            </button>
          </div>
        </form>
        )}
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold text-mist">AI and payment providers</h2>
        <ul className="mt-3 space-y-2 text-xs text-muted">
          <li className="flex items-center gap-2">
            <Check size={13} className="text-success" /> Transcription: <span className="font-semibold text-mist">{providers.transcription}</span>
          </li>
          <li className="flex items-center gap-2">
            <Check size={13} className="text-success" /> Moment detection: <span className="font-semibold text-mist">{providers.moments === "llm" ? "AI model" : "transcript heuristics"}</span>
          </li>
          <li className="flex items-center gap-2">
            <Check size={13} className="text-success" /> Payments: <span className="font-semibold text-mist">{providers.payments}</span>
          </li>
        </ul>
      </section>
    </div>
  );
}
