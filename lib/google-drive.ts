import crypto from "node:crypto";
import fs from "node:fs";
import { getDb, now, uid } from "./db";
import { config, signingSecret } from "./config";
import { JobCancelledError } from "./perf";

/**
 * Google Drive import. The access and refresh tokens live only on the server,
 * encrypted with a key derived from the app secret, in platform_connections.
 * The browser never sees a Google token.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";

/** Least privilege that still supports browsing and downloading the user's own files. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_STATE_COOKIE = "clipflow_drive_state";
const STATE_TTL_SECONDS = 600;

const VIDEO_MIME = /^video\//;
const VIDEO_EXT = /\.(mp4|mov|webm|m4v|mkv)$/i;

export function driveConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

export function driveRedirectUri() {
  return `${config.appUrl.replace(/\/$/, "")}/api/import/google/callback`;
}

function encryptionKey() {
  return crypto.createHash("sha256").update(`google-drive:${signingSecret()}`).digest();
}

function encrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}

function decrypt(value: string): string {
  const [iv, tag, data] = value.split(".");
  if (!iv || !tag || !data) throw new Error("Stored Google credential is unreadable.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/* ------------------------------- OAuth state ------------------------------ */

function sign(payload: string) {
  return crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

export function signDriveState(userId: string, next: string) {
  const payload = Buffer.from(JSON.stringify({ userId, next, issuedAt: Date.now() })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifyDriveState(raw: string | null): { userId: string; next: string } | null {
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      userId?: string;
      next?: string;
      issuedAt?: number;
    };
    if (!data.userId || !data.issuedAt) return null;
    if (Date.now() - data.issuedAt > STATE_TTL_SECONDS * 1000) return null;
    return { userId: data.userId, next: data.next && data.next.startsWith("/") ? data.next : "/dashboard/create?tab=cloud" };
  } catch {
    return null;
  }
}

export function driveStateCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: STATE_TTL_SECONDS,
  };
}

export function buildDriveAuthUrl(origin: string, state: string) {
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", config.googleClientId);
  url.searchParams.set("redirect_uri", `${origin.replace(/\/$/, "")}/api/import/google/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", `openid email ${DRIVE_SCOPE}`);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  return url.toString();
}

/* ------------------------------- Token store ------------------------------ */

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

type ConnectionRow = {
  platform_user_id: string;
  access_token: string;
  refresh_token: string;
  scopes: string;
  expires_at: string;
};

export async function exchangeDriveCode(origin: string, code: string): Promise<TokenResponse> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: `${origin.replace(/\/$/, "")}/api/import/google/callback`,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Google rejected the connection (${res.status}).`);
  }
  if (!(data.scope ?? "").includes(DRIVE_SCOPE)) {
    throw new Error("Google did not grant Drive read access. Reconnect and approve the Drive permission.");
  }
  return data;
}

export async function fetchGoogleAccount(accessToken: string): Promise<string> {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { sub?: string };
  if (!res.ok || !data.sub) throw new Error("Google did not return the connected account.");
  return data.sub;
}

export function saveDriveConnection(userId: string, token: TokenResponse, accountId: string) {
  const expiresAt = new Date(Date.now() + Math.max(60, token.expires_in ?? 3600) * 1000).toISOString();
  const db = getDb();
  const existing = db
    .prepare("SELECT id FROM platform_connections WHERE user_id = ? AND platform = 'google-drive'")
    .get(userId) as { id?: string } | undefined;
  if (existing?.id) {
    // A refresh token is only sent on the first consent; keep the stored one.
    const current = db
      .prepare("SELECT refresh_token FROM platform_connections WHERE id = ?")
      .get(existing.id) as { refresh_token?: string } | undefined;
    const refresh = token.refresh_token ? encrypt(token.refresh_token) : (current?.refresh_token ?? "");
    db.prepare(
      `UPDATE platform_connections SET platform_user_id = ?, access_token = ?, refresh_token = ?, scopes = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(accountId, encrypt(token.access_token ?? ""), refresh, token.scope ?? DRIVE_SCOPE, expiresAt, now(), existing.id);
    return;
  }
  db.prepare(
    `INSERT INTO platform_connections (id, user_id, platform, platform_user_id, access_token, refresh_token, scopes, expires_at, created_at, updated_at)
     VALUES (?, ?, 'google-drive', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uid(),
    userId,
    accountId,
    encrypt(token.access_token ?? ""),
    encrypt(token.refresh_token ?? ""),
    token.scope ?? DRIVE_SCOPE,
    expiresAt,
    now(),
    now(),
  );
}

export function driveConnected(userId: string): boolean {
  const row = getDb()
    .prepare("SELECT id FROM platform_connections WHERE user_id = ? AND platform = 'google-drive'")
    .get(userId);
  return Boolean(row);
}

export function disconnectDrive(userId: string) {
  getDb().prepare("DELETE FROM platform_connections WHERE user_id = ? AND platform = 'google-drive'").run(userId);
}

/** Returns a valid access token, refreshing it first when it is about to expire. */
export async function getDriveAccessToken(userId: string): Promise<string | null> {
  const row = getDb()
    .prepare("SELECT * FROM platform_connections WHERE user_id = ? AND platform = 'google-drive'")
    .get(userId) as ConnectionRow | undefined;
  if (!row) return null;

  const expiresAt = new Date(row.expires_at).getTime();
  if (Number.isFinite(expiresAt) && expiresAt - Date.now() > 60_000) {
    return decrypt(row.access_token);
  }
  const refreshToken = row.refresh_token ? decrypt(row.refresh_token) : "";
  if (!refreshToken) return null;

  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !data.access_token) return null;
  saveDriveConnection(userId, data, row.platform_user_id);
  return data.access_token;
}

/* --------------------------------- Drive API ------------------------------- */

export class DriveError extends Error {
  code: "not_connected" | "not_configured" | "not_found" | "forbidden" | "not_video" | "too_large" | "download_disabled" | "network";
  status: number;
  constructor(code: DriveError["code"], message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  modifiedTime: string | null;
  thumbnailLink: string | null;
  canDownload: boolean;
};

type RawDriveFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  capabilities?: { canDownload?: boolean };
};

function normalizeFile(file: RawDriveFile): DriveFile {
  return {
    id: String(file.id ?? ""),
    name: String(file.name ?? "Untitled"),
    mimeType: String(file.mimeType ?? "application/octet-stream"),
    size: file.size ? Number(file.size) : null,
    modifiedTime: file.modifiedTime ?? null,
    thumbnailLink: file.thumbnailLink ?? null,
    canDownload: file.capabilities?.canDownload !== false,
  };
}

async function driveJson<T>(userId: string, path: string, params: Record<string, string>): Promise<T> {
  if (!driveConfigured()) {
    throw new DriveError(
      "not_configured",
      "Google Drive import is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
      503,
    );
  }
  const token = await getDriveAccessToken(userId);
  if (!token) throw new DriveError("not_connected", "Connect your Google account to import from Drive.", 401);

  const url = new URL(`${API}${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new DriveError("network", "Google Drive could not be reached. Try again shortly.", 503);
  }
  if (res.status === 401) throw new DriveError("not_connected", "Your Google connection expired. Reconnect Google Drive.", 401);
  if (res.status === 403) throw new DriveError("forbidden", "Google Drive refused access to that file. Check that your account may open it.", 403);
  if (res.status === 404) throw new DriveError("not_found", "That file is not in your Google Drive, or it was deleted.", 404);
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new DriveError("network", data.error?.message ?? `Google Drive returned HTTP ${res.status}.`, 502);
  return data;
}

const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,thumbnailLink,capabilities(canDownload)";

export async function getDriveFile(userId: string, fileId: string): Promise<DriveFile> {
  const raw = await driveJson<RawDriveFile>(userId, `/files/${encodeURIComponent(fileId)}`, {
    fields: FILE_FIELDS,
    supportsAllDrives: "true",
  });
  const file = normalizeFile(raw);
  if (!file.id) throw new DriveError("not_found", "Google Drive returned no file for that link.", 404);
  return file;
}

export async function listDriveVideos(
  userId: string,
  opts: { query?: string; pageToken?: string; pageSize?: number } = {},
): Promise<{ files: DriveFile[]; nextPageToken: string | null }> {
  const clauses = ["trashed = false", "(mimeType contains 'video/' or name contains '.mp4' or name contains '.mov' or name contains '.webm')"];
  const search = (opts.query ?? "").trim().replace(/['\\]/g, " ").slice(0, 100);
  if (search) clauses.push(`name contains '${search}'`);
  const data = await driveJson<{ files?: RawDriveFile[]; nextPageToken?: string }>(userId, "/files", {
    q: clauses.join(" and "),
    fields: `nextPageToken, files(${FILE_FIELDS})`,
    pageSize: String(Math.min(Math.max(opts.pageSize ?? 25, 1), 100)),
    orderBy: "modifiedTime desc",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    ...(opts.pageToken ? { pageToken: opts.pageToken } : {}),
  });
  return {
    files: (data.files ?? []).map(normalizeFile).filter((file) => file.id),
    nextPageToken: data.nextPageToken ?? null,
  };
}

export async function assertImportableDriveFile(file: DriveFile, maxBytes: number): Promise<void> {
  const isVideo = VIDEO_MIME.test(file.mimeType) || VIDEO_EXT.test(file.name);
  if (!isVideo) {
    throw new DriveError("not_video", `“${file.name}” is not a video. Choose an MP4, MOV, WebM, M4V or MKV file.`);
  }
  if (!file.canDownload) {
    throw new DriveError(
      "download_disabled",
      `“${file.name}” is shared without download permission. Ask the owner to allow downloads, or upload the file.`,
    );
  }
  if (file.size !== null && file.size > maxBytes) {
    throw new DriveError(
      "too_large",
      `“${file.name}” is ${Math.round(file.size / (1024 * 1024))} MB, over the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
    );
  }
}

/**
 * Streams an authorised Drive file into local storage.
 *
 * If the connection drops, the partial file is kept and the download resumes
 * with a Range request (Google Drive supports byte ranges), up to 3 attempts.
 * Progress is reported by bytes received.
 */
export async function downloadDriveFile(
  userId: string,
  fileId: string,
  destination: string,
  opts: { onProgress?: (bytes: number, totalBytes: number | null) => void; shouldCancel?: () => boolean } = {},
): Promise<{ bytes: number }> {
  const token = await getDriveAccessToken(userId);
  if (!token) throw new DriveError("not_connected", "Connect your Google account to import from Drive.", 401);

  const limit = config.maxUploadMb * 1024 * 1024;
  const url = new URL(`${API}/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set("alt", "media");
  url.searchParams.set("supportsAllDrives", "true");

  let lastError: unknown = null;
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (opts.shouldCancel?.()) throw new JobCancelledError();
    let have = 0;
    try {
      if (fs.existsSync(destination)) have = fs.statSync(destination).size;
    } catch {
      have = 0;
    }
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(have > 0 ? { Range: `bytes=${have}-` } : {}),
        },
        redirect: "follow",
        signal: AbortSignal.timeout(30 * 60_000),
      });
    } catch (error) {
      lastError = new DriveError("network", "The Google Drive download stopped. Try the import again.", 503);
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt));
        continue;
      }
      throw lastError;
    }
    if (res.status === 401) throw new DriveError("not_connected", "Your Google connection expired. Reconnect Google Drive.", 401);
    if (res.status === 403) {
      throw new DriveError("download_disabled", "Google Drive did not allow the download of that file.", 403);
    }
    if (res.status === 404) throw new DriveError("not_found", "That file is no longer in Google Drive.", 404);
    if (res.status === 416 && have > 0) {
      opts.onProgress?.(have, have);
      return { bytes: have };
    }
    if (!res.ok || !res.body) {
      lastError = new DriveError("network", `Google Drive returned HTTP ${res.status}.`, 502);
      if ((res.status === 429 || res.status >= 500) && attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt));
        continue;
      }
      throw lastError;
    }

    const contentRange = res.headers.get("content-range");
    let start = 0;
    let total: number | null = Number(res.headers.get("content-length") || 0) || null;
    if (res.status === 206 && contentRange) {
      const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(contentRange);
      if (m) {
        start = Number(m[1]);
        total = m[3] === "*" ? null : Number(m[3]);
      }
    }
    if (start !== have) {
      start = 0;
      have = 0;
    }
    if (total !== null && total > limit) throw new DriveError("too_large", `That file is over the ${config.maxUploadMb} MB limit.`, 400);

    const out = fs.createWriteStream(destination, { flags: start > 0 ? "a" : "w" });
    let bytes = start;
    let lastReport = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (opts.shouldCancel?.()) throw new JobCancelledError();
        bytes += chunk.byteLength;
        if (bytes > limit) throw new DriveError("too_large", `That file is over the ${config.maxUploadMb} MB limit.`, 400);
        if (!out.write(chunk)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
        const nowMs = Date.now();
        if (nowMs - lastReport > 400) {
          lastReport = nowMs;
          opts.onProgress?.(bytes, total);
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.once("error", reject);
        out.end(() => resolve());
      });
    } catch (error) {
      out.destroy();
      if (error instanceof DriveError || error instanceof JobCancelledError) throw error;
      lastError = new DriveError("network", "The Google Drive download stopped. Try the import again.", 503);
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt));
        continue;
      }
      throw lastError;
    }
    if (!bytes) {
      lastError = new DriveError("network", "The Google Drive download was empty.", 502);
      if (attempt < attempts - 1) continue;
      throw lastError;
    }
    if (total !== null && bytes < total) {
      lastError = new DriveError("network", "The Google Drive download stopped early.", 503);
      if (attempt < attempts - 1) continue;
      throw lastError;
    }
    opts.onProgress?.(bytes, bytes);
    return { bytes };
  }
  throw lastError instanceof Error ? lastError : new DriveError("network", "The Google Drive download failed.", 503);
}
