/**
 * File Manager service. Reuses the existing storage root and database: files
 * are discovered from the storage folders that already belong to the signed-in
 * user (uploads, clips, thumbs, voiceovers, brand, exports, files, temp work)
 * and matched against the project, clip, voiceover and export tables.
 *
 * The fm_files table is only a metadata overlay (folder, custom name, trash
 * state, restore pointer); it never stores a second copy of a project file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config";
import { getDb, now, uid } from "./db";
import { STORAGE_ROOT, ensureParent, resolveKey, signUrl } from "./storage";
import { getUserSettings, saveUserSettings } from "./settings";

export class FmError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type FileKind = "video" | "image" | "audio" | "document" | "archive" | "other";

export type FileRole =
  | "source"
  | "project_thumbnail"
  | "clip"
  | "clip_thumbnail"
  | "voiceover"
  | "voiceover_segment"
  | "brand"
  | "export"
  | "temp"
  | "file"
  | "trash";

const ROLE_LABEL: Record<FileRole, string> = {
  source: "Project source",
  project_thumbnail: "Project cover",
  clip: "Rendered clip",
  clip_thumbnail: "Clip thumbnail",
  voiceover: "Voiceover",
  voiceover_segment: "Voiceover segment",
  brand: "Brand logo",
  export: "Export",
  temp: "Temporary",
  file: "Uploaded file",
  trash: "In trash",
};

type ExtInfo = { kind: FileKind; mime: string; preview: boolean };

const EXT_INFO: Record<string, ExtInfo> = {
  mp4: { kind: "video", mime: "video/mp4", preview: true },
  m4v: { kind: "video", mime: "video/mp4", preview: true },
  mov: { kind: "video", mime: "video/quicktime", preview: true },
  webm: { kind: "video", mime: "video/webm", preview: true },
  mkv: { kind: "video", mime: "video/x-matroska", preview: false },
  avi: { kind: "video", mime: "video/x-msvideo", preview: false },
  jpg: { kind: "image", mime: "image/jpeg", preview: true },
  jpeg: { kind: "image", mime: "image/jpeg", preview: true },
  png: { kind: "image", mime: "image/png", preview: true },
  webp: { kind: "image", mime: "image/webp", preview: true },
  gif: { kind: "image", mime: "image/gif", preview: true },
  avif: { kind: "image", mime: "image/avif", preview: true },
  svg: { kind: "image", mime: "application/octet-stream", preview: false },
  mp3: { kind: "audio", mime: "audio/mpeg", preview: true },
  m4a: { kind: "audio", mime: "audio/mp4", preview: true },
  wav: { kind: "audio", mime: "audio/wav", preview: true },
  flac: { kind: "audio", mime: "audio/flac", preview: true },
  aac: { kind: "audio", mime: "audio/aac", preview: true },
  ogg: { kind: "audio", mime: "audio/ogg", preview: true },
  opus: { kind: "audio", mime: "audio/ogg", preview: true },
  txt: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  srt: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  vtt: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  ass: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  json: { kind: "document", mime: "application/json; charset=utf-8", preview: true },
  csv: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  md: { kind: "document", mime: "text/plain; charset=utf-8", preview: true },
  pdf: { kind: "document", mime: "application/pdf", preview: true },
  zip: { kind: "archive", mime: "application/zip", preview: false },
  rar: { kind: "archive", mime: "application/vnd.rar", preview: false },
  "7z": { kind: "archive", mime: "application/x-7z-compressed", preview: false },
  gz: { kind: "archive", mime: "application/gzip", preview: false },
};

const UNKNOWN_EXT: ExtInfo = { kind: "other", mime: "application/octet-stream", preview: false };

function extOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return match ? match[1].toLowerCase() : "";
}

function infoFor(name: string): ExtInfo & { ext: string } {
  const ext = extOf(name);
  return { ext, ...(EXT_INFO[ext] ?? UNKNOWN_EXT) };
}

const USER_NAMESPACES = ["uploads", "clips", "thumbs", "voiceovers", "brand", "exports", "files", "trash"];
const ACTIVE_PROJECT_STATUSES = new Set([
  "validating_url",
  "retrieving_metadata",
  "importing",
  "uploading",
  "queued",
  "processing",
]);

export function fileId(key: string): string {
  return Buffer.from(key, "utf8").toString("base64url");
}

export function keyFromId(id: string): string | null {
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  try {
    const key = Buffer.from(id, "base64url").toString("utf8");
    if (!key || key.startsWith("/") || key.includes("..") || key.includes("\\")) return null;
    return key;
  } catch {
    return null;
  }
}

function safeFileName(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]/g, "-")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return cleaned || "file";
}

function safeBase(title: string): string {
  return (
    String(title ?? "")
      .replace(/[^\w\s.-]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 70) || "file"
  );
}

// ---------------------------------------------------------------------------
// User context: everything the signed-in user owns in the database.
// ---------------------------------------------------------------------------

type ProjectLite = { id: string; title: string; status: string; original_video_key: string | null; thumbnail_key: string | null };
type ClipLite = { id: string; project_id: string; title: string; status: string; video_key: string | null; thumbnail_key: string | null };
type VoiceoverLite = { id: string; project_id: string | null; title: string; status: string; audio_key: string | null; dubbed_video_key: string | null };

type Ctx = {
  userId: string;
  projects: Map<string, ProjectLite>;
  clips: Map<string, ClipLite>;
  voiceovers: Map<string, VoiceoverLite>;
  segmentByKey: Map<string, { voiceoverId: string; segmentId: string; idx: number }>;
  exportByKey: Map<string, string>;
  brandKey: string | null;
  activeProjects: Set<string>;
  activeClips: Set<string>;
  activeVoiceovers: Set<string>;
  workDirs: Map<string, { projectId: string | null; voiceoverId: string | null }>;
};

function loadCtx(userId: string): Ctx {
  const db = getDb();
  const projects = new Map<string, ProjectLite>();
  for (const row of db
    .prepare("SELECT id, title, status, original_video_key, thumbnail_key FROM projects WHERE user_id = ?")
    .all(userId) as ProjectLite[]) {
    projects.set(row.id, row);
  }
  const clips = new Map<string, ClipLite>();
  for (const row of db
    .prepare("SELECT id, project_id, title, status, video_key, thumbnail_key FROM clips WHERE user_id = ?")
    .all(userId) as ClipLite[]) {
    clips.set(row.id, row);
  }
  const voiceovers = new Map<string, VoiceoverLite>();
  for (const row of db
    .prepare("SELECT id, project_id, title, status, audio_key, dubbed_video_key FROM voiceovers WHERE user_id = ?")
    .all(userId) as VoiceoverLite[]) {
    voiceovers.set(row.id, row);
  }
  const segmentByKey = new Map<string, { voiceoverId: string; segmentId: string; idx: number }>();
  for (const row of db
    .prepare(
      `SELECT s.id as segment_id, s.idx, s.audio_key, s.voiceover_id
       FROM voiceover_segments s JOIN voiceovers v ON v.id = s.voiceover_id
       WHERE v.user_id = ? AND s.audio_key IS NOT NULL`,
    )
    .all(userId) as Array<{ segment_id: string; idx: number; audio_key: string; voiceover_id: string }>) {
    segmentByKey.set(row.audio_key, { voiceoverId: row.voiceover_id, segmentId: row.segment_id, idx: row.idx });
  }
  const exportByKey = new Map<string, string>();
  for (const row of db
    .prepare("SELECT id, file_key FROM exports WHERE user_id = ? AND file_key IS NOT NULL")
    .all(userId) as Array<{ id: string; file_key: string }>) {
    exportByKey.set(row.file_key, row.id);
  }
  const brandKey = getUserSettings(userId).logoKey ?? null;

  const activeProjects = new Set<string>();
  for (const project of projects.values()) {
    if (ACTIVE_PROJECT_STATUSES.has(project.status)) activeProjects.add(project.id);
  }
  const activeClips = new Set<string>();
  for (const clip of clips.values()) {
    if (clip.status === "rendering") activeClips.add(clip.id);
  }
  const activeVoiceovers = new Set<string>();
  for (const vo of voiceovers.values()) {
    if (vo.status === "queued" || vo.status === "processing") activeVoiceovers.add(vo.id);
  }
  // Running jobs also protect their files, even if a status lags behind.
  for (const job of db
    .prepare("SELECT project_id, clip_id, voiceover_id FROM processing_jobs WHERE user_id = ? AND status IN ('queued','processing')")
    .all(userId) as Array<{ project_id: string | null; clip_id: string | null; voiceover_id: string | null }>) {
    if (job.project_id && projects.has(job.project_id)) activeProjects.add(job.project_id);
    if (job.clip_id && clips.has(job.clip_id)) activeClips.add(job.clip_id);
    if (job.voiceover_id && voiceovers.has(job.voiceover_id)) activeVoiceovers.add(job.voiceover_id);
  }

  const workDirs = new Map<string, { projectId: string | null; voiceoverId: string | null }>();
  for (const project of projects.values()) {
    workDirs.set(project.id, { projectId: project.id, voiceoverId: null });
  }
  for (const vo of voiceovers.values()) {
    const entry = { projectId: vo.project_id ?? null, voiceoverId: vo.id };
    workDirs.set(vo.id, entry);
    workDirs.set(`voice-${vo.id}`, entry);
  }

  return { userId, projects, clips, voiceovers, segmentByKey, exportByKey, brandKey, activeProjects, activeClips, activeVoiceovers, workDirs };
}

type Ref = { table: string; id: string; column: string };
type KeyInfo = {
  projectId: string | null;
  clipId: string | null;
  voiceoverId: string | null;
  role: FileRole;
  ref: Ref | null;
  linked: boolean;
  orphan: boolean;
};

function describeKey(key: string, ctx: Ctx): KeyInfo {
  const info: KeyInfo = { projectId: null, clipId: null, voiceoverId: null, role: "file", ref: null, linked: false, orphan: false };
  const parts = key.split("/");
  const ns = parts[0];
  const base = parts[parts.length - 1] ?? "";
  const baseNoExt = base.replace(/\.[^.]+$/, "");

  if (ns === "uploads") {
    const projectId = parts[2] ?? null;
    info.projectId = projectId;
    info.role = "source";
    const project = projectId ? ctx.projects.get(projectId) : undefined;
    if (!project) {
      info.orphan = true;
    } else if (project.original_video_key === key) {
      info.linked = true;
      info.ref = { table: "projects", id: project.id, column: "original_video_key" };
    } else if (!base.startsWith("source.")) {
      info.role = "file";
    }
    return info;
  }

  if (ns === "thumbs") {
    if (parts.length >= 4 && parts[parts.length - 1] === "cover.jpg") {
      const projectId = parts[2] ?? null;
      info.projectId = projectId;
      info.role = "project_thumbnail";
      const project = projectId ? ctx.projects.get(projectId) : undefined;
      if (!project) info.orphan = true;
      else if (project.thumbnail_key === key) {
        info.linked = true;
        info.ref = { table: "projects", id: project.id, column: "thumbnail_key" };
      }
      return info;
    }
    info.clipId = baseNoExt || null;
    info.role = "clip_thumbnail";
    const clip = ctx.clips.get(baseNoExt);
    if (!clip) info.orphan = true;
    else {
      info.projectId = clip.project_id;
      if (clip.thumbnail_key === key) {
        info.linked = true;
        info.ref = { table: "clips", id: clip.id, column: "thumbnail_key" };
      }
    }
    return info;
  }

  if (ns === "clips") {
    info.clipId = baseNoExt || null;
    info.role = "clip";
    const clip = ctx.clips.get(baseNoExt);
    if (!clip) info.orphan = true;
    else {
      info.projectId = clip.project_id;
      if (clip.video_key === key) {
        info.linked = true;
        info.ref = { table: "clips", id: clip.id, column: "video_key" };
      }
    }
    return info;
  }

  if (ns === "brand") {
    info.role = "brand";
    if (ctx.brandKey === key) {
      info.linked = true;
      info.ref = { table: "user_settings", id: ctx.userId, column: "logoKey" };
    }
    return info;
  }

  if (ns === "exports") {
    info.role = "export";
    const exportId = ctx.exportByKey.get(key);
    if (exportId) {
      info.linked = true;
      info.ref = { table: "exports", id: exportId, column: "file_key" };
    }
    return info;
  }

  if (ns === "files") {
    info.role = "file";
    return info;
  }

  if (ns === "voiceovers") {
    const folderProject = parts[2] === "standalone" ? null : (parts[2] ?? null);
    const voId = parts[4] ?? null;
    const rest = parts.slice(5).join("/");
    info.voiceoverId = voId;
    const vo = voId ? ctx.voiceovers.get(voId) : undefined;
    if (!vo) {
      info.orphan = true;
      info.projectId = folderProject;
      info.role = rest.startsWith("segments/") ? "voiceover_segment" : "voiceover";
      return info;
    }
    info.projectId = vo.project_id ?? folderProject;
    const segment = ctx.segmentByKey.get(key);
    if (segment) {
      info.role = "voiceover_segment";
      info.linked = true;
      info.ref = { table: "voiceover_segments", id: segment.segmentId, column: "audio_key" };
    } else if (rest.startsWith("segments/")) {
      info.role = "voiceover_segment";
    } else {
      info.role = "voiceover";
      if (rest === "dubbed.mp4" && vo.dubbed_video_key === key) {
        info.linked = true;
        info.ref = { table: "voiceovers", id: vo.id, column: "dubbed_video_key" };
      } else if (rest.startsWith("audio.") && vo.audio_key === key) {
        info.linked = true;
        info.ref = { table: "voiceovers", id: vo.id, column: "audio_key" };
      }
    }
    return info;
  }

  if (ns === "work") {
    info.role = "temp";
    const dir = ctx.workDirs.get(parts[1] ?? "");
    if (dir) {
      info.projectId = dir.projectId;
      info.voiceoverId = dir.voiceoverId;
    } else {
      info.orphan = true;
    }
    return info;
  }

  if (ns === "trash") {
    info.role = "trash";
    return info;
  }

  info.orphan = true;
  return info;
}

function protectionFor(info: KeyInfo, ctx: Ctx): string | null {
  if (info.projectId && ctx.activeProjects.has(info.projectId)) {
    if (info.role === "temp") return "A project job is using this temporary file right now.";
    return "This file belongs to a project that is being processed right now.";
  }
  if (info.clipId && ctx.activeClips.has(info.clipId)) {
    return "This clip is rendering right now.";
  }
  if (info.voiceoverId && ctx.activeVoiceovers.has(info.voiceoverId)) {
    return "A voiceover job is using this file right now.";
  }
  return null;
}

function defaultName(key: string, info: KeyInfo, ctx: Ctx): string {
  const base = key.split("/").pop() ?? "file";
  const ext = extOf(base) ? `.${extOf(base)}` : "";
  if (info.role === "source") {
    const project = info.projectId ? ctx.projects.get(info.projectId) : undefined;
    return project ? `${safeBase(project.title)}${ext}` : base;
  }
  if (info.role === "project_thumbnail") {
    const project = info.projectId ? ctx.projects.get(info.projectId) : undefined;
    return project ? `${safeBase(project.title)} - cover${ext}` : base;
  }
  if (info.role === "clip") {
    const clip = info.clipId ? ctx.clips.get(info.clipId) : undefined;
    return clip ? `${safeBase(clip.title)}${ext}` : base;
  }
  if (info.role === "clip_thumbnail") {
    const clip = info.clipId ? ctx.clips.get(info.clipId) : undefined;
    return clip ? `${safeBase(clip.title)} - thumb${ext}` : base;
  }
  if (info.role === "brand") return `Brand logo${ext}`;
  if (info.role === "voiceover" || info.role === "voiceover_segment") {
    const vo = info.voiceoverId ? ctx.voiceovers.get(info.voiceoverId) : undefined;
    if (!vo) return base;
    const title = safeBase(vo.title || "Voiceover");
    const rest = key.split("/").slice(5).join("/");
    if (info.role === "voiceover_segment") {
      const seg = ctx.segmentByKey.get(key);
      return `${title} - part ${(seg?.idx ?? 0) + 1}${ext}`;
    }
    if (rest === "dubbed.mp4") return `${title} - dubbed${ext}`;
    if (rest === "audio.mp3" || rest.startsWith("audio.")) return `${title}${ext}`;
    return base;
  }
  return base;
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

export type FmFile = {
  id: string;
  name: string;
  ext: string;
  kind: FileKind;
  mime: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  folderId: string | null;
  projectId: string | null;
  projectTitle: string | null;
  projectStatus: string | null;
  role: FileRole;
  roleLabel: string;
  linked: boolean;
  unlinked: boolean;
  protected: boolean;
  protectedReason: string | null;
  previewable: boolean;
  previewUrl: string | null;
  downloadUrl: string;
  trashed: boolean;
  trashedAt: string | null;
  originalName: string | null;
};

type FmRow = {
  id: string;
  user_id: string;
  storage_key: string;
  display_name: string | null;
  folder_id: string | null;
  trashed_at: string | null;
  original_key: string | null;
  original_name: string | null;
  ref_table: string | null;
  ref_id: string | null;
  ref_column: string | null;
  created_at: string;
  updated_at: string;
};

type ScanItem = { key: string; abs: string; info: KeyInfo; file: FmFile };

function walkFiles(dir: string, out: string[]) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

function publicFile(key: string, abs: string, info: KeyInfo, ctx: Ctx, row: FmRow | undefined, stat: fs.Stats): FmFile {
  const meta = infoFor(key.split("/").pop() ?? "file");
  const name = row?.display_name || defaultName(key, info, ctx);
  const project = info.projectId ? ctx.projects.get(info.projectId) : undefined;
  const protectedReason = protectionFor(info, ctx);
  const encodedName = encodeURIComponent(name);
  const baseUrl = signUrl(key, 60 * 60 * 6);
  return {
    id: fileId(key),
    name,
    ext: meta.ext,
    kind: meta.kind,
    mime: meta.mime,
    size: stat.size,
    createdAt: new Date(stat.birthtimeMs || stat.mtimeMs).toISOString(),
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    folderId: row?.folder_id ?? null,
    projectId: info.projectId,
    projectTitle: project?.title ?? null,
    projectStatus: project?.status ?? null,
    role: info.role,
    roleLabel: ROLE_LABEL[info.role],
    linked: info.linked,
    unlinked: info.orphan,
    protected: Boolean(protectedReason),
    protectedReason,
    previewable: meta.preview,
    previewUrl: meta.preview ? baseUrl : null,
    downloadUrl: `${baseUrl}&dl=${encodedName}`,
    trashed: false,
    trashedAt: null,
    originalName: null,
  };
}

function scanUser(userId: string, ctx: Ctx): { items: ScanItem[]; rows: FmRow[] } {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM fm_files WHERE user_id = ?").all(userId) as FmRow[];
  const rowByKey = new Map(rows.filter((row) => !row.trashed_at).map((row) => [row.storage_key, row]));
  // Build a set of original keys for files that have been moved to trash.
  // We use original_key because trashed files' storage_key changes to trash/..., 
  // but their original_key still points to the active location.
  const trashedOriginalKeys = new Set(
    rows
      .filter((row) => row.trashed_at && row.original_key)
      .map((row) => row.original_key as string)
  );
  const absPaths: string[] = [];
  for (const ns of ["uploads", "clips", "thumbs", "voiceovers", "brand", "exports", "files"]) {
    walkFiles(path.join(STORAGE_ROOT, ns, userId), absPaths);
  }
  const workRoot = path.join(STORAGE_ROOT, "work");
  for (const dir of ctx.workDirs.keys()) {
    walkFiles(path.join(workRoot, dir), absPaths);
  }

  const items: ScanItem[] = [];
  for (const abs of absPaths) {
    const key = path.relative(STORAGE_ROOT, abs).split(path.sep).join("/");
    if (!key || key.startsWith("..")) continue;
    const ns = key.split("/")[0];
    if (ns !== "work" && key.split("/")[1] !== userId) continue;
    if (ns === "work" && !ctx.workDirs.has(key.split("/")[1] ?? "")) continue;
    // Skip files that have been moved to trash. They may still exist on disk
    // if the move failed or was rolled back; in either case they must not
    // appear in the active file listing.
    if (trashedOriginalKeys.has(key)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const info = describeKey(key, ctx);
    items.push({ key, abs, info, file: publicFile(key, abs, info, ctx, rowByKey.get(key), stat) });
  }
  return { items, rows };
}

function trashFilesFor(userId: string, ctx: Ctx, rows: FmRow[]): FmFile[] {
  const result: FmFile[] = [];
  for (const row of rows) {
    if (!row.trashed_at) continue;
    const key = row.storage_key;
    if (!key.startsWith(`trash/${userId}/`)) continue;
    let abs: string;
    let stat: fs.Stats;
    try {
      abs = resolveKey(key);
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const name = row.display_name || row.original_name || key.split("/").pop() || "file";
    const meta = infoFor(name);
    const baseUrl = signUrl(key, 60 * 60 * 6);
    const info = describeKey(row.original_key ?? key, ctx);
    const project = info.projectId ? ctx.projects.get(info.projectId) : undefined;
    result.push({
      id: fileId(key),
      name,
      ext: meta.ext,
      kind: meta.kind,
      mime: meta.mime,
      size: stat.size,
      createdAt: new Date(stat.birthtimeMs || stat.mtimeMs).toISOString(),
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      folderId: null,
      projectId: info.projectId,
      projectTitle: project?.title ?? null,
      projectStatus: project?.status ?? null,
      role: "trash",
      roleLabel: ROLE_LABEL.trash,
      linked: false,
      unlinked: false,
      protected: false,
      protectedReason: null,
      previewable: meta.preview,
      previewUrl: meta.preview ? baseUrl : null,
      downloadUrl: `${baseUrl}&dl=${encodeURIComponent(name)}`,
      trashed: true,
      trashedAt: row.trashed_at,
      originalName: row.original_name ?? null,
    });
  }
  return result;
}

export type FmFolder = { id: string; name: string; createdAt: string; updatedAt: string; fileCount: number; totalSize: number };

function listFolders(userId: string, items: ScanItem[]): FmFolder[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT id, name, created_at, updated_at FROM fm_folders WHERE user_id = ? ORDER BY name COLLATE NOCASE ASC")
    .all(userId) as Array<{ id: string; name: string; created_at: string; updated_at: string }>;
  const counts = new Map<string, { fileCount: number; totalSize: number }>();
  for (const item of items) {
    const folderId = item.file.folderId;
    if (!folderId) continue;
    const entry = counts.get(folderId) ?? { fileCount: 0, totalSize: 0 };
    entry.fileCount += 1;
    entry.totalSize += item.file.size;
    counts.set(folderId, entry);
  }
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    fileCount: counts.get(row.id)?.fileCount ?? 0,
    totalSize: counts.get(row.id)?.totalSize ?? 0,
  }));
}

export type FmStorage = {
  usedBytes: number;
  trashBytes: number;
  availableBytes: number | null;
  totalBytes: number | null;
  fileCount: number;
  folderCount: number;
  trashCount: number;
  byType: Array<{ kind: FileKind; label: string; bytes: number; count: number }>;
  largest: Array<{ id: string; name: string; size: number; kind: FileKind; roleLabel: string }>;
  maxUploadMb: number;
};

const KIND_LABEL: Record<FileKind, string> = {
  video: "Video",
  image: "Images",
  audio: "Audio",
  document: "Documents",
  archive: "Archives",
  other: "Other",
};

function buildStorage(items: ScanItem[], folders: FmFolder[], trash: FmFile[]): FmStorage {
  let usedBytes = 0;
  let trashBytes = 0;
  const byKind = new Map<FileKind, { bytes: number; count: number }>();
  for (const item of items) {
    usedBytes += item.file.size;
    const entry = byKind.get(item.file.kind) ?? { bytes: 0, count: 0 };
    entry.bytes += item.file.size;
    entry.count += 1;
    byKind.set(item.file.kind, entry);
  }
  for (const file of trash) trashBytes += file.size;
  let availableBytes: number | null = null;
  let totalBytes: number | null = null;
  try {
    const stat = fs.statfsSync(STORAGE_ROOT);
    availableBytes = Number(stat.bavail) * Number(stat.bsize);
    totalBytes = Number(stat.blocks) * Number(stat.bsize);
  } catch {
    /* provider does not expose volume size */
  }
  const byType = (Object.keys(KIND_LABEL) as FileKind[])
    .map((kind) => ({ kind, label: KIND_LABEL[kind], bytes: byKind.get(kind)?.bytes ?? 0, count: byKind.get(kind)?.count ?? 0 }))
    .filter((entry) => entry.count > 0);
  const largest = [...items]
    .sort((a, b) => b.file.size - a.file.size)
    .slice(0, 5)
    .map((item) => ({
      id: item.file.id,
      name: item.file.name,
      size: item.file.size,
      kind: item.file.kind,
      roleLabel: item.file.roleLabel,
    }));
  return {
    usedBytes,
    trashBytes,
    availableBytes,
    totalBytes,
    fileCount: items.length,
    folderCount: folders.length,
    trashCount: trash.length,
    byType,
    largest,
    maxUploadMb: config.maxUploadMb,
  };
}

export function listFiles(userId: string, opts: { projectId?: string | null } = {}) {
  const ctx = loadCtx(userId);
  const { items, rows } = scanUser(userId, ctx);
  const folders = listFolders(userId, items);
  const trash = trashFilesFor(userId, ctx, rows);

  const projectId = opts.projectId && ctx.projects.has(opts.projectId) ? opts.projectId : null;
  const visible = projectId ? items.filter((item) => item.info.projectId === projectId) : items;

  return {
    files: visible.map((item) => item.file),
    folders,
    projects: [...ctx.projects.values()]
      .map((p) => ({ id: p.id, title: p.title, status: p.status }))
      .sort((a, b) => a.title.localeCompare(b.title)),
    trash,
    storage: buildStorage(items, folders, trash),
    allCount: items.length,
  };
}

// ---------------------------------------------------------------------------
// Cleanup analysis
// ---------------------------------------------------------------------------

export type CleanupEntry = { file: FmFile; reason: string };
export type CleanupResult = {
  categories: {
    unused: CleanupEntry[];
    duplicates: CleanupEntry[];
    temporary: CleanupEntry[];
    abandoned: CleanupEntry[];
    unlinked: CleanupEntry[];
    large: CleanupEntry[];
  };
  reclaimableBytes: number;
  duplicateGroups: number;
  computedAt: string;
};

function readChunk(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = fs.readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
}

function fingerprint(abs: string, size: number): string {
  const hash = crypto.createHash("sha256");
  hash.update(`size:${size}:`);
  const CHUNK = 1024 * 1024;
  let fd: number;
  try {
    fd = fs.openSync(abs, "r");
  } catch {
    return `unreadable:${abs}`;
  }
  try {
    hash.update(readChunk(fd, 0, Math.min(CHUNK, size)));
    if (size > CHUNK) {
      hash.update(readChunk(fd, Math.max(0, size - CHUNK), Math.min(CHUNK, size)));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function getCleanup(userId: string): CleanupResult {
  const ctx = loadCtx(userId);
  const { items } = scanUser(userId, ctx);

  const unused: CleanupEntry[] = [];
  const temporary: CleanupEntry[] = [];
  const abandoned: CleanupEntry[] = [];
  const unlinked: CleanupEntry[] = [];

  for (const item of items) {
    const file = item.file;
    const info = item.info;
    const project = info.projectId ? ctx.projects.get(info.projectId) : undefined;
    if (info.orphan) {
      unlinked.push({
        file,
        reason:
          info.role === "temp"
            ? "Temporary folder with no matching project or voiceover."
            : "The project or record that owned this file no longer exists.",
      });
    }
    if (info.role === "temp" || /\.(tmp|part)$/i.test(file.name)) {
      temporary.push({ file, reason: "Temporary processing file left in the work folder." });
    }
    if (!info.orphan && !info.linked && info.role !== "file" && info.role !== "temp") {
      unused.push({ file, reason: "Not referenced by any project, clip or setting." });
    }
    if (file.size === 0) {
      abandoned.push({ file, reason: "Empty file (0 bytes) left by an incomplete upload." });
    } else if (info.role === "source" && project) {
      if (project.status === "failed") {
        abandoned.push({ file, reason: `Source file for failed project “${project.title}”.` });
      } else if (project.status === "awaiting_authorized_media") {
        abandoned.push({ file, reason: `Source file for project “${project.title}”, which is waiting for a different file.` });
      } else if (project.status === "uploading") {
        abandoned.push({ file, reason: `Incomplete upload for project “${project.title}”.` });
      }
    }
  }

  // Duplicate detection: group by size first, then compare a content fingerprint.
  const bySize = new Map<number, ScanItem[]>();
  for (const item of items) {
    if (item.file.size <= 0) continue;
    const list = bySize.get(item.file.size) ?? [];
    list.push(item);
    bySize.set(item.file.size, list);
  }
  const duplicates: CleanupEntry[] = [];
  let duplicateGroups = 0;
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map<string, ScanItem[]>();
    for (const item of group) {
      const hash = fingerprint(item.abs, item.file.size);
      const list = byHash.get(hash) ?? [];
      list.push(item);
      byHash.set(hash, list);
    }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      duplicateGroups += 1;
      const sorted = [...same].sort((a, b) => {
        const score = (x: ScanItem) => (x.info.linked ? 0 : x.info.role === "file" ? 1 : x.info.role === "temp" ? 3 : 2);
        const mtime = (x: ScanItem) => {
          try {
            return fs.statSync(x.abs).mtimeMs;
          } catch {
            return 0;
          }
        };
        // Keep the linked file first, then the oldest, then the shortest name.
        return (
          score(a) - score(b) ||
          mtime(a) - mtime(b) ||
          a.file.name.length - b.file.name.length ||
          a.key.localeCompare(b.key)
        );
      });
      const keep = sorted[0];
      for (const item of sorted.slice(1)) {
        duplicates.push({
          file: item.file,
          reason: `Same content as “${keep.file.name}”.`,
        });
      }
    }
  }

  const large = [...items]
    .sort((a, b) => b.file.size - a.file.size)
    .filter((item) => item.file.size >= 5 * 1024 * 1024)
    .slice(0, 10)
    .map((item) => ({ file: item.file, reason: `${formatMb(item.file.size)} — one of your largest files.` }));

  const reclaimable = new Set<string>();
  for (const entry of [...unused, ...duplicates, ...temporary, ...abandoned, ...unlinked]) {
    if (!entry.file.protected) reclaimable.add(entry.file.id);
  }
  let reclaimableBytes = 0;
  for (const item of items) {
    if (reclaimable.has(item.file.id)) reclaimableBytes += item.file.size;
  }

  return {
    categories: { unused, duplicates, temporary, abandoned, unlinked, large },
    reclaimableBytes,
    duplicateGroups,
    computedAt: now(),
  };
}

// ---------------------------------------------------------------------------
// Ownership checks and low-level helpers
// ---------------------------------------------------------------------------

function assertAllowedKey(userId: string, key: string, ctx: Ctx) {
  if (!key || key.startsWith("/") || key.includes("..") || key.includes("\\")) {
    throw new FmError("That file path is not valid.", 400);
  }
  const parts = key.split("/");
  if (USER_NAMESPACES.includes(parts[0])) {
    if (parts[1] !== userId) throw new FmError("You do not have access to that file.", 403);
    return;
  }
  if (parts[0] === "work") {
    if (!ctx.workDirs.has(parts[1] ?? "")) throw new FmError("You do not have access to that file.", 403);
    return;
  }
  throw new FmError("You do not have access to that file.", 403);
}

function moveOnDisk(fromAbs: string, toAbs: string) {
  ensureParent(toAbs);
  try {
    fs.renameSync(fromAbs, toAbs);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "EXDEV" || code === "EPERM" || code === "EACCES") {
      fs.copyFileSync(fromAbs, toAbs);
      fs.unlinkSync(fromAbs);
      return;
    }
    throw error;
  }
}

function pruneEmptyDirs(fileAbs: string) {
  let dir = path.dirname(fileAbs);
  for (let i = 0; i < 6; i += 1) {
    const rel = path.relative(STORAGE_ROOT, dir);
    if (!rel || rel.startsWith("..")) return;
    const depth = rel.split(path.sep).length;
    if (depth < 3) return;
    try {
      if (fs.readdirSync(dir).length > 0) return;
      fs.rmdirSync(dir);
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

function ensureRow(userId: string, key: string): FmRow {
  const db = getDb();
  let row = db.prepare("SELECT * FROM fm_files WHERE storage_key = ?").get(key) as FmRow | undefined;
  if (row && row.user_id !== userId) throw new FmError("You do not have access to that file.", 403);
  if (!row) {
    const id = uid();
    db.prepare(
      "INSERT INTO fm_files (id, user_id, storage_key, display_name, folder_id, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)",
    ).run(id, userId, key, now(), now());
    row = db.prepare("SELECT * FROM fm_files WHERE id = ?").get(id) as FmRow;
  }
  return row;
}

function nullReference(userId: string, ref: Ref, key: string) {
  const db = getDb();
  if (ref.table === "user_settings" && ref.id === userId) {
    if (ref.column !== "logoKey") throw new FmError("Unsupported reference.");
    saveUserSettings(userId, { logoKey: null });
    return;
  }
  const allowed: Record<string, string[]> = {
    projects: ["original_video_key", "thumbnail_key"],
    clips: ["video_key", "thumbnail_key"],
    voiceovers: ["audio_key", "dubbed_video_key"],
    voiceover_segments: ["audio_key"],
    exports: ["file_key"],
  };
  if (!allowed[ref.table]?.includes(ref.column)) throw new FmError("Unsupported reference.");
  // Only clear the reference when it still points at this exact file.
  db.prepare(`UPDATE ${ref.table} SET ${ref.column} = NULL WHERE id = ? AND ${ref.column} = ?`).run(ref.id, key);
}

function restoreReference(userId: string, ref: Ref, key: string) {
  const db = getDb();
  if (ref.table === "user_settings" && ref.id === userId) {
    const current = getUserSettings(userId);
    if (!current.logoKey) saveUserSettings(userId, { logoKey: key });
    return;
  }
  const allowed: Record<string, string[]> = {
    projects: ["original_video_key", "thumbnail_key"],
    clips: ["video_key", "thumbnail_key"],
    voiceovers: ["audio_key", "dubbed_video_key"],
    voiceover_segments: ["audio_key"],
    exports: ["file_key"],
  };
  if (!allowed[ref.table]?.includes(ref.column)) return;
  const row = db.prepare(`SELECT ${ref.column} as val FROM ${ref.table} WHERE id = ?`).get(ref.id) as
    | { val: string | null }
    | undefined;
  if (!row || row.val) return; // record gone or already points elsewhere; leave it
  db.prepare(`UPDATE ${ref.table} SET ${ref.column} = ? WHERE id = ? AND ${ref.column} IS NULL`).run(key, ref.id);
}

export type OpResult = { id: string; ok: boolean; error?: string };

function safeResolve(key: string): string {
  try {
    return resolveKey(key);
  } catch {
    throw new FmError("That file path is not valid.", 400);
  }
}

// ---------------------------------------------------------------------------
// File operations
// ---------------------------------------------------------------------------

export function trashFiles(userId: string, ids: string[]): { results: OpResult[]; storage: number } {
  const ctx = loadCtx(userId);
  const db = getDb();
  const results: OpResult[] = [];
  for (const id of ids) {
    const key = keyFromId(id);
    if (!key) {
      results.push({ id, ok: false, error: "Invalid file reference." });
      continue;
    }
    try {
      assertAllowedKey(userId, key, ctx);
      if (key.startsWith("trash/")) throw new FmError("This file is already in the trash.", 409);
      const abs = safeResolve(key);
      if (!fs.existsSync(abs)) throw new FmError("The file was not found in storage.", 404);
      const info = describeKey(key, ctx);
      const blocked = protectionFor(info, ctx);
      if (blocked) throw new FmError(blocked, 409);

      const row = ensureRow(userId, key);
      const displayName = row.display_name || defaultName(key, info, ctx);
      const trashKey = `trash/${userId}/${row.id}/${safeFileName(displayName)}`;
      const trashAbs = safeResolve(trashKey);
      if (fs.existsSync(trashAbs)) throw new FmError("A trash copy already exists for this file.", 409);

      const ref: Ref | null = info.ref;
      moveOnDisk(abs, trashAbs);
      try {
        db.prepare(
          `UPDATE fm_files SET storage_key = ?, display_name = NULL, folder_id = NULL, trashed_at = ?, original_key = ?, original_name = ?,
             ref_table = ?, ref_id = ?, ref_column = ?, updated_at = ? WHERE id = ?`,
        ).run(trashKey, now(), key, displayName, ref?.table ?? null, ref?.id ?? null, ref?.column ?? null, now(), row.id);
        if (ref) nullReference(userId, ref, key);
      } catch (error) {
        // Roll back the storage move so file and database stay in sync.
        try {
          moveOnDisk(trashAbs, abs);
        } catch {
          /* best effort */
        }
        db.prepare(
          `UPDATE fm_files SET storage_key = ?, display_name = ?, folder_id = ?, trashed_at = NULL, original_key = NULL, original_name = NULL,
             ref_table = NULL, ref_id = NULL, ref_column = NULL, updated_at = ? WHERE id = ?`,
        ).run(key, displayName, row.folder_id, now(), row.id);
        throw error;
      }
      pruneEmptyDirs(abs);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : "Could not move the file to trash." });
    }
  }
  return { results, storage: 0 };
}

export function restoreFiles(userId: string, ids: string[]): { results: OpResult[] } {
  const ctx = loadCtx(userId);
  const db = getDb();
  const results: OpResult[] = [];
  for (const id of ids) {
    const key = keyFromId(id);
    if (!key) {
      results.push({ id, ok: false, error: "Invalid file reference." });
      continue;
    }
    try {
      if (!key.startsWith(`trash/${userId}/`)) throw new FmError("That file is not in your trash.", 403);
      const row = db.prepare("SELECT * FROM fm_files WHERE storage_key = ? AND user_id = ?").get(key, userId) as FmRow | undefined;
      if (!row || !row.trashed_at) throw new FmError("That trashed file was not found.", 404);
      const trashAbs = safeResolve(key);
      if (!fs.existsSync(trashAbs)) throw new FmError("The trashed file is missing from storage.", 404);

      const original = row.original_key;
      let target: string | null = null;
      if (original) {
        try {
          assertAllowedKey(userId, original, ctx);
          const occupied =
            fs.existsSync(safeResolve(original)) ||
            Boolean(db.prepare("SELECT id FROM fm_files WHERE storage_key = ?").get(original));
          if (!occupied) target = original;
        } catch {
          target = null;
        }
      }
      if (!target) {
        const name = safeFileName(row.original_name || key.split("/").pop() || "file");
        target = `files/${userId}/restored-${row.id}/${name}`;
        let candidate = target;
        let n = 2;
        while (
          fs.existsSync(safeResolve(candidate)) ||
          db.prepare("SELECT id FROM fm_files WHERE storage_key = ?").get(candidate)
        ) {
          const dot = name.lastIndexOf(".");
          const base = dot > 0 ? name.slice(0, dot) : name;
          const ext = dot > 0 ? name.slice(dot) : "";
          candidate = `files/${userId}/restored-${row.id}/${base}-${n}${ext}`;
          n += 1;
        }
        target = candidate;
      }

      const targetAbs = safeResolve(target);
      moveOnDisk(trashAbs, targetAbs);
      const ref: Ref | null =
        row.ref_table && row.ref_id && row.ref_column
          ? { table: row.ref_table, id: row.ref_id, column: row.ref_column }
          : null;
      try {
        db.prepare(
          `UPDATE fm_files SET storage_key = ?, display_name = ?, trashed_at = NULL, original_key = NULL, original_name = NULL,
             ref_table = NULL, ref_id = NULL, ref_column = NULL, updated_at = ? WHERE id = ?`,
        ).run(target, row.original_name || row.display_name || target.split("/").pop() || "file", now(), row.id);
        if (ref) restoreReference(userId, ref, target);
      } catch (error) {
        try {
          moveOnDisk(targetAbs, trashAbs);
        } catch {
          /* best effort */
        }
        throw error;
      }
      pruneEmptyDirs(trashAbs);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : "Could not restore the file." });
    }
  }
  return { results };
}

export function deletePermanently(userId: string, ids: string[]): { results: OpResult[] } {
  const db = getDb();
  const results: OpResult[] = [];
  for (const id of ids) {
    const key = keyFromId(id);
    if (!key) {
      results.push({ id, ok: false, error: "Invalid file reference." });
      continue;
    }
    try {
      if (!key.startsWith(`trash/${userId}/`)) {
        throw new FmError("Only files in the trash can be deleted permanently.", 403);
      }
      const row = db.prepare("SELECT * FROM fm_files WHERE storage_key = ? AND user_id = ?").get(key, userId) as FmRow | undefined;
      if (!row || !row.trashed_at) throw new FmError("That trashed file was not found.", 404);
                  const abs = safeResolve(key);
      // Null any remaining database references before deleting the row.
      if (row.ref_table && row.ref_id && row.ref_column && row.original_key) {
        try {
          nullReference(userId, { table: row.ref_table, id: row.ref_id, column: row.ref_column }, row.original_key);
        } catch {
          /* best effort */
        }
      }
      try {
        fs.unlinkSync(abs);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
      db.prepare("DELETE FROM fm_files WHERE id = ?").run(row.id);
      pruneEmptyDirs(abs);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : "Could not delete the file." });
    }
  }
  return { results };
}

export function renameFile(userId: string, id: string, rawName: string): { result: OpResult } {
  const result = (ok: boolean, error?: string): { result: OpResult } => ({ result: { id, ok, error } });
  const key = keyFromId(id);
  if (!key) return result(false, "Invalid file reference.");
  try {
    const ctx = loadCtx(userId);
    assertAllowedKey(userId, key, ctx);
    if (key.startsWith("trash/")) throw new FmError("Restore the file before renaming it.", 409);
    if (!fs.existsSync(safeResolve(key))) throw new FmError("The file was not found in storage.", 404);
    if (!String(rawName ?? "").trim()) throw new FmError("Enter a file name.");
    const name = safeFileName(String(rawName ?? "").trim());
    if (name.length > 120) throw new FmError("File names are limited to 120 characters.");
    const row = ensureRow(userId, key);
    getDb().prepare("UPDATE fm_files SET display_name = ?, updated_at = ? WHERE id = ?").run(name, now(), row.id);
    return result(true);
  } catch (error) {
    return result(false, error instanceof Error ? error.message : "Could not rename the file.");
  }
}

export function moveFiles(userId: string, ids: string[], folderId: string | null): { results: OpResult[] } {
  const db = getDb();
  const ctx = loadCtx(userId);
  let target: string | null = folderId || null;
  if (target) {
    const folder = db.prepare("SELECT id FROM fm_folders WHERE id = ? AND user_id = ?").get(target, userId) as
      | { id: string }
      | undefined;
    if (!folder) {
      return { results: ids.map((id) => ({ id, ok: false, error: "That folder was not found." })) };
    }
  }
  const results: OpResult[] = [];
  for (const id of ids) {
    const key = keyFromId(id);
    if (!key) {
      results.push({ id, ok: false, error: "Invalid file reference." });
      continue;
    }
    try {
      assertAllowedKey(userId, key, ctx);
      if (key.startsWith("trash/")) throw new FmError("Restore the file before moving it.", 409);
      if (!fs.existsSync(safeResolve(key))) throw new FmError("The file was not found in storage.", 404);
      const row = ensureRow(userId, key);
      db.prepare("UPDATE fm_files SET folder_id = ?, updated_at = ? WHERE id = ?").run(target, now(), row.id);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : "Could not move the file." });
    }
  }
  return { results };
}

export function duplicateFiles(userId: string, ids: string[]): { results: OpResult[]; created: Array<{ id: string; name: string }> } {
  const db = getDb();
  const ctx = loadCtx(userId);
  const results: OpResult[] = [];
  const created: Array<{ id: string; name: string }> = [];
  for (const id of ids) {
    const key = keyFromId(id);
    if (!key) {
      results.push({ id, ok: false, error: "Invalid file reference." });
      continue;
    }
    try {
      assertAllowedKey(userId, key, ctx);
      if (key.startsWith("trash/")) throw new FmError("Restore the file before duplicating it.", 409);
      const abs = safeResolve(key);
      if (!fs.existsSync(abs)) throw new FmError("The file was not found in storage.", 404);
      const info = describeKey(key, ctx);
      const row = db.prepare("SELECT * FROM fm_files WHERE storage_key = ? AND user_id = ?").get(key, userId) as FmRow | undefined;
      const original = row?.display_name || defaultName(key, info, ctx);
      const dot = original.lastIndexOf(".");
      const base = dot > 0 ? original.slice(0, dot) : original;
      const ext = dot > 0 ? original.slice(dot) : "";
      const copyName = safeFileName(`${base} (copy)${ext}`);
      const newKey = `files/${userId}/${uid()}/${copyName}`;
      const newAbs = safeResolve(newKey);
      ensureParent(newAbs);
      fs.copyFileSync(abs, newAbs);
      const newId = uid();
      db.prepare(
        "INSERT INTO fm_files (id, user_id, storage_key, display_name, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(newId, userId, newKey, copyName, row?.folder_id ?? null, now(), now());
      created.push({ id: fileId(newKey), name: copyName });
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : "Could not duplicate the file." });
    }
  }
  return { results, created };
}

export async function uploadFile(
  userId: string,
  file: File,
  opts: { folderId?: string | null } = {},
): Promise<{ id: string; key: string; name: string; size: number }> {
  const db = getDb();
  const name = safeFileName(file.name || "file");
  const maxBytes = config.maxUploadMb * 1024 * 1024;
  if (!file.size) throw new FmError("That file is empty.", 400);
  if (file.size > maxBytes) throw new FmError(`Files must be ${config.maxUploadMb} MB or smaller.`, 413);

  let folderId: string | null = null;
  if (opts.folderId) {
    const folder = db.prepare("SELECT id FROM fm_folders WHERE id = ? AND user_id = ?").get(opts.folderId, userId) as
      | { id: string }
      | undefined;
    if (!folder) throw new FmError("That folder was not found.", 404);
    folderId = folder.id;
  }

  const key = `files/${userId}/${uid()}/${name}`;
  const abs = safeResolve(key);
  ensureParent(abs);
  let bytes = 0;
  try {
    const source = Readable.fromWeb(file.stream() as Parameters<typeof Readable.fromWeb>[0]);
    source.on("data", (chunk: Buffer | string) => {
      bytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
    });
    await pipeline(source, fs.createWriteStream(abs));
    if (bytes > maxBytes) throw new FmError(`Files must be ${config.maxUploadMb} MB or smaller.`, 413);
    if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) throw new FmError("The upload did not save any data.", 400);
  } catch (error) {
    try {
      if (fs.existsSync(abs)) fs.rmSync(abs, { force: true });
    } catch {
      /* ignore */
    }
    pruneEmptyDirs(abs);
    if (error instanceof FmError) throw error;
    throw new FmError("The file could not be saved. Try again.", 500);
  }

  const size = fs.statSync(abs).size;
  const rowId = uid();
  db.prepare(
    "INSERT INTO fm_files (id, user_id, storage_key, display_name, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(rowId, userId, key, name, folderId, now(), now());
  return { id: fileId(key), key, name, size };
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export function createFolder(userId: string, rawName: string): FmFolder {
  const db = getDb();
  const name = String(rawName ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new FmError("Enter a folder name.", 400);
  if (name.length > 60) throw new FmError("Folder names are limited to 60 characters.", 400);
  const dup = db.prepare("SELECT id FROM fm_folders WHERE user_id = ? AND name = ? COLLATE NOCASE").get(userId, name);
  if (dup) throw new FmError("A folder with that name already exists.", 409);
  const id = uid();
  db.prepare("INSERT INTO fm_folders (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    userId,
    name,
    now(),
    now(),
  );
  return { id, name, createdAt: now(), updatedAt: now(), fileCount: 0, totalSize: 0 };
}

export function renameFolder(userId: string, folderId: string, rawName: string): FmFolder {
  const db = getDb();
  const folder = db.prepare("SELECT id, name, created_at, updated_at FROM fm_folders WHERE id = ? AND user_id = ?").get(folderId, userId) as
    | { id: string; name: string; created_at: string; updated_at: string }
    | undefined;
  if (!folder) throw new FmError("Folder not found.", 404);
  const name = String(rawName ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new FmError("Enter a folder name.", 400);
  if (name.length > 60) throw new FmError("Folder names are limited to 60 characters.", 400);
  const dup = db
    .prepare("SELECT id FROM fm_folders WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?")
    .get(userId, name, folderId);
  if (dup) throw new FmError("A folder with that name already exists.", 409);
  db.prepare("UPDATE fm_folders SET name = ?, updated_at = ? WHERE id = ?").run(name, now(), folderId);
  return { id: folder.id, name, createdAt: folder.created_at, updatedAt: now(), fileCount: 0, totalSize: 0 };
}

export function deleteFolder(userId: string, folderId: string): { ok: true; movedToRoot: number } {
  const db = getDb();
  const folder = db.prepare("SELECT id FROM fm_folders WHERE id = ? AND user_id = ?").get(folderId, userId);
  if (!folder) throw new FmError("Folder not found.", 404);
  const moved = db
    .prepare("UPDATE fm_files SET folder_id = NULL, updated_at = ? WHERE folder_id = ? AND user_id = ?")
    .run(now(), folderId, userId);
  db.prepare("DELETE FROM fm_folders WHERE id = ? AND user_id = ?").run(folderId, userId);
  return { ok: true, movedToRoot: Number(moved.changes) || 0 };
}
