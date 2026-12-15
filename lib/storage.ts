import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, signingSecret } from "./config";

export const STORAGE_ROOT = config.storageDir;
const UPLOADS = path.join(STORAGE_ROOT, "uploads");
const CLIPS = path.join(STORAGE_ROOT, "clips");
const THUMBS = path.join(STORAGE_ROOT, "thumbs");
const WORK = path.join(STORAGE_ROOT, "work");
const BRAND = path.join(STORAGE_ROOT, "brand");

export function ensureStorage() {
  for (const dir of [UPLOADS, CLIPS, THUMBS, WORK, BRAND]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

ensureStorage();

/** Absolute path for a storage key, guarded against traversal. */
export function resolveKey(key: string): string {
  const clean = key.replace(/^\/+/, "");
  const abs = path.resolve(STORAGE_ROOT, clean);
  if (!abs.startsWith(STORAGE_ROOT + path.sep)) throw new Error("Invalid storage key");
  return abs;
}

export function ensureParent(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

export const keys = {
  source: (userId: string, projectId: string, ext: string) =>
    `uploads/${userId}/${projectId}/source${ext}`,
  thumbnail: (userId: string, projectId: string) => `thumbs/${userId}/${projectId}/cover.jpg`,
  projectThumb: (userId: string, projectId: string) => `thumbs/${userId}/${projectId}/cover.jpg`,
  clipVideo: (userId: string, clipId: string) => `clips/${userId}/${clipId}.mp4`,
  clipThumb: (userId: string, clipId: string) => `thumbs/${userId}/${clipId}.jpg`,
  export: (userId: string, name: string) => `exports/${userId}/${name}`,
  work: (projectId: string, name: string) => `work/${projectId}/${name}`,
  brand: (userId: string, ext: string) => `brand/${userId}/logo${ext}`,
  voiceover: (userId: string, projectId: string | null | undefined, voiceoverId: string, ext = "mp3") =>
    `voiceovers/${userId}/${projectId || "standalone"}/${voiceoverId}/audio.${ext}`,
  voiceoverSegment: (userId: string, projectId: string | null | undefined, voiceoverId: string, idx: number) =>
    `voiceovers/${userId}/${projectId || "standalone"}/${voiceoverId}/segments/${idx}.mp3`,
  voiceoverVideo: (userId: string, projectId: string | null | undefined, voiceoverId: string) =>
    `voiceovers/${userId}/${projectId || "standalone"}/${voiceoverId}/dubbed.mp4`,
  voicePreview: (provider: string, voiceId: string) =>
    `voice-previews/${provider}/${voiceId.replace(/[^a-zA-Z0-9_-]/g, "_")}.mp3`,
  voiceWork: (voiceoverId: string, name: string) => `work/voice-${voiceoverId}/${name}`,
  speechCache: (hash: string, ext = "mp3") => `voice-cache/speech/${hash}.${ext}`,
  voiceMusic: (userId: string, voiceoverId: string) => `voiceovers/${userId}/${voiceoverId}/music.mp3`,
};

export function signUrl(key: string, expiresInSeconds = 60 * 60 * 6): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const sig = crypto
    .createHmac("sha256", signingSecret())
    .update(`${key}:${exp}`)
    .digest("hex")
    .slice(0, 32);
  const encoded = key
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `/api/media/${encoded}?exp=${exp}&sig=${sig}`;
}

export function verifyUrl(key: string, exp: string | null, sig: string | null): boolean {
  if (!exp || !sig) return false;
  const expires = Number(exp);
  if (!Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  const expected = crypto
    .createHmac("sha256", signingSecret())
    .update(`${key}:${expires}`)
    .digest("hex")
    .slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function fileStats(key: string | null) {
  if (!key) return null;
  try {
    const stat = fs.statSync(resolveKey(key));
    return { size: stat.size, mtime: stat.mtime };
  } catch {
    return null;
  }
}

export function exists(key: string | null | undefined): boolean {
  if (!key) return false;
  try {
    return fs.existsSync(resolveKey(key));
  } catch {
    return false;
  }
}

export function removeKey(key: string | null | undefined) {
  if (!key) return;
  try {
    fs.rmSync(resolveKey(key), { force: true });
  } catch {
    /* best effort cleanup */
  }
}

export function removeProjectFiles(userId: string, projectId: string) {
  const targets = [
    path.join(UPLOADS, userId, projectId),
    path.join(THUMBS, userId, projectId),
    path.join(WORK, projectId),
  ];
  for (const target of targets) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export function workPath(projectId: string, name: string) {
  const p = resolveKey(keys.work(projectId, name));
  ensureParent(p);
  return p;
}

export function cleanupWork(projectId: string) {
  try {
    fs.rmSync(path.resolve(WORK, projectId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export { UPLOADS, CLIPS, THUMBS, WORK };
