import { getDb, now, uid } from "./db";
import { canAccessAdmin, hasPermission, auditLog as auditEntitlement, logInternalUsage, getRole } from "./entitlements";
import crypto from "node:crypto";

export function requireAdmin(userId: string): boolean {
  return canAccessAdmin(userId);
}

export function platformSetting(key: string): string | null {
  const db = getDb();
  const row = db.prepare("SELECT value FROM platform_settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setPlatformSetting(key: string, value: string, actorUserId: string) {
  const db = getDb();
  db.prepare(
    "INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
  ).run(key, value, actorUserId, now());
}

export function teamLimit(): number {
  const v = platformSetting("internal_team_limit");
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
}

export function setTeamLimit(limit: number, actorUserId: string) {
  setPlatformSetting("internal_team_limit", String(limit), actorUserId);
}

// ---------- overview ----------
export function adminOverview() {
  const db = getDb();
  const totalUsers = (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  const freeUsers = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE plan = 'free'").get() as { n: number }).n;
  const proUsers = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE plan = 'pro'").get() as { n: number }).n;
  const premiumUsers = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE plan = 'premium'").get() as { n: number }).n;
  const internalMembers = (db.prepare("SELECT COUNT(*) AS n FROM internal_access WHERE revoked_at IS NULL AND active = 1").get() as { n: number }).n;
  const projects = (db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;
  const clips = (db.prepare("SELECT COUNT(*) AS n FROM clips").get() as { n: number }).n;
  const failedJobs = (db.prepare("SELECT COUNT(*) AS n FROM processing_jobs WHERE status = 'failed'").get() as { n: number }).n;
  const voiceovers = (db.prepare("SELECT COUNT(*) AS n FROM voiceovers").get() as { n: number }).n;
  const internalUsage = (db.prepare("SELECT COUNT(*) AS n FROM internal_usage_logs").get() as { n: number }).n;
  const internalCost = (db.prepare("SELECT COALESCE(SUM(estimated_provider_cost),0) AS s FROM internal_usage_logs").get() as { s: number }).s;
  return {
    totalUsers,
    freeUsers,
    proUsers,
    premiumUsers,
    internalMembers,
    projects,
    clips,
    failedJobs,
    voiceovers,
    internalUsage,
    internalCost,
    teamLimit: teamLimit(),
  };
}

// ---------- users ----------
export function listUsers(q: string, limit = 50) {
  const db = getDb();
  const like = `%${q}%`;
  const rows = db
    .prepare(
      `SELECT id, email, name, plan, role, created_at FROM users WHERE (? = '' OR email LIKE ? OR name LIKE ?) ORDER BY created_at DESC LIMIT ?`,
    )
    .all(q ? q : "", like, like, limit) as Array<{
    id: string;
    email: string;
    name: string;
    plan: string;
    role: string;
    created_at: string;
  }>;
  return rows;
}

export function getUserDetail(userId: string) {
  const db = getDb();
  const user = db.prepare("SELECT id, email, name, plan, role, created_at, avatar_url, email_verified FROM users WHERE id = ?").get(userId) as Record<string, unknown> | undefined;
  if (!user) return null;
  const sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId);
  const projects = (db.prepare("SELECT COUNT(*) AS n FROM projects WHERE user_id = ?").get(userId) as { n: number }).n;
  const clips = (db.prepare("SELECT COUNT(*) AS n FROM clips WHERE user_id = ?").get(userId) as { n: number }).n;
  const access = db.prepare("SELECT * FROM internal_access WHERE user_id = ?").get(userId);
  return { user, subscription: sub, projects, clips, access };
}

export function suspendUser(actorUserId: string, targetUserId: string, reason = "") {
  const db = getDb();
  db.prepare("UPDATE users SET plan = plan WHERE id = ?").run(targetUserId);
  // mark internal access revoked if any
  db.prepare("UPDATE internal_access SET active = 0, revoked_at = ?, reason = ? WHERE user_id = ?").run(now(), reason, targetUserId);
  auditEntitlement(actorUserId, "user.suspend", "user", targetUserId, { reason });
}

export function restoreUser(actorUserId: string, targetUserId: string) {
  const db = getDb();
  db.prepare("UPDATE internal_access SET active = 1, revoked_at = NULL WHERE user_id = ?").run(targetUserId);
  auditEntitlement(actorUserId, "user.restore", "user", targetUserId, {});
}

export function adjustUserCredits(actorUserId: string, targetUserId: string, amount: number, reason: string) {
  // reuse credits adminAdjust? We'll just call addCredits if available
  const { addCredits } = require("./credits");
  addCredits({ userId: targetUserId, source: amount >= 0 ? "purchased" : "purchased", amount: Math.abs(amount), type: "adjustment", description: reason || "Admin adjustment" });
  auditEntitlement(actorUserId, "credits.adjust", "user", targetUserId, { amount, reason });
}

// ---------- team ----------
export function countActiveInternal(): number {
  const db = getDb();
  return (db.prepare("SELECT COUNT(*) AS n FROM internal_access WHERE revoked_at IS NULL AND active = 1").get() as { n: number }).n;
}

export function listTeam() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ia.*, u.email, u.name FROM internal_access ia JOIN users u ON u.id = ia.user_id ORDER BY ia.created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  // users has no last_sign_in column; fallback
  return rows.map((r) => ({ ...r, last_sign_in: null }));
}

export function listInvitations() {
  const db = getDb();
  return db.prepare("SELECT * FROM internal_invitations ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
}

export function createInvitation(actorUserId: string, email: string, role: string, expiresAt: string | null) {
  const db = getDb();
  const limit = teamLimit();
  if (countActiveInternal() >= limit) throw new Error("Internal team limit reached.");
  const token = crypto.randomBytes(32).toString("hex");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const id = uid();
  db.prepare(
    "INSERT INTO internal_invitations (id, email, role, invited_by, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, email.toLowerCase().trim(), role, actorUserId, hash, expiresAt || new Date(Date.now() + 14 * 864e5).toISOString(), now());
  auditEntitlement(actorUserId, "team.invite", "invitation", id, { email, role });
  return { id, token };
}

export function revokeInvitation(actorUserId: string, invitationId: string) {
  const db = getDb();
  db.prepare("UPDATE internal_invitations SET revoked_at = ? WHERE id = ?").run(now(), invitationId);
  auditEntitlement(actorUserId, "team.invite.revoke", "invitation", invitationId, {});
}

export function acceptInvitation(token: string, userId: string): { ok: boolean; error?: string } {
  const db = getDb();
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const inv = db
    .prepare("SELECT * FROM internal_invitations WHERE token_hash = ?")
    .get(hash) as
    | { id: string; email: string; role: string; expires_at: string; accepted_at: string | null; revoked_at: string | null }
    | undefined;
  if (!inv) return { ok: false, error: "Invalid invitation." };
  if (inv.revoked_at) return { ok: false, error: "Invitation revoked." };
  if (inv.accepted_at) return { ok: false, error: "Invitation already used." };
  if (new Date(inv.expires_at).getTime() < Date.now()) return { ok: false, error: "Invitation expired." };
  const user = db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string } | undefined;
  if (!user || user.email.toLowerCase() !== inv.email.toLowerCase()) return { ok: false, error: "Email mismatch." };
  if (countActiveInternal() >= teamLimit()) return { ok: false, error: "Team limit reached." };
  const nowIso = now();
  db.prepare("UPDATE internal_invitations SET accepted_at = ?, accepted_user_id = ? WHERE id = ?").run(nowIso, userId, inv.id);
  db.prepare(
    "INSERT OR REPLACE INTO internal_access (id, user_id, role, granted_by, created_at, expires_at, active) VALUES (?, ?, ?, ?, ?, NULL, 1)",
  ).run(uid(), userId, inv.role, inv.id, nowIso);
  db.prepare("UPDATE users SET role = ? WHERE id = ?").run(inv.role, userId);
  return { ok: true };
}

export function updateTeamMember(actorUserId: string, userId: string, patch: { role?: string; expiresAt?: string | null; active?: boolean }) {
  const db = getDb();
  if (patch.role) {
    db.prepare("UPDATE internal_access SET role = ? WHERE user_id = ?").run(patch.role, userId);
    db.prepare("UPDATE users SET role = ? WHERE user_id = ?".replace("user_id", "id")).run(patch.role, userId);
  }
  if (patch.expiresAt !== undefined) {
    db.prepare("UPDATE internal_access SET expires_at = ? WHERE user_id = ?").run(patch.expiresAt, userId);
  }
  if (patch.active !== undefined) {
    db.prepare("UPDATE internal_access SET active = ?, revoked_at = ? WHERE user_id = ?").run(
      patch.active ? 1 : 0,
      patch.active ? null : now(),
      userId,
    );
  }
  auditEntitlement(actorUserId, "team.update", "user", userId, patch as Record<string, unknown>);
}

export function revokeTeamMember(actorUserId: string, userId: string, reason = "") {
  const db = getDb();
  db.prepare("UPDATE internal_access SET active = 0, revoked_at = ?, reason = ? WHERE user_id = ?").run(now(), reason, userId);
  db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(userId);
  auditEntitlement(actorUserId, "team.revoke", "user", userId, { reason });
}

// ---------- feature flags ----------
export function listFlags() {
  const db = getDb();
  return db.prepare("SELECT * FROM feature_flags ORDER BY key").all() as Array<Record<string, unknown>>;
}

export function updateFlag(actorUserId: string, key: string, patch: { enabled?: boolean; allowedRoles?: string[]; beta?: boolean; name?: string; description?: string }) {
  const db = getDb();
  const current = db.prepare("SELECT * FROM feature_flags WHERE key = ?").get(key) as Record<string, unknown> | undefined;
  if (!current) throw new Error("Flag not found");
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled;
  const beta = patch.beta !== undefined ? (patch.beta ? 1 : 0) : current.beta;
  const allowed = patch.allowedRoles !== undefined ? JSON.stringify(patch.allowedRoles) : String(current.allowed_roles);
  const name = patch.name !== undefined ? patch.name : current.name;
  const desc = patch.description !== undefined ? patch.description : current.description;
  db.prepare(
    "UPDATE feature_flags SET enabled = ?, beta = ?, allowed_roles = ?, name = ?, description = ?, updated_by = ?, updated_at = ? WHERE key = ?",
  ).run(Number(enabled), Number(beta), String(allowed), String(name), String(desc), actorUserId, now(), key);
  auditEntitlement(actorUserId, "flag.update", "feature_flag", key, patch as Record<string, unknown>);
}

export function isFlagEnabled(key: string, userId: string): boolean {
  const db = getDb();
  const row = db.prepare("SELECT * FROM feature_flags WHERE key = ?").get(key) as
    | { enabled: number; beta: number; allowed_roles: string }
    | undefined;
  if (!row) return false;
  if (!row.enabled) return false;
  const role = getRole(userId);
  let allowed: string[] = [];
  try {
    allowed = JSON.parse(row.allowed_roles);
  } catch {
    allowed = [];
  }
  if (!allowed.includes(role)) return false;
  return true;
}

// ---------- usage ----------
export function listInternalUsage(limit = 100) {
  const db = getDb();
  return db
    .prepare(
      `SELECT iu.*, u.email FROM internal_usage_logs iu JOIN users u ON u.id = iu.user_id ORDER BY iu.created_at DESC LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>;
}

// ---------- audit ----------
export function listAudit(limit = 100) {
  const db = getDb();
  return db
    .prepare("SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Array<Record<string, unknown>>;
}

// ---------- users management extra ----------
export function setSuspended(actorUserId: string, targetUserId: string, suspended: boolean, reason = "") {
  if (suspended) suspendUser(actorUserId, targetUserId, reason);
  else restoreUser(actorUserId, targetUserId);
}
