import crypto from "node:crypto";
import { cookies } from "next/headers";
import { getDb, now, uid } from "./db";
import { planFor } from "./config";
import { effectivePlan, getRole, internalEntitlement } from "./entitlements";
import {
  addCredits,
  creditBalanceFor,
  getNextRefresh,
  reserveCredits,
  settleReservation,
} from "./credits";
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
  role: string;
  credits: number;
  renewalDate: string | null;
};

function publicUser(row: UserRow): SessionUser {
  const ent = internalEntitlement(row.id);
  const plan = ent.active && ent.premium ? "premium" : row.plan;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url || "",
    plan,
    role: getRole(row.id),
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
  if (!row.sub_id) ensureSubscription(row.id);
  // Live wallet balance from the credit engine (refreshes daily/monthly grants).
  user.credits = creditBalanceFor(row.id);
  user.renewalDate = getNextRefresh(row.id).nextRefresh;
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
    // Allowances are owned by the credit engine's wallets, not this mirror row.
    db.prepare(
      "INSERT INTO subscriptions (id, user_id, plan, status, credits_remaining, renewal_date, created_at, updated_at) VALUES (?, ?, ?, 'active', 0, ?, ?, ?)",
    ).run(id, userId, plan.id, renewal, now(), now());
    sub = {
      id,
      user_id: userId,
      plan: plan.id,
      status: "active",
      credits_remaining: 0,
      renewal_date: renewal,
    };
  }
  return sub;
}

/** Legacy helper: reserves and immediately captures credits through the Credit Engine. */
export function spendCredits(userId: string, amount: number, reason: string, projectId?: string) {
  const reservation = reserveCredits({
    userId,
    amount,
    idempotencyKey: `legacy-spend:${uid()}`,
    description: reason,
    projectId: projectId ?? null,
  });
  if (!reservation.ok) {
    return { ok: false as const, remaining: reservation.available };
  }
  settleReservation(reservation.reservation.id, amount, reason);
  const balances = reservation.balances;
  return { ok: true as const, remaining: balances.total - amount };
}

/** Legacy helper: adds bonus credits to the purchased bucket via the Credit Engine. */
export function grantCredits(userId: string, amount: number, reason: string) {
  const result = addCredits({
    userId,
    source: "purchased",
    amount,
    description: reason,
    type: "grant",
  });
  if (!result.ok) return 0;
  return result.balances.total;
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
