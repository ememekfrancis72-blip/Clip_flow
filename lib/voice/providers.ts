import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb, now } from "../db";
import { config } from "../config";
import { ensureParent, keys, removeKey, resolveKey } from "../storage";
import { ffmpegPath, run } from "../ffmpeg";
import {
  getVoiceoverConfig,
  languageLabel,
  type VoiceStyleId,
} from "./config";

export class VoiceProviderError extends Error {
  code: string;
  status: number;
  provider: string;
  constructor(message: string, opts: { code?: string; status?: number; provider: string }) {
    super(message);
    this.name = "VoiceProviderError";
    this.provider = opts.provider;
    this.code = opts.code ?? "provider_error";
    this.status = opts.status ?? 502;
  }
}

export type Voice = {
  id: string;
  provider: string;
  name: string;
  gender: string;
  languages: string[];
  accent: string | null;
  styles: string[];
  description: string;
  category: "preset" | "cloned";
  previewAvailable: boolean;
};

export type ProviderCapabilities = {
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

export type SpeechRequest = {
  text: string;
  voiceId: string;
  language?: string;
  style?: VoiceStyleId | string;
  speed?: number;
};

export type SpeechResult = {
  audio: Buffer;
  mime: string;
  provider: string;
  voiceId: string;
  estimatedCostUsd: number;
  characters: number;
};

export interface VoiceProvider {
  id: string;
  label: string;
  missingEnv: string[];
  isConfigured(): boolean;
  getCapabilities(cfg: ReturnType<typeof getVoiceoverConfig>): ProviderCapabilities;
  getSupportedLanguages(): string[];
  getVoices(cfg: ReturnType<typeof getVoiceoverConfig>): Promise<Voice[]>;
  generateSpeech(req: SpeechRequest, cfg: ReturnType<typeof getVoiceoverConfig>): Promise<SpeechResult>;
  healthCheck(): Promise<{ ok: boolean; message: string }>;
}

/* ------------------------------------------------------------------ */
/* Language tables verified against each provider's public docs         */
/* ------------------------------------------------------------------ */

export const OPENAI_LANGUAGES = [
  "en", "fr", "es", "pt", "de", "it", "ar", "hi", "ja", "ko", "zh",
];

export const ELEVENLABS_LANGUAGES = [
  "en", "fr", "es", "pt", "de", "it", "ar", "hi", "ja", "ko", "zh",
  "nl", "pl", "ru", "tr", "vi", "id", "th", "uk", "ro", "el", "cs",
  "sv", "da", "fi", "hu", "bg", "hr", "sk", "ms", "ta", "fil",
];

export const GOOGLE_LANGUAGES_FALLBACK = [
  "en-US", "en-GB", "en-IN", "en-NG", "fr-FR", "es-ES", "pt-BR", "de-DE",
  "it-IT", "ar-XA", "hi-IN", "ja-JP", "ko-KR", "cmn-CN",
];

const STYLE_TO_INSTRUCTIONS: Record<string, string> = {
  natural: "Speak naturally and clearly.",
  conversational: "Speak conversationally, like talking to a friend.",
  professional: "Speak in a clear, composed professional tone.",
  friendly: "Speak warmly and in a friendly way.",
  energetic: "Speak with upbeat, energetic delivery.",
  calm: "Speak slowly and calmly.",
  deep: "Speak with a deep, rich, low voice.",
  storytelling: "Speak expressively like a storyteller.",
  news: "Speak like a crisp news presenter.",
  documentary: "Speak like a measured documentary narrator.",
};

const STYLE_TO_ELEVEN: Record<string, { stability: number; style: number; similarity: number }> = {
  natural: { stability: 0.5, style: 0.3, similarity: 0.75 },
  conversational: { stability: 0.4, style: 0.5, similarity: 0.8 },
  professional: { stability: 0.65, style: 0.2, similarity: 0.8 },
  friendly: { stability: 0.5, style: 0.45, similarity: 0.75 },
  energetic: { stability: 0.3, style: 0.7, similarity: 0.75 },
  calm: { stability: 0.75, style: 0.15, similarity: 0.8 },
  deep: { stability: 0.6, style: 0.25, similarity: 0.85 },
  storytelling: { stability: 0.4, style: 0.6, similarity: 0.8 },
  news: { stability: 0.7, style: 0.25, similarity: 0.8 },
  documentary: { stability: 0.6, style: 0.4, similarity: 0.8 },
};

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

function readError(raw: string) {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } | string; detail?: { message?: string } | string; message?: string };
    const e = parsed.error;
    if (typeof e === "string") return e;
    if (e && typeof e.message === "string") return e.message;
    const d = parsed.detail;
    if (typeof d === "string") return d;
    if (d && typeof d.message === "string") return d.message;
    return parsed.message ?? "";
  } catch {
    return raw.slice(0, 200);
  }
}

/* ------------------------------------------------------------------ */
/* OpenAI Text-to-Speech                                               */
/* ------------------------------------------------------------------ */

const OPENAI_VOICE_META: Array<{ id: string; name: string; gender: string; timbre: string }> = [
  { id: "alloy", name: "Alloy", gender: "neutral", timbre: "balanced and clear" },
  { id: "ash", name: "Ash", gender: "male", timbre: "confident and warm" },
  { id: "ballad", name: "Ballad", gender: "male", timbre: "soft storytelling" },
  { id: "coral", name: "Coral", gender: "female", timbre: "friendly and bright" },
  { id: "echo", name: "Echo", gender: "male", timbre: "steady and direct" },
  { id: "fable", name: "Fable", gender: "neutral", timbre: "expressive narrator" },
  { id: "onyx", name: "Onyx", gender: "male", timbre: "deep and authoritative" },
  { id: "nova", name: "Nova", gender: "female", timbre: "energetic and crisp" },
  { id: "sage", name: "Sage", gender: "female", timbre: "calm and thoughtful" },
  { id: "shimmer", name: "Shimmer", gender: "female", timbre: "warm and gentle" },
  { id: "verse", name: "Verse", gender: "male", timbre: "conversational" },
];

export class OpenAiVoiceProvider implements VoiceProvider {
  id = "openai";
  label = "OpenAI Text-to-Speech";
  missingEnv = ["OPENAI_API_KEY"];

  private key() {
    const k = (process.env.OPENAI_API_KEY || "").trim();
    // A DeepSeek key alone cannot call OpenAI TTS.
    return k || (/deepseek/i.test(config.openaiBaseUrl) ? "" : config.openaiKey);
  }

  isConfigured() {
    return Boolean(this.key());
  }

  getSupportedLanguages() {
    return OPENAI_LANGUAGES;
  }

  getCapabilities(cfg: ReturnType<typeof getVoiceoverConfig>): ProviderCapabilities {
    return {
      provider: this.id,
      label: this.label,
      configured: this.isConfigured(),
      enabled: cfg.providers.enabled.openai !== false,
      missingEnv: this.isConfigured() ? [] : this.missingEnv,
      supportsSpeed: true,
      supportsStyles: true,
      languages: this.getSupportedLanguages(),
      notes: "Preset neural voices only. No voice cloning. Voices are shared across supported languages.",
    };
  }

  async getVoices(): Promise<Voice[]> {
    const styles = ["natural", "conversational", "professional", "friendly", "energetic", "calm", "deep", "storytelling", "news", "documentary"];
    return OPENAI_VOICE_META.map((v) => ({
      id: v.id,
      provider: this.id,
      name: v.name,
      gender: v.gender,
      languages: this.getSupportedLanguages(),
      accent: null,
      styles: v.id === "onyx" ? ["deep", "professional", "documentary"] : styles,
      description: `OpenAI preset voice — ${v.timbre}.`,
      category: "preset" as const,
      previewAvailable: true,
    }));
  }

  async generateSpeech(req: SpeechRequest, cfg: ReturnType<typeof getVoiceoverConfig>): Promise<SpeechResult> {
    const key = this.key();
    if (!key) {
      throw new VoiceProviderError("OpenAI Text-to-Speech is not configured. Add OPENAI_API_KEY on the server.", {
        code: "provider_not_configured",
        status: 503,
        provider: this.id,
      });
    }
    const input = req.text.trim();
    if (!input) {
      throw new VoiceProviderError("There is no text to speak.", { code: "empty_text", status: 400, provider: this.id });
    }
    const voice = OPENAI_VOICE_META.find((v) => v.id === req.voiceId);
    if (!voice) {
      throw new VoiceProviderError("That voice is not available from OpenAI.", { code: "voice_not_found", status: 404, provider: this.id });
    }
    const speed = clamp(Number(req.speed) || 1, 0.5, 2);
    const instructions = STYLE_TO_INSTRUCTIONS[String(req.style || "natural")] ?? STYLE_TO_INSTRUCTIONS.natural;
    const res = await fetch(`${config.openaiBaseUrl}/audio/speech`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: cfg.openaiModel,
        voice: voice.id,
        input,
        response_format: "mp3",
        speed,
        instructions,
      }),
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const detail = readError(raw);
      const status = res.status === 401 || res.status === 403 ? 503 : res.status === 429 ? 429 : 502;
      throw new VoiceProviderError(
        res.status === 401
          ? "OpenAI rejected the API key. Check OPENAI_API_KEY and billing."
          : res.status === 429
            ? "OpenAI rate limit reached. Try again shortly."
            : `OpenAI speech failed (${res.status})${detail ? `: ${detail}` : ""}`,
        { code: res.status === 429 ? "rate_limited" : "provider_error", status, provider: this.id },
      );
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) {
      throw new VoiceProviderError("OpenAI returned empty audio.", { code: "empty_audio", provider: this.id });
    }
    return {
      audio,
      mime: "audio/mpeg",
      provider: this.id,
      voiceId: voice.id,
      characters: input.length,
      estimatedCostUsd: (input.length / 1000) * (cfg.providerCostPer1kCharsUsd.openai ?? 0.015),
    };
  }

  async healthCheck() {
    if (!this.isConfigured()) return { ok: false, message: "OPENAI_API_KEY is not set on the server." };
    try {
      const res = await fetch(`${config.openaiBaseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.key()}` },
      });
      if (!res.ok) return { ok: false, message: `OpenAI returned ${res.status}. Check the key and billing.` };
      return { ok: true, message: "OpenAI API key is active." };
    } catch {
      return { ok: false, message: "Could not reach OpenAI." };
    }
  }
}

/* ------------------------------------------------------------------ */
/* ElevenLabs                                                          */
/* ------------------------------------------------------------------ */

export class ElevenLabsVoiceProvider implements VoiceProvider {
  id = "elevenlabs";
  label = "ElevenLabs";
  missingEnv = ["ELEVENLABS_API_KEY"];

  private key() {
    return (process.env.ELEVENLABS_API_KEY || "").trim();
  }

  isConfigured() {
    return Boolean(this.key());
  }

  getSupportedLanguages() {
    return ELEVENLABS_LANGUAGES;
  }

  getCapabilities(cfg: ReturnType<typeof getVoiceoverConfig>): ProviderCapabilities {
    return {
      provider: this.id,
      label: this.label,
      configured: this.isConfigured(),
      enabled: cfg.providers.enabled.elevenlabs !== false,
      missingEnv: this.isConfigured() ? [] : this.missingEnv,
      supportsSpeed: true,
      supportsStyles: true,
      languages: this.getSupportedLanguages(),
      notes: "Multilingual voices where the account has access. Voice list comes live from your ElevenLabs account; custom cloned voices appear only if they exist there.",
    };
  }

  async getVoices(): Promise<Voice[]> {
    const key = this.key();
    if (!key) return [];
    const res = await fetch("https://api.elevenlabs.io/v1/voices", {
      headers: { "xi-api-key": key },
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      throw new VoiceProviderError(
        res.status === 401
          ? "ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY."
          : `ElevenLabs voice list failed (${res.status})${readError(raw) ? `: ${readError(raw)}` : ""}`,
        { code: res.status === 401 ? "provider_auth" : "provider_error", status: res.status === 401 ? 503 : 502, provider: this.id },
      );
    }
    const data = (await res.json()) as {
      voices?: Array<{
        voice_id: string;
        name: string;
        category?: string;
        labels?: Record<string, string>;
        description?: string | null;
        preview_url?: string | null;
      }>;
    };
    return (data.voices ?? []).map((v) => {
      const labels = v.labels ?? {};
      return {
        id: v.voice_id,
        provider: this.id,
        name: v.name || v.voice_id,
        gender: (labels.gender || "unknown").toLowerCase(),
        languages: this.getSupportedLanguages(),
        accent: labels.accent || null,
        styles: ["natural", "conversational", "professional", "friendly", "energetic", "calm", "deep", "storytelling", "news", "documentary"],
        description: v.description || [labels.description, labels.use_case, labels.age].filter(Boolean).join(" · ") || "ElevenLabs voice",
        category: v.category === "cloned" || v.category === "professional" ? "cloned" : "preset",
        previewAvailable: true,
      };
    });
  }

  async generateSpeech(req: SpeechRequest, cfg: ReturnType<typeof getVoiceoverConfig>): Promise<SpeechResult> {
    const key = this.key();
    if (!key) {
      throw new VoiceProviderError("ElevenLabs is not configured. Add ELEVENLABS_API_KEY on the server.", {
        code: "provider_not_configured",
        status: 503,
        provider: this.id,
      });
    }
    const input = req.text.trim();
    if (!input) throw new VoiceProviderError("There is no text to speak.", { code: "empty_text", status: 400, provider: this.id });
    if (!req.voiceId || !/^[a-zA-Z0-9_-]{5,64}$/.test(req.voiceId)) {
      throw new VoiceProviderError("Choose a valid ElevenLabs voice.", { code: "voice_not_found", status: 404, provider: this.id });
    }
    const speed = clamp(Number(req.speed) || 1, 0.7, 1.2);
    const st = STYLE_TO_ELEVEN[String(req.style || "natural")] ?? STYLE_TO_ELEVEN.natural;
    const body: Record<string, unknown> = {
      text: input,
      model_id: cfg.elevenlabsModel,
      voice_settings: {
        stability: st.stability,
        similarity_boost: st.similarity,
        style: st.style,
        use_speaker_boost: true,
        speed,
      },
    };
    if (req.language && !/^en/i.test(req.language)) {
      const base = req.language.split("-")[0];
      if (ELEVENLABS_LANGUAGES.includes(base)) body.language_code = base;
    }
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(req.voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const detail = readError(raw);
      throw new VoiceProviderError(
        res.status === 401
          ? "ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY."
          : res.status === 422
            ? `ElevenLabs could not generate this voice: ${detail || "voice unavailable"}`
            : res.status === 429
              ? "ElevenLabs rate limit reached. Try again shortly."
              : `ElevenLabs speech failed (${res.status})${detail ? `: ${detail}` : ""}`,
        {
          code: res.status === 429 ? "rate_limited" : res.status === 401 ? "provider_auth" : "provider_error",
          status: res.status === 429 ? 429 : res.status === 401 ? 503 : 502,
          provider: this.id,
        },
      );
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new VoiceProviderError("ElevenLabs returned empty audio.", { code: "empty_audio", provider: this.id });
    return {
      audio,
      mime: "audio/mpeg",
      provider: this.id,
      voiceId: req.voiceId,
      characters: input.length,
      estimatedCostUsd: (input.length / 1000) * (cfg.providerCostPer1kCharsUsd.elevenlabs ?? 0.15),
    };
  }

  async healthCheck() {
    if (!this.isConfigured()) return { ok: false, message: "ELEVENLABS_API_KEY is not set on the server." };
    try {
      const res = await fetch("https://api.elevenlabs.io/v1/user", { headers: { "xi-api-key": this.key() } });
      if (!res.ok) return { ok: false, message: `ElevenLabs returned ${res.status}. Check the key.` };
      return { ok: true, message: "ElevenLabs API key is active." };
    } catch {
      return { ok: false, message: "Could not reach ElevenLabs." };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Google Cloud Text-to-Speech                                         */
/* ------------------------------------------------------------------ */

let googleTokenCache: { token: string; expiresAt: number } | null = null;

async function googleAccessToken(): Promise<string | null> {
  const raw = (process.env.GOOGLE_CLOUD_TTS_CREDENTIALS || "").trim();
  if (!raw) return null;
  if (googleTokenCache && googleTokenCache.expiresAt > Date.now() + 60_000) return googleTokenCache.token;
  let creds: { client_email?: string; private_key?: string; token_uri?: string };
  try {
    creds = JSON.parse(raw);
  } catch {
    // Allow base64-encoded JSON, which is easier to paste into secret settings.
    try {
      creds = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    } catch {
      throw new VoiceProviderError("GOOGLE_CLOUD_TTS_CREDENTIALS is not valid JSON.", {
        code: "provider_not_configured",
        status: 503,
        provider: "google",
      });
    }
  }
  if (!creds.client_email || !creds.private_key) return null;
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const claim = Buffer.from(
    JSON.stringify({
      iss: creds.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: creds.token_uri || "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    }),
  ).toString("base64url");
  const unsigned = `${header}.${claim}`;
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(creds.private_key.replace(/\\n/g, "\n")).toString("base64url");
  const assertion = `${unsigned}.${signature}`;
  const res = await fetch(creds.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) {
    throw new VoiceProviderError("Google service account token request failed. Check the credentials.", {
      code: "provider_auth",
      status: 503,
      provider: "google",
    });
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new VoiceProviderError("Google did not return an access token.", { code: "provider_auth", status: 503, provider: "google" });
  }
  googleTokenCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return googleTokenCache.token;
}

export class GoogleVoiceProvider implements VoiceProvider {
  id = "google";
  label = "Google Cloud Text-to-Speech";
  missingEnv = ["GOOGLE_CLOUD_TTS_API_KEY or GOOGLE_CLOUD_TTS_CREDENTIALS"];

  private apiKey() {
    return (process.env.GOOGLE_CLOUD_TTS_API_KEY || "").trim();
  }

  isConfigured() {
    return Boolean(this.apiKey() || (process.env.GOOGLE_CLOUD_TTS_CREDENTIALS || "").trim());
  }

  getSupportedLanguages() {
    return GOOGLE_LANGUAGES_FALLBACK;
  }

  getCapabilities(cfg: ReturnType<typeof getVoiceoverConfig>): ProviderCapabilities {
    return {
      provider: this.id,
      label: this.label,
      configured: this.isConfigured(),
      enabled: cfg.providers.enabled.google !== false,
      missingEnv: this.isConfigured() ? [] : this.missingEnv,
      supportsSpeed: true,
      supportsStyles: false,
      languages: this.getSupportedLanguages(),
      notes: "Languages and voices are read live from your Google project. Style presets are not supported; speed is.",
    };
  }

  private async request(path: string, init: RequestInit = {}) {
    const key = this.apiKey();
    const headers = new Headers(init.headers);
    headers.set("Content-Type", "application/json");
    let url = `https://texttospeech.googleapis.com/v1/${path}`;
    if (key) {
      url += `${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}`;
    } else {
      const token = await googleAccessToken();
      if (!token) {
        throw new VoiceProviderError("Google Cloud Text-to-Speech is not configured. Set GOOGLE_CLOUD_TTS_API_KEY or GOOGLE_CLOUD_TTS_CREDENTIALS.", {
          code: "provider_not_configured",
          status: 503,
          provider: this.id,
        });
      }
      headers.set("Authorization", `Bearer ${token}`);
    }
    const res = await fetch(url, { ...init, headers });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const detail = readError(raw);
      throw new VoiceProviderError(
        res.status === 401 || res.status === 403
          ? "Google rejected the credentials. Enable the Cloud Text-to-Speech API and check the key."
          : res.status === 429
            ? "Google rate limit reached. Try again shortly."
            : `Google speech failed (${res.status})${detail ? `: ${detail}` : ""}`,
        {
          code: res.status === 429 ? "rate_limited" : res.status === 401 || res.status === 403 ? "provider_auth" : "provider_error",
          status: res.status === 429 ? 429 : res.status === 401 || res.status === 403 ? 503 : 502,
          provider: this.id,
        },
      );
    }
    return res;
  }

  async getVoices(): Promise<Voice[]> {
    if (!this.isConfigured()) return [];
    const res = await this.request("voices");
    const data = (await res.json()) as {
      voices?: Array<{ name: string; languageCodes?: string[]; ssmlGender?: string; naturalSampleRateHertz?: number }>;
    };
    const voices = (data.voices ?? []).filter((v) => /Standard|Wavenet|Neural2|Studio|Chirp/i.test(v.name));
    return voices.map((v) => {
      const name = v.name;
      const gender = (v.ssmlGender || "NEUTRAL").toLowerCase();
      const premium = /Studio|Chirp|Neural2|Wavenet/i.test(name);
      return {
        id: name,
        provider: this.id,
        name: name.replace(/-/g, " "),
        gender,
        languages: v.languageCodes ?? [],
        accent: null,
        styles: ["natural", "professional"],
        description: `Google ${premium ? "neural" : "standard"} voice · ${(v.languageCodes ?? []).join(", ")}`,
        category: "preset" as const,
        previewAvailable: true,
      };
    });
  }

  async generateSpeech(req: SpeechRequest, cfg: ReturnType<typeof getVoiceoverConfig>): Promise<SpeechResult> {
    const input = req.text.trim();
    if (!input) throw new VoiceProviderError("There is no text to speak.", { code: "empty_text", status: 400, provider: this.id });
    if (!req.voiceId) throw new VoiceProviderError("Choose a Google voice.", { code: "voice_not_found", status: 404, provider: this.id });
    const languageCode =
      req.language && req.voiceId.toLowerCase().startsWith(req.language.toLowerCase()) ? req.language : req.language || req.voiceId.split("-").slice(0, 2).join("-");
    const res = await this.request("text:synthesize", {
      method: "POST",
      body: JSON.stringify({
        input: { text: input },
        voice: { languageCode, name: req.voiceId },
        audioConfig: { audioEncoding: "MP3", speakingRate: clamp(Number(req.speed) || 1, 0.25, 4) },
      }),
    });
    const data = (await res.json()) as { audioContent?: string };
    if (!data.audioContent) throw new VoiceProviderError("Google returned no audio.", { code: "empty_audio", provider: this.id });
    return {
      audio: Buffer.from(data.audioContent, "base64"),
      mime: "audio/mpeg",
      provider: this.id,
      voiceId: req.voiceId,
      characters: input.length,
      estimatedCostUsd: (input.length / 1000) * (cfg.providerCostPer1kCharsUsd.google ?? 0.016),
    };
  }

  async healthCheck() {
    if (!this.isConfigured()) {
      return { ok: false, message: "Set GOOGLE_CLOUD_TTS_API_KEY or GOOGLE_CLOUD_TTS_CREDENTIALS on the server." };
    }
    try {
      const res = await this.request("voices");
      if (!res.ok) return { ok: false, message: `Google returned ${res.status}. Check the key and API access.` };
      return { ok: true, message: "Google Cloud Text-to-Speech is reachable." };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "Could not reach Google." };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Fake TTS (integration tests only)                                   */
/* ------------------------------------------------------------------ */

export class FakeVoiceProvider implements VoiceProvider {
  id = "fake";
  label = "Fake TTS (test)";
  missingEnv = ["FAKE_TTS=1"];

  isConfigured() {
    return process.env.FAKE_TTS === "1";
  }

  getSupportedLanguages() {
    return ["en", "fr", "es", "de", "it", "pt", "ar", "hi", "ja", "ko", "zh"];
  }

  getCapabilities(cfg: ReturnType<typeof getVoiceoverConfig>): ProviderCapabilities {
    return {
      provider: this.id,
      label: this.label,
      configured: this.isConfigured(),
      enabled: true,
      missingEnv: this.isConfigured() ? [] : this.missingEnv,
      supportsSpeed: true,
      supportsStyles: true,
      languages: this.getSupportedLanguages(),
      notes: "Local silent audio generator used for automated tests. Not for production use.",
    };
  }

  async getVoices(): Promise<Voice[]> {
    return [
      {
        id: "fake-default",
        provider: this.id,
        name: "Fake Voice",
        gender: "neutral",
        languages: this.getSupportedLanguages(),
        accent: null,
        styles: ["natural", "conversational", "professional", "friendly", "energetic", "calm", "deep", "storytelling", "news", "documentary"],
        description: "Fake voice for automated tests.",
        category: "preset",
        previewAvailable: true,
      },
    ];
  }

  async generateSpeech(req: SpeechRequest): Promise<SpeechResult> {
    if (!this.isConfigured()) {
      throw new VoiceProviderError("Fake TTS is not enabled. Set FAKE_TTS=1.", {
        code: "provider_not_configured",
        status: 503,
        provider: this.id,
      });
    }
    const input = req.text.trim();
    if (!input) {
      throw new VoiceProviderError("There is no text to speak.", { code: "empty_text", status: 400, provider: this.id });
    }
    const seconds = Math.max(1, Math.ceil(input.length / 12));
    const out = path.join(os.tmpdir(), `fake-tts-${crypto.randomUUID()}.mp3`);
    await run(ffmpegPath(), ["-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=1", "-t", String(seconds), "-q:a", "9", "-acodec", "libmp3lame", out], {
      label: "Fake TTS",
      timeoutMs: 60_000,
    });
    const audio = fs.readFileSync(out);
    try {
      fs.rmSync(out, { force: true });
    } catch {
      /* ignore */
    }
    if (!audio.length) throw new VoiceProviderError("Fake TTS returned empty audio.", { code: "empty_audio", provider: this.id });
    return {
      audio,
      mime: "audio/mpeg",
      provider: this.id,
      voiceId: "fake-default",
      characters: input.length,
      estimatedCostUsd: 0,
    };
  }

  async healthCheck() {
    return this.isConfigured()
      ? { ok: true, message: "Fake TTS is enabled." }
      : { ok: false, message: "Set FAKE_TTS=1 to enable Fake TTS." };
  }
}

/* ------------------------------------------------------------------ */
/* Registry + caches                                                   */
/* ------------------------------------------------------------------ */

const ADAPTERS: VoiceProvider[] = [
  new OpenAiVoiceProvider(),
  new ElevenLabsVoiceProvider(),
  new GoogleVoiceProvider(),
  new FakeVoiceProvider(),
];

export function allProviders() {
  return ADAPTERS;
}

export function getProvider(id: string): VoiceProvider | null {
  return ADAPTERS.find((p) => p.id === id) ?? null;
}

export function providerCapabilities(cfg = getVoiceoverConfig()): ProviderCapabilities[] {
  return ADAPTERS.map((p) => p.getCapabilities(cfg));
}

/** A provider is usable when it is configured, enabled in admin, and known to the registry. */
export function resolveProvider(providerId: string | null | undefined, cfg = getVoiceoverConfig()) {
  const id = String(providerId || cfg.providers.default || "").toLowerCase();
  const provider = getProvider(id);
  if (!provider) throw new VoiceProviderError("Choose a supported voice provider.", { code: "unknown_provider", status: 400, provider: id });
  if (cfg.providers.enabled[provider.id] === false) {
    throw new VoiceProviderError(`${provider.label} is disabled by the administrator.`, {
      code: "provider_disabled",
      status: 503,
      provider: provider.id,
    });
  }
  if (!provider.isConfigured()) {
    throw new VoiceProviderError(
      `${provider.label} is not configured on this server (${provider.missingEnv.join(" or ")}).`,
      { code: "provider_not_configured", status: 503, provider: provider.id },
    );
  }
  return provider;
}

const VOICE_TTL_MS = 10 * 60_000;

export async function getVoicesForProvider(providerId: string, opts: { refresh?: boolean } = {}): Promise<Voice[]> {
  const cfg = getVoiceoverConfig();
  const provider = resolveProvider(providerId, cfg);
  const db = getDb();
  const cacheKey = `voices:${provider.id}`;
  if (!opts.refresh) {
    const row = db.prepare("SELECT audio_key, created_at FROM voice_cache WHERE cache_key = ?").get(cacheKey) as
      | { audio_key: string; created_at: string }
      | undefined;
    if (row && Date.now() - new Date(row.created_at).getTime() < VOICE_TTL_MS) {
      try {
        return JSON.parse(row.audio_key) as Voice[];
      } catch {
        /* refetch */
      }
    }
  }
  const voices = await provider.getVoices(cfg);
  db.prepare(
    `INSERT INTO voice_cache (cache_key, provider, voice_id, kind, audio_key, mime, duration, created_at)
     VALUES (?, ?, '*', 'list', ?, 'application/json', 0, ?)
     ON CONFLICT(cache_key) DO UPDATE SET audio_key = excluded.audio_key, created_at = excluded.created_at`,
  ).run(cacheKey, provider.id, JSON.stringify(voices), now());
  return voices;
}

export function previewUrlForKey(key: string) {
  return `/api/media/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Short voice preview, cached on disk and in the database. A voice preview is
 * a few seconds long, never a full script.
 */
export async function getOrCreatePreview(providerId: string, voiceId: string): Promise<{ key: string; cached: boolean }> {
  const cfg = getVoiceoverConfig();
  const provider = resolveProvider(providerId, cfg);
  const db = getDb();
  const cacheKey = `preview:${provider.id}:${voiceId}`;
  const row = db.prepare("SELECT audio_key FROM voice_cache WHERE cache_key = ?").get(cacheKey) as
    | { audio_key: string }
    | undefined;
  if (row && fs.existsSync(resolveKey(row.audio_key))) return { key: row.audio_key, cached: true };
  const result = await provider.generateSpeech(
    { text: cfg.previewText, voiceId, style: "natural", speed: 1 },
    cfg,
  );
  const key = keys.voicePreview(provider.id, voiceId);
  const abs = resolveKey(key);
  ensureParent(abs);
  fs.writeFileSync(abs, result.audio);
  db.prepare(
    `INSERT INTO voice_cache (cache_key, provider, voice_id, kind, audio_key, mime, duration, created_at)
     VALUES (?, ?, ?, 'preview', ?, ?, 0, ?)
     ON CONFLICT(cache_key) DO UPDATE SET audio_key = excluded.audio_key, created_at = excluded.created_at`,
  ).run(cacheKey, provider.id, voiceId, key, result.mime, now());
  return { key, cached: false };
}

export function clearVoiceListCache(providerId?: string) {
  const db = getDb();
  if (providerId) db.prepare("DELETE FROM voice_cache WHERE kind = 'list' AND provider = ?").run(providerId);
  else db.prepare("DELETE FROM voice_cache WHERE kind = 'list'").run();
}

export function removeVoicePreview(provider: string, voiceId: string) {
  const db = getDb();
  const cacheKey = `preview:${provider}:${voiceId}`;
  const row = db.prepare("SELECT audio_key FROM voice_cache WHERE cache_key = ?").get(cacheKey) as
    | { audio_key: string }
    | undefined;
  if (row) {
    removeKey(row.audio_key);
    db.prepare("DELETE FROM voice_cache WHERE cache_key = ?").run(cacheKey);
  }
}

export { languageLabel };
