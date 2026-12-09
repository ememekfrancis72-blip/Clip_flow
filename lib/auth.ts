import crypto from "node:crypto";
import { cookies } from "next/headers";
import { getDb, now, uid } from "./db";
import { planFor } from "./config";
import type { UserRow } from "./types";

const COOKIE = "clipflow_session";
const SESSION_DAYS = 30;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export function createSession(userId: string): string {
  const db = getDb();
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(uid(), userId, hashToken(token), expires, now());
  return token;
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  };
}

export async function setSessionCookie(userId: string) {
  const token = createSession(userId);
  const jar = await cookies();
  jar.set(COOKIE, token, sessionCookieOptions());
}

export async function clearSessionCookie() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }
  jar.set(COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
}

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string;
  plan: string;
  credits: number;
  renewalDate: string | null;
};

function publicUser(row: UserRow): SessionUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url || "",
    plan: row.plan,
    credits: 0,
    renewalDate: null,
  };
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) return null;
  return getUserByToken(token);
}

export function getUserByToken(token: string): SessionUser | null {
  const db = getDb();
  // One join instead of session + user + subscription lookups. This runs on
  // every dashboard render (layout and page) and on every API call, so the
  // saved round-trips add up on a slow phone connection.
  const row = db
    .prepare(
      `SELECT u.*, s.id as sub_id, s.credits_remaining, s.renewal_date
       FROM sessions se
       JOIN users u ON u.id = se.user_id
       LEFT JOIN subscriptions s ON s.user_id = u.id
       WHERE se.token_hash = ? AND se.expires_at > ?`,
    )
    .get(hashToken(token), now()) as
    | (UserRow & {
        sub_id: string | null;
        credits_remaining: number | null;
        renewal_date: string | null;
      })
    | undefined;
  if (!row) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    return null;
  }
  const user = publicUser(row);
  if (row.sub_id) {
    user.credits = Number(row.credits_remaining) || 0;
    user.renewalDate = row.renewal_date;
  } else {
    const sub = ensureSubscription(row.id);
    user.credits = sub.credits_remaining;
    user.renewalDate = sub.renewal_date;
  }
  return user;
}

export function ensureSubscription(userId: string) {
  const db = getDb();
  let sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId) as
    | {
        id: string;
        user_id: string;
        plan: string;
        status: string;
        credits_remaining: number;
        renewal_date: string | null;
      }
    | undefined;
  if (!sub) {
    const user = db.prepare("SELECT plan FROM users WHERE id = ?").get(userId) as
      | { plan: string }
      | undefined;
    const plan = planFor(user?.plan);
    const renewal = new Date(Date.now() + 30 * 864e5).toISOString();
    const id = uid();
    db.prepare(
      "INSERT INTO subscriptions (id, user_id, plan, status, credits_remaining, renewal_date, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?, ?)",
    ).run(id, userId, plan.id, plan.credits, renewal, now(), now());
    sub = {
      id,
      user_id: userId,
      plan: plan.id,
      status: "active",
      credits_remaining: plan.credits,
      renewal_date: renewal,
    };
  }
  return sub;
}

export function spendCredits(userId: string, amount: number, reason: string, projectId?: string) {
  const db = getDb();
  const sub = ensureSubscription(userId);
  if (sub.credits_remaining < amount) {
    return { ok: false as const, remaining: sub.credits_remaining };
  }
  const remaining = sub.credits_remaining - amount;
  db.prepare("UPDATE subscriptions SET credits_remaining = ?, updated_at = ? WHERE user_id = ?").run(
    remaining,
    now(),
    userId,
  );
  db.prepare(
    "INSERT INTO credit_ledger (id, user_id, project_id, delta, balance, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(uid(), userId, projectId ?? null, -amount, remaining, reason, now());
  return { ok: true as const, remaining };
}

export function grantCredits(userId: string, amount: number, reason: string) {
  const db = getDb();
  const sub = ensureSubscription(userId);
  const remaining = sub.credits_remaining + amount;
  db.prepare("UPDATE subscriptions SET credits_remaining = ?, updated_at = ? WHERE user_id = ?").run(
    remaining,
    now(),
    userId,
  );
  db.prepare(
    "INSERT INTO credit_ledger (id, user_id, project_id, delta, balance, reason, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)",
  ).run(uid(), userId, amount, remaining, reason, now());
  return remaining;
}

export function createPasswordReset(email: string): { token: string; userId: string } | null {
  const db = getDb();
  const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email.toLowerCase()) as
    | { id: string }
    | undefined;
  if (!user) return null;
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare(
    "INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(uid(), user.id, hashToken(token), new Date(Date.now() + 3600_000).toISOString(), now());
  return { token, userId: user.id };
}

export function consumePasswordReset(token: string, newPassword: string): boolean {
  const db = getDb();
  const row = db
    .prepare("SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?")
    .get(hashToken(token)) as
    | { id: string; user_id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) return false;
  db.prepare("UPDATE password_resets SET used_at = ? WHERE id = ?").run(now(), row.id);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
    hashPassword(newPassword),
    row.user_id,
  );
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id);
  return true;
}

export { hashToken };
