import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = path.resolve(process.env.DATABASE_PATH || "data/clipflow.db");

declare global {
  var __clipflowDb: DatabaseSync | undefined;
}

function init(): DatabaseSync {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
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

    CREATE TABLE IF NOT EXISTS oauth_accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      provider_account_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (provider, provider_account_id)
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_user ON oauth_accounts(user_id);

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL DEFAULT 'free',
      status TEXT NOT NULL DEFAULT 'active',
      credits_remaining INTEGER NOT NULL DEFAULT 0,
      renewal_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_url TEXT,
      original_video_key TEXT,
      duration REAL,
      width INTEGER,
      height INTEGER,
      file_size INTEGER,
      status TEXT NOT NULL DEFAULT 'queued',
      error_message TEXT,
      thumbnail_key TEXT,
      clip_length TEXT NOT NULL DEFAULT 'auto',
      clip_count INTEGER NOT NULL DEFAULT 5,
      aspect_ratio TEXT NOT NULL DEFAULT '9:16',
      caption_preset TEXT NOT NULL DEFAULT 'bold',
      transcription_source TEXT NOT NULL DEFAULT 'auto',
      transcript_mode TEXT,
      ai_prompt TEXT,
      ai_settings TEXT,
      analysis_start REAL,
      analysis_end REAL,
      min_clip_duration REAL,
      max_clip_duration REAL,
      clip_duration_exact INTEGER NOT NULL DEFAULT 0,
      charged INTEGER NOT NULL DEFAULT 0,
      platform TEXT,
      source_video_id TEXT,
      source_content_type TEXT,
      source_channel TEXT,
      source_thumbnail_url TEXT,
      source_duration REAL,
      source_live INTEGER NOT NULL DEFAULT 0,
      source_media_url TEXT,
      import_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

    CREATE TABLE IF NOT EXISTS transcripts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      timestamps TEXT NOT NULL,
      language TEXT,
      alignment TEXT NOT NULL DEFAULT 'word',
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_transcripts_project ON transcripts(project_id);

    CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      start_time REAL NOT NULL,
      end_time REAL NOT NULL,
      duration REAL NOT NULL,
      transcript TEXT NOT NULL DEFAULT '',
      engagement_score REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      thumbnail_key TEXT,
      video_key TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      settings TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clips_project ON clips(project_id);
    CREATE INDEX IF NOT EXISTS idx_clips_user ON clips(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS processing_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      clip_id TEXT REFERENCES clips(id) ON DELETE CASCADE,
      analysis_id TEXT REFERENCES ai_analyses(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'process',
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON processing_jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_project ON processing_jobs(project_id);

    CREATE TABLE IF NOT EXISTS exports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      clip_ids TEXT NOT NULL,
      file_key TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      size INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT,
      delta INTEGER NOT NULL,
      balance INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'paystack',
      reference TEXT NOT NULL UNIQUE,
      plan TEXT NOT NULL DEFAULT 'pro',
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      channel TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_analyses (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      prompt TEXT NOT NULL,
      settings TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      model TEXT,
      token_usage INTEGER NOT NULL DEFAULT 0,
      cost_estimate REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_analyses_project ON ai_analyses(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_analyses_user ON ai_analyses(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS ai_candidates (
      id TEXT PRIMARY KEY,
      analysis_id TEXT NOT NULL REFERENCES ai_analyses(id) ON DELETE CASCADE,
      start_time REAL NOT NULL,
      end_time REAL NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      prompt_match REAL NOT NULL DEFAULT 0,
      engagement REAL NOT NULL DEFAULT 0,
      emotional REAL NOT NULL DEFAULT 0,
      storytelling REAL NOT NULL DEFAULT 0,
      hook REAL NOT NULL DEFAULT 0,
      context REAL NOT NULL DEFAULT 0,
      visual REAL NOT NULL DEFAULT 0,
      overall REAL NOT NULL DEFAULT 0,
      selected INTEGER NOT NULL DEFAULT 0,
      clip_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_candidates_analysis ON ai_candidates(analysis_id, overall DESC);
    CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      platform_user_id TEXT NOT NULL,
      access_token TEXT NOT NULL,
      refresh_token TEXT NOT NULL DEFAULT '',
      scopes TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, platform)
    );

    CREATE TABLE IF NOT EXISTS reframe_analyses (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      tracking_mode TEXT NOT NULL DEFAULT 'face_tracking',
      subject_id TEXT,
      selected_track INTEGER,
      aspect_ratio TEXT NOT NULL,
      sample_interval REAL NOT NULL DEFAULT 0.5,
      smoothing TEXT NOT NULL DEFAULT 'balanced',
      camera TEXT NOT NULL DEFAULT 'smooth',
      tracking_confidence REAL NOT NULL DEFAULT 0,
      num_faces INTEGER NOT NULL DEFAULT 0,
      num_tracks INTEGER NOT NULL DEFAULT 0,
      fallback INTEGER NOT NULL DEFAULT 0,
      fallback_reason TEXT,
      crop_path TEXT NOT NULL,
      preview_key TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reframe_clip ON reframe_analyses(clip_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_user ON processing_jobs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_clips_user_status ON clips(user_id, status, created_at DESC);

    -- Referral & affiliate programme -----------------------------------------
    CREATE TABLE IF NOT EXISTS affiliates (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      referral_code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS referral_codes (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS referral_visits (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      affiliate_user_id TEXT,
      ip_hash TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_referral_visits_code ON referral_visits(code, created_at DESC);

    CREATE TABLE IF NOT EXISTS referral_attributions (
      id TEXT PRIMARY KEY,
      referred_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      affiliate_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      ip_hash TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_attr_affiliate ON referral_attributions(affiliate_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS referral_conversions (
      id TEXT PRIMARY KEY,
      attribution_id TEXT REFERENCES referral_attributions(id) ON DELETE SET NULL,
      affiliate_user_id TEXT,
      referred_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payment_reference TEXT NOT NULL,
      event TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conversions_affiliate ON referral_conversions(affiliate_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS affiliate_commissions (
      id TEXT PRIMARY KEY,
      affiliate_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      referred_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payment_reference TEXT NOT NULL UNIQUE,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      rate_bps INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'recurring',
      status TEXT NOT NULL DEFAULT 'pending',
      flagged_reason TEXT,
      available_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      reversed_at TEXT,
      reversal_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_commissions_affiliate ON affiliate_commissions(affiliate_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_commissions_status ON affiliate_commissions(status, available_at);

    CREATE TABLE IF NOT EXISTS affiliate_wallets (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      currency TEXT NOT NULL,
      pending_minor INTEGER NOT NULL DEFAULT 0,
      available_minor INTEGER NOT NULL DEFAULT 0,
      total_earned_minor INTEGER NOT NULL DEFAULT 0,
      reversed_minor INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, currency)
    );

    CREATE TABLE IF NOT EXISTS affiliate_transactions (
      id TEXT PRIMARY KEY,
      affiliate_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      available_delta_minor INTEGER NOT NULL DEFAULT 0,
      pending_delta_minor INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL,
      reference TEXT,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_affiliate_tx_user ON affiliate_transactions(affiliate_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS affiliate_withdrawals (
      id TEXT PRIMARY KEY,
      affiliate_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      method TEXT NOT NULL,
      destination TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT,
      payout_reference TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT,
      paid_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON affiliate_withdrawals(affiliate_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON affiliate_withdrawals(status, created_at);

    CREATE TABLE IF NOT EXISTS affiliate_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS affiliate_audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
  migrate(db);
  return db;
}

/** Adds columns introduced after the first release without dropping data. */
function migrate(db: DatabaseSync) {
  const tables: Record<string, Array<[string, string]>> = {
    processing_jobs: [["analysis_id", "TEXT"]],
    projects: [
      ["ai_prompt", "TEXT"],
      ["ai_settings", "TEXT"],
      ["platform", "TEXT"],
      ["source_video_id", "TEXT"],
      ["source_content_type", "TEXT"],
      ["source_channel", "TEXT"],
      ["source_thumbnail_url", "TEXT"],
      ["source_duration", "REAL"],
      ["source_live", "INTEGER NOT NULL DEFAULT 0"],
      ["source_media_url", "TEXT"],
      ["import_note", "TEXT"],
      ["analysis_start", "REAL"],
      ["analysis_end", "REAL"],
      ["min_clip_duration", "REAL"],
      ["max_clip_duration", "REAL"],
      ["clip_duration_exact", "INTEGER NOT NULL DEFAULT 0"],
    ],
    users: [
      ["avatar_url", "TEXT NOT NULL DEFAULT ''"],
      ["email_verified", "INTEGER NOT NULL DEFAULT 0"],
      ["role", "TEXT NOT NULL DEFAULT 'user'"],
      ["signup_ip_hash", "TEXT NOT NULL DEFAULT ''"],
    ],
  };
  for (const [table, columns] of Object.entries(tables)) {
    const existing = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    for (const [name, type] of columns) {
      if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}

export function getDb(): DatabaseSync {
  if (!globalThis.__clipflowDb) globalThis.__clipflowDb = init();
  return globalThis.__clipflowDb;
}

export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();

export function toBool(v: unknown) {
  return v === 1 || v === true;
}
