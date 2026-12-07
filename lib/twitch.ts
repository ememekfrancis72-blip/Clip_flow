import crypto from "node:crypto";
import { getDb, now, uid } from "./db";
import { config, signingSecret } from "./config";
import { SourceError } from "./providers/types";

/** Scopes needed for Twitch's official clip download endpoint. */
export const TWITCH_SCOPES = ["channel:manage:clips", "editor:manage:clips"];

type ConnectionRow = {
  user_id: string;
  platform_user_id: string;
  access_token: string;
  refresh_token: string;
  scopes: string;
  expires_at: string;
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string[];
};

export type TwitchConnection = {
  platformUserId: string;
  accessToken: string;
  scopes: string[];
};

export function twitchConfigured() {
  return Boolean(config.twitchClientId && config.twitchClientSecret);
}

function encryptionKey() {
  return crypto.createHash("sha256").update(`twitch:${signingSecret()}`).digest();
}

function encrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}

function decrypt(value: string): string {
  const [iv, tag, data] = value.split(".");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

function redirectUri() {
  return `${config.appUrl.replace(/\/$/, "")}/api/import/twitch/callback`;
}

export function twitchConnectUrl(state: string) {
  const url = new URL("https://id.twitch.tv/oauth2/authorize");
  url.searchParams.set("client_id", config.twitchClientId);
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", TWITCH_SCOPES.join(" "));
  url.searchParams.set("state", state);
  return url.toString();
}

/** Short-lived signed state so the callback cannot be replayed for another user. */
export function signTwitchState(userId: string, projectId: string) {
  const issuedAt = Date.now();
  const payload = Buffer.from(JSON.stringify({ userId, projectId, issuedAt })).toString("base64url");
  const sig = crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyTwitchState(state: string | null): { userId: string; projectId: string } | null {
  if (!state) return null;
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      userId?: string;
      projectId?: string;
      issuedAt?: number;
    };
    if (!data.userId || !data.projectId || !data.issuedAt) return null;
    if (Date.now() - data.issuedAt > 15 * 60_000) return null;
    return { userId: data.userId, projectId: data.projectId };
  } catch {
    return null;
  }
}

export function exchangeTwitchCode(code: string): Promise<TokenResponse> {
  return tokenRequest({
    client_id: config.twitchClientId,
    client_secret: config.twitchClientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri(),
  });
}

function refreshTwitchToken(refreshToken: string): Promise<TokenResponse> {
  return tokenRequest({
    client_id: config.twitchClientId,
    client_secret: config.twitchClientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SourceError("network", "Twitch's authorisation server could not be reached.", 503);
  }
  const data = (await res.json().catch(() => ({}))) as TokenResponse & { message?: string };
  if (!res.ok || !data.access_token) {
    throw new SourceError("not_configured", data.message ?? "Twitch rejected the authorisation request.", 400);
  }
  return data;
}

export async function fetchTwitchUser(accessToken: string) {
  const data = await helixJson<{ data?: Array<{ id?: string; login?: string; display_name?: string; profile_image_url?: string }> }>(
    "users",
    {},
    accessToken,
  );
  const user = data.data?.[0];
  if (!user?.id) throw new SourceError("not_found", "Twitch did not return the connected account.", 502);
  return user as { id: string; login: string; display_name: string; profile_image_url: string };
}

export function saveTwitchConnection(userId: string, token: TokenResponse, platformUserId: string) {
  const expiresAt = new Date(Date.now() + Math.max(60, token.expires_in) * 1000).toISOString();
  const db = getDb();
  const existing = db
    .prepare("SELECT id FROM platform_connections WHERE user_id = ? AND platform = 'twitch'")
    .get(userId) as { id?: string } | undefined;
  if (existing?.id) {
    db.prepare(
      `UPDATE platform_connections SET platform_user_id = ?, access_token = ?, refresh_token = ?, scopes = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      platformUserId,
      encrypt(token.access_token),
      encrypt(token.refresh_token ?? ""),
      (token.scope ?? TWITCH_SCOPES).join(" "),
      expiresAt,
      now(),
      existing.id,
    );
    return;
  }
  db.prepare(
    `INSERT INTO platform_connections (id, user_id, platform, platform_user_id, access_token, refresh_token, scopes, expires_at, created_at, updated_at)
     VALUES (?, ?, 'twitch', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uid(),
    userId,
    platformUserId,
    encrypt(token.access_token),
    encrypt(token.refresh_token ?? ""),
    (token.scope ?? TWITCH_SCOPES).join(" "),
    expiresAt,
    now(),
    now(),
  );
}

export function disconnectTwitch(userId: string) {
  getDb().prepare("DELETE FROM platform_connections WHERE user_id = ? AND platform = 'twitch'").run(userId);
}

/** Returns a usable connection, refreshing the token when it is about to expire. */
export async function getTwitchConnection(userId: string): Promise<TwitchConnection | null> {
  const row = getDb()
    .prepare("SELECT * FROM platform_connections WHERE user_id = ? AND platform = 'twitch'")
    .get(userId) as ConnectionRow | undefined;
  if (!row) return null;
  const expiresAt = new Date(row.expires_at).getTime();
  let accessToken = decrypt(row.access_token);
  let scopes = row.scopes.split(" ").filter(Boolean);
  if (Number.isFinite(expiresAt) && expiresAt - Date.now() < 60_000) {
    const refreshToken = decrypt(row.refresh_token);
    if (!refreshToken) return null;
    try {
      const refreshed = await refreshTwitchToken(refreshToken);
      accessToken = refreshed.access_token;
      scopes = refreshed.scope ?? scopes;
      saveTwitchConnection(userId, refreshed, row.platform_user_id);
    } catch {
      return null;
    }
  }
  return { platformUserId: row.platform_user_id, accessToken, scopes };
}

let appTokenCache: { token: string; expiresAt: number } | null = null;

async function twitchAppToken(): Promise<string> {
  if (appTokenCache && appTokenCache.expiresAt > Date.now() + 60_000) return appTokenCache.token;
  let res: Response;
  try {
    res = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.twitchClientId,
        client_secret: config.twitchClientSecret,
        grant_type: "client_credentials",
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SourceError("network", "Twitch's API could not be reached from the server.", 503);
  }
  const data = (await res.json().catch(() => ({}))) as TokenResponse & { message?: string };
  if (!res.ok || !data.access_token) {
    throw new SourceError("not_configured", `Twitch app authentication failed: ${data.message ?? res.status}`, 503);
  }
  appTokenCache = { token: data.access_token, expiresAt: Date.now() + Math.max(60, data.expires_in) * 1000 };
  return data.access_token;
}

export async function helixJson<T>(
  path: string,
  params: Record<string, string>,
  accessToken?: string,
): Promise<T> {
  if (!twitchConfigured()) {
    throw new SourceError(
      "not_configured",
      "Twitch is not configured on this server. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET to enable Twitch metadata and the official clip download.",
      503,
    );
  }
  const token = accessToken ?? (await twitchAppToken());
  const url = new URL(`https://api.twitch.tv/helix/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, "Client-Id": config.twitchClientId },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SourceError("network", "Twitch's API could not be reached from the server.", 503);
  }
  if (res.status === 401) {
    throw new SourceError("not_configured", "The Twitch account connection expired. Reconnect Twitch and try again.", 401);
  }
  if (res.status === 429) {
    throw new SourceError("rate_limited", "Twitch's API rate limit was reached. Try again in a minute.", 429);
  }
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) {
    throw new SourceError("not_found", data.message ?? `Twitch returned HTTP ${res.status}.`, res.status === 404 ? 422 : 502);
  }
  return data;
}

/**
 * Mints a temporary download link for a clip the connected user may download.
 * Twitch only returns clips the editor/channel token is authorised for.
 */
export async function twitchClipDownloadUrl(
  userId: string,
  clipId: string,
  broadcasterId: string,
): Promise<{ url: string; expiresNote: string }> {
  const connection = await getTwitchConnection(userId);
  if (!connection) {
    throw new SourceError("not_configured", "Connect your Twitch account to use Twitch's official clip download.", 401);
  }
  if (!connection.scopes.includes("channel:manage:clips") && !connection.scopes.includes("editor:manage:clips")) {
    throw new SourceError(
      "not_configured",
      "The connected Twitch account did not grant clip-management permission. Reconnect Twitch to approve it.",
      403,
    );
  }
  const data = await helixJson<{
    data?: Array<{ clip_id: string; landscape_download_url?: string | null; portrait_download_url?: string | null }>;
  }>(
    "clips/downloads",
    {
      editor_id: connection.platformUserId,
      broadcaster_id: broadcasterId,
      clip_id: clipId,
    },
    connection.accessToken,
  );
  const item = data.data?.find((entry) => entry.clip_id === clipId);
  const url = item?.portrait_download_url || item?.landscape_download_url;
  if (!url) {
    throw new SourceError(
      "private",
      "Twitch did not return a download for that clip. Only the channel owner or an authorised editor can download a clip through Twitch's official endpoint, and clips from other channels are excluded.",
      403,
    );
  }
  return { url, expiresNote: "Twitch's download URL is temporary; ClipFlow starts the download immediately." };
}
