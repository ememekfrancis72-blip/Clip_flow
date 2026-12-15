import crypto from "node:crypto";
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
// Use ts? Node can't import TS directly. Instead implement via better-sqlite3? We use node:sqlite.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const DB_PATH = path.resolve(process.env.DATABASE_PATH || "data/clipflow.db");
const email = (process.env.FOUNDER_EMAIL || "").trim().toLowerCase();
if (!email) {
  console.error("Set FOUNDER_EMAIL env var.");
  process.exit(1);
}
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA foreign_keys = ON;");
// Ensure all admin tables exist (idempotent) so provisioning works on older DBs.
db.exec(`
  CREATE TABLE IF NOT EXISTS internal_access (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'internal_tester',
    granted_by TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    revoked_at TEXT,
    reason TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_internal_access_user ON internal_access(user_id);

  CREATE TABLE IF NOT EXISTS internal_invitations (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'internal_tester',
    invited_by TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    accepted_user_id TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_internal_invitations_email ON internal_invitations(email);

  CREATE TABLE IF NOT EXISTS feature_flags (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0,
    allowed_roles TEXT NOT NULL DEFAULT '[]',
    beta INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS internal_usage_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    feature TEXT NOT NULL,
    project_id TEXT,
    clip_id TEXT,
    video_duration REAL,
    output_quality TEXT,
    provider TEXT,
    processing_time_ms INTEGER,
    estimated_credit_cost INTEGER,
    estimated_provider_cost REAL,
    success INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_internal_usage_user ON internal_usage_logs(user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS role_permissions (
    role TEXT NOT NULL,
    permission TEXT NOT NULL,
    allowed INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (role, permission)
  );

  CREATE TABLE IF NOT EXISTS platform_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );
`);
const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
if (!user) {
  console.error("No user with that email. Sign up first, then re-run.");
  process.exit(1);
}
const userId = user.id;
db.prepare("UPDATE users SET role = 'founder' WHERE id = ?").run(userId);
const existing = db.prepare("SELECT id FROM internal_access WHERE user_id = ?").get(userId);
if (existing) {
  db.prepare("UPDATE internal_access SET role = 'founder', active = 1, revoked_at = NULL, expires_at = NULL WHERE user_id = ?").run(userId);
} else {
  db.prepare("INSERT INTO internal_access (id, user_id, role, granted_by, created_at, active) VALUES (?, ?, 'founder', ?, ?, 1)").run(uid(), userId, userId, now());
}
console.log("Founder provisioned:", email, userId);