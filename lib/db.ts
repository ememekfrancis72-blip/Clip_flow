import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = path.resolve(process.env.DATABASE_PATH || "data/clipflow.db");

// Defined before init() so schema seed code can never hit the temporal dead
// zone if the database is first opened while this module is still loading.
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();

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
      priority INTEGER NOT NULL DEFAULT 0,
      run_after TEXT,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      eta_seconds INTEGER,
      worker_id TEXT,
      heartbeat_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON processing_jobs(status, created_at);

    -- Reusable analysis results (transcript, audio features, moments) keyed by
    -- a video content fingerprint and the analysis configuration.
    CREATE TABLE IF NOT EXISTS analysis_cache (
      cache_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      video_fingerprint TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_analysis_cache_expires ON analysis_cache(expires_at);

    CREATE TABLE IF NOT EXISTS worker_heartbeats (
      worker_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'inline',
      pid INTEGER,
      active_jobs INTEGER NOT NULL DEFAULT 0,
      queue_depth INTEGER NOT NULL DEFAULT 0,
      rss_mb REAL,
      load1 REAL,
      last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_project ON processing_jobs(project_id);

    -- One row per Fly -> Modal submission attempt. Fly remains the status
    -- authority; the worker can only send signed progress/result callbacks.
    CREATE TABLE IF NOT EXISTS modal_attempts (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES processing_jobs(id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'dispatching',
      modal_call_id TEXT,
      spec_json TEXT NOT NULL,
      outputs_json TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      stage TEXT,
      progress INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      eta_seconds INTEGER,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      submit_after TEXT,
      submit_errors INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      submitted_at TEXT,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      expires_at TEXT NOT NULL,
      UNIQUE (job_id, attempt)
    );
    CREATE INDEX IF NOT EXISTS idx_modal_attempts_job ON modal_attempts(job_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_modal_attempts_status ON modal_attempts(status, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_modal_one_active_attempt
      ON modal_attempts(job_id)
      WHERE status IN ('dispatching', 'submitted', 'running');

    CREATE TABLE IF NOT EXISTS modal_outputs (
      attempt_id TEXT NOT NULL REFERENCES modal_attempts(id) ON DELETE CASCADE,
      output_id TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      created_at TEXT NOT NULL,
      PRIMARY KEY (attempt_id, output_id)
    );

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

    -- Cached raw detections/tracks per clip. Reused when only the crop settings
    -- (mode, aspect, zoom, smoothing, manual keyframes) change.
    CREATE TABLE IF NOT EXISTS reframe_tracks (
      clip_id TEXT PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      source_start REAL NOT NULL,
      source_end REAL NOT NULL,
      source_size INTEGER NOT NULL DEFAULT 0,
      source_mtime REAL NOT NULL DEFAULT 0,
      raw_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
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

    -- ClipFlow Credit Engine ------------------------------------------------
    CREATE TABLE IF NOT EXISTS credit_wallets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      daily_balance INTEGER NOT NULL DEFAULT 0,
      subscription_balance INTEGER NOT NULL DEFAULT 0,
      purchased_balance INTEGER NOT NULL DEFAULT 0,
      next_daily_refresh TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'subscription',
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      project_id TEXT,
      clip_id TEXT,
      reservation_id TEXT,
      feature TEXT,
      description TEXT NOT NULL DEFAULT '',
      reference_id TEXT,
      idempotency_key TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'completed',
      provider_cost_minor INTEGER,
      created_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_credit_tx_user ON credit_transactions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_credit_tx_reservation ON credit_transactions(reservation_id);

    CREATE TABLE IF NOT EXISTS credit_reservations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT,
      clip_id TEXT,
      analysis_id TEXT,
      amount INTEGER NOT NULL,
      captured_amount INTEGER NOT NULL DEFAULT 0,
      released_amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'reserved',
      feature TEXT NOT NULL DEFAULT 'generation',
      description TEXT NOT NULL DEFAULT '',
      breakdown TEXT NOT NULL DEFAULT '{}',
      meta TEXT NOT NULL DEFAULT '{}',
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_credit_res_user ON credit_reservations(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_credit_res_status ON credit_reservations(status, created_at);

    CREATE TABLE IF NOT EXISTS credit_clip_holds (
      clip_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reservation_id TEXT NOT NULL REFERENCES credit_reservations(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      split TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'reserved',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_usage (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT,
      clip_id TEXT,
      feature TEXT NOT NULL,
      credits INTEGER NOT NULL,
      provider TEXT,
      provider_cost_minor INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_usage_user ON credit_usage(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS credit_daily_refreshes (
      user_id TEXT NOT NULL,
      refresh_date TEXT NOT NULL,
      credits INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, refresh_date)
    );

    CREATE TABLE IF NOT EXISTS subscription_credit_allowances (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      plan TEXT NOT NULL,
      credits INTEGER NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      payment_reference TEXT NOT NULL UNIQUE,
      policy TEXT NOT NULL DEFAULT 'replace',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_purchase_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      package_id TEXT NOT NULL,
      credits INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'paystack',
      reference TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      channel TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT,
      refunded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_credit_orders_user ON credit_purchase_orders(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS credit_packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      credits INTEGER NOT NULL,
      price_minor INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'NGN',
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_purchased_lots (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      order_id TEXT,
      credits_total INTEGER NOT NULL,
      credits_remaining INTEGER NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      target_user_id TEXT,
      action TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_refunds (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      reservation_id TEXT,
      order_id TEXT,
      amount INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- AI Voiceover Studio ----------------------------------------------------
    CREATE TABLE IF NOT EXISTS voiceovers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT,
      clip_id TEXT,
      parent_id TEXT,
      mode TEXT NOT NULL DEFAULT 'narrator',
      title TEXT NOT NULL DEFAULT '',
      script TEXT NOT NULL DEFAULT '',
      translated_script TEXT NOT NULL DEFAULT '',
      source_language TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      voice_style TEXT NOT NULL DEFAULT 'natural',
      provider TEXT,
      voice_id TEXT,
      voice_name TEXT,
      speed REAL NOT NULL DEFAULT 1,
      settings TEXT NOT NULL DEFAULT '{}',
      audio_key TEXT,
      audio_mime TEXT NOT NULL DEFAULT 'audio/mpeg',
      audio_duration REAL NOT NULL DEFAULT 0,
      dubbed_video_key TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      reservation_id TEXT,
      credits_charged INTEGER NOT NULL DEFAULT 0,
      provider_cost_usd REAL NOT NULL DEFAULT 0,
      usage_meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS voiceover_segments (
      id TEXT PRIMARY KEY,
      voiceover_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      translated_text TEXT NOT NULL DEFAULT '',
      start_sec REAL,
      end_sec REAL,
      audio_key TEXT,
      audio_duration REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_favourite_voices (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      voice_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, provider, voice_id)
    );
    CREATE TABLE IF NOT EXISTS user_voice_preferences (
      user_id TEXT PRIMARY KEY,
      default_provider TEXT,
      default_voice_id TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voiceover_usage (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      voiceover_id TEXT,
      mode TEXT NOT NULL DEFAULT 'narrator',
      provider TEXT,
      voice_id TEXT,
      language TEXT,
      characters INTEGER NOT NULL DEFAULT 0,
      audio_seconds REAL NOT NULL DEFAULT 0,
      cost_credits INTEGER NOT NULL DEFAULT 0,
      provider_cost_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voice_cache (
      cache_key TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      voice_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'preview',
      audio_key TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'audio/mpeg',
      duration REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voiceover_settings (
      id TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_voiceovers_user ON voiceovers(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_voiceover_segments_vo ON voiceover_segments(voiceover_id, idx);

    -- File Manager: user folders and metadata overlay for storage files ------ 
    -- Files stay in their existing storage locations; these tables only hold
    -- folders, custom display names, move/trash state and restore pointers.
    CREATE TABLE IF NOT EXISTS fm_folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, name)
    );
    CREATE INDEX IF NOT EXISTS idx_fm_folders_user ON fm_folders(user_id, name);

    CREATE TABLE IF NOT EXISTS fm_files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      storage_key TEXT NOT NULL UNIQUE,
      display_name TEXT,
      folder_id TEXT REFERENCES fm_folders(id) ON DELETE SET NULL,
      trashed_at TEXT,
      original_key TEXT,
      original_name TEXT,
      ref_table TEXT,
      ref_id TEXT,
      ref_column TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fm_files_user ON fm_files(user_id, trashed_at);
    CREATE INDEX IF NOT EXISTS idx_fm_files_folder ON fm_files(folder_id);
  `);
  migrate(db);
  initAdminTables(db);
  return db;
}

/** Adds columns introduced after the first release without dropping data. */
function migrate(db: DatabaseSync) {
  const tables: Record<string, Array<[string, string]>> = {
    processing_jobs: [
      ["analysis_id", "TEXT"],
      ["voiceover_id", "TEXT"],
      ["priority", "INTEGER NOT NULL DEFAULT 0"],
      ["run_after", "TEXT"],
      ["cancel_requested", "INTEGER NOT NULL DEFAULT 0"],
      ["detail", "TEXT"],
      ["eta_seconds", "INTEGER"],
      ["worker_id", "TEXT"],
      ["heartbeat_at", "TEXT"],
    ],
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
      ["credit_reservation_id", "TEXT"],
      ["credit_captured", "INTEGER NOT NULL DEFAULT 0"],
    ],
    users: [
      ["avatar_url", "TEXT NOT NULL DEFAULT ''"],
      ["email_verified", "INTEGER NOT NULL DEFAULT 0"],
      ["role", "TEXT NOT NULL DEFAULT 'user'"],
      ["signup_ip_hash", "TEXT NOT NULL DEFAULT ''"],
    ],
    payments: [
      ["kind", "TEXT NOT NULL DEFAULT 'subscription'"],
      ["period_days", "INTEGER NOT NULL DEFAULT 30"],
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
  // Index on columns that may only exist after the migration above.
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_jobs_schedule ON processing_jobs(status, run_after, priority, created_at)",
  );
}

function initAdminTables(db: DatabaseSync) {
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

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  // Seed default feature flags.
  const flags = [
    ["voiceover_beta", "AI Voiceover Beta", "AI voiceover and dubbing features", 1, JSON.stringify(["founder", "internal_tester"]), 1],
    ["dubbing_beta", "AI Dubbing Beta", "AI dubbing features", 1, JSON.stringify(["founder", "internal_tester"]), 1],
    ["smart_reframe_advanced", "Advanced Smart Reframe", "Advanced reframe options", 0, JSON.stringify(["founder"]), 1],
    ["premium_export_beta", "Premium Export Beta", "Premium export options", 0, JSON.stringify(["founder"]), 1],
    ["experimental_models", "Experimental AI Models", "Experimental AI models", 0, JSON.stringify(["founder"]), 1],
    ["ai_analysis", "AI Analysis Provider", "AI model for moment detection. When off, 01CLIP falls back to transcript heuristics.", 1, JSON.stringify([]), 0],
    ["ai_transcription", "AI Transcription Provider", "Automatic speech-to-text. When off, users must paste a transcript.", 1, JSON.stringify([]), 0],
    ["ai_agent", "AI Clip Agent", "Prompt-driven AI analysis and clip generation on the create and project pages.", 1, JSON.stringify([]), 0],
  ];
  const insertFlag = db.prepare(
    "INSERT OR IGNORE INTO feature_flags (key, name, description, enabled, allowed_roles, beta, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const [k, n, d, e, r, b] of flags) {
    insertFlag.run(k, n, d, e, r, b, now());
  }
  // Seed platform settings.
  const settings = [
    ["internal_team_limit", "5"],
    ["maintenance_mode", "false"],
  ];
  const insertSetting = db.prepare(
    "INSERT OR IGNORE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)",
  );
  for (const [k, v] of settings) {
    insertSetting.run(k, v, now());
  }
}

export function getDb(): DatabaseSync {
  if (!globalThis.__clipflowDb) globalThis.__clipflowDb = init();
  return globalThis.__clipflowDb;
}

export function toBool(v: unknown) {
  return v === 1 || v === true;
}
