// Seeds an isolated test database + storage folder for the File Manager test.
// Never points at the real data or storage folders.
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = "/tmp/fmtest";
const DB = path.join(ROOT, "clipflow.db");
const STORAGE = path.join(ROOT, "storage");
if (!ROOT.startsWith("/tmp/")) throw new Error("Refusing to seed outside /tmp");
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STORAGE, { recursive: true });

const db = new DatabaseSync(DB);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
// Schema is created by the app on first open; create the minimal tables here.
db.exec(`
  CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, avatar_url TEXT NOT NULL DEFAULT '', email_verified INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL DEFAULT 'free', role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, source_type TEXT NOT NULL, source_url TEXT, original_video_key TEXT, duration REAL, width INTEGER, height INTEGER, file_size INTEGER, status TEXT NOT NULL DEFAULT 'queued', error_message TEXT, thumbnail_key TEXT, clip_length TEXT NOT NULL DEFAULT 'auto', clip_count INTEGER NOT NULL DEFAULT 5, aspect_ratio TEXT NOT NULL DEFAULT '9:16', caption_preset TEXT NOT NULL DEFAULT 'bold', transcription_source TEXT NOT NULL DEFAULT 'auto', transcript_mode TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE clips (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', start_time REAL NOT NULL, end_time REAL NOT NULL, duration REAL NOT NULL, transcript TEXT NOT NULL DEFAULT '', engagement_score REAL NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', thumbnail_key TEXT, video_key TEXT, status TEXT NOT NULL DEFAULT 'pending', settings TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE processing_jobs (id TEXT PRIMARY KEY, project_id TEXT, user_id TEXT NOT NULL, clip_id TEXT, type TEXT NOT NULL DEFAULT 'process', status TEXT NOT NULL DEFAULT 'queued', stage TEXT NOT NULL DEFAULT 'queued', progress INTEGER NOT NULL DEFAULT 0, error_message TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE voiceovers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT, title TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued', audio_key TEXT, dubbed_video_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE voiceover_segments (id TEXT PRIMARY KEY, voiceover_id TEXT NOT NULL, idx INTEGER NOT NULL, audio_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE exports (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL, clip_ids TEXT NOT NULL, file_key TEXT, status TEXT NOT NULL DEFAULT 'pending', size INTEGER, created_at TEXT NOT NULL);
  CREATE TABLE user_settings (user_id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
`);

const now = new Date().toISOString();
function hash(pw) {
  const salt = crypto.randomBytes(8).toString("hex");
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 64).toString("hex")}`;
}
function addUser(id, email, token) {
  db.prepare("INSERT INTO users (id,email,name,password_hash,created_at) VALUES (?,?,?,?,?)").run(id, email, "Test", hash("test-pass-123"), now);
  db.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)").run(crypto.randomUUID(), id, crypto.createHash("sha256").update(token).digest("hex"), new Date(Date.now() + 86400000).toISOString(), now);
}
addUser("user-a", "a@test.local", "token-a");
addUser("user-b", "b@test.local", "token-b");

function write(key, content) {
  const abs = path.join(STORAGE, key);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}
const buf = (s) => Buffer.from(s);

// User A: completed project P1 with source, cover, clip + clip thumb.
db.prepare("INSERT INTO projects (id,user_id,title,source_type,status,original_video_key,thumbnail_key,duration,file_size,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run("p1", "user-a", "Alpha Launch Video", "upload", "completed", "uploads/user-a/p1/source.mp4", "thumbs/user-a/p1/cover.jpg", 60, 5000, now, now);
write("uploads/user-a/p1/source.mp4", buf("FAKE-VIDEO-ALPHA-".repeat(200)));
write("thumbs/user-a/p1/cover.jpg", buf("COVER-ALPHA"));
db.prepare("INSERT INTO clips (id,project_id,user_id,title,start_time,end_time,duration,video_key,thumbnail_key,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
  .run("c1", "p1", "user-a", "Hook Clip", 0, 20, 20, "clips/user-a/c1.mp4", "thumbs/user-a/c1.jpg", "ready", now, now);
write("clips/user-a/c1.mp4", buf("CLIP-ONE-".repeat(100)));
write("thumbs/user-a/c1.jpg", buf("CLIP-THUMB"));

// User A: active project P2 (processing) with source protected.
db.prepare("INSERT INTO projects (id,user_id,title,source_type,status,original_video_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
  .run("p2", "user-a", "Active Rendering Project", "upload", "processing", "uploads/user-a/p2/source.mp4", now, now);
write("uploads/user-a/p2/source.mp4", buf("ACTIVE-VIDEO-".repeat(50)));
db.prepare("INSERT INTO processing_jobs (id,project_id,user_id,type,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
  .run("j1", "p2", "user-a", "process", "processing", now, now);

// User A: failed project P3 (abandoned upload) + temp work files + duplicate copy.
db.prepare("INSERT INTO projects (id,user_id,title,source_type,status,original_video_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
  .run("p3", "user-a", "Failed Upload Project", "upload", "failed", "uploads/user-a/p3/source.mp4", now, now);
write("uploads/user-a/p3/source.mp4", buf("FAILED-VIDEO".repeat(30)));
write("work/p2/audio.flac", buf("TEMP-AUDIO-DATA"));
write("work/p3/parts/part-0", buf("PARTIAL-PART"));
write("files/user-a/dup1/data.txt", buf("SAME-CONTENT-FOR-DUP"));
write("files/user-a/dup2/data-copy.txt", buf("SAME-CONTENT-FOR-DUP"));
write("brand/user-a/logo.png", buf("BRAND-LOGO-NOT-LINKED"));
write("clips/user-a/orphan-clip.mp4", buf("ORPHAN-CLIP"));
write("exports/user-a/old-export.zip", buf("OLD-EXPORT-ZIP"));
write("thumbs/user-a/dead-project/cover.jpg", buf("ORPHAN-COVER"));

// User A: voiceover project_id NULL (standalone) with audio key.
db.prepare("INSERT INTO voiceovers (id,user_id,project_id,title,status,audio_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
  .run("v1", "user-a", null, "Narrator Intro", "completed", "voiceovers/user-a/standalone/v1/audio.mp3", now, now);
write("voiceovers/user-a/standalone/v1/audio.mp3", buf("VOICEOVER-AUDIO"));

// User B: project + file (for cross-user checks).
db.prepare("INSERT INTO projects (id,user_id,title,source_type,status,original_video_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
  .run("pb1", "user-b", "User B Private Project", "upload", "completed", "uploads/user-b/pb1/source.mp4", now, now);
write("uploads/user-b/pb1/source.mp4", buf("USER-B-SECRET-VIDEO"));

console.log("seeded", ROOT);
