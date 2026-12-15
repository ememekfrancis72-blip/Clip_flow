import fs from "node:fs";
import { getDb, now, uid } from "../db";
import { config, planFor, type PlanId } from "../config";
import {
  getCreditConfig,
  getWalletSummary,
  releaseReservation,
  reserveCredits,
  settleReservation,
} from "../credits";
import { keys, removeKey, resolveKey, exists } from "../storage";
import { providerStatus } from "../config";
import {
  getVoiceoverConfig,
  languageLabel,
  VOICE_STYLES,
  type VoiceoverConfig,
  type VoiceStyleId,
} from "./config";
import {
  getProvider,
  getVoicesForProvider,
  resolveProvider,
  VoiceProviderError,
  type Voice,
} from "./providers";

export class VoiceError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(message: string, status = 400, code = "voice_error", extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "VoiceError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export type VoiceoverMode = "narrator" | "explainer" | "dub";

export type VoiceoverRow = {
  id: string;
  user_id: string;
  project_id: string | null;
  clip_id: string | null;
  parent_id: string | null;
  mode: VoiceoverMode;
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
  audio_mime: string;
  audio_duration: number;
  dubbed_video_key: string | null;
  status: string;
  stage: string;
  progress: number;
  error: string | null;
  reservation_id: string | null;
  credits_charged: number;
  provider_cost_usd: number;
  usage_meta: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type VoiceoverSegmentRow = {
  id: string;
  voiceover_id: string;
  idx: number;
  text: string;
  translated_text: string;
  start_sec: number | null;
  end_sec: number | null;
  audio_key: string | null;
  audio_duration: number;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type VoiceoverSettings = {
  tone?: string;
  audience?: string;
  preset?: string;
  instructions?: string;
  targetDurationSec?: number;
  explainerStyle?: string;
  originalVolume?: number;
  speechVolume?: number;
  keepOriginal?: boolean;
  ducking?: boolean;
  sourceType?: "clip" | "project" | "none";
  reuseExistingTranscript?: boolean;
  contextUsed?: string[];
  originalAudioKey?: string;
};

export function parseSettings(row: { settings: string }): VoiceoverSettings {
  try {
    return JSON.parse(row.settings) as VoiceoverSettings;
  } catch {
    return {};
  }
}

export function parseUsageMeta(row: { usage_meta: string }): Record<string, unknown> {
  try {
    return JSON.parse(row.usage_meta) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function splitScriptIntoParagraphs(script: string, maxLen = 380): string[] {
  const clean = script.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const blocks = clean
    .split(/\n{2,}|\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const block of blocks) {
    if (block.length <= maxLen) {
      chunks.push(block);
      continue;
    }
    const sentences = block.match(/[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g) ?? [block];
    let current = "";
    for (const sentence of sentences) {
      const s = sentence.trim();
      if (!s) continue;
      if (current && (current + " " + s).length > maxLen) {
        chunks.push(current);
        current = s;
      } else {
        current = current ? `${current} ${s}` : s;
      }
      while (current.length > maxLen * 1.6) {
        // Extremely long sentence with no punctuation: hard split on a space.
        let cut = current.lastIndexOf(" ", maxLen);
        if (cut < 40) cut = maxLen;
        chunks.push(current.slice(0, cut).trim());
        current = current.slice(cut).trim();
      }
    }
    if (current) chunks.push(current);
  }
  return chunks.filter((c) => c.length > 0);
}

export function scriptStats(script: string, speed = 1) {
  const chars = script.length;
  const words = script.trim() ? script.trim().split(/\s+/).length : 0;
  // Rough estimate only. Real duration comes from generated audio.
  const wpm = 150 * Math.max(0.5, Math.min(2, speed || 1));
  const seconds = words > 0 ? Math.round((words / wpm) * 60 * 10) / 10 : 0;
  return { characters: chars, words, estimatedSeconds: seconds };
}

export function estimateCreditsForSeconds(seconds: number, mode: VoiceoverMode, cfg: VoiceoverConfig = getVoiceoverConfig()) {
  const perMinute = mode === "dub" ? cfg.pricing.dubbingPerMinuteCredits : cfg.pricing.perMinuteCredits;
  const minutes = Math.max(0, seconds) / 60;
  return Math.max(cfg.pricing.minCredits, Math.ceil(minutes * perMinute));
}

export function planAccessError(planId: PlanId, mode: VoiceoverMode, cfg: VoiceoverConfig): string | null {
  const key = mode === "dub" ? "dubbing" : mode;
  const allowed = cfg.planAccess[key as keyof VoiceoverConfig["planAccess"]] ?? [];
  if (!allowed.includes(planId)) {
    return `${mode === "dub" ? "AI Dubbing" : mode === "explainer" ? "AI Video Explainer" : "AI Narrator"} is not included in the ${planFor(planId).name} plan.`;
  }
  return null;
}

export function validateStyle(planId: PlanId, style: string, cfg: VoiceoverConfig): VoiceStyleId {
  const id = (VOICE_STYLES.find((s) => s.id === style)?.id ?? "natural") as VoiceStyleId;
  if (planId === "free" && !cfg.freeAllowedStyles.includes(id)) {
    throw new VoiceError(
      `The ${id} voice style is available on Pro and Premium. Free plan styles: ${cfg.freeAllowedStyles.join(", ")}.`,
      403,
      "style_not_in_plan",
    );
  }
  return id;
}

export function monthlyVoiceUsage(userId: string) {
  const db = getDb();
  const start = `${now().slice(0, 7)}-01T00:00:00.000Z`;
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(characters),0) AS characters, COALESCE(SUM(audio_seconds),0) AS seconds, COALESCE(SUM(cost_credits),0) AS credits, COALESCE(SUM(provider_cost_usd),0) AS provider_cost FROM voiceover_usage WHERE user_id = ? AND created_at >= ?",
    )
    .get(userId, start) as { characters: number; seconds: number; credits: number; provider_cost: number };
  return {
    characters: Number(row.characters) || 0,
    seconds: Math.round((Number(row.seconds) || 0) * 10) / 10,
    credits: Number(row.credits) || 0,
    providerCostUsd: Number(row.provider_cost) || 0,
  };
}

export function checkUsageLimits(
  userId: string,
  planId: PlanId,
  cfg: VoiceoverConfig,
  add: { characters?: number; seconds?: number },
) {
  const used = monthlyVoiceUsage(userId);
  const charLimit = cfg.planMonthlyCharacters[planId] ?? 0;
  const minLimit = cfg.planMonthlyMinutes[planId] ?? 0;
  if (charLimit > 0 && used.characters + (add.characters ?? 0) > charLimit) {
    throw new VoiceError(
      `This request would pass your monthly voiceover character allowance (${used.characters.toLocaleString()} of ${charLimit.toLocaleString()} used). Upgrade your plan or wait for next month.`,
      402,
      "character_limit",
      { used: used.characters, limit: charLimit, requested: add.characters ?? 0 },
    );
  }
  if (minLimit > 0 && used.seconds / 60 + (add.seconds ?? 0) / 60 > minLimit) {
    throw new VoiceError(
      `This request would pass your monthly voiceover minute allowance (${(used.seconds / 60).toFixed(1)} of ${minLimit} minutes used). Upgrade your plan or wait for next month.`,
      402,
      "minute_limit",
      { used: used.seconds, limit: minLimit * 60, requested: add.seconds ?? 0 },
    );
  }
  return used;
}

/* ------------------------------------------------------------------ */
/* LLM helpers for script writing and translation                      */
/* ------------------------------------------------------------------ */

export function llmConfigured() {
  return Boolean(config.analysisKey);
}

export async function llmComplete(params: {
  system: string;
  user: string;
  temperature?: number;
  json?: boolean;
  maxTokens?: number;
}): Promise<string> {
  if (!config.analysisKey) {
    throw new VoiceError(
      "AI script generation needs a language model key on the server (OPENAI_API_KEY or DEEPSEEK_API_KEY). You can still write your own script.",
      503,
      "llm_not_configured",
    );
  }
  const res = await fetch(`${config.analysisBaseUrl}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.analysisKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.analysisModel,
      temperature: params.temperature ?? 0.5,
      max_tokens: params.maxTokens ?? 1600,
      ...(params.json ? { response_format: { type: "json_object" } } : {}),
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
    }),
  });
  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let detail = "";
    try {
      detail = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? "";
    } catch {
      detail = raw.slice(0, 160);
    }
    throw new VoiceError(
      res.status === 401
        ? "The language model key was rejected. Check OPENAI_API_KEY or DEEPSEEK_API_KEY."
        : `Script generation failed (${res.status})${detail ? `: ${detail}` : ""}`,
      res.status === 401 ? 503 : 502,
      "llm_error",
    );
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content?.trim() ?? "";
  if (!content) throw new VoiceError("The language model returned an empty response.", 502, "llm_empty");
  return content;
}

/** Strips markdown fences and leading labels from generated scripts. */
export function cleanScriptOutput(raw: string) {
  return raw
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/```$/i, "")
    .replace(/^(narration|voiceover|script|translation)\s*:\s*/i, "")
    .trim();
}

const PRESET_INSTRUCTIONS: Record<string, string> = {
  engage: "Create an engaging introduction that hooks the viewer in the first sentence.",
  explain_video: "Explain clearly what happens in this video, step by step.",
  shorts: "Write a YouTube Shorts narration: short punchy sentences, a hook, a quick payoff.",
  entertaining: "Make the narration entertaining, lively and fun.",
  documentary: "Write a documentary-style narration: measured, vivid and factual.",
  conversational: "Make it sound natural and conversational, like a real person talking.",
  product: "Write a professional product explanation focused on benefits and use cases.",
  educational: "Write an educational narration that teaches the viewer something specific.",
  suspense: "Write suspenseful storytelling narration that builds tension and resolves it.",
};

export function presetsForClient() {
  return Object.entries(PRESET_INSTRUCTIONS).map(([id, hint]) => ({ id, hint }));
}

export async function generateNarratorScript(params: {
  topic: string;
  tone?: string;
  audience?: string;
  durationSec?: number;
  language?: string;
  preset?: string;
  instructions?: string;
}) {
  const topic = params.topic.trim();
  if (!topic) throw new VoiceError("Describe the topic or paste context for the script.", 400);
  if (topic.length > 2000) throw new VoiceError("Topic is too long (max 2000 characters).", 400);
  const duration = Math.max(10, Math.min(600, Number(params.durationSec) || 45));
  const words = Math.round((duration / 60) * 150);
  const preset = params.preset ? PRESET_INSTRUCTIONS[params.preset] ?? "" : "";
  const languageName = languageLabel(params.language || "en");
  const system =
    "You are ClipFlow's narration script writer. Write ONLY the narration script that will be read aloud. No scene directions, no stage directions, no emojis, no markdown headings, no timestamps. Use plain text paragraphs separated by blank lines. Do not invent facts that are not in the provided context.";
  const user = [
    `Topic or context: ${topic}`,
    preset ? `Style requirement: ${preset}` : "",
    params.tone ? `Tone: ${params.tone}` : "",
    params.audience ? `Target audience: ${params.audience}` : "",
    `Desired narration length: about ${duration} seconds (roughly ${words} words).`,
    `Language: ${languageName}. Write the script in that language.`,
    params.instructions ? `Additional instructions: ${params.instructions}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const script = cleanScriptOutput(await llmComplete({ system, user, temperature: 0.7 }));
  return { script, ...scriptStats(script, 1), requestedDurationSec: duration };
}

/**
 * Builds video context strictly from data ClipFlow already has: stored
 * transcripts, clip analysis and clip descriptions. Visual details are only
 * included when the stored analysis contains them.
 */
export function buildVideoContext(params: { userId: string; projectId?: string | null; clipId?: string | null }) {
  const db = getDb();
  const parts: string[] = [];
  const used: string[] = [];
  let projectId = params.projectId ?? null;
  let clipRow: { title: string; transcript: string; start_time: number; end_time: number; duration: number; description: string; reason: string; project_id: string } | undefined;

  if (params.clipId) {
    clipRow = db
      .prepare(
        "SELECT title, transcript, start_time, end_time, duration, description, reason, project_id FROM clips WHERE id = ? AND user_id = ?",
      )
      .get(params.clipId, params.userId) as typeof clipRow;
    if (!clipRow) throw new VoiceError("Clip not found.", 404, "not_found");
    projectId = clipRow.project_id;
  }

  if (projectId) {
    const project = db
      .prepare("SELECT id, title, duration, ai_prompt, transcript_mode FROM projects WHERE id = ? AND user_id = ?")
      .get(projectId, params.userId) as
      | { id: string; title: string; duration: number | null; ai_prompt: string | null; transcript_mode: string | null }
      | undefined;
    if (!project) throw new VoiceError("Project not found.", 404, "not_found");
    parts.push(`Video title: ${project.title || "Untitled"}.`);
    if (project.duration) parts.push(`Video duration: ${Math.round(project.duration)} seconds.`);
    if (project.ai_prompt) parts.push(`Creator's original clipping instruction: ${project.ai_prompt}.`);
    used.push("project metadata");

    if (clipRow) {
      parts.push(
        `Selected clip: "${clipRow.title}" from ${clipRow.start_time.toFixed(1)}s to ${clipRow.end_time.toFixed(1)}s (${clipRow.duration.toFixed(1)}s).`,
      );
      if (clipRow.description) parts.push(`Clip analysis description: ${clipRow.description}`);
      if (clipRow.reason) parts.push(`Why this clip was selected: ${clipRow.reason}`);
      if (clipRow.transcript?.trim()) {
        parts.push(`Clip transcript:\n${clipRow.transcript.trim().slice(0, 6000)}`);
        used.push("clip transcript");
      }
      used.push("clip analysis");
    }

    if (!clipRow || !clipRow.transcript?.trim()) {
      const tr = db
        .prepare("SELECT content, timestamps FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(projectId) as { content: string; timestamps: string } | undefined;
      if (tr?.content?.trim()) {
        let text = tr.content.trim();
        try {
          const parsed = JSON.parse(tr.timestamps) as { segments?: Array<{ start: number; end: number; text: string }> };
          if (parsed.segments?.length) {
            const segs = clipRow
              ? parsed.segments.filter((s) => s.end > clipRow!.start_time - 1 && s.start < clipRow!.end_time + 1)
              : parsed.segments.slice(0, 80);
            if (segs.length) {
              text = segs
                .map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text}`)
                .join("\n")
                .slice(0, 8000);
            }
          }
        } catch {
          /* use plain text */
        }
        parts.push(`Video transcript:\n${text}`);
        used.push("video transcript");
      }
      const candidates = db
        .prepare(
          `SELECT c.title, c.description, c.reason, c.start_time, c.end_time FROM ai_candidates c
           JOIN ai_analyses a ON a.id = c.analysis_id
           WHERE a.project_id = ? AND a.user_id = ? ORDER BY a.created_at DESC, c.overall DESC LIMIT 6`,
        )
        .all(projectId, params.userId) as Array<{ title: string; description: string; reason: string; start_time: number; end_time: number }>;
      if (candidates.length) {
        parts.push(
          "Existing AI clip analysis (selected moments):\n" +
            candidates
              .map((c) => `- [${c.start_time.toFixed(1)}-${c.end_time.toFixed(1)}] ${c.title}: ${c.description} (${c.reason})`)
              .join("\n"),
        );
        used.push("AI clip analysis");
      }
    }
  }

  if (!clipRow?.transcript?.trim() && !parts.some((p) => p.startsWith("Video transcript")) && !clipRow) {
    throw new VoiceError("Choose a video or clip with a transcript so the explainer has real context to work from.", 400, "no_context");
  }
  if (!parts.some((p) => p.startsWith("Video transcript") || p.startsWith("Clip transcript"))) {
    throw new VoiceError(
      "This video has no transcript yet. Add or generate a transcript first, then try Video Explainer again. I will not guess what the video shows.",
      400,
      "no_transcript",
    );
  }
  return { context: parts.join("\n\n"), sources: used, projectId, clipId: clipRow ? params.clipId ?? null : null };
}

export async function generateExplainerScript(params: {
  userId: string;
  projectId?: string | null;
  clipId?: string | null;
  style?: string;
  tone?: string;
  instructions?: string;
  durationSec?: number;
  language?: string;
}) {
  const ctx = buildVideoContext(params);
  const style = params.style || "documentary";
  const duration = Math.max(10, Math.min(600, Number(params.durationSec) || 45));
  const words = Math.round((duration / 60) * 150);
  const system = `You are ClipFlow's AI Video Explainer writer. Write a narration script that explains this video using ONLY the supplied context (transcript, clip analysis, metadata). Never invent events, dialogue, people or visual facts that are not in the context. If there is no visual description, do not describe what the video looks like. Output ONLY the spoken narration as plain text paragraphs separated by blank lines. No emojis, no markdown, no headings, no scene directions.`;
  const user = [
    `Narration style: ${style}.`,
    `Desired length: about ${duration} seconds (roughly ${words} words).`,
    `Language: ${languageLabel(params.language || "en")}. Write in that language.`,
    params.tone ? `Tone: ${params.tone}` : "",
    params.instructions ? `Additional instructions: ${params.instructions}` : "",
    `Video context (from ClipFlow's stored data):\n${ctx.context}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const script = cleanScriptOutput(await llmComplete({ system, user, temperature: 0.5 }));
  return { script, ...scriptStats(script, 1), contextSources: ctx.sources, projectId: ctx.projectId, clipId: ctx.clipId };
}

/* ------------------------------------------------------------------ */
/* Voiceover records                                                   */
/* ------------------------------------------------------------------ */

export function getVoiceoverForUser(id: string, userId: string): VoiceoverRow {
  const row = getDb().prepare("SELECT * FROM voiceovers WHERE id = ? AND user_id = ?").get(id, userId) as
    | VoiceoverRow
    | undefined;
  if (!row) throw new VoiceError("Voiceover not found.", 404, "not_found");
  return row;
}

export function listSegments(voiceoverId: string): VoiceoverSegmentRow[] {
  return getDb()
    .prepare("SELECT * FROM voiceover_segments WHERE voiceover_id = ? ORDER BY idx ASC")
    .all(voiceoverId) as VoiceoverSegmentRow[];
}

const STYLE_PROMPT_NAMES = Object.fromEntries(VOICE_STYLES.map((s) => [s.id, s.label]));

export function styleLabel(id: string) {
  return STYLE_PROMPT_NAMES[id] ?? "Natural";
}

export function favouritesFor(userId: string): Array<{ provider: string; voice_id: string }> {
  return getDb()
    .prepare("SELECT provider, voice_id FROM user_favourite_voices WHERE user_id = ?")
    .all(userId) as Array<{ provider: string; voice_id: string }>;
}

export function setFavourite(userId: string, provider: string, voiceId: string, favourite: boolean) {
  const db = getDb();
  if (favourite) {
    db.prepare(
      "INSERT OR IGNORE INTO user_favourite_voices (user_id, provider, voice_id, created_at) VALUES (?, ?, ?, ?)",
    ).run(userId, provider, voiceId, now());
  } else {
    db.prepare("DELETE FROM user_favourite_voices WHERE user_id = ? AND provider = ? AND voice_id = ?").run(
      userId,
      provider,
      voiceId,
    );
  }
  return favouritesFor(userId);
}

export function getVoicePreferences(userId: string) {
  return (
    (getDb()
      .prepare("SELECT default_provider, default_voice_id FROM user_voice_preferences WHERE user_id = ?")
      .get(userId) as { default_provider: string | null; default_voice_id: string | null } | undefined) ?? {
      default_provider: null,
      default_voice_id: null,
    }
  );
}

export function setVoicePreferences(userId: string, provider: string | null, voiceId: string | null) {
  const db = getDb();
  db.prepare(
    `INSERT INTO user_voice_preferences (user_id, default_provider, default_voice_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET default_provider = excluded.default_provider, default_voice_id = excluded.default_voice_id, updated_at = excluded.updated_at`,
  ).run(userId, provider, voiceId, now());
  return { default_provider: provider, default_voice_id: voiceId };
}

/** Finds a voice in the provider's live/cached list so names are never invented. */
export async function findVoice(providerId: string, voiceId: string, refresh = false): Promise<Voice> {
  const provider = resolveProvider(providerId);
  const voices = await getVoicesForProvider(provider.id, { refresh });
  const voice = voices.find((v) => v.id === voiceId);
  if (!voice) {
    throw new VoiceError(
      "That voice is not in the provider's current voice list. Refresh the voice library and choose again.",
      400,
      "voice_not_found",
    );
  }
  return voice;
}

export function providerStatusSummary() {
  const cfg = getVoiceoverConfig();
  const list = ["openai", "elevenlabs", "google", "fake"].map((id) => {
    const p = getProvider(id);
    return p ? p.getCapabilities(cfg) : null;
  });
  const configured = list.filter((c) => c?.configured && c.enabled);
  const defaultProvider =
    configured.find((c) => c?.provider === cfg.providers.default)?.provider ?? configured[0]?.provider ?? cfg.providers.default;
  return {
    configured: configured.map((c) => c!.provider),
    defaultProvider,
    providers: list.filter(Boolean),
    transcription: providerStatus().transcription,
    llm: config.analysisProvider,
    llmConfigured: Boolean(config.analysisKey),
    voiceover: cfg,
  };
}

export async function listAllVoices(providerFilter?: string | null) {
  const cfg = getVoiceoverConfig();
  const providers = (providerFilter ? [providerFilter] : ["openai", "elevenlabs", "google", "fake"]).map((id) => getProvider(id)).filter(Boolean);
  const out: Array<{ capabilities: ReturnType<NonNullable<typeof providers[number]>["getCapabilities"]>; voices: Voice[]; error?: string }> = [];
  for (const p of providers) {
    const caps = p!.getCapabilities(cfg);
    if (!caps.configured || !caps.enabled) {
      out.push({ capabilities: caps, voices: [] });
      continue;
    }
    try {
      const voices = await getVoicesForProvider(p!.id);
      out.push({ capabilities: caps, voices });
    } catch (e) {
      out.push({ capabilities: caps, voices: [], error: e instanceof Error ? e.message : "Could not load voices." });
    }
  }
  return out;
}

export function languagesFor(voices: Voice[]) {
  const codes = new Set<string>();
  for (const v of voices) for (const l of v.languages) codes.add(l);
  return Array.from(codes)
    .sort()
    .map((code) => ({ code, label: languageLabel(code) }));
}

/* ------------------------------------------------------------------ */
/* Credits, quota + enqueue                                            */
/* ------------------------------------------------------------------ */

export function estimateVoiceover(params: {
  userId: string;
  mode: VoiceoverMode;
  script?: string;
  seconds?: number;
  speed?: number;
  characters?: number;
}): {
  mode: VoiceoverMode;
  estimatedSeconds: number;
  credits: number;
  characters: number;
  available: number;
  plan: PlanId;
  monthlyCharactersUsed: number;
  monthlyCharactersLimit: number;
  monthlySecondsUsed: number;
  monthlySecondsLimit: number;
  perMinuteCredits: number;
  minCredits: number;
  allowed: boolean;
  error?: string;
} {
  const cfg = getVoiceoverConfig();
  const wallet = getWalletSummary(params.userId);
  const plan = wallet.plan;
  const chars = params.characters ?? (params.script?.length ?? 0);
  const seconds = Math.max(
    0,
    params.seconds && params.seconds > 0
      ? params.seconds
      : scriptStats(params.script ?? "", params.speed ?? 1).estimatedSeconds,
  );
  const used = monthlyVoiceUsage(params.userId);
  const access = planAccessError(plan, params.mode, cfg);
  const credits = estimateCreditsForSeconds(seconds, params.mode, cfg);
  return {
    mode: params.mode,
    estimatedSeconds: Math.round(seconds * 10) / 10,
    credits,
    characters: chars,
    available: wallet.available,
    plan,
    monthlyCharactersUsed: used.characters,
    monthlyCharactersLimit: cfg.planMonthlyCharacters[plan] ?? 0,
    monthlySecondsUsed: used.seconds,
    monthlySecondsLimit: (cfg.planMonthlyMinutes[plan] ?? 0) * 60,
    perMinuteCredits: params.mode === "dub" ? cfg.pricing.dubbingPerMinuteCredits : cfg.pricing.perMinuteCredits,
    minCredits: cfg.pricing.minCredits,
    allowed: !access,
    error: access ?? undefined,
  };
}

export function chargeScriptGeneration(userId: string, projectId?: string | null, clipId?: string | null) {
  const cfg = getVoiceoverConfig();
  const credits = cfg.pricing.scriptCredits;
  if (credits <= 0) return null;
  const res = reserveCredits({
    userId,
    amount: credits,
    idempotencyKey: `voice-script:${uid()}`,
    description: "AI narration script generation",
    feature: "script",
    projectId: projectId ?? null,
    clipId: clipId ?? null,
  });
  if (!res.ok) {
    throw new VoiceError(res.message, res.error === "insufficient_credits" ? 402 : 400, res.error, {
      required: res.required,
      available: res.available,
      shortfall: res.shortfall,
      nextRefresh: res.nextRefresh,
    });
  }
  settleReservation(res.reservation.id, credits, "AI script generated");
  return { credits, reservationId: res.reservation.id };
}

export function canUseScriptGeneration(plan: PlanId, cfg = getVoiceoverConfig()) {
  return cfg.planAccess.scriptGeneration.includes(plan);
}

export type CreateVoiceoverInput = {
  mode: VoiceoverMode;
  title?: string;
  script?: string;
  projectId?: string | null;
  clipId?: string | null;
  provider: string;
  voiceId: string;
  language: string;
  style?: string;
  speed?: number;
  settings?: VoiceoverSettings;
  idempotencyKey?: string | null;
  modeDup?: never;
};

/**
 * Validates the request, reserves credits and queues a background generation
 * job. Duplicate presses with the same idempotency key return the same job.
 */
export async function createVoiceover(userId: string, planId: PlanId, input: CreateVoiceoverInput) {
  const db = getDb();
  const cfg = getVoiceoverConfig();
  const mode = input.mode;
  if (!["narrator", "explainer", "dub"].includes(mode)) throw new VoiceError("Unknown voiceover mode.", 400);

  const access = planAccessError(planId, mode, cfg);
  if (access) throw new VoiceError(access, 403, "plan_required");

  const idem = (input.idempotencyKey || "").trim().slice(0, 80);
  if (idem) {
    const existing = db
      .prepare("SELECT * FROM voiceovers WHERE user_id = ? AND settings LIKE ? ORDER BY created_at DESC LIMIT 1")
      .get(userId, `%"idempotencyKey":"${idem}"%`) as VoiceoverRow | undefined;
    if (existing) return { voiceover: existing, duplicate: true };
  }

  // Ownership checks: project and clip must belong to the caller.
  let clipRow: { id: string; project_id: string; duration: number; start_time: number; end_time: number; video_key: string | null } | undefined;
  let projectId: string | null = input.projectId ?? null;
  if (input.clipId) {
    clipRow = db
      .prepare("SELECT id, project_id, duration, start_time, end_time, video_key FROM clips WHERE id = ? AND user_id = ?")
      .get(input.clipId, userId) as typeof clipRow;
    if (!clipRow) throw new VoiceError("Clip not found.", 404, "not_found");
    projectId = clipRow.project_id;
  }
  let project: { id: string; duration: number | null; original_video_key: string | null } | undefined;
  if (projectId) {
    project = db
      .prepare("SELECT id, duration, original_video_key FROM projects WHERE id = ? AND user_id = ?")
      .get(projectId, userId) as typeof project;
    if (!project) throw new VoiceError("Project not found.", 404, "not_found");
  }

  const style = validateStyle(planId, input.style || "natural", cfg);
  const speed = Math.max(0.5, Math.min(2, Number(input.speed) || 1));
  const provider = resolveProvider(input.provider, cfg);
  const voice = await findVoice(provider.id, input.voiceId);
  const language =
    voice.languages.find((l) => l.toLowerCase() === String(input.language || "").toLowerCase()) ??
    voice.languages.find((l) => l.toLowerCase().split("-")[0] === String(input.language || "").toLowerCase().split("-")[0]) ??
    "";
  if (!language) {
    throw new VoiceError(
      `The selected voice does not list ${languageLabel(input.language || "en")} as a supported language. Choose a supported language.`,
      400,
      "language_not_supported",
    );
  }

  let script = (input.script ?? "").trim();
  let segmentsInput: Array<{ text: string; startSec?: number | null; endSec?: number | null }> = [];
  let estimatedSeconds = 0;

  if (mode === "dub") {
    if (!clipRow && !project) throw new VoiceError("Choose a video or clip to dub.", 400);
    const sourceDuration = clipRow ? clipRow.duration : Math.max(1, Number(project?.duration) || 0);
    if (sourceDuration <= 0) throw new VoiceError("The selected video has no readable duration.", 400);
    if (planId === "free" && sourceDuration > cfg.limits.freeDubbingMaxMinutes * 60) {
      throw new VoiceError(
        `Free plan dubbing is limited to ${cfg.limits.freeDubbingMaxMinutes} minute(s) per video. Upgrade to dub longer videos.`,
        403,
        "plan_required",
      );
    }
    estimatedSeconds = Math.min(sourceDuration, cfg.limits.maxAudioMinutesPerRequest * 60);
    const hasVideo = Boolean(clipRow?.video_key ? exists(clipRow.video_key) : project?.original_video_key && exists(project.original_video_key));
    if (!hasVideo) throw new VoiceError("The selected video file is not ready yet. Render or upload it first.", 400, "no_video");
  } else {
    if (mode === "explainer") {
      // Validate context up-front so the user gets an immediate clear message.
      buildVideoContext({ userId, projectId, clipId: input.clipId ?? null });
    }
    if (!script) throw new VoiceError("Write or generate a narration script first.", 400, "empty_script");
    if (script.length > cfg.limits.maxScriptCharacters) {
      throw new VoiceError(`Script is too long (${script.length.toLocaleString()} characters). Limit: ${cfg.limits.maxScriptCharacters.toLocaleString()}.`, 400, "script_too_long");
    }
    segmentsInput = splitScriptIntoParagraphs(script).map((text) => ({ text }));
    if (!segmentsInput.length) throw new VoiceError("The script has no speakable text.", 400);
    estimatedSeconds = scriptStats(script, speed).estimatedSeconds;
    if (estimatedSeconds > cfg.limits.maxAudioMinutesPerRequest * 60) {
      throw new VoiceError(`This script is longer than the ${cfg.limits.maxAudioMinutesPerRequest} minute limit for one request. Split it into parts.`, 400, "too_long");
    }
  }

  checkUsageLimits(userId, planId, cfg, {
    characters: mode === "dub" ? 0 : script.length,
    seconds: estimatedSeconds,
  });

  const credits = estimateCreditsForSeconds(estimatedSeconds, mode, cfg);
  const id = uid();
  const settings: VoiceoverSettings & { idempotencyKey?: string } = {
    ...(input.settings ?? {}),
    sourceType: clipRow ? "clip" : project ? "project" : "none",
    keepOriginal: input.settings?.keepOriginal !== false,
    ducking: Boolean(input.settings?.ducking),
    originalVolume: Math.max(0, Math.min(2, Number(input.settings?.originalVolume ?? 0.15))),
    speechVolume: Math.max(0, Math.min(2, Number(input.settings?.speechVolume ?? 1))),
    ...(idem ? { idempotencyKey: idem } : {}),
  };

  const reservation = reserveCredits({
    userId,
    amount: credits,
    idempotencyKey: `voiceover:${id}`,
    description: mode === "dub" ? "AI dubbing" : `AI ${mode === "explainer" ? "video explainer" : "narration"}`,
    feature: mode === "dub" ? "dubbing" : "voiceover",
    projectId,
    clipId: clipRow?.id ?? null,
    breakdown: { mode, estimatedSeconds, credits, provider: provider.id, voiceId: voice.id, language },
  });
  if (!reservation.ok) {
    throw new VoiceError(reservation.message, reservation.error === "insufficient_credits" ? 402 : 400, reservation.error, {
      required: reservation.required,
      available: reservation.available,
      shortfall: reservation.shortfall,
      nextRefresh: reservation.nextRefresh,
    });
  }

  const nowIso = now();
  const title =
    (input.title || "").trim().slice(0, 120) ||
    (mode === "dub" ? `Dubbing → ${languageLabel(language)}` : mode === "explainer" ? "Video explainer" : "AI narration");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO voiceovers (id, user_id, project_id, clip_id, mode, title, script, language, voice_style, provider, voice_id, voice_name, speed, settings, status, stage, progress, reservation_id, credits_charged, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, 0, ?, ?)`,
    ).run(
      id,
      userId,
      projectId,
      clipRow?.id ?? null,
      mode,
      title,
      script,
      language,
      style,
      provider.id,
      voice.id,
      voice.name,
      speed,
      JSON.stringify(settings),
      reservation.reservation.id,
      nowIso,
      nowIso,
    );
    const insertSeg = db.prepare(
      "INSERT INTO voiceover_segments (id, voiceover_id, idx, text, start_sec, end_sec, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    );
    segmentsInput.forEach((seg, idx) => insertSeg.run(uid(), id, idx, seg.text, seg.startSec ?? null, seg.endSec ?? null, nowIso, nowIso));
    db.prepare(
      `INSERT INTO processing_jobs (id, project_id, user_id, clip_id, type, voiceover_id, status, stage, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'voiceover_generate', ?, 'queued', 'queued', 0, ?, ?)`,
    ).run(uid(), projectId, userId, clipRow?.id ?? null, id, nowIso, nowIso);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    releaseReservation(reservation.reservation.id, "Could not queue the voiceover");
    throw e;
  }

  const voiceover = getVoiceoverForUser(id, userId);
  return { voiceover, duplicate: false };
}
