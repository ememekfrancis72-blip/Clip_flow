import { getDb } from "./db";
import { getRole } from "./entitlements";

/**
 * Feature flag keys used by the app. Admins toggle these on /admin/flags.
 * A flag with an empty allowed_roles list is open to everyone (including
 * signed-out visitors); otherwise only the listed roles pass.
 */
export const FEATURE_KEYS = {
  aiAnalysis: "ai_analysis",
  aiTranscription: "ai_transcription",
  aiAgent: "ai_agent",
  voiceoverBeta: "voiceover_beta",
  dubbingBeta: "dubbing_beta",
  smartReframeAdvanced: "smart_reframe_advanced",
  premiumExportBeta: "premium_export_beta",
  experimentalModels: "experimental_models",
} as const;

export type FeatureKey = (typeof FEATURE_KEYS)[keyof typeof FEATURE_KEYS];
export type FeatureUser = { id?: string | null } | string | null | undefined;

function parseAllowedRoles(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((r) => String(r).trim().toLowerCase()).filter(Boolean);
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((r) => String(r).trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Checks one flag for one user.
 * - Unknown flag or enabled = 0 -> false.
 * - allowed_roles = [] -> true for everyone.
 * - Otherwise the user's current role (founder, super_admin, internal_tester,
 *   support, user) must be in allowed_roles. Signed-out visitors fail.
 */
export function isFeatureEnabled(key: string, user?: FeatureUser): boolean {
  let row: { enabled?: number; allowed_roles?: string } | undefined;
  try {
    row = getDb()
      .prepare("SELECT enabled, allowed_roles FROM feature_flags WHERE key = ?")
      .get(key) as { enabled?: number; allowed_roles?: string } | undefined;
  } catch {
    return false;
  }
  if (!row || !row.enabled) return false;
  const roles = parseAllowedRoles(row.allowed_roles);
  if (roles.length === 0) return true;
  const userId = typeof user === "string" ? user : user?.id;
  if (!userId) return false;
  return roles.includes(getRole(userId).toLowerCase());
}

/** Voiceover modes: dub uses dubbing_beta, narrator/explainer use voiceover_beta. */
export function isVoiceModeEnabled(mode: string, userId: string): boolean {
  if (String(mode).toLowerCase() === "dub") {
    return isFeatureEnabled(FEATURE_KEYS.dubbingBeta, userId);
  }
  return isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, userId);
}

/** Flags the dashboard UI needs to hide controls for disabled features. */
export function getUiFeatureFlags(userId: string): {
  aiAgent: boolean;
  voiceover: boolean;
  dubbing: boolean;
} {
  return {
    aiAgent: isFeatureEnabled(FEATURE_KEYS.aiAgent, userId),
    voiceover: isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, userId),
    dubbing: isFeatureEnabled(FEATURE_KEYS.dubbingBeta, userId),
  };
}

export function isAnyVoiceFeatureEnabled(userId: string): boolean {
  const flags = getUiFeatureFlags(userId);
  return flags.voiceover || flags.dubbing;
}
