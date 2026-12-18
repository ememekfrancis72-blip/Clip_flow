import { getDb, now } from "./db";
import { ensureSubscription } from "./auth";
import { DEFAULT_SETTINGS, saveUserSettings } from "./settings";
import type { UserRow } from "./types";

/**
 * Supabase Auth (GoTrue) client for password sign-in, sign-up and password
 * management. All calls run on the server; the secret key never reaches the
 * browser. App data still lives in SQLite: after Supabase verifies the user we
 * link to a local `users` row and issue the same http-only session cookie as
 * before.
 */

/** Marks a local user whose password is stored and checked by Supabase Auth. */
export const SUPABASE_MANAGED = "supabase$managed";

type SupabaseEnv = { url: string; publishableKey: string; secretKey: string };

function readEnv(): SupabaseEnv {
  return {
    url: (process.env.SUPABASE_URL || "").trim().replace(/\/$/, ""),
    publishableKey: (
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      ""
    ).trim(),
    secretKey: (
      process.env.SUPABASE_SECRET_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      ""
    ).trim(),
  };
}

export function supabaseConfigured(): boolean {
  const env = readEnv();
  return Boolean(env.url && env.publishableKey && env.secretKey);
}

export class SupabaseAuthError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 500, code = "supabase_error") {
    super(message);
    this.name = "SupabaseAuthError";
    this.status = status;
    this.code = code;
  }
}

export type SupabaseUser = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
};

async function request<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    key: "publishable" | "secret";
  },
): Promise<T> {
  const env = readEnv();
  if (!env.url || !env.publishableKey || !env.secretKey) {
    throw new SupabaseAuthError("Supabase Auth is not configured on this server.", 503, "unconfigured");
  }
  const apiKey = init.key === "secret" ? env.secretKey : env.publishableKey;
  const headers: Record<string, string> = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`${env.url}/auth/v1${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch (error) {
    throw new SupabaseAuthError(
      `Could not reach Supabase Auth: ${error instanceof Error ? error.message : "network error"}`,
      503,
      "network_error",
    );
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const raw =
      obj.error_description ?? obj.msg ?? obj.message ?? obj.error ?? "";
    const message =
      typeof raw === "string" && raw
        ? raw
        : `Supabase Auth request failed (${res.status}).`;
    const code =
      typeof obj.error_code === "string"
        ? obj.error_code
        : typeof obj.error === "string"
          ? obj.error
          : "supabase_error";
    throw new SupabaseAuthError(message, res.status, code);
  }
  return data as T;
}

/** Extracts a Supabase user from either a wrapped ({ user }) or direct response. */
function extractUser(data: unknown): SupabaseUser | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.id === "string") return obj as SupabaseUser;
  const u = obj.user;
  if (u && typeof u === "object" && typeof (u as { id?: unknown }).id === "string") {
    return u as SupabaseUser;
  }
  return null;
}

/** Email + password sign-in through Supabase Auth. */
export async function signInWithPassword(
  email: string,
  password: string,
): Promise<SupabaseUser> {
  const data = await request<unknown>(
    "/token?grant_type=password",
    { method: "POST", key: "publishable", body: { email, password } },
  );
  const user = extractUser(data);
  if (!user?.id) {
    throw new SupabaseAuthError("Supabase Auth returned no user.", 502);
  }
  return user;
}

/**
 * Public sign-up through Supabase Auth. The account starts unconfirmed and
 * Supabase sends the verification email (a 6-digit code when the email
 * template uses {{ .Token }}). Used for new registrations.
 */
export async function signUpWithPassword(
  email: string,
  password: string,
): Promise<SupabaseUser> {
  const data = await request<unknown>("/signup", {
    method: "POST",
    key: "publishable",
    body: { email, password },
  });
  const user = extractUser(data);
  if (!user?.id) {
    throw new SupabaseAuthError("Supabase Auth returned no user.", 502);
  }
  return user;
}

/** Verifies a 6-digit email sign-up code through Supabase Auth. */
export async function verifyEmailOtp(
  email: string,
  token: string,
): Promise<SupabaseUser> {
  const data = await request<unknown>("/verify", {
    method: "POST",
    key: "publishable",
    body: { type: "signup", email, token },
  });
  const user = extractUser(data);
  if (!user?.id) {
    throw new SupabaseAuthError("That verification code is invalid or has expired.", 400, "invalid_token");
  }
  return user;
}

/** Asks Supabase to resend the sign-up verification email. */
export async function resendSignupOtp(email: string): Promise<void> {
  await request("/resend", {
    method: "POST",
    key: "publishable",
    body: { type: "signup", email },
  });
}

/** Creates a confirmed Supabase Auth user (used for sign-up and legacy migration). */
export async function adminCreateUser(
  email: string,
  password: string,
  name: string,
): Promise<SupabaseUser> {
  const data = await request<unknown>("/admin/users", {
    method: "POST",
    key: "secret",
    body: {
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    },
  });
  const user = extractUser(data);
  if (!user?.id) {
    throw new SupabaseAuthError("Supabase Auth returned no user.", 502);
  }
  return user;
}

export async function adminUpdatePassword(
  userId: string,
  password: string,
): Promise<void> {
  await request(`/admin/users/${encodeURIComponent(userId)}`, {
    method: "PUT",
    key: "secret",
    body: { password },
  });
}

/** Creates a recovery token for the app's own reset-password page. */
export async function adminGenerateRecoveryToken(
  email: string,
  redirectTo: string,
): Promise<string> {
  const data = await request<{ hashed_token?: string }>(
    "/admin/generate_link",
    {
      method: "POST",
      key: "secret",
      body: { type: "recovery", email, redirect_to: redirectTo },
    },
  );
  if (!data?.hashed_token) {
    throw new SupabaseAuthError("Supabase Auth returned no recovery token.", 502);
  }
  return data.hashed_token;
}

/** Verifies a recovery token and returns the auth user it belongs to. */
export async function verifyRecoveryToken(
  tokenHash: string,
): Promise<SupabaseUser> {
  const data = await request<unknown>("/verify", {
    method: "POST",
    key: "publishable",
    body: { type: "recovery", token_hash: tokenHash },
  });
  const user = extractUser(data);
  if (!user?.id) {
    throw new SupabaseAuthError("That reset link is invalid or has expired.", 400, "invalid_token");
  }
  return user;
}

export type LinkedUser = {
  id: string;
  email: string;
  name: string;
  plan: string;
  created: boolean;
};

/**
 * Finds the local app user for an authenticated Supabase user, or creates the
 * local rows (user, subscription, default settings) on first sign-in.
 */
export function linkLocalUser(
  authUser: SupabaseUser,
  fallbackName?: string,
): LinkedUser {
  const db = getDb();
  const email = String(authUser.email ?? "").trim().toLowerCase();
  const metaName =
    typeof authUser.user_metadata?.name === "string"
      ? authUser.user_metadata.name.trim().slice(0, 80)
      : "";
  const metaAvatar =
    typeof authUser.user_metadata?.avatar_url === "string"
      ? authUser.user_metadata.avatar_url
      : "";

  const existing = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as
    | UserRow
    | undefined;

  if (existing) {
    const name = existing.name || fallbackName || metaName || email.split("@")[0];
    const avatar = existing.avatar_url || metaAvatar;
    // A pre-Supabase scrypt hash is no longer used once Supabase has verified
    // the password, so replace it with the managed marker.
    const managed =
      existing.password_hash.startsWith("scrypt$") || !existing.password_hash
        ? SUPABASE_MANAGED
        : existing.password_hash;
    db.prepare(
      "UPDATE users SET name = ?, avatar_url = ?, password_hash = ?, email_verified = 1 WHERE id = ?",
    ).run(name, avatar, managed, existing.id);
    ensureSubscription(existing.id);
    return { id: existing.id, email: existing.email, name, plan: existing.plan, created: false };
  }

  const id = authUser.id;
  const name = fallbackName || metaName || email.split("@")[0];
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, avatar_url, email_verified, plan, created_at) VALUES (?, ?, ?, ?, ?, 1, 'free', ?)",
  ).run(id, email, name, SUPABASE_MANAGED, metaAvatar, now());
  ensureSubscription(id);
  saveUserSettings(id, { ...DEFAULT_SETTINGS });
  return { id, email, name, plan: "free", created: true };
}

/** Clears local password state and sessions after Supabase changes a password. */
export function markLocalPasswordChanged(email: string): void {
  const db = getDb();
  const row = db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(email) as
    | { id: string; password_hash: string }
    | undefined;
  if (!row) return;
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(SUPABASE_MANAGED, row.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.id);
}
