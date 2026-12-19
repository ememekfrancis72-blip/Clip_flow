"use client";

import { useRef, useState } from "react";
import { GlassSelect } from "@/components/glass";
import { Check, ImagePlus, Save, Sparkles, Trash2, Upload } from "lucide-react";
import { Badge, Spinner, cx } from "./ui";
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
  watermarkEnabled: boolean;
  watermarkPosition: string;
  logoKey: string | null;
};

const PRESETS = [
  { id: "clean", label: "Clean", font: "font-semibold", upper: false, bg: "from-[#17243c] to-[#0a1120]", accent: "#8B5CF6" },
  { id: "bold", label: "Bold", font: "font-extrabold", upper: true, bg: "from-[#2a1550] to-[#0d0a1d]", accent: "#22D3EE" },
  { id: "minimal", label: "Minimal", font: "font-normal", upper: false, bg: "from-[#1b2334] to-[#0b1018]", accent: "#C4B5FD" },
  { id: "podcast", label: "Podcast", font: "font-bold", upper: false, bg: "from-[#3a2a12] to-[#161007]", accent: "#FBBF24" },
  { id: "highlight", label: "Highlight", font: "font-extrabold", upper: true, bg: "from-[#3b1d7a] to-[#120a26]", accent: "#8B5CF6" },
  { id: "social", label: "Social Media", font: "font-extrabold", upper: true, bg: "from-[#4a1533] to-[#190610]", accent: "#F472B6" },
  { id: "neon", label: "Neon", font: "font-extrabold", upper: true, bg: "from-[#0a0a1f] to-[#1a0a2e]", accent: "#FF2D95" },
  { id: "retro", label: "Retro", font: "font-bold", upper: false, bg: "from-[#3a2a12] to-[#1a1208]", accent: "#F97316" },
  { id: "cinematic", label: "Cinematic", font: "font-normal", upper: false, bg: "from-[#0f172a] to-[#020617]", accent: "#38BDF8" },
  { id: "comic", label: "Comic", font: "font-extrabold", upper: false, bg: "from-[#3b2f00] to-[#1a1500]", accent: "#EF4444" },
];

export function TemplateStudio({
  initial,
  logoUrl,
  plan,
}: {
  initial: Settings;
  logoUrl: string | null;
  plan: { id: string; captionPresets: number };
}) {
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState<Settings>(initial);
  const [saving, setSaving] = useState(false);
  const [logo, setLogo] = useState(logoUrl);
  const [uploadingLogo, setUploadingLogo] = useState(false);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((prev) => ({ ...prev, [key]: value }));

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaultAspect: settings.defaultAspect,
          defaultCaption: settings.defaultCaption,
          defaultResolution: settings.defaultResolution,
          captionPosition: settings.captionPosition,
          captionSize: settings.captionSize,
          captionColor: settings.captionColor,
          highlightColor: settings.highlightColor,
          background: settings.background,
          normalizeAudio: settings.normalizeAudio,
          volume: settings.volume,
          watermarkEnabled: settings.watermarkEnabled,
          watermarkPosition: settings.watermarkPosition,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not save your template.");
      toast.push({ title: "Brand template saved", description: "New projects will use these defaults.", tone: "success" });
    } catch (error) {
      toast.push({ title: "Save failed", description: error instanceof Error ? error.message : undefined, tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function uploadLogo(file: File) {
    setUploadingLogo(true);
    try {
      const body = new FormData();
      body.append("logo", file);
      const res = await fetch("/api/brand/logo", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as { error?: string; logoUrl?: string };
      if (!res.ok || !data.logoUrl) throw new Error(data.error || "Logo upload failed.");
      setLogo(data.logoUrl);
      update("watermarkEnabled", true);
      toast.push({ title: "Logo uploaded", tone: "success" });
    } catch (error) {
      toast.push({ title: "Upload failed", description: error instanceof Error ? error.message : undefined, tone: "error" });
    } finally {
      setUploadingLogo(false);
    }
  }

  async function removeLogo() {
    setUploadingLogo(true);
    try {
      const res = await fetch("/api/brand/logo", { method: "DELETE" });
      if (!res.ok) throw new Error("Could not remove the logo.");
      setLogo(null);
      update("watermarkEnabled", false);
      toast.push({ title: "Logo removed", tone: "success" });
    } catch (error) {
      toast.push({ title: "Remove failed", description: error instanceof Error ? error.message : undefined, tone: "error" });
    } finally {
      setUploadingLogo(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Brand templates</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Make every clip look like you.</h1>
          <p className="mt-1 text-sm text-muted">
            Saved defaults are applied to new projects and clips. Individual clips can always
            override them in the editor.
          </p>
        </div>
        <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">
          {saving ? <Spinner /> : <Save size={15} />} Save template
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.25fr_0.75fr]">
        <div className="space-y-4">
          <section className="card p-5">
            <h2 className="text-sm font-semibold text-mist">Caption style</h2>
            <p className="mt-1 text-xs text-muted">Used as the default for every new project.</p>
            <div className="mt-4 grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 sm:grid-cols-3">
              {PRESETS.map((preset, index) => {
                const locked = index >= plan.captionPresets;
                const active = settings.defaultCaption === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      update("defaultCaption", preset.id);
                      update("highlightColor", preset.accent);
                    }}
                    className={cx(
                      "relative overflow-hidden rounded-xl border text-left transition",
                      active ? "border-violet/70 ring-1 ring-violet/40" : "border-line hover:border-line/80",
                      locked && "cursor-not-allowed opacity-45",
                    )}
                  >
                    <span className={`block aspect-[16/9] bg-gradient-to-br ${preset.bg} p-2.5`}>
                      <span
                        className={cx("block text-center text-[0.62rem] leading-tight text-white drop-shadow", preset.font, preset.upper && "uppercase")}
                      >
                        this is the <span style={{ color: preset.accent }}>moment</span>
                      </span>
                    </span>
                    <span className="flex items-center justify-between px-2.5 py-2">
                      <span className="text-[0.7rem] font-semibold text-mist">{preset.label}</span>
                      {active && <Check size={13} className="text-violet-soft" />}
                      {locked && <span className="text-[0.55rem] font-bold text-violet-soft">PRO</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="card p-5">
            <h2 className="text-sm font-semibold text-mist">Caption appearance</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <span className="label">Position</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {["top", "middle", "bottom"].map((position) => (
                    <button
                      key={position}
                      type="button"
                      onClick={() => update("captionPosition", position)}
                      className={cx("chip justify-center capitalize", settings.captionPosition === position && "chip-active")}
                    >
                      {position}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="label">Size: {Math.round(settings.captionSize * 100)}%</span>
                <input
                  type="range"
                  min={0.7}
                  max={1.4}
                  step={0.05}
                  value={settings.captionSize}
                  onChange={(e) => update("captionSize", Number(e.target.value))}
                  className="mt-2 w-full accent-violet-500"
                />
              </div>
              <div>
                <span className="label">Text colour</span>
                <input
                  type="color"
                  value={settings.captionColor}
                  onChange={(e) => update("captionColor", e.target.value)}
                  className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                />
              </div>
              <div>
                <span className="label">Highlight colour</span>
                <input
                  type="color"
                  value={settings.highlightColor}
                  onChange={(e) => update("highlightColor", e.target.value)}
                  className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent"
                />
              </div>
            </div>
          </section>

          <section className="card p-5">
            <h2 className="text-sm font-semibold text-mist">Format defaults</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <span className="label">Aspect ratio</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {["9:16", "16:9", "1:1", "4:5"].map((aspect) => (
                    <button
                      key={aspect}
                      type="button"
                      onClick={() => update("defaultAspect", aspect)}
                      className={cx("chip justify-center", settings.defaultAspect === aspect && "chip-active")}
                    >
                      {aspect}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="label">Fill mode</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: "none", label: "Crop" },
                    { id: "blur", label: "Blurred fit" },
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => update("background", mode.id)}
                      className={cx("chip justify-center", settings.background === mode.id && "chip-active")}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>

        <div className="space-y-4">
          <section className="card p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-mist">Brand logo</h2>
              <Badge tone={plan.id === "pro" ? "violet" : "default"}>Pro</Badge>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadLogo(file);
              }}
            />
            <div className="mt-3 grid min-h-[120px] place-items-center rounded-xl border border-dashed border-line bg-panel-2/40 p-4">
              {logo ? (
                <img src={logo} alt="Brand logo" className="max-h-20 max-w-full object-contain" />
              ) : (
                <div className="text-center text-xs text-muted">
                  <ImagePlus size={22} className="mx-auto mb-2 text-violet-soft" />
                  No logo uploaded
                </div>
              )}
            </div>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={uploadingLogo || plan.id !== "pro"}
                className="btn btn-secondary btn-sm flex-1"
              >
                {uploadingLogo ? <Spinner /> : <Upload size={14} />} {logo ? "Replace" : "Upload logo"}
              </button>
              {logo && (
                <button type="button" onClick={removeLogo} disabled={uploadingLogo} className="btn btn-ghost btn-icon text-red-300/80">
                  <Trash2 size={15} />
                </button>
              )}
            </div>
            {plan.id !== "pro" && (
              <p className="helper mt-2">Custom logos and watermarks are available on Pro.</p>
            )}
            <label className="mt-3 flex items-start gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={settings.watermarkEnabled}
                onChange={(e) => update("watermarkEnabled", e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-500"
                disabled={!logo}
              />
              Apply the logo as a watermark by default
            </label>
            <div className="mt-2">
              <GlassSelect
                value={settings.watermarkPosition}
                options={[
                  { value: "top-left", label: "Top left" },
                  { value: "top-right", label: "Top right" },
                  { value: "bottom-left", label: "Bottom left" },
                  { value: "bottom-right", label: "Bottom right" },
                ]}
                onChange={(value) => update("watermarkPosition", value)}
                disabled={!logo}
              />
            </div>
          </section>

          <section className="card p-5">
            <h2 className="text-sm font-semibold text-mist">Audio preset</h2>
            <label className="mt-3 flex items-start gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={settings.normalizeAudio}
                onChange={(e) => update("normalizeAudio", e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              Normalise loudness on render (loudnorm −16 LUFS)
            </label>
            <div className="mt-3">
              <span className="label">Default volume: {Math.round(settings.volume * 100)}%</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={settings.volume}
                onChange={(e) => update("volume", Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
          </section>

          <div className="card border-violet/30 p-4">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-mist">
              <Sparkles size={13} className="text-violet-soft" /> Preview
            </p>
            <div className="mt-2 aspect-[9/16] w-full max-w-[150px] overflow-hidden rounded-lg border border-line bg-gradient-to-b from-[#2a1550] to-[#0d0a1d] p-3">
              <div className="flex h-full items-end justify-center">
                <p
                  className={cx(
                    "text-center text-[0.55rem] leading-snug",
                    ["bold", "highlight", "social"].includes(settings.defaultCaption) ? "font-extrabold uppercase" : "font-semibold",
                  )}
                  style={{
                    color: settings.captionColor,
                    textShadow: "0 2px 2px rgba(0,0,0,.9)",
                    background: ["highlight", "podcast"].includes(settings.defaultCaption) ? "rgba(0,0,0,.5)" : "transparent",
                    padding: 2,
                  }}
                >
                  your next clip <span style={{ color: settings.highlightColor }}>starts here</span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
