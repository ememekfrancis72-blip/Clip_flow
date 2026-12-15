import { getDb, now, uid } from "./db";
import { isAdminEmail } from "./affiliate";

export type Role =
  | "user"
  | "founder"
  | "super_admin"
  | "admin"
  | "internal_tester"
  | "support";

export const INTERNAL_ROLES: Role[] = ["founder", "super_admin", "internal_tester", "support"];

export type Permission =
  | "admin.access"
  | "admin.users.view"
  | "admin.users.manage"
  | "admin.subscriptions.view"
  | "admin.subscriptions.manage"
  | "admin.credits.view"
  | "admin.credits.adjust"
  | "admin.ai.view"
  | "admin.ai.manage"
  | "admin.settings.view"
  | "admin.settings.manage"
  | "admin.team.manage"
  | "admin.audit.view"
  | "admin.founder"
  | "internal.access";

const ALL_PERMISSIONS: Permission[] = [
  "admin.access",
  "admin.users.view",
  "admin.users.manage",
  "admin.subscriptions.view",
  "admin.subscriptions.manage",
  "admin.credits.view",
  "admin.credits.adjust",
  "admin.ai.view",
  "admin.ai.manage",
  "admin.settings.view",
  "admin.settings.manage",
  "admin.team.manage",
  "admin.audit.view",
  "admin.founder",
  "internal.access",
];

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  user: [],
  founder: ALL_PERMISSIONS,
  super_admin: ALL_PERMISSIONS.filter((p) => p !== "admin.founder"),
  admin: ALL_PERMISSIONS.filter((p) => p !== "admin.founder"),
  internal_tester: ["internal.access"],
  support: [
    "admin.access",
    "admin.users.view",
    "admin.subscriptions.view",
    "admin.credits.view",
    "admin.audit.view",
  ],
};

export function normalizeRole(raw: unknown): Role {
  const r = String(raw || "user").toLowerCase();
  if (r === "founder") return "founder";
  if (r === "super_admin" || r === "superadmin") return "super_admin";
  if (r === "admin") return "admin"; // legacy admin treated as super_admin-ish
  if (r === "internal_tester" || r === "internal" || r === "tester") return "internal_tester";
  if (r === "support" || r === "moderator") return "support";
  return "user";
}

export function getRole(userId: string): Role {
  const db = getDb();
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role?: string } | undefined;
  // Check active internal_access override (expiry/suspension).
  const access = db
    .prepare("SELECT role, active, expires_at, revoked_at FROM internal_access WHERE user_id = ?")
    .get(userId) as { role?: string; active?: number; expires_at?: string | null; revoked_at?: string | null } | undefined;
  if (access) {
    if (access.revoked_at) return "user";
    if (access.active === 0) return "user";
    if (access.expires_at && new Date(access.expires_at).getTime() < Date.now()) return "user";
    return normalizeRole(access.role || row?.role);
  }
  return normalizeRole(row?.role);
}

export function isFounder(userId: string): boolean {
  return getRole(userId) === "founder";
}

export function isAdmin(userId: string): boolean {
  const role = getRole(userId);
  return role === "founder" || role === "super_admin" || role === "admin";
}

export function hasPermission(userId: string, permission: Permission): boolean {
  const role = getRole(userId);
  if (role === "founder") return true;
  // DB-stored permission overrides (role_permissions) if present.
  const db = getDb();
  const override = db
    .prepare("SELECT allowed FROM role_permissions WHERE role = ? AND permission = ?")
    .get(role, permission) as { allowed?: number } | undefined;
  if (override !== undefined) return override.allowed === 1;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function canAccessAdmin(userId: string): boolean {
  return hasPermission(userId, "admin.access");
}

export function internalEntitlement(userId: string): {
  active: boolean;
  role: Role;
  exemptCredits: boolean;
  premium: boolean;
} {
  const role = getRole(userId);
  if (role === "founder") return { active: true, role, exemptCredits: true, premium: true };
  if (role === "super_admin" || role === "admin") return { active: true, role, exemptCredits: true, premium: true };
  if (role === "internal_tester") {
    const db = getDb();
    const access = db
      .prepare("SELECT active, expires_at, revoked_at FROM internal_access WHERE user_id = ?")
      .get(userId) as { active?: number; expires_at?: string | null; revoked_at?: string | null } | undefined;
    if (access?.revoked_at) return { active: false, role: "user", exemptCredits: false, premium: false };
    if (access && access.active === 0) return { active: false, role: "user", exemptCredits: false, premium: false };
    if (access?.expires_at && new Date(access.expires_at).getTime() < Date.now())
      return { active: false, role: "user", exemptCredits: false, premium: false };
    return { active: true, role, exemptCredits: true, premium: true };
  }
  if (role === "support") return { active: true, role, exemptCredits: true, premium: true };
  return { active: false, role: "user", exemptCredits: false, premium: false };
}

export function isCreditExempt(userId: string): boolean {
  return internalEntitlement(userId).exemptCredits;
}

export function effectivePlan(userId: string, basePlan: string): "free" | "pro" | "premium" {
  const ent = internalEntitlement(userId);
  if (ent.active && ent.premium) return "premium";
  return (basePlan === "premium" ? "premium" : basePlan === "pro" ? "pro" : "free");
}

export function requirePermission(userId: string, permission: Permission): boolean {
  return hasPermission(userId, permission);
}

export function auditLog(actorUserId: string | null, action: string, targetType: string | null, targetId: string | null, detail: unknown = {}) {
  const db = getDb();
  db.prepare(
    "INSERT INTO admin_audit_logs (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(uid(), actorUserId, action, targetType, targetId, JSON.stringify(detail ?? {}), now());
}

export function logInternalUsage(params: {
  userId: string;
  feature: string;
  projectId?: string | null;
  clipId?: string | null;
  videoDuration?: number | null;
  outputQuality?: string | null;
  provider?: string | null;
  processingTimeMs?: number | null;
  estimatedCreditCost?: number | null;
  estimatedProviderCost?: number | null;
  success?: boolean;
}) {
  const db = getDb();
  db.prepare(
    "INSERT INTO internal_usage_logs (id, user_id, feature, project_id, clip_id, video_duration, output_quality, provider, processing_time_ms, estimated_credit_cost, estimated_provider_cost, success, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    uid(),
    params.userId,
    params.feature,
    params.projectId ?? null,
    params.clipId ?? null,
    params.videoDuration ?? null,
    params.outputQuality ?? null,
    params.provider ?? null,
    params.processingTimeMs ?? null,
    params.estimatedCreditCost ?? null,
    params.estimatedProviderCost ?? null,
    params.success === false ? 0 : 1,
    now(),
  );
}

export function isAdminEmailUser(email: string | null | undefined): boolean {
  return isAdminEmail(email);
}
