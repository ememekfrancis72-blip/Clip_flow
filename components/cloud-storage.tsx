"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  Cloud,
  FolderOpen,
  HardDrive,
  Loader2,
  Search,
  ShieldCheck,
} from "lucide-react";
import { Spinner, cx } from "./ui";
import { formatBytes } from "@/lib/format";
import { PLATFORMS } from "@/lib/providers/registry";

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  modifiedTime: string | null;
};

const DRIVE_NOTICES: Record<string, string> = {
  connected: "Google Drive is connected. Pick a video below.",
  unconfigured:
    "Google Drive import is not set up on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then connect.",
  denied: "Google Drive access was not granted. Connect again and approve the Drive permission.",
  bad_state: "The Google connection expired before it finished. Connect again.",
  error: "Google could not finish the connection. Try again.",
  rate_limited: "Too many connection attempts. Wait a minute and try again.",
};

const PLANNED = PLATFORMS.filter((platform) => platform.group === "cloud" && platform.id !== "google-drive");

export function CloudStorage({
  drive,
  getOptions,
}: {
  drive: { configured: boolean; connected: boolean };
  getOptions?: () => Record<string, unknown>;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const noticeCode = params.get("drive") ?? "";
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectUrl, setConnectUrl] = useState<string | null>(null);
  const [selected, setSelected] = useState<DriveFile | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(
    async (search: string) => {
      if (!drive.connected) return;
      setLoading(true);
      setError(null);
      setConnectUrl(null);
      try {
        const res = await fetch(`/api/import/google/files?q=${encodeURIComponent(search)}`);
        const data = (await res.json().catch(() => ({}))) as {
          files?: DriveFile[];
          error?: string;
          connectUrl?: string;
        };
        if (!res.ok) {
          setError(data.error || "Google Drive could not be listed.");
          setConnectUrl(data.connectUrl ?? null);
          setFiles([]);
          return;
        }
        setFiles(data.files ?? []);
      } catch {
        setError("Google Drive could not be reached. Check the connection and try again.");
      } finally {
        setLoading(false);
      }
    },
    [drive.connected],
  );

  useEffect(() => {
    if (!drive.connected) return;
    const timer = setTimeout(() => void load(query), query ? 350 : 0);
    return () => clearTimeout(timer);
  }, [drive.connected, load, query]);

  async function importSelected() {
    if (!selected || importing) return;
    setImporting(true);
    setError(null);
    try {
      const res = await fetch("/api/import/google/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: selected.id, ...(getOptions ? getOptions() : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        connectUrl?: string;
        project?: { id: string };
      };
      if (!res.ok || !data.project) {
        setError(data.error || "That Drive file could not be imported.");
        setConnectUrl(data.connectUrl ?? null);
        setImporting(false);
        return;
      }
      router.push(`/dashboard/projects/${data.project.id}`);
    } catch {
      setError("The import request failed. Check your connection and try again.");
      setImporting(false);
    }
  }

  const notice = DRIVE_NOTICES[noticeCode] ?? null;

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-mist">
            <Cloud size={18} /> Cloud storage
          </h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted sm:text-sm">
            Import a video that is already in the cloud. The server downloads it with your connected
            account, so no phone download is needed.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/25 px-2 py-1 text-[0.62rem] font-semibold text-emerald-200/90">
          <ShieldCheck size={11} /> Tokens stay on the server
        </span>
      </div>

      {notice && (
        <p
          className={cx(
            "mt-3 rounded-xl border p-2.5 text-xs",
            noticeCode === "connected"
              ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
              : "border-amber-400/25 bg-amber-400/10 text-amber-100",
          )}
        >
          {notice}
        </p>
      )}

      <div className="mt-4 rounded-xl border border-line/70 bg-panel-2/30 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-panel text-violet-soft">
              <HardDrive size={18} />
            </span>
            <div>
              <p className="text-sm font-semibold text-mist">Google Drive</p>
              <p className="mt-0.5 text-[0.7rem] leading-relaxed text-muted">
                {drive.connected
                  ? "Connected. Only files your account may download are listed."
                  : drive.configured
                    ? "Connect your Google account to browse and import large video files."
                    : "The server needs a Google OAuth client before this can connect."}
              </p>
            </div>
          </div>

          {drive.connected ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2 py-1 text-[0.62rem] font-semibold text-emerald-200">
              Connected
            </span>
          ) : (
            <Link
              href="/api/import/google/connect?next=/dashboard/create%3Ftab%3Dcloud"
              className={cx("btn btn-primary btn-sm", !drive.configured && "pointer-events-none opacity-50")}
              aria-disabled={!drive.configured}
            >
              Connect Google Drive
            </Link>
          )}
        </div>

        {!drive.configured && (
          <p className="mt-3 rounded-lg border border-line/60 bg-panel/60 p-2.5 text-[0.68rem] leading-relaxed text-muted">
            Setup: add <code className="text-mist">GOOGLE_CLIENT_ID</code> and{" "}
            <code className="text-mist">GOOGLE_CLIENT_SECRET</code>, then register{" "}
            <code className="text-mist">/api/import/google/callback</code> as a redirect URI in Google
            Cloud Console.
          </p>
        )}

        {drive.connected && (
          <div className="mt-4">
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted">
                <Search size={15} />
              </span>
              <input
                className="input pl-9 text-base sm:text-sm"
                placeholder="Search your Drive videos by name"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            </div>

            {loading && (
              <p className="mt-3 flex items-center gap-2 text-xs text-muted">
                <Spinner /> Loading videos from Drive…
              </p>
            )}

            {!loading && files.length === 0 && !error && (
              <p className="mt-3 flex items-center gap-2 text-xs text-muted">
                <FolderOpen size={14} /> No video files found{query ? ` for “${query}”` : ""}.
              </p>
            )}

            {files.length > 0 && (
              <ul className="mt-3 max-h-64 overflow-y-auto rounded-lg border border-line/60">
                {files.map((file) => (
                  <li key={file.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(file)}
                      className={cx(
                        "flex w-full items-center justify-between gap-3 border-b border-line/50 px-3 py-2 text-left text-xs last:border-b-0",
                        selected?.id === file.id ? "bg-violet/10 text-mist" : "text-muted hover:bg-panel-2/60",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{file.name}</span>
                        <span className="block text-[0.65rem] text-muted/80">
                          {file.size ? formatBytes(file.size) : "Size not reported"} ·{" "}
                          {file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : "Modified date unknown"}
                        </span>
                      </span>
                      {selected?.id === file.id && (
                        <span className="shrink-0 text-[0.62rem] font-semibold text-violet-soft">Selected</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={importSelected}
                disabled={!selected || importing}
              >
                {importing ? <Loader2 size={14} className="animate-spin" /> : <Cloud size={14} />}
                {importing ? "Starting import…" : "Import selected video"}
              </button>
              {selected && <span className="truncate text-[0.68rem] text-muted">{selected.name}</span>}
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-lg border border-red-400/30 bg-red-400/10 p-2.5 text-xs text-red-200">
            <p className="flex items-start gap-1.5">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
            </p>
            {connectUrl && (
              <Link href={connectUrl} className="btn btn-secondary btn-sm mt-2">
                Connect Google Drive
              </Link>
            )}
          </div>
        )}
      </div>

      <div className="mt-4">
        <p className="text-[0.62rem] font-semibold tracking-wide text-muted uppercase">Other providers</p>
        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {PLANNED.map((platform) => (
            <div key={platform.id} className="rounded-lg border border-line/60 bg-panel-2/30 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-mist">{platform.label}</span>
                <span className="text-[0.6rem] font-semibold text-muted">{platform.statusLabel}</span>
              </div>
              <p className="mt-0.5 text-[0.65rem] leading-relaxed text-muted/80">{platform.note}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
