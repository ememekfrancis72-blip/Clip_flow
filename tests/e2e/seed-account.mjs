// Seeds one user and one session in a throwaway SQLite file so the browser
// tests can open an authenticated dashboard page without Supabase sign-in.
// Usage: DATABASE_PATH=/tmp/clipflow-e2e/clipflow.db node tests/e2e/seed-account.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SEED_EMAIL = "e2e@test.local";
export const SEED_SESSION_TOKEN = "e2e-account-menu-token";

const DB_PATH = path.resolve(process.env.DATABASE_PATH || "/tmp/clipflow-e2e/clipflow.db");
if (!DB_PATH.startsWith("/tmp/")) {
  throw new Error(`Refusing to seed a database outside /tmp: ${DB_PATH}`);
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    avatar_url TEXT NOT NULL DEFAULT '',
    email_verified INTEGER NOT NULL DEFAULT 0,
    plan TEXT NOT NULL DEFAULT 'free',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const now = new Date().toISOString();
const userId = "e2e-user";
db.prepare(
  "INSERT OR IGNORE INTO users (id, email, name, password_hash, email_verified, created_at) VALUES (?, ?, ?, ?, 1, ?)",
).run(
  userId,
  SEED_EMAIL,
  "E2E Tester",
  `scrypt$${crypto.randomBytes(8).toString("hex")}$${crypto.randomBytes(32).toString("hex")}`,
  now,
);

const tokenHash = crypto.createHash("sha256").update(SEED_SESSION_TOKEN).digest("hex");
db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
db.prepare(
  "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
).run(
  crypto.randomUUID(),
  userId,
  tokenHash,
  new Date(Date.now() + 864e5).toISOString(),
  now,
);

console.log("seeded e2e session for", SEED_EMAIL);
