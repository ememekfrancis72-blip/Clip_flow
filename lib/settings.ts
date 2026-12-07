import { getDb, now } from "./db";

export type UserSettings = {
  defaultAspect: "9:16" | "16:9" | "1:1" | "4:5";
  defaultCaption: string;
  defaultResolution: 720 | 1080;
  captionPosition: "top" | "middle" | "bottom";
  captionSize: number;
  captionColor: string;
  highlightColor: string;
  background: "none" | "blur";
  normalizeAudio: boolean;
  volume: number;
  watermarkEnabled: boolean;
  watermarkPosition: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  logoKey: string | null;
  notifyOnComplete: boolean;
};

export const DEFAULT_SETTINGS: UserSettings = {
  defaultAspect: "9:16",
  defaultCaption: "bold",
  defaultResolution: 1080,
  captionPosition: "bottom",
  captionSize: 1,
  captionColor: "#FFFFFF",
  highlightColor: "#22D3EE",
  background: "none",
  normalizeAudio: true,
  volume: 1,
  watermarkEnabled: false,
  watermarkPosition: "bottom-right",
  logoKey: null,
  notifyOnComplete: true,
};

export function getUserSettings(userId: string): UserSettings {
  const row = getDb()
    .prepare("SELECT data FROM user_settings WHERE user_id = ?")
    .get(userId) as { data: string } | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(row.data) as Partial<UserSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveUserSettings(userId: string, patch: Partial<UserSettings>): UserSettings {
  const current = getUserSettings(userId);
  const next = { ...current, ...patch };
  getDb()
    .prepare(
      `INSERT INTO user_settings (user_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(userId, JSON.stringify(next), now());
  return next;
}
