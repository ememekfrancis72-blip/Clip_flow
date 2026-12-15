import { getDb, now } from "../db";
import type { PlanId } from "../config";

/** Languages each provider adapter can genuinely speak, using provider language codes. */
export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  "en-NG": "English (Nigeria)",
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "en-IN": "English (India)",
  fr: "French",
  "fr-FR": "French (France)",
  es: "Spanish",
  "es-ES": "Spanish (Spain)",
  pt: "Portuguese",
  "pt-BR": "Portuguese (Brazil)",
  de: "German",
  "de-DE": "German (Germany)",
  it: "Italian",
  "it-IT": "Italian (Italy)",
  ar: "Arabic",
  "ar-XA": "Arabic",
  hi: "Hindi",
  "hi-IN": "Hindi (India)",
  ja: "Japanese",
  "ja-JP": "Japanese",
  ko: "Korean",
  "ko-KR": "Korean",
  zh: "Chinese",
  "zh-CN": "Chinese (Mandarin)",
  nl: "Dutch",
  pl: "Polish",
  ru: "Russian",
  tr: "Turkish",
  vi: "Vietnamese",
  id: "Indonesian",
  th: "Thai",
  uk: "Ukrainian",
  ro: "Romanian",
  el: "Greek",
  cs: "Czech",
  sv: "Swedish",
  da: "Danish",
  fi: "Finnish",
  no: "Norwegian",
  hu: "Hungarian",
  bg: "Bulgarian",
  hr: "Croatian",
  sk: "Slovak",
  ms: "Malay",
  fil: "Filipino",
  ta: "Tamil",
  te: "Telugu",
  bn: "Bengali",
  yo: "Yoruba",
  ig: "Igbo",
  ha: "Hausa",
};

export type VoiceStyleId =
  | "natural"
  | "conversational"
  | "professional"
  | "friendly"
  | "energetic"
  | "calm"
  | "deep"
  | "storytelling"
  | "news"
  | "documentary";

export const VOICE_STYLES: Array<{ id: VoiceStyleId; label: string; hint: string }> = [
  { id: "natural", label: "Natural", hint: "Balanced, everyday delivery" },
  { id: "conversational", label: "Conversational", hint: "Like talking to a friend" },
  { id: "professional", label: "Professional", hint: "Clear and composed" },
  { id: "friendly", label: "Friendly", hint: "Warm and welcoming" },
  { id: "energetic", label: "Energetic", hint: "Upbeat and fast" },
  { id: "calm", label: "Calm", hint: "Slow and steady" },
  { id: "deep", label: "Deep", hint: "Rich, low voice" },
  { id: "storytelling", label: "Storytelling", hint: "Expressive narrative" },
  { id: "news", label: "News presenter", hint: "Crisp broadcast read" },
  { id: "documentary", label: "Documentary narrator", hint: "Measured and cinematic" },
];

export const SCRIPT_PRESETS = [
  { id: "engage", label: "Engaging introduction" },
  { id: "explain_video", label: "Explain what happens in this video" },
  { id: "shorts", label: "YouTube Shorts narration" },
  { id: "entertaining", label: "Entertaining narration" },
  { id: "documentary", label: "Documentary-style narration" },
  { id: "conversational", label: "Natural and conversational" },
  { id: "product", label: "Professional product explanation" },
  { id: "educational", label: "Educational narration" },
  { id: "suspense", label: "Suspenseful storytelling" },
] as const;

export const EXPLAINER_STYLES = [
  "storytelling",
  "documentary",
  "casual commentary",
  "educational",
  "professional",
  "exciting and energetic",
  "cinematic",
  "social media narration",
  "product explanation",
] as const;

export type VoicePricing = {
  /** Credits charged per started minute of generated speech. */
  perMinuteCredits: number;
  /** Credits charged per started minute of dubbed speech. */
  dubbingPerMinuteCredits: number;
  /** Minimum credits for one generation. */
  minCredits: number;
  /** Credits for one AI script generation. */
  scriptCredits: number;
  /** Credits for regenerating one segment. */
  segmentMinCredits: number;
};

export type VoiceoverConfig = {
  pricing: VoicePricing;
  limits: {
    maxScriptCharacters: number;
    maxCharactersPerRequest: number;
    maxAudioMinutesPerRequest: number;
    freeDubbingMaxMinutes: number;
  };
  /** Monthly character allowances per plan. 0 means no extra character cap (credits still apply). */
  planMonthlyCharacters: Record<PlanId, number>;
  planMonthlyMinutes: Record<PlanId, number>;
  planAccess: {
    narrator: PlanId[];
    explainer: PlanId[];
    dubbing: PlanId[];
    scriptGeneration: PlanId[];
  };
  providers: {
    default: string;
    enabled: Record<string, boolean>;
  };
  /** Which voice styles are allowed for free users (all styles for paid plans). */
  freeAllowedStyles: string[];
  /** OpenAI speech model + ElevenLabs model overrides. */
  openaiModel: string;
  elevenlabsModel: string;
  providerCostPer1kCharsUsd: Record<string, number>;
  previewText: string;
};

export function defaultVoiceoverConfig(): VoiceoverConfig {
  return {
    pricing: {
      perMinuteCredits: 6,
      dubbingPerMinuteCredits: 12,
      minCredits: 3,
      scriptCredits: 2,
      segmentMinCredits: 2,
    },
    limits: {
      maxScriptCharacters: 15000,
      maxCharactersPerRequest: 5000,
      maxAudioMinutesPerRequest: 20,
      freeDubbingMaxMinutes: 2,
    },
    planMonthlyCharacters: { free: 2000, pro: 60000, premium: 150000 },
    planMonthlyMinutes: { free: 5, pro: 120, premium: 300 },
    planAccess: {
      narrator: ["free", "pro", "premium"],
      explainer: ["free", "pro", "premium"],
      dubbing: ["free", "pro", "premium"],
      scriptGeneration: ["pro", "premium"],
    },
    providers: {
      default: (process.env.DEFAULT_TTS_PROVIDER || "openai").toLowerCase(),
      enabled: { openai: true, elevenlabs: true, google: true },
    },
    freeAllowedStyles: ["natural", "conversational", "calm"],
    openaiModel: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
    elevenlabsModel: process.env.ELEVENLABS_TTS_MODEL || "eleven_multilingual_v2",
    providerCostPer1kCharsUsd: { openai: 0.015, elevenlabs: 0.15, google: 0.016 },
    previewText: "Hi, this is a short ClipFlow voice preview.",
  };
}

function clampInt(v: unknown, fallback: number, min: number, max: number) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitize(input: Partial<VoiceoverConfig> & Record<string, unknown>): VoiceoverConfig {
  const base = defaultVoiceoverConfig();
  const p = (input.pricing ?? {}) as Partial<VoicePricing>;
  const l = (input.limits ?? {}) as Partial<VoiceoverConfig["limits"]>;
  const merged: VoiceoverConfig = {
    ...base,
    pricing: {
      perMinuteCredits: clampInt(p.perMinuteCredits, base.pricing.perMinuteCredits, 0, 1000),
      dubbingPerMinuteCredits: clampInt(p.dubbingPerMinuteCredits, base.pricing.dubbingPerMinuteCredits, 0, 1000),
      minCredits: clampInt(p.minCredits, base.pricing.minCredits, 1, 1000),
      scriptCredits: clampInt(p.scriptCredits, base.pricing.scriptCredits, 0, 1000),
      segmentMinCredits: clampInt(p.segmentMinCredits, base.pricing.segmentMinCredits, 1, 1000),
    },
    limits: {
      maxScriptCharacters: clampInt(l.maxScriptCharacters, base.limits.maxScriptCharacters, 100, 50000),
      maxCharactersPerRequest: clampInt(l.maxCharactersPerRequest, base.limits.maxCharactersPerRequest, 100, 10000),
      maxAudioMinutesPerRequest: clampInt(l.maxAudioMinutesPerRequest, base.limits.maxAudioMinutesPerRequest, 1, 120),
      freeDubbingMaxMinutes: clampInt(l.freeDubbingMaxMinutes, base.limits.freeDubbingMaxMinutes, 0, 60),
    },
    planMonthlyCharacters: {
      free: clampInt(input.planMonthlyCharacters?.free, base.planMonthlyCharacters.free, 0, 1_000_000),
      pro: clampInt(input.planMonthlyCharacters?.pro, base.planMonthlyCharacters.pro, 0, 5_000_000),
      premium: clampInt(input.planMonthlyCharacters?.premium, base.planMonthlyCharacters.premium, 0, 5_000_000),
    },
    planMonthlyMinutes: {
      free: clampInt(input.planMonthlyMinutes?.free, base.planMonthlyMinutes.free, 0, 10000),
      pro: clampInt(input.planMonthlyMinutes?.pro, base.planMonthlyMinutes.pro, 0, 10000),
      premium: clampInt(input.planMonthlyMinutes?.premium, base.planMonthlyMinutes.premium, 0, 10000),
    },
    planAccess: {
      narrator: (input.planAccess?.narrator ?? base.planAccess.narrator).filter((x) => ["free", "pro", "premium"].includes(x)),
      explainer: (input.planAccess?.explainer ?? base.planAccess.explainer).filter((x) => ["free", "pro", "premium"].includes(x)),
      dubbing: (input.planAccess?.dubbing ?? base.planAccess.dubbing).filter((x) => ["free", "pro", "premium"].includes(x)),
      scriptGeneration: (input.planAccess?.scriptGeneration ?? base.planAccess.scriptGeneration).filter((x) => ["free", "pro", "premium"].includes(x)),
    },
    providers: {
      default: String(input.providers?.default ?? base.providers.default).toLowerCase(),
      enabled: {
        openai: input.providers?.enabled?.openai !== false,
        elevenlabs: input.providers?.enabled?.elevenlabs !== false,
        google: input.providers?.enabled?.google !== false,
      },
    },
    freeAllowedStyles: Array.isArray(input.freeAllowedStyles)
      ? input.freeAllowedStyles.map(String).filter((s) => VOICE_STYLES.some((v) => v.id === s))
      : base.freeAllowedStyles,
    openaiModel: String(input.openaiModel || base.openaiModel).slice(0, 80),
    elevenlabsModel: String(input.elevenlabsModel || base.elevenlabsModel).slice(0, 80),
    providerCostPer1kCharsUsd: {
      ...base.providerCostPer1kCharsUsd,
      ...(input.providerCostPer1kCharsUsd ?? {}),
    },
    previewText: String(input.previewText || base.previewText).slice(0, 200),
  };
  return merged;
}

export function envVoiceoverConfig(): VoiceoverConfig {
  const base = defaultVoiceoverConfig();
  return sanitize({
    ...base,
    pricing: {
      ...base.pricing,
      perMinuteCredits: Number(process.env.VOICE_CREDITS_PER_MINUTE ?? base.pricing.perMinuteCredits),
      dubbingPerMinuteCredits: Number(process.env.DUBBING_CREDITS_PER_MINUTE ?? base.pricing.dubbingPerMinuteCredits),
    },
    providers: {
      ...base.providers,
      default: (process.env.DEFAULT_TTS_PROVIDER || "openai").toLowerCase(),
    },
  });
}

export function getVoiceoverConfig(): VoiceoverConfig {
  const db = getDb();
  const row = db.prepare("SELECT value FROM voiceover_settings WHERE id = 'default'").get() as
    | { value: string }
    | undefined;
  if (!row) return envVoiceoverConfig();
  try {
    return sanitize(JSON.parse(row.value) as Partial<VoiceoverConfig>);
  } catch {
    return envVoiceoverConfig();
  }
}

export function updateVoiceoverConfig(
  patch: Partial<VoiceoverConfig>,
  actorUserId: string,
): VoiceoverConfig {
  const current = getVoiceoverConfig();
  const next = sanitize({ ...current, ...patch } as Partial<VoiceoverConfig> & Record<string, unknown>);
  getDb()
    .prepare(
      `INSERT INTO voiceover_settings (id, value, updated_by, updated_at) VALUES ('default', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .run(JSON.stringify(next), actorUserId, now());
  return next;
}

/** Language codes are provider-declared; label lookup falls back to the code. */
export function languageLabel(code: string) {
  return LANGUAGE_NAMES[code] ?? LANGUAGE_NAMES[code.split("-")[0]] ?? code;
}

export function normalizeLanguage(code: string | null | undefined, supported: string[]) {
  if (!code) return "";
  const lower = code.toLowerCase();
  const exact = supported.find((s) => s.toLowerCase() === lower);
  if (exact) return exact;
  const base = lower.split("-")[0];
  return supported.find((s) => s.toLowerCase() === base || s.toLowerCase().startsWith(base + "-")) ?? "";
}
