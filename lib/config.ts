import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { FEATURE_KEYS, isFeatureEnabled } from "./feature-flags";

export const APP_NAME = "01CLIP";

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const openaiKey = process.env.OPENAI_API_KEY || "";
const openaiBaseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const openaiModel = process.env.OPENAI_MODEL || "gpt-4o-mini";

// Gemini is OpenAI-compatible for chat completions and has its own speech-to-text
// and file APIs. When GEMINI_API_KEY (or GOOGLE_API_KEY) is set it takes
// precedence over the other providers.
const geminiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();

// Groq provides fast OpenAI-compatible Whisper transcription.
const groqKey = (process.env.GROQ_API_KEY || "").trim();
const groqBaseUrl = "https://api.groq.com/openai/v1";
const groqTranscriptionModel = process.env.GROQ_TRANSCRIBE_MODEL || "whisper-large-v3";
const geminiBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
const geminiAnalysisModel = process.env.GEMINI_MODEL || "gemini-4-hydrogen";

// DeepSeek is OpenAI-compatible. When DEEPSEEK_API_KEY is set it becomes the
// default model for transcript moment detection and clip analysis.
const deepseekKey = (process.env.DEEPSEEK_API_KEY || "").trim();
const deepseekBaseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
const deepseekModel = process.env.DEEPSEEK_MODEL || "deepseek-flash";

// Token prices in USD per 1M tokens, used for the rough cost estimate shown
// after an analysis. Peak DeepSeek rates; OpenAI gpt-4o-mini rates.
function analysisPrices() {
  if (deepseekKey) {
    return /pro/i.test(deepseekModel)
      ? { input: 1.32, output: 3.96 }
      : { input: 0.3, output: 1.2 };
  }
  return { input: 0.15, output: 0.6 };
}

const prices = analysisPrices();

export const config = {
  appName: APP_NAME,
  appUrl: process.env.APP_URL || "http://localhost:3002",
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 500),
  maxDurationSeconds: num(process.env.MAX_DURATION_SECONDS, 3 * 60 * 60),
  workerMode: (process.env.WORKER_MODE === "external" ? "external" : "inline") as
    | "inline"
    | "external",
  // Optional Modal web endpoint used by the Fly-side dispatcher. When empty,
  // Modal dispatch stays disabled and the existing worker behaviour is unchanged.
  modalEndpointUrl: (process.env.MODAL_ENDPOINT_URL || "").trim().replace(/\/+$/, ""),
  openaiKey,
  openaiBaseUrl,
  openaiModel,
  geminiKey,
  geminiBaseUrl,
  geminiAnalysisModel,
  deepseekKey,
  deepseekBaseUrl,
  deepseekModel,
  // LLM used for transcript moment detection and AI clip analysis.
  // Gemini wins when its key is present, then DeepSeek, then OpenAI.
  analysisKey: geminiKey || deepseekKey || openaiKey,
  analysisBaseUrl: geminiKey
    ? `${geminiBaseUrl}/openai`
    : deepseekKey
      ? deepseekBaseUrl
      : openaiBaseUrl,
  analysisModel: geminiKey ? geminiAnalysisModel : deepseekKey ? deepseekModel : openaiModel,
  analysisProvider: geminiKey ? "gemini" : deepseekKey ? "deepseek" : openaiKey ? "openai" : "none",
  // Gemini and DeepSeek support JSON output ({type:"json_object"}) but not
  // OpenAI's strict json_schema response format.
  analysisJsonSchema: !(geminiKey || deepseekKey),
  analysisInputPrice: prices.input,
  analysisOutputPrice: prices.output,
  // Transcription provider. Groq (Whisper) wins when its key is present, then
  // Gemini, then an OpenAI-compatible service or local Whisper.
  transcriptionProvider: groqKey
    ? "groq"
    : process.env.TRANSCRIPTION_API_KEY
      ? "custom"
      : openaiKey
        ? "openai"
        : process.env.WHISPER_CMD
          ? "local"
          : "none",
  transcriptionKey: groqKey || (process.env.TRANSCRIPTION_API_KEY || process.env.OPENAI_API_KEY || "").trim(),
  transcriptionBaseUrl: groqKey
    ? groqBaseUrl
    : (process.env.TRANSCRIPTION_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
  transcriptionModel: groqKey
    ? groqTranscriptionModel
    : process.env.TRANSCRIPTION_MODEL || process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1",
  whisperCmd: process.env.WHISPER_CMD || "",
  storageDir: path.resolve(process.env.STORAGE_DIR || "storage"),
  paystackKey: process.env.PAYSTACK_SECRET_KEY || "",
  youtubeApiKey: (process.env.YOUTUBE_API_KEY || process.env.API_KEY || "").trim(),
  voiddlKey: (process.env.VOIDDL_KEY || "").trim(),
  twitchClientId: process.env.TWITCH_CLIENT_ID || "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET || "",
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  // Performance tuning (all optional; defaults suit a 1 vCPU / 1 GB machine).
  workerConcurrency: Math.min(4, num(process.env.WORKER_CONCURRENCY, 1)),
  transcribeConcurrency: Math.min(6, num(process.env.TRANSCRIBE_CONCURRENCY, 3)),
  transcribeChunkSeconds: Math.max(30, num(process.env.TRANSCRIBE_CHUNK_SECONDS, 600)),
  transcribeRetries: Math.min(5, num(process.env.TRANSCRIBE_RETRIES, 2)),
  analysisConcurrency: Math.min(6, num(process.env.ANALYSIS_CONCURRENCY, 3)),
  clipRenderConcurrency: Math.min(4, num(process.env.CLIP_RENDER_CONCURRENCY, 1)),
  ffmpegConcurrency: Math.min(8, num(process.env.FFMPEG_CONCURRENCY, 2)),
  analysisCacheTtlDays: Math.min(90, num(process.env.ANALYSIS_CACHE_TTL_DAYS, 7)),
  workRetentionHours: Math.max(1, num(process.env.WORK_RETENTION_HOURS, 24)),
  uploadParallelism: Math.min(6, num(process.env.UPLOAD_PARALLELISM, 3)),
  uploadTokenTtlSeconds: Math.max(300, num(process.env.UPLOAD_TOKEN_TTL_SECONDS, 6 * 3600)),
};

export const freeCredits = num(process.env.FREE_MONTHLY_CREDITS, 120);
export const proCredits = num(process.env.PRO_MONTHLY_CREDITS, 1200);

export type PlanId = "free" | "pro" | "premium";

export const PLAN_IDS: PlanId[] = ["free", "pro", "premium"];

export const PLANS: Record<
  PlanId,
  {
    id: PlanId;
    name: string;
    price: number;
    currency: string;
    credits: number;
    maxClips: number;
    maxExportHeight: number;
    captionPresets: number;
    priority: boolean;
    description: string;
    features: string[];
  }
> = {
  free: {
    id: "free",
    name: "Free",
    price: 0,
    currency: "USD",
    credits: 100,
    maxClips: 3,
    maxExportHeight: 720,
    captionPresets: 4,
    priority: false,
    description: "Try the full pipeline with 100 free credits every day.",
    features: [
      "100 credits per day, refreshed daily",
      "Up to 3 clips per project",
      "Standard quality · 720p MP4 exports",
      "4 caption presets",
      "Basic AI clipping and centre crop",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    price: 19,
    currency: "USD",
    credits: 1500,
    maxClips: 15,
    maxExportHeight: 1080,
    captionPresets: 10,
    priority: false,
    description: "For creators publishing short-form video every week.",
    features: [
      "1,500 credits every billing month",
      "Up to 15 clips per project",
      "High quality · 1080p MP4 exports",
      "All 10 caption presets + custom styling",
      "Smart Reframe, AI script and voiceover pricing",
      "Manual reframe positioning and watermark",
    ],
  },
  premium: {
    id: "premium",
    name: "Premium",
    price: 39,
    currency: "USD",
    credits: 3000,
    maxClips: 30,
    maxExportHeight: 1080,
    captionPresets: 10,
    priority: true,
    description: "For teams and full-time creators who ship every day.",
    features: [
      "3,000 credits every billing month",
      "Everything in Pro",
      "Higher generation allowance and 30 clips per project",
      "Premium features including AI dubbing pricing",
      "Higher processing priority where supported",
      "All 10 caption presets + custom styling",
    ],
  },
};

export function planFor(id: string | null | undefined) {
  return PLANS[id === "premium" ? "premium" : id === "pro" ? "pro" : "free"];
}

/** Diagnostics surfaced in the UI so demo/heuristic mode is never disguised. */
export function providerStatus(userId?: string | null) {
  const aiTranscription = isFeatureEnabled(FEATURE_KEYS.aiTranscription, userId);
  const aiAnalysis = isFeatureEnabled(FEATURE_KEYS.aiAnalysis, userId);
  const rawTranscription =
    config.transcriptionProvider === "groq"
      ? "groq"
      : config.transcriptionKey
        ? "openai"
        : config.whisperCmd
          ? "local-whisper"
          : "manual";
  const transcription = aiTranscription ? rawTranscription : "manual";
  const moments = aiAnalysis && config.analysisKey ? "llm" : "heuristic";
  return {
    transcription,
    moments,
    payments: config.paystackKey ? "paystack" : "unconfigured",
    mode: moments === "llm" ? "ai" : "heuristic",
    workerMode: config.workerMode,
  } as const;
}

let cachedSecret: string | null = null;

/** Persistent dev secret, so sessions and media signatures survive restarts. */
export function appSecret(): string {
  const fromEnv = process.env.SESSION_SECRET;
  if (fromEnv) return fromEnv;
  if (cachedSecret) return cachedSecret;
  const dataDir = path.resolve("data");
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, ".clipflow-secret");
  if (fs.existsSync(file)) {
    cachedSecret = fs.readFileSync(file, "utf8").trim();
  } else {
    cachedSecret = crypto.randomBytes(48).toString("hex");
    fs.writeFileSync(file, cachedSecret, { mode: 0o600 });
  }
  return cachedSecret;
}

export function signingSecret(): string {
  return process.env.SIGNING_SECRET || appSecret();
}
