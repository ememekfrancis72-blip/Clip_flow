"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  File as FileIcon,
  FileArchive,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  MoreVertical,
  Music,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { CleanupResult, FileKind, FmFile, FmFolder, FmStorage } from "@/lib/file-manager";
import { useToast } from "./toast";
import { cx } from "./ui";

type ListResponse = {
  files: FmFile[];
  folders: FmFolder[];
  projects: Array<{ id: string; title: string; status: string }>;
  trash: FmFile[];
  storage: FmStorage;
  allCount: number;
};

type SortKey = "name" | "created" | "modified" | "size" | "type";
type View = "files" | "trash" | "cleanup";

const SORT_LABELS: Record<SortKey, string> = {
  name: "Name",
  created: "Date created",
  modified: "Last modified",
  size: "File size",
  type: "File type",
};

const TYPE_FILTERS: Array<{ value: string; label: string }> = [
  { value: "all", label: "All types" },
  { value: "video", label: "Videos" },
  { value: "image", label: "Images" },
  { value: "audio", label: "Audio" },
  { value: "document", label: "Documents" },
  { value: "archive", label: "Archives" },
  { value: "other", label: "Other" },
];

const KIND_TONE: Record<FileKind, string> = {
  video: "border-violet-400/30 bg-violet-500/15 text-violet-soft",
  image: "border-cyan-400/25 bg-cyan-400/10 text-cyan-300",
  audio: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
  document: "border-amber-400/25 bg-amber-400/10 text-amber-200",
  archive: "border-line-strong bg-panel-2 text-muted",
  other: "border-line bg-panel-2 text-muted",
};

const CLEANUP_SECTIONS: Array<{ key: keyof CleanupResult["categories"]; title: string; description: string }> = [
  {
    key: "unused",
    title: "Unused files",
    description: "Files that no project, clip or setting points to any more.",
  },
  {
    key: "duplicates",
    title: "Duplicate files",
    description: "Files with the same content. The original is kept; extra copies are listed here.",
  },
  {
    key: "temporary",
    title: "Temporary processing files",
    description: "Leftover work files from processing. Running jobs are protected and cannot be selected.",
  },
  {
    key: "abandoned",
    title: "Failed or abandoned uploads",
    description: "Source files of failed projects, incomplete uploads and empty files.",
  },
  {
    key: "unlinked",
    title: "No longer linked to active projects",
    description: "Files whose project or voiceover record no longer exists.",
  },
  {
    key: "large",
    title: "Large files using storage",
    description: "Your largest files, biggest first. Review them before removing.",
  },
];

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`;
}

function fmtDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function sortFiles(files: FmFile[], key: SortKey, dir: "asc" | "desc"): FmFile[] {
  const factor = dir === "asc" ? 1 : -1;
  return [...files].sort((a, b) => {
    let result = 0;
    switch (key) {
      case "name":
        result = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "created":
        result = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        break;
      case "size":
        result = a.size - b.size;
        break;
      case "type":
        result = a.kind.localeCompare(b.kind) || a.ext.localeCompare(b.ext);
        break;
      case "modified":
      default:
        result = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
    }
    if (result === 0) result = a.name.localeCompare(b.name);
    return result * factor;
  });
}

function KindIcon({ kind, size = 20 }: { kind: FileKind; size?: number }) {
  switch (kind) {
    case "video":
      return <Film size={size} />;
    case "image":
      return <ImageIcon size={size} />;
    case "audio":
      return <Music size={size} />;
    case "document":
      return <FileText size={size} />;
    case "archive":
      return <FileArchive size={size} />;
    default:
      return <FileIcon size={size} />;
  }
}

type ModalState =
  | {
      type: "confirm";
      title: string;
      description: string;
      confirmLabel: string;
      danger?: boolean;
      files?: Array<{ name: string; size: number }>;
      requireText?: string;
      onConfirm: () => Promise<void> | void;
    }
  | {
      type: "prompt";
      title: string;
      label: string;
      initial: string;
      confirmLabel: string;
      onSubmit: (value: string) => Promise<void> | void;
    }
  | { type: "move"; ids: string[] }
  | null;

/**
 * Renders overlays on document.body. The dashboard main element keeps a CSS
 * transform from its page-enter animation, which would otherwise make fixed
 * modals and menus position against the whole page instead of the viewport.
 */
function Portal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

function Overlay({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <Portal>
      <div className="fixed inset-0 z-[70] grid place-items-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
        <button type="button" aria-label="Close dialog" className="absolute inset-0 cursor-default" onClick={onClose} />
        <div className="modal-shell liquid-glass liquid-glass-strong relative z-10 max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-2xl p-5 shadow-2xl shadow-black/50">
          {children}
        </div>
      </div>
    </Portal>
  );
}

function FileList({ files }: { files: Array<{ name: string; size: number }> }) {
  if (!files.length) return null;
  return (
    <ul className="scroll-thin mt-3 max-h-52 divide-y divide-line/60 overflow-y-auto rounded-xl border border-line bg-panel-2/40 text-sm">
      {files.map((file, index) => (
        <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-mist">{file.name}</span>
          <span className="shrink-0 text-xs text-muted">{fmtBytes(file.size)}</span>
        </li>
      ))}
    </ul>
  );
}

function PreviewModal({ file, onClose }: { file: FmFile; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const isText =
    file.kind === "document" && file.ext !== "pdf" && file.ext !== "json" ? true : file.kind === "document" && file.ext === "json";

  useEffect(() => {
    if (!isText || !file.previewUrl) return;
    let alive = true;
    setText(null);
    setTextError(null);
    fetch(file.previewUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Preview failed (${res.status}).`);
        const raw = await res.text();
        if (alive) setText(raw.length > 200_000 ? `${raw.slice(0, 200_000)}\n\n… preview truncated` : raw);
      })
      .catch((error) => {
        if (alive) setTextError(error instanceof Error ? error.message : "Preview failed.");
      });
    return () => {
      alive = false;
    };
  }, [file, isText]);

  return (
    <Overlay onClose={onClose}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold text-mist">{file.name}</h3>
          <p className="mt-0.5 text-xs text-muted">
            {file.roleLabel} · {fmtBytes(file.size)} · {fmtDate(file.updatedAt)}
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close preview">
          <X size={18} />
        </button>
      </div>
      <div className="mt-4 overflow-hidden rounded-xl border border-line bg-black/40">
        {file.kind === "image" && file.previewUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={file.previewUrl} alt={file.name} className="mx-auto max-h-[60dvh] w-auto object-contain" />
        )}
        {file.kind === "video" && file.previewUrl && (
          <video src={file.previewUrl} controls playsInline preload="metadata" className="mx-auto max-h-[60dvh] w-full bg-black" />
        )}
        {file.kind === "audio" && file.previewUrl && (
          <div className="flex flex-col items-center gap-3 p-6">
            <span className={cx("grid h-16 w-16 place-items-center rounded-2xl border", KIND_TONE.audio)}>
              <Music size={28} />
            </span>
            <audio src={file.previewUrl} controls className="w-full" />
          </div>
        )}
        {file.kind === "document" && file.ext === "pdf" && file.previewUrl && (
          <iframe src={file.previewUrl} title={file.name} className="h-[60dvh] w-full bg-white" />
        )}
        {isText && (
          <div className="max-h-[55dvh] overflow-auto p-4">
            {textError ? (
              <p className="text-sm text-red-300">{textError}</p>
            ) : text === null ? (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Loader2 size={14} className="animate-spin" /> Loading text preview…
              </p>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-mist">{text}</pre>
            )}
          </div>
        )}
        {!file.previewable && (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
            <KindIcon kind={file.kind} size={28} />
            <p className="text-sm text-muted">This file type cannot be previewed in the browser. Download it to open it.</p>
          </div>
        )}
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <a href={file.downloadUrl} className="btn btn-secondary btn-sm">
          <Download size={14} /> Download
        </a>
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
    </Overlay>
  );
}

export function FileManager() {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);

  const [data, setData] = useState<ListResponse | null>(null);
  const [cleanup, setCleanup] = useState<CleanupResult | null>(null);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [view, setView] = useState<View>("files");
  const [projectFilter, setProjectFilter] = useState("all");
  const [folderId, setFolderId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("modified");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [preview, setPreview] = useState<FmFile | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; file: FmFile } | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [moveTarget, setMoveTarget] = useState("");

  const fetchList = useCallback(async (project: string) => {
    const res = await fetch(`/api/files?project=${encodeURIComponent(project)}`, { cache: "no-store" });
    if (!res.ok) throw new Error("Could not load your files.");
    return (await res.json()) as ListResponse;
  }, []);

  const fetchCleanup = useCallback(async () => {
    const res = await fetch("/api/files/cleanup", { cache: "no-store" });
    if (!res.ok) throw new Error("Could not scan your files.");
    return (await res.json()) as CleanupResult;
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setSelected(new Set());
    setFolderId("all");
    setMenu(null);
    (async () => {
      try {
        const list = await fetchList(projectFilter);
        if (!alive) return;
        setData(list);
        if (view === "cleanup") {
          setCleanupLoading(true);
          try {
            const result = await fetchCleanup();
            if (alive) setCleanup(result);
          } finally {
            if (alive) setCleanupLoading(false);
          }
        }
      } catch (error) {
        if (alive) toast.push({ title: "Files did not load", description: error instanceof Error ? error.message : "Try again.", tone: "error" });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectFilter, view, fetchList, fetchCleanup, toast]);

  useEffect(() => {
    function onDown() {
      setMenu(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenu(null);
        setPreview(null);
        setModal(null);
      }
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await fetchList(projectFilter);
      setData(list);
      if (view === "cleanup") {
        setCleanupLoading(true);
        try {
          setCleanup(await fetchCleanup());
        } finally {
          setCleanupLoading(false);
        }
      }
    } catch (error) {
      toast.push({ title: "Refresh failed", description: error instanceof Error ? error.message : "Try again.", tone: "error" });
    }
  }, [fetchList, fetchCleanup, projectFilter, view, toast]);

  async function runBulk(action: string, ids: string[], extra: Record<string, unknown> = {}): Promise<boolean> {
    if (!ids.length) {
      toast.push({ title: "Select at least one file", tone: "info" });
      return false;
    }
    try {
      const res = await fetch("/api/files/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids, ...extra }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        ok?: number;
        failed?: number;
        results?: Array<{ id: string; ok: boolean; error?: string }>;
      };
      if (!res.ok) {
        toast.push({ title: "Action failed", description: json.error || "Try again.", tone: "error" });
        return false;
      }
      const failed = (json.results ?? []).filter((r) => !r.ok);
      if (failed.length) {
        toast.push({
          title: `${json.ok ?? 0} done, ${failed.length} could not be changed`,
          description: failed[0]?.error,
          tone: "error",
        });
      } else {
        const verb: Record<string, string> = {
          trash: "moved to trash",
          restore: "restored",
          delete: "deleted permanently",
          move: "moved",
          duplicate: "duplicated",
          rename: "renamed",
        };
        toast.push({
          title: `${json.ok ?? ids.length} file${(json.ok ?? ids.length) === 1 ? "" : "s"} ${verb[action] ?? "updated"}`,
          tone: "success",
        });
      }
      setSelected(new Set());
      await refresh();
      return true;
    } catch {
      toast.push({ title: "Network error", description: "Check your connection and try again.", tone: "error" });
      return false;
    }
  }

  // ----- derived data -------------------------------------------------------

  const allFiles = data?.files ?? [];
  const folders = data?.folders ?? [];
  const storage = data?.storage;
  const trash = data?.trash ?? [];
  const search = query.trim().toLowerCase();

  const visibleFiles = sortFiles(
    allFiles
      .filter((file) => (typeFilter === "all" ? true : file.kind === typeFilter))
      .filter((file) => !search || file.name.toLowerCase().includes(search) || (file.projectTitle ?? "").toLowerCase().includes(search))
      .filter((file) => (folderId === "all" ? true : file.folderId === folderId)),
    sortKey,
    sortDir,
  );
  const visibleTrash = sortFiles(
    trash.filter((file) => !search || file.name.toLowerCase().includes(search) || (file.projectTitle ?? "").toLowerCase().includes(search)),
    sortKey,
    sortDir,
  );
  const openFolder = folderId !== "all" ? folders.find((folder) => folder.id === folderId) ?? null : null;
  const activeProject = projectFilter !== "all" ? data?.projects.find((p) => p.id === projectFilter) ?? null : null;
  const selectableVisible = visibleFiles.filter((file) => !file.protected);
  const selectedVisible = visibleFiles.filter((file) => selected.has(file.id));
  const allSelected = selectableVisible.length > 0 && selectableVisible.every((file) => selected.has(file.id));
  const selectedTrash = visibleTrash.filter((file) => selected.has(file.id));
  const selectedAny = selectedVisible.length + selectedTrash.length;

  const cleanupEntries = useMemo(() => {
    if (!cleanup) return [];
    const seen = new Set<string>();
    const entries: Array<{ file: FmFile; reasons: string[]; sections: string[] }> = [];
    for (const section of CLEANUP_SECTIONS) {
      for (const entry of cleanup.categories[section.key]) {
        let existing = entries.find((item) => item.file.id === entry.file.id);
        if (!existing && !seen.has(entry.file.id)) {
          seen.add(entry.file.id);
          existing = { file: entry.file, reasons: [], sections: [] };
          entries.push(existing);
        }
        if (existing) {
          existing.sections.push(section.title);
          if (!existing.reasons.includes(entry.reason)) existing.reasons.push(entry.reason);
        }
      }
    }
    return entries;
  }, [cleanup]);
  const cleanupBySection = useMemo(() => {
    const map: Record<string, Array<{ file: FmFile; reason: string }>> = {};
    if (cleanup) {
      for (const section of CLEANUP_SECTIONS) map[section.key] = cleanup.categories[section.key];
    }
    return map;
  }, [cleanup]);

  // ----- selection ----------------------------------------------------------

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const file of selectableVisible) next.delete(file.id);
      } else {
        for (const file of selectableVisible) next.add(file.id);
      }
      return next;
    });
  }

  function toggleTrashSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      const all = visibleTrash.length > 0 && visibleTrash.every((f) => next.has(f.id));
      for (const file of visibleTrash) {
        if (all) next.delete(file.id);
        else next.add(file.id);
      }
      return next;
    });
  }

  // ----- actions ------------------------------------------------------------

  async function handleUpload(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    setBusy("Uploading files…");
    const form = new FormData();
    Array.from(fileList)
      .slice(0, 20)
      .forEach((file) => form.append("files", file));
    if (folderId !== "all") form.append("folderId", folderId);
    try {
      const res = await fetch("/api/files", { method: "POST", body: form });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        uploaded?: Array<{ name: string }>;
        errors?: Array<{ name: string; error: string }>;
      };
      if (!res.ok) throw new Error(json.error || "Upload failed.");
      const uploaded = json.uploaded ?? [];
      const errors = json.errors ?? [];
      toast.push({
        title: `${uploaded.length} file${uploaded.length === 1 ? "" : "s"} uploaded`,
        description: errors.length ? `${errors.length} skipped: ${errors[0].error}` : uploaded.map((f) => f.name).slice(0, 3).join(", "),
        tone: errors.length ? "info" : "success",
      });
      await refresh();
    } catch (error) {
      toast.push({ title: "Upload failed", description: error instanceof Error ? error.message : "Try again.", tone: "error" });
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function askTrash(files: FmFile[]) {
    const ids = files.map((f) => f.id);
    if (!ids.length) return;
    setModal({
      type: "confirm",
      title: `Move ${ids.length} file${ids.length === 1 ? "" : "s"} to trash?`,
      description: "The files leave your library but stay in Trash. You can restore them later.",
      confirmLabel: "Move to trash",
      danger: true,
      files: files.map((f) => ({ name: f.name, size: f.size })),
      onConfirm: async () => {
        await runBulk("trash", ids);
      },
    });
  }

  function askPermanentDelete(files: FmFile[]) {
    const ids = files.map((f) => f.id);
    if (!ids.length) return;
    setModal({
      type: "confirm",
      title: `Delete ${ids.length} file${ids.length === 1 ? "" : "s"} permanently?`,
      description: "This cannot be undone. The files are removed from storage for good.",
      confirmLabel: "Delete permanently",
      danger: true,
      files: files.map((f) => ({ name: f.name, size: f.size })),
      onConfirm: async () => {
        await runBulk("delete", ids);
      },
    });
  }

  function askRenameFile(file: FmFile) {
    setModal({
      type: "prompt",
      title: "Rename file",
      label: "New file name",
      initial: file.name,
      confirmLabel: "Save name",
      onSubmit: async (value) => {
        if (!value.trim()) return;
        await runBulk("rename", [file.id], { name: value.trim() });
      },
    });
  }

  function askMove(ids: string[]) {
    if (!ids.length) return;
    const current = allFiles.find((f) => ids.includes(f.id))?.folderId ?? "";
    setMoveTarget(current);
    setModal({ type: "move", ids });
  }

  function askNewFolder() {
    setModal({
      type: "prompt",
      title: "New folder",
      label: "Folder name",
      initial: "",
      confirmLabel: "Create folder",
      onSubmit: async (value) => {
        const name = value.trim();
        if (!name) return;
        const res = await fetch("/api/file-folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          toast.push({ title: "Folder not created", description: json.error || "Try again.", tone: "error" });
          throw new Error("keep-open");
        }
        toast.push({ title: "Folder created", description: name, tone: "success" });
        await refresh();
      },
    });
  }

  function askRenameFolder(folder: FmFolder) {
    setModal({
      type: "prompt",
      title: "Rename folder",
      label: "Folder name",
      initial: folder.name,
      confirmLabel: "Save name",
      onSubmit: async (value) => {
        const name = value.trim();
        if (!name) return;
        const res = await fetch(`/api/file-folders/${folder.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          toast.push({ title: "Folder not renamed", description: json.error || "Try again.", tone: "error" });
          throw new Error("keep-open");
        }
        toast.push({ title: "Folder renamed", description: name, tone: "success" });
        await refresh();
      },
    });
  }

  function askDeleteFolder(folder: FmFolder) {
    setModal({
      type: "confirm",
      title: `Delete folder “${folder.name}”?`,
      description: `The folder is removed. Its ${folder.fileCount} file${folder.fileCount === 1 ? "" : "s"} are not deleted — they move back to All files.`,
      confirmLabel: "Delete folder",
      danger: true,
      onConfirm: async () => {
        const res = await fetch(`/api/file-folders/${folder.id}`, { method: "DELETE" });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          toast.push({ title: "Folder not deleted", description: json.error || "Try again.", tone: "error" });
          return;
        }
        toast.push({ title: "Folder deleted", description: "Its files moved back to All files.", tone: "success" });
        if (folderId === folder.id) setFolderId("all");
        await refresh();
      },
    });
  }

  function askClearProject() {
    if (!activeProject) return;
    const deletable = allFiles.filter((f) => !f.protected);
    const protectedCount = allFiles.length - deletable.length;
    if (!deletable.length) {
      toast.push({ title: "Nothing can be cleared", description: "All files in this project are being used right now.", tone: "info" });
      return;
    }
    setModal({
      type: "confirm",
      title: `Clear all files in “${activeProject.title}”?`,
      description: `${deletable.length} file${deletable.length === 1 ? "" : "s"} move to Trash. Files in use are kept.${protectedCount ? ` ${protectedCount} protected file${protectedCount === 1 ? "" : "s"} will not be touched.` : ""} Type the project name to confirm.`,
      confirmLabel: "Move all to trash",
      danger: true,
      files: deletable.map((f) => ({ name: f.name, size: f.size })),
      requireText: activeProject.title,
      onConfirm: async () => {
        await runBulk("trash", deletable.map((f) => f.id));
      },
    });
  }

  function openContextMenu(event: React.MouseEvent, file: FmFile) {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, Math.max(8, window.innerWidth - 236));
    const y = Math.min(event.clientY, Math.max(8, window.innerHeight - 320));
    setMenu({ x, y, file });
  }

  function selectFolderAndView(id: string) {
    setView("files");
    setFolderId(id);
    setMenu(null);
  }

  async function refreshCleanup() {
    setCleanupLoading(true);
    try {
      setCleanup(await fetchCleanup());
    } catch (error) {
      toast.push({ title: "Scan failed", description: error instanceof Error ? error.message : "Try again.", tone: "error" });
    } finally {
      setCleanupLoading(false);
    }
  }

  // ----- render helpers -----------------------------------------------------

  function FileActions({ file }: { file: FmFile }) {
    if (file.trashed) return null;
    return (
      <button
        type="button"
        aria-label={`Actions for ${file.name}`}
        className="btn btn-ghost btn-icon h-7 w-7 shrink-0 p-1"
        onClick={(event) => openContextMenu(event, file)}
      >
        <MoreVertical size={15} />
      </button>
    );
  }

  function renderFileCard(file: FmFile) {
    const isSelected = selected.has(file.id);
    return (
      <div
        key={file.id}
        onContextMenu={(event) => openContextMenu(event, file)}
        className={cx(
          "card card-hover group relative flex cursor-default flex-col overflow-hidden rounded-2xl",
          isSelected && "border-violet-bright/70 ring-2 ring-violet-bright/40",
        )}
      >
        <div className="relative">
          <button
            type="button"
            aria-label={isSelected ? `Unselect ${file.name}` : `Select ${file.name}`}
            disabled={file.protected}
            onClick={(event) => {
              event.stopPropagation();
              toggleSelect(file.id);
            }}
            className={cx(
              "absolute top-2 left-2 z-10 grid h-5 w-5 place-items-center rounded-md border text-[10px] transition",
              isSelected
                ? "border-violet-bright bg-violet text-white"
                : "border-white/30 bg-black/45 text-transparent hover:border-violet-soft",
              file.protected && "cursor-not-allowed opacity-50",
            )}
          >
            <Check size={12} strokeWidth={3} />
          </button>
          <button
            type="button"
            className="block w-full text-left"
            onClick={() => setPreview(file)}
            title={file.previewable ? `Preview ${file.name}` : file.name}
          >
            <div className="relative grid aspect-[4/3] w-full place-items-center overflow-hidden bg-gradient-to-br from-panel-2 to-navy">
              {file.kind === "image" && file.previewable && file.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={file.previewUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
              ) : (
                <span className={cx("grid h-12 w-12 place-items-center rounded-2xl border", KIND_TONE[file.kind])}>
                  <KindIcon kind={file.kind} size={24} />
                </span>
              )}
              {file.kind === "video" && file.previewable && (
                <span className="absolute right-2 bottom-2 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white">
                  <Play size={14} />
                </span>
              )}
              {file.protected && (
                <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[0.6rem] font-semibold text-amber-200">
                  <Lock size={10} /> In use
                </span>
              )}
            </div>
          </button>
          <div className="absolute top-1.5 right-1.5 z-10 opacity-80 transition group-hover:opacity-100">
            <FileActions file={file} />
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col px-3 pt-2.5 pb-3">
          <p className="line-clamp-2 text-sm font-medium text-mist" title={file.name}>
            {file.name}
          </p>
          <p className="mt-1 text-[0.7rem] text-muted">
            {fmtBytes(file.size)} · {fmtDate(file.updatedAt).split(",")[0]}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="rounded-md border border-line bg-panel-2/60 px-1.5 py-0.5 text-[0.62rem] font-medium text-muted">{file.roleLabel}</span>
            {file.folderId && folders.find((f) => f.id === file.folderId) && (
              <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/25 bg-violet-500/10 px-1.5 py-0.5 text-[0.62rem] font-medium text-violet-soft">
                <Folder size={10} /> {folders.find((f) => f.id === file.folderId)?.name}
              </span>
            )}
            {file.projectId && (
              <Link
                href={`/dashboard/projects/${file.projectId}`}
                className="rounded-md border border-line px-1.5 py-0.5 text-[0.62rem] font-medium text-muted hover:text-mist"
                title={`Open project: ${file.projectTitle ?? ""}`}
              >
                Project
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  function renderFileRow(file: FmFile) {
    const isSelected = selected.has(file.id);
    return (
      <div
        key={file.id}
        onContextMenu={(event) => openContextMenu(event, file)}
        className={cx(
          "flex items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2.5 transition hover:border-violet-bright/40",
          isSelected && "border-violet-bright/70 bg-violet/10",
        )}
      >
        <button
          type="button"
          aria-label={isSelected ? `Unselect ${file.name}` : `Select ${file.name}`}
          disabled={file.protected}
          onClick={() => toggleSelect(file.id)}
          className={cx(
            "grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[10px] transition",
            isSelected ? "border-violet-bright bg-violet text-white" : "border-line-strong text-transparent hover:border-violet-soft",
            file.protected && "cursor-not-allowed opacity-40",
          )}
        >
          <Check size={12} strokeWidth={3} />
        </button>
        <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-lg border", KIND_TONE[file.kind])}>
          <KindIcon kind={file.kind} size={17} />
        </span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setPreview(file)}>
          <p className="truncate text-sm font-medium text-mist" title={file.name}>
            {file.name}
          </p>
          <p className="truncate text-[0.7rem] text-muted">
            {file.roleLabel}
            {file.projectTitle ? ` · ${file.projectTitle}` : ""}
            {file.protected ? " · In use" : ""}
            {file.folderId && folders.find((f) => f.id === file.folderId) ? ` · ${folders.find((f) => f.id === file.folderId)?.name}` : ""}
          </p>
        </button>
        <span className="hidden w-24 shrink-0 text-right text-xs text-muted sm:block">{fmtBytes(file.size)}</span>
        <span className="hidden w-32 shrink-0 text-right text-xs text-muted lg:block">{fmtDate(file.updatedAt).split(",")[0]}</span>
        <FileActions file={file} />
      </div>
    );
  }

  function renderTrashRow(file: FmFile) {
    const isSelected = selected.has(file.id);
    return (
      <div
        key={file.id}
        className={cx(
          "flex items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2.5 transition hover:border-violet-bright/40",
          isSelected && "border-violet-bright/70 bg-violet/10",
        )}
      >
        <button
          type="button"
          aria-label={isSelected ? `Unselect ${file.name}` : `Select ${file.name}`}
          onClick={() => toggleSelect(file.id)}
          className={cx(
            "grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[10px] transition",
            isSelected ? "border-violet-bright bg-violet text-white" : "border-line-strong text-transparent hover:border-violet-soft",
          )}
        >
          <Check size={12} strokeWidth={3} />
        </button>
        <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-lg border", KIND_TONE[file.kind])}>
          <KindIcon kind={file.kind} size={17} />
        </span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setPreview(file)}>
          <p className="truncate text-sm font-medium text-mist" title={file.name}>
            {file.name}
          </p>
          <p className="truncate text-[0.7rem] text-muted">
            Deleted {file.trashedAt ? fmtDate(file.trashedAt) : "recently"}
            {file.projectTitle ? ` · ${file.projectTitle}` : ""}
          </p>
        </button>
        <span className="hidden w-24 shrink-0 text-right text-xs text-muted sm:block">{fmtBytes(file.size)}</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          title="Restore this file"
          onClick={() => void runBulk("restore", [file.id])}
        >
          <RotateCcw size={13} /> <span className="hidden sm:inline">Restore</span>
        </button>
      </div>
    );
  }

  const statusDot = (status: string) =>
    status === "completed"
      ? "bg-emerald-400"
      : status === "failed"
        ? "bg-red-400"
        : ["queued", "processing", "uploading", "importing"].includes(status)
          ? "bg-amber-400"
          : "bg-muted/50";

  const selectionBar =
    selectedAny > 0 ? (
      <div className="sticky bottom-4 z-30 mt-4">
        <div className="liquid-glass liquid-glass-strong flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2.5 shadow-2xl shadow-black/40">
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-mist">
            <Check size={15} className="text-violet-soft" />
            {selectedAny} selected
          </span>
          <span className="text-xs text-muted">
            {fmtBytes(
              (view === "trash" ? selectedTrash : selectedVisible).reduce((sum, file) => sum + file.size, 0),
            )}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {view === "files" && (
              <>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => askMove(selectedVisible.map((f) => f.id))}>
                  <FolderInput size={13} /> Move
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void runBulk("duplicate", selectedVisible.map((f) => f.id))}
                >
                  <Copy size={13} /> Duplicate
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => askTrash(selectedVisible)}>
                  <Trash2 size={13} /> Move to trash
                </button>
              </>
            )}
            {view === "trash" && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void runBulk("restore", selectedTrash.map((f) => f.id))}
                >
                  <RotateCcw size={13} /> Restore
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => askPermanentDelete(selectedTrash)}>
                  <Trash2 size={13} /> Delete permanently
                </button>
              </>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
              Clear selection
            </button>
          </div>
        </div>
      </div>
    ) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Project files</p>
          <h1 className="mt-1 text-2xl font-bold sm:text-3xl">File Manager</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            View, organise and clean every file your projects keep in 01CLIP storage. Nothing is deleted until you confirm.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={askNewFolder}>
            <FolderPlus size={15} /> New folder
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => inputRef.current?.click()} disabled={busy !== null}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
            {busy ?? "Upload files"}
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => void handleUpload(event.target.files)}
          />
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[232px_1fr]">
        {/* Sidebar */}
        <aside className="min-w-0 space-y-4">
          {/* Mobile view tabs */}
          <div className="scroll-thin flex gap-2 overflow-x-auto pb-1 lg:hidden">
            {(
              [
                { id: "files", label: "All files", icon: HardDrive },
                { id: "trash", label: "Trash", icon: Trash2 },
                { id: "cleanup", label: "Cleanup", icon: SparkleIcon },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={cx("chip shrink-0", view === tab.id && "chip-active")}
                onClick={() => setView(tab.id)}
              >
                <tab.icon size={13} /> {tab.label}
                {tab.id === "trash" && trash.length > 0 ? ` (${trash.length})` : ""}
              </button>
            ))}
          </div>

          <nav className="card hidden space-y-4 p-3 lg:block" aria-label="File manager navigation">
            <div>
              <p className="mb-2 px-2 text-[0.64rem] font-semibold tracking-[0.14em] text-muted/70 uppercase">Library</p>
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setView("files");
                    setFolderId("all");
                  }}
                  className={cx("sidebar-link w-full text-left", view === "files" && folderId === "all" && "sidebar-link-active")}
                >
                  <HardDrive size={16} /> All files
                  <span className="ml-auto text-[0.68rem] text-muted">{allFiles.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView("trash")}
                  className={cx("sidebar-link w-full text-left", view === "trash" && "sidebar-link-active")}
                >
                  <Trash2 size={16} /> Trash
                  <span className="ml-auto text-[0.68rem] text-muted">{trash.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView("cleanup")}
                  className={cx("sidebar-link w-full text-left", view === "cleanup" && "sidebar-link-active")}
                >
                  <RefreshCw size={16} /> Cleanup
                </button>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between px-2">
                <p className="text-[0.64rem] font-semibold tracking-[0.14em] text-muted/70 uppercase">Folders</p>
                <button type="button" className="text-muted hover:text-mist" onClick={askNewFolder} aria-label="New folder">
                  <FolderPlus size={14} />
                </button>
              </div>
              <div className="space-y-0.5">
                {folders.length === 0 && <p className="px-2 text-[0.72rem] text-muted">No folders yet.</p>}
                {folders.map((folder) => (
                  <div key={folder.id} className="group/folder flex items-center">
                    <button
                      type="button"
                      onClick={() => selectFolderAndView(folder.id)}
                      className={cx(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8rem] text-muted transition hover:bg-panel-2/70 hover:text-mist",
                        view === "files" && folderId === folder.id && "bg-violet/15 text-mist",
                      )}
                    >
                      <Folder size={14} className="shrink-0 text-violet-soft" />
                      <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                      <span className="text-[0.65rem] text-muted">{folder.fileCount}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon h-6 w-6 p-1 opacity-0 group-hover/folder:opacity-100"
                      aria-label={`Folder actions for ${folder.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                        setMenu({
                          x: Math.min(rect.left, window.innerWidth - 236),
                          y: Math.min(rect.bottom + 4, window.innerHeight - 160),
                          file: {
                            id: folder.id,
                            name: folder.name,
                            ext: "",
                            kind: "other",
                            mime: "",
                            size: folder.totalSize,
                            createdAt: folder.createdAt,
                            updatedAt: folder.updatedAt,
                            folderId: folder.id,
                            projectId: null,
                            projectTitle: null,
                            projectStatus: null,
                            role: "file",
                            roleLabel: "Folder",
                            linked: false,
                            unlinked: false,
                            protected: false,
                            protectedReason: null,
                            previewable: false,
                            previewUrl: null,
                            downloadUrl: "",
                            trashed: false,
                            trashedAt: null,
                            originalName: null,
                          },
                        });
                      }}
                    >
                      <MoreVertical size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 px-2 text-[0.64rem] font-semibold tracking-[0.14em] text-muted/70 uppercase">Projects</p>
              <div className="scroll-thin max-h-56 space-y-0.5 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => setProjectFilter("all")}
                  className={cx(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8rem] text-muted transition hover:bg-panel-2/70 hover:text-mist",
                    projectFilter === "all" && "bg-violet/15 font-medium text-mist",
                  )}
                >
                  All projects
                </button>
                {(data?.projects ?? []).map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => {
                      setView("files");
                      setProjectFilter(project.id);
                    }}
                    className={cx(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8rem] text-muted transition hover:bg-panel-2/70 hover:text-mist",
                      projectFilter === project.id && "bg-violet/15 font-medium text-mist",
                    )}
                    title={project.title}
                  >
                    <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", statusDot(project.status))} />
                    <span className="min-w-0 flex-1 truncate">{project.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </nav>

          {/* Mobile folder/project selects */}
          <div className="grid grid-cols-2 gap-2 lg:hidden">
            <select
              className="select text-sm"
              value={folderId}
              onChange={(event) => {
                setView("files");
                setFolderId(event.target.value);
              }}
              aria-label="Filter by folder"
            >
              <option value="all">All folders</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name} ({folder.fileCount})
                </option>
              ))}
            </select>
            <select
              className="select text-sm"
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
              aria-label="Filter by project"
            >
              <option value="all">All projects</option>
              {(data?.projects ?? []).map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title.slice(0, 40)}
                </option>
              ))}
            </select>
          </div>
        </aside>

        {/* Main column */}
        <div className="min-w-0 space-y-4">
          {/* Storage summary */}
          {storage && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="card p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Storage used</p>
                  <HardDrive size={15} className="text-violet-soft" />
                </div>
                <p className="mt-1.5 text-xl font-bold text-mist">{fmtBytes(storage.usedBytes)}</p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
                  {(() => {
                    const denominator = storage.totalBytes && storage.totalBytes > 0 ? storage.totalBytes : null;
                    const pct = denominator ? Math.min(100, ((storage.usedBytes + storage.trashBytes) / denominator) * 100) : 0;
                    return <div className="h-full rounded-full bg-gradient-to-r from-violet to-violet-soft" style={{ width: `${Math.max(pct, storage.usedBytes > 0 ? 2 : 0)}%` }} />;
                  })()}
                </div>
                <p className="mt-1.5 text-[0.7rem] text-muted">Trash uses {fmtBytes(storage.trashBytes)}</p>
              </div>
              <div className="card p-4">
                <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Available</p>
                <p className="mt-1.5 text-xl font-bold text-mist">
                  {storage.availableBytes === null ? "Not reported" : fmtBytes(storage.availableBytes)}
                </p>
                <p className="mt-2 text-[0.7rem] text-muted">
                  {storage.totalBytes === null ? "Provider does not expose volume size." : `of ${fmtBytes(storage.totalBytes)} on the server volume`}
                </p>
              </div>
              <div className="card p-4">
                <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Files</p>
                <p className="mt-1.5 text-xl font-bold text-mist">{storage.fileCount}</p>
                <p className="mt-2 text-[0.7rem] text-muted">
                  {storage.folderCount} folder{storage.folderCount === 1 ? "" : "s"} · {storage.trashCount} in trash
                </p>
              </div>
              <div className="card p-4">
                <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Largest file</p>
                <p className="mt-1.5 truncate text-sm font-semibold text-mist" title={storage.largest[0]?.name}>
                  {storage.largest[0]?.name ?? "—"}
                </p>
                <p className="mt-2 text-[0.7rem] text-muted">
                  {storage.largest[0] ? `${fmtBytes(storage.largest[0].size)} · ${storage.largest[0].roleLabel}` : "No files yet"}
                </p>
              </div>
            </div>
          )}

          {storage && storage.fileCount > 0 && (
            <div className="card grid gap-4 p-4 md:grid-cols-2">
              <div>
                <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Usage by file type</p>
                <div className="mt-2 space-y-1.5">
                  {storage.byType.map((entry) => {
                    const pct = storage.usedBytes > 0 ? (entry.bytes / storage.usedBytes) * 100 : 0;
                    return (
                      <div key={entry.kind} className="text-[0.72rem]">
                        <div className="flex items-center justify-between text-muted">
                          <span>
                            {entry.label} <span className="text-muted/70">({entry.count})</span>
                          </span>
                          <span className="text-mist">{fmtBytes(entry.bytes)}</span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-track">
                          <div className="h-full rounded-full bg-gradient-to-r from-violet to-cyan" style={{ width: `${Math.max(pct, 1.5)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Largest files</p>
                <ul className="mt-2 space-y-1.5">
                  {storage.largest.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-2 text-[0.75rem]">
                      <span className="min-w-0 flex-1 truncate text-muted" title={entry.name}>
                        {entry.name}
                      </span>
                      <span className="shrink-0 font-medium text-mist">{fmtBytes(entry.size)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* Toolbar */}
          <div className="card space-y-3 p-3 sm:p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
                <input
                  type="search"
                  className="input pl-9"
                  placeholder="Search files by name…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Search files by name"
                />
              </div>
              <select
                className="select w-auto text-sm"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value)}
                aria-label="Filter by file type"
              >
                {TYPE_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <select
                className="select w-auto text-sm"
                value={sortKey}
                onChange={(event) => setSortKey(event.target.value as SortKey)}
                aria-label="Sort files by"
              >
                {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                  <option key={key} value={key}>
                    Sort: {SORT_LABELS[key]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))}
                aria-label={sortDir === "asc" ? "Sort ascending (click for descending)" : "Sort descending (click for ascending)"}
                title={sortDir === "asc" ? "Ascending" : "Descending"}
              >
                {sortDir === "asc" ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
              </button>
              <div className="flex overflow-hidden rounded-lg border border-line">
                <button
                  type="button"
                  className={cx("btn btn-icon rounded-none border-0", layout === "grid" ? "bg-violet/20 text-violet-soft" : "btn-ghost")}
                  onClick={() => setLayout("grid")}
                  aria-label="Grid view"
                  aria-pressed={layout === "grid"}
                >
                  <LayoutGrid size={15} />
                </button>
                <button
                  type="button"
                  className={cx("btn btn-icon rounded-none border-0", layout === "list" ? "bg-violet/20 text-violet-soft" : "btn-ghost")}
                  onClick={() => setLayout("list")}
                  aria-label="List view"
                  aria-pressed={layout === "list"}
                >
                  <List size={15} />
                </button>
              </div>
            </div>

            {/* Active filter breadcrumb */}
            <div className="flex flex-wrap items-center gap-2 text-[0.72rem] text-muted">
              {view === "files" && (
                <>
                  <button type="button" className={cx("chip", projectFilter === "all" && folderId === "all" && "chip-active")} onClick={() => { setProjectFilter("all"); setFolderId("all"); }}>
                    All files
                  </button>
                  {activeProject && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/30 bg-violet/10 px-2 py-1 font-medium text-violet-soft">
                      Project: {activeProject.title}
                      <button
                        type="button"
                        onClick={clearProjectFilter}
                        aria-label="Clear project filter"
                        className="ml-1 hover:text-mist"
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  {openFolder && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/30 bg-violet/10 px-2 py-1 font-medium text-violet-soft">
                      <Folder size={12} /> {openFolder.name}
                      <button type="button" onClick={() => setFolderId("all")} aria-label="Close folder" className="ml-1 hover:text-mist">
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    {activeProject && (
                      <button type="button" className="btn btn-danger btn-sm" onClick={askClearProject}>
                        <Trash2 size={13} /> Clear project files
                      </button>
                    )}
                    {selectableVisible.length > 0 && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted hover:text-mist">
                        <input type="checkbox" className="accent-violet-500" checked={allSelected} onChange={toggleSelectAll} />
                        Select all {selectableVisible.length}
                      </label>
                    )}
                  </span>
                </>
              )}
              {view === "trash" && (
                <>
                  <span className="font-medium text-mist">Trash</span>
                  <span>· Files stay here until you restore or delete them permanently.</span>
                  <span className="ml-auto flex items-center gap-2">
                    {visibleTrash.length > 0 && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted hover:text-mist">
                        <input
                          type="checkbox"
                          className="accent-violet-500"
                          checked={visibleTrash.every((f) => selected.has(f.id))}
                          onChange={toggleTrashSelectAll}
                        />
                        Select all
                      </label>
                    )}
                    {trash.length > 0 && (
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => askPermanentDelete(trash)}>
                        <Trash2 size={13} /> Empty trash
                      </button>
                    )}
                  </span>
                </>
              )}
              {view === "cleanup" && (
                <>
                  <span className="font-medium text-mist">Cleanup suggestions</span>
                  <span>· Review the list, select what you do not need, then move it to trash.</span>
                  <button type="button" className="btn btn-secondary btn-sm ml-auto" onClick={() => void refreshCleanup()} disabled={cleanupLoading}>
                    {cleanupLoading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Re-scan
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Body */}
          {loading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, index) => (
                <div key={index} className="skeleton h-44 rounded-2xl" />
              ))}
            </div>
          ) : view === "cleanup" ? (
            <div className="space-y-4">
              {cleanupLoading && !cleanup ? (
                <div className="skeleton h-40 rounded-2xl" />
              ) : !cleanup ? (
                <div className="card p-6 text-sm text-muted">Could not scan your files. Press Re-scan to try again.</div>
              ) : (
                <>
                  <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <p className="text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Can be reclaimed</p>
                      <p className="mt-1 text-2xl font-bold text-mist">{fmtBytes(cleanup.reclaimableBytes)}</p>
                      <p className="mt-0.5 text-xs text-muted">
                        Across {cleanupEntries.length} reviewable file{cleanupEntries.length === 1 ? "" : "s"} · {cleanup.duplicateGroups} duplicate group
                        {cleanup.duplicateGroups === 1 ? "" : "s"} · protected files are never included.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          const selectable = new Set<string>();
                          for (const entry of cleanupEntries) if (!entry.file.protected) selectable.add(entry.file.id);
                          setSelected(selectable);
                        }}
                      >
                        Select all suggestions
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={selectedAny === 0}
                        onClick={() => askTrash(cleanupEntries.filter((e) => selected.has(e.file.id)).map((e) => e.file))}
                      >
                        <Trash2 size={13} /> Move selected to trash ({selectedAny})
                      </button>
                    </div>
                  </div>

                  {CLEANUP_SECTIONS.map((section) => {
                    const entries = cleanupBySection[section.key] ?? [];
                    const selectableIds = entries.filter((e) => !e.file.protected).map((e) => e.file.id);
                    const allSectionSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
                    const sectionBytes = entries.reduce((sum, e) => sum + e.file.size, 0);
                    return (
                      <section key={section.key} className="card overflow-hidden">
                        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line/70 px-4 py-3">
                          <div className="min-w-0">
                            <h3 className="text-sm font-semibold text-mist">
                              {section.title}{" "}
                              <span className="ml-1 rounded-full border border-line bg-panel-2/60 px-2 py-0.5 text-[0.65rem] font-medium text-muted">
                                {entries.length} · {fmtBytes(sectionBytes)}
                              </span>
                            </h3>
                            <p className="mt-0.5 text-xs text-muted">{section.description}</p>
                          </div>
                          {selectableIds.length > 0 && (
                            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted hover:text-mist">
                              <input
                                type="checkbox"
                                className="accent-violet-500"
                                checked={allSectionSelected}
                                onChange={() => {
                                  setSelected((prev) => {
                                    const next = new Set(prev);
                                    for (const id of selectableIds) {
                                      if (allSectionSelected) next.delete(id);
                                      else next.add(id);
                                    }
                                    return next;
                                  });
                                }}
                              />
                              Select section
                            </label>
                          )}
                        </div>
                        {entries.length === 0 ? (
                          <p className="flex items-center gap-2 px-4 py-4 text-xs text-muted">
                            <Check size={14} className="text-emerald-400" /> Nothing to clean here.
                          </p>
                        ) : (
                          <ul className="divide-y divide-line/60">
                            {entries.map((entry) => {
                              const isSelected = selected.has(entry.file.id);
                              return (
                                <li key={`${section.key}-${entry.file.id}`} className="flex items-center gap-3 px-4 py-2.5">
                                  <input
                                    type="checkbox"
                                    className="accent-violet-500"
                                    disabled={entry.file.protected}
                                    checked={isSelected}
                                    onChange={() => toggleSelect(entry.file.id)}
                                    aria-label={`Select ${entry.file.name}`}
                                  />
                                  <span className={cx("grid h-8 w-8 shrink-0 place-items-center rounded-lg border", KIND_TONE[entry.file.kind])}>
                                    <KindIcon kind={entry.file.kind} size={15} />
                                  </span>
                                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setPreview(entry.file)}>
                                    <p className="truncate text-sm text-mist" title={entry.file.name}>
                                      {entry.file.name}
                                    </p>
                                    <p className="truncate text-[0.7rem] text-muted">
                                      {entry.reason}
                                      {entry.file.projectTitle ? ` · ${entry.file.projectTitle}` : ""}
                                    </p>
                                  </button>
                                  {entry.file.protected && (
                                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-[0.62rem] font-medium text-amber-200" title={entry.file.protectedReason ?? undefined}>
                                      <Lock size={10} /> In use
                                    </span>
                                  )}
                                  <span className="w-20 shrink-0 text-right text-xs text-muted">{fmtBytes(entry.file.size)}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </section>
                    );
                  })}
                </>
              )}
              {selectionBar}
            </div>
          ) : view === "trash" ? (
            <div>
              {visibleTrash.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line px-6 py-14 text-center">
                  <span className="mb-4 grid h-12 w-12 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
                    <Trash2 size={20} />
                  </span>
                  <h3 className="text-base font-semibold text-mist">{trash.length ? "No files match your search" : "Trash is empty"}</h3>
                  <p className="mt-1.5 max-w-md text-sm text-muted">
                    {trash.length ? "Clear the search to see every trashed file." : "Files you move to trash appear here. Restore them any time, or delete them permanently."}
                  </p>
                </div>
              ) : layout === "list" ? (
                <div className="space-y-2">{visibleTrash.map(renderTrashRow)}</div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                  {visibleTrash.map((file) => (
                    <div
                      key={file.id}
                      className={cx("card flex flex-col overflow-hidden rounded-2xl", selected.has(file.id) && "border-violet-bright/70 ring-2 ring-violet-bright/40")}
                    >
                      <button type="button" className="relative grid aspect-[4/3] w-full place-items-center bg-gradient-to-br from-panel-2 to-navy" onClick={() => setPreview(file)}>
                        <input
                          type="checkbox"
                          className="absolute top-2 left-2 z-10 accent-violet-500"
                          checked={selected.has(file.id)}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => toggleSelect(file.id)}
                          aria-label={`Select ${file.name}`}
                        />
                        <span className={cx("grid h-12 w-12 place-items-center rounded-2xl border", KIND_TONE[file.kind])}>
                          <KindIcon kind={file.kind} size={24} />
                        </span>
                      </button>
                      <div className="flex flex-1 flex-col px-3 pt-2.5 pb-3">
                        <p className="line-clamp-2 text-sm font-medium text-mist" title={file.name}>
                          {file.name}
                        </p>
                        <p className="mt-1 text-[0.7rem] text-muted">{fmtBytes(file.size)} · Deleted {file.trashedAt ? fmtDate(file.trashedAt).split(",")[0] : ""}</p>
                        <div className="mt-2 flex gap-1.5">
                          <button type="button" className="btn btn-secondary btn-sm flex-1" onClick={() => void runBulk("restore", [file.id])}>
                            <RotateCcw size={13} /> Restore
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            aria-label={`Delete ${file.name} permanently`}
                            onClick={() => askPermanentDelete([file])}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {selectionBar}
            </div>
          ) : (
            <div>
              {/* Folder cards */}
              {folders.length > 0 && folderId === "all" && !search && typeFilter === "all" && (
                <div className="mb-4">
                  <p className="mb-2 text-[0.68rem] font-semibold tracking-wider text-muted uppercase">Folders</p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                    {folders.map((folder) => (
                      <div
                        key={folder.id}
                        className="card card-hover group flex items-center gap-3 rounded-2xl p-3"
                        onContextMenu={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                          setMenu({
                            x: Math.min(event.clientX || rect.left, window.innerWidth - 236),
                            y: Math.min(event.clientY || rect.bottom, window.innerHeight - 160),
                            file: {
                              id: folder.id,
                              name: folder.name,
                              ext: "",
                              kind: "other",
                              mime: "",
                              size: folder.totalSize,
                              createdAt: folder.createdAt,
                              updatedAt: folder.updatedAt,
                              folderId: folder.id,
                              projectId: null,
                              projectTitle: null,
                              projectStatus: null,
                              role: "file",
                              roleLabel: "Folder",
                              linked: false,
                              unlinked: false,
                              protected: false,
                              protectedReason: null,
                              previewable: false,
                              previewUrl: null,
                              downloadUrl: "",
                              trashed: false,
                              trashedAt: null,
                              originalName: null,
                            },
                          });
                        }}
                      >
                        <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => selectFolderAndView(folder.id)}>
                          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-violet-400/30 bg-violet-500/15 text-violet-soft">
                            <Folder size={19} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-mist" title={folder.name}>
                              {folder.name}
                            </span>
                            <span className="block text-[0.7rem] text-muted">
                              {folder.fileCount} file{folder.fileCount === 1 ? "" : "s"} · {fmtBytes(folder.totalSize)}
                            </span>
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button type="button" className="btn btn-ghost btn-icon h-7 w-7 p-1" aria-label={`Rename folder ${folder.name}`} onClick={() => askRenameFolder(folder)}>
                            <Pencil size={13} />
                          </button>
                          <button type="button" className="btn btn-ghost btn-icon h-7 w-7 p-1 hover:text-danger" aria-label={`Delete folder ${folder.name}`} onClick={() => askDeleteFolder(folder)}>
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {visibleFiles.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line px-6 py-14 text-center">
                  <span className="mb-4 grid h-12 w-12 place-items-center rounded-xl border border-line bg-panel-2 text-violet-soft">
                    <HardDrive size={20} />
                  </span>
                  <h3 className="text-base font-semibold text-mist">
                    {allFiles.length === 0 ? "No files in this project yet" : "No files match your filters"}
                  </h3>
                  <p className="mt-1.5 max-w-md text-sm text-muted">
                    {allFiles.length === 0
                      ? "Upload files here, or import a video in AI Video Clipper. Every file your projects keep will appear here."
                      : "Clear the search, type filter or folder filter to see more files."}
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => inputRef.current?.click()}>
                      <Upload size={14} /> Upload files
                    </button>
                    {allFiles.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setQuery("");
                          setTypeFilter("all");
                          setFolderId("all");
                        }}
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                </div>
              ) : layout === "grid" ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{visibleFiles.map(renderFileCard)}</div>
              ) : (
                <div className="space-y-2">{visibleFiles.map(renderFileRow)}</div>
              )}
              {selectionBar}
            </div>
          )}
        </div>
      </div>

      {/* Context menu */}
      {menu && (
        <Portal>
        <div
          className="dropdown-shell liquid-glass liquid-glass-strong fixed z-[60] w-56 overflow-hidden rounded-xl p-1.5 text-sm shadow-2xl shadow-black/50"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
        >
          {(() => {
            const folderMenu = folders.find((f) => f.id === menu.file.id && menu.file.roleLabel === "Folder");
            if (folderMenu) {
              return (
                <>
                  <button type="button" role="menuitem" className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-mist hover:bg-panel-2" onClick={() => { setMenu(null); selectFolderAndView(folderMenu.id); }}>
                    <Folder size={15} className="text-muted" /> Open folder
                  </button>
                  <button type="button" role="menuitem" className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-mist hover:bg-panel-2" onClick={() => { setMenu(null); askRenameFolder(folderMenu); }}>
                    <Pencil size={15} className="text-muted" /> Rename folder
                  </button>
                  <button type="button" role="menuitem" className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-red-300 hover:bg-panel-2" onClick={() => { setMenu(null); askDeleteFolder(folderMenu); }}>
                    <Trash2 size={15} /> Delete folder
                  </button>
                </>
              );
            }
            const file = menu.file;
            const item = (action: () => void, icon: ReactNode, label: string, danger = false, disabled = false) => (
              <button
                type="button"
                role="menuitem"
                disabled={disabled}
                className={cx(
                  "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-40",
                  danger ? "text-red-300 hover:bg-panel-2" : "text-mist hover:bg-panel-2",
                )}
                onClick={() => {
                  setMenu(null);
                  action();
                }}
              >
                {icon} {label}
              </button>
            );
            return (
              <>
                {item(() => setPreview(file), <Play size={15} className="text-muted" />, file.previewable ? "Preview" : "Details")}
                {file.previewable &&
                  item(
                    () => {
                      window.location.href = file.downloadUrl;
                    },
                    <Download size={15} className="text-muted" />,
                    "Download",
                  )}
                {!file.previewable &&
                  item(
                    () => {
                      window.location.href = file.downloadUrl;
                    },
                    <Download size={15} className="text-muted" />,
                    "Download",
                  )}
                {file.projectId &&
                  item(
                    () => {
                      window.location.href = `/dashboard/projects/${file.projectId}`;
                    },
                    <Film size={15} className="text-muted" />,
                    "Open project",
                  )}
                <div className="my-1 border-t border-line/70" />
                {item(() => askRenameFile(file), <Pencil size={15} className="text-muted" />, "Rename")}
                {item(() => askMove([file.id]), <FolderInput size={15} className="text-muted" />, "Move to folder…")}
                {item(() => void runBulk("duplicate", [file.id]), <Copy size={15} className="text-muted" />, "Duplicate")}
                {file.folderId && folders.some((f) => f.id === file.folderId) &&
                  item(() => void runBulk("move", [file.id], { folderId: null }), <Folder size={15} className="text-muted" />, "Remove from folder")}
                <div className="my-1 border-t border-line/70" />
                {item(
                  () => askTrash([file]),
                  <Trash2 size={15} />,
                  file.protected ? "In use — cannot delete" : "Move to trash",
                  true,
                  file.protected,
                )}
              </>
            );
          })()}
        </div>
        </Portal>
      )}

      {/* Preview */}
      {preview && <PreviewModal file={preview} onClose={() => setPreview(null)} />}

      {/* Modals */}
      {modal?.type === "confirm" && (
        <ConfirmModal
          state={modal}
          onClose={() => setModal(null)}
          onBusy={(label) => setBusy(label)}
        />
      )}
      {modal?.type === "prompt" && <PromptModal state={modal} onClose={() => setModal(null)} />}
      {modal?.type === "move" && (
        <Overlay onClose={() => setModal(null)}>
          <h3 className="text-base font-semibold text-mist">
            Move {modal.ids.length} file{modal.ids.length === 1 ? "" : "s"}
          </h3>
          <p className="mt-1 text-sm text-muted">Choose the folder for the selected files.</p>
          <label className="label mt-4" htmlFor="move-folder">
            Folder
          </label>
          <select id="move-folder" className="select" value={moveTarget} onChange={(event) => setMoveTarget(event.target.value)}>
            <option value="">No folder (All files)</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={async () => {
                const ids = modal.ids;
                setModal(null);
                await runBulk("move", ids, { folderId: moveTarget || null });
              }}
            >
              <FolderInput size={14} /> Move here
            </button>
          </div>
        </Overlay>
      )}
    </div>
  );

  function clearProjectFilter() {
    setProjectFilter("all");
    setFolderId("all");
  }
}

function SparkleIcon({ size = 14 }: { size?: number }) {
  return <RefreshCw size={size} />;
}

function ConfirmModal({
  state,
  onClose,
  onBusy,
}: {
  state: Extract<NonNullable<ModalState>, { type: "confirm" }>;
  onClose: () => void;
  onBusy: (label: string | null) => void;
}) {
  const [text, setText] = useState("");
  const [working, setWorking] = useState(false);
  const required = state.requireText;
  const matches = !required || text.trim().toLowerCase() === required.trim().toLowerCase();

  async function confirm() {
    if (!matches || working) return;
    setWorking(true);
    onBusy("Working…");
    try {
      await state.onConfirm();
    } catch {
      /* keep open on failure */
    } finally {
      setWorking(false);
      onBusy(null);
      onClose();
    }
  }

  return (
    <Overlay onClose={() => !working && onClose()}>
      <div className="flex items-start gap-3">
        <span
          className={cx(
            "grid h-10 w-10 shrink-0 place-items-center rounded-xl border",
            state.danger ? "border-red-400/30 bg-red-400/10 text-red-300" : "border-violet-400/30 bg-violet-500/15 text-violet-soft",
          )}
        >
          {state.danger ? <AlertTriangle size={19} /> : <Info size={19} />}
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-mist">{state.title}</h3>
          <p className="mt-1 text-sm leading-relaxed text-muted">{state.description}</p>
        </div>
      </div>
      <FileList files={state.files ?? []} />
      {required && (
        <div className="mt-4">
          <label className="label" htmlFor="confirm-text">
            Type <span className="font-semibold text-mist">{required}</span> to confirm
          </label>
          <input
            id="confirm-text"
            className="input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={required}
            autoComplete="off"
          />
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={working}>
          Cancel
        </button>
        <button
          type="button"
          className={cx("btn btn-sm", state.danger ? "btn-danger" : "btn-primary")}
          disabled={!matches || working}
          onClick={() => void confirm()}
        >
          {working ? <Loader2 size={14} className="animate-spin" /> : state.danger ? <Trash2 size={14} /> : <Check size={14} />}
          {state.confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}

function PromptModal({
  state,
  onClose,
}: {
  state: Extract<NonNullable<ModalState>, { type: "prompt" }>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(state.initial);
  const [working, setWorking] = useState(false);

  async function submit() {
    if (!value.trim() || working) return;
    setWorking(true);
    try {
      await state.onSubmit(value);
      onClose();
    } catch {
      /* validation or request failed; keep the dialog open */
    } finally {
      setWorking(false);
    }
  }

  return (
    <Overlay onClose={() => !working && onClose()}>
      <h3 className="text-base font-semibold text-mist">{state.title}</h3>
      <label className="label mt-4" htmlFor="prompt-input">
        {state.label}
      </label>
      <input
        id="prompt-input"
        className="input"
        value={value}
        autoFocus
        maxLength={120}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={working}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!value.trim() || working} onClick={() => void submit()}>
          {working && <Loader2 size={14} className="animate-spin" />}
          {state.confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}
