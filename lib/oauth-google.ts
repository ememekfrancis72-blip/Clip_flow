import crypto from "node:crypto";
import { config, signingSecret } from "./config";

/**
 * Google OAuth 2.0 (authorization code + PKCE) against the ClipFlow SQLite
 * identity store. Nothing here trusts the browser: the state cookie is signed
 * and bound to the verifier, and the ID token comes straight from Google's
 * token endpoint over TLS and is validated before any account is touched.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

export const GOOGLE_STATE_COOKIE = "clipflow_oauth_state";
const STATE_TTL_SECONDS = 600;

export function googleConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

/**
 * Canonical origin for the OAuth redirect. APP_URL wins; without it the request
 * host is used so a preview deployment works before it is configured.
 */
export function requestOrigin(req: Request): string {
  if (process.env.APP_URL) return config.appUrl.replace(/\/$/, "");
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host") || new URL(config.appUrl).host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  return `${proto}://${host}`;
}

export type OAuthState = {
  state: string;
  verifier: string;
  next: string;
  nonce: string;
  ref?: string;
};

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

/** Packs state + PKCE verifier into a signed, tamper-proof cookie value. */
export function encodeStateCookie(value: OAuthState): string {
  const payload = b64url(JSON.stringify(value));
  return `${payload}.${sign(payload)}`;
}

export function decodeStateCookie(raw: string | undefined): OAuthState | null {
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthState;
    if (!parsed.state || !parsed.verifier) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function stateCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: STATE_TTL_SECONDS,
  };
}

/** Only relative in-app paths are allowed as a post-login destination. */
export function safeNext(value: string | null | undefined): string {
  if (!value) return "/dashboard";
  if (!value.startsWith("/") || value.startsWith("//")) return "/dashboard";
  return value;
}

export function buildAuthorizationUrl(origin: string, next: string, ref?: string) {
  const referral = String(ref || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  const state = crypto.randomBytes(24).toString("hex");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const nonce = crypto.randomBytes(16).toString("hex");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "online",
    prompt: "select_account",
  });

  return {
    url: `${AUTH_ENDPOINT}?${params.toString()}`,
    cookie: encodeStateCookie({ state, verifier, next: safeNext(next), nonce, ref: referral || undefined }),
  };
}

export type GoogleProfile = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string;
};

type IdTokenClaims = {
  iss?: string;
  aud?: string;
  exp?: number;
  iat?: number;
  nonce?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
};

export class GoogleAuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function exchangeCode(
  origin: string,
  code: string,
  verifier: string,
  expectedNonce: string,
): Promise<GoogleProfile> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: `${origin}/api/auth/google/callback`,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new GoogleAuthError(
      "token_exchange_failed",
      `Google rejected the authorization code (${res.status}). ${detail}`,
    );
  }

  const data = (await res.json().catch(() => ({}))) as { id_token?: string };
  if (!data.id_token) {
    throw new GoogleAuthError("missing_id_token", "Google did not return an ID token.");
  }

  const claims = decodeIdToken(data.id_token);
  validateClaims(claims, expectedNonce);

  const email = String(claims.email ?? "").trim().toLowerCase();
  if (!email) throw new GoogleAuthError("missing_email", "Google did not share an email address.");

  const verified = claims.email_verified === true || claims.email_verified === "true";
  if (!verified) {
    throw new GoogleAuthError(
      "email_not_verified",
      "Your Google email address is not verified, so it cannot be used to sign in.",
    );
  }

  return {
    sub: String(claims.sub),
    email,
    emailVerified: verified,
    name: String(claims.name ?? "").trim().slice(0, 80),
    picture: String(claims.picture ?? "").trim(),
  };
}

function decodeIdToken(token: string): IdTokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new GoogleAuthError("invalid_id_token", "Google returned a malformed ID token.");
  }
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as IdTokenClaims;
  } catch {
    throw new GoogleAuthError("invalid_id_token", "Google returned a malformed ID token.");
  }
}

/**
 * The token arrived directly from Google over TLS (not from the browser), so
 * the signature is already covered by that channel; these checks still verify
 * the token belongs to this app, this login and this moment in time.
 */
function validateClaims(claims: IdTokenClaims, expectedNonce: string) {
  if (!claims.iss || !ISSUERS.has(claims.iss)) {
    throw new GoogleAuthError("invalid_issuer", "The ID token was not issued by Google.");
  }
  if (claims.aud !== config.googleClientId) {
    throw new GoogleAuthError("invalid_audience", "The ID token was issued for another app.");
  }
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp < now - 60) {
    throw new GoogleAuthError("expired_id_token", "The Google sign-in response expired. Try again.");
  }
  if (claims.nonce !== expectedNonce) {
    throw new GoogleAuthError("invalid_nonce", "The Google sign-in response did not match this request.");
  }
  if (!claims.sub) {
    throw new GoogleAuthError("invalid_id_token", "The ID token has no account identifier.");
  }
}
