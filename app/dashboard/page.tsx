import Link from "next/link";
import fs from "node:fs";
import {
  ArrowRight,
  ArrowUpRight,
  Clock,
  Download,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  Plus,
  Sparkles,
  Upload,
  Video,
} from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { resolveKey, signUrl } from "@/lib/storage";
import { formatDuration, formatBytes, relativeTime, statusLabel } from "@/lib/format";
import { Badge, EmptyState, ProgressBar, StatCard } from "@/components/ui";
import { ImportLink } from "@/components/import-link";
import { providerStatus } from "@/lib/config";
import type { ClipRow, ProjectRow } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Storage totals require a filesystem stat per clip, which was run on every
 * dashboard render. Cache the result briefly per user; the value is purely
 * informational so a 60s staleness window is safe.
 */
const STORAGE_TTL_MS = 60_000;
const storageCache = new Map<string, { at: number; bytes: number }>();

function userStorageBytes(
  db: ReturnType<typeof getDb>,
  userId: string,
): number {
  const cached = storageCache.get(userId);
  if (cached && Date.now() - cached.at < STORAGE_TTL_MS) return cached.bytes;

  const sourceBytes = db
    .prepare("SELECT COALESCE(SUM(file_size), 0) as bytes FROM projects WHERE user_id = ?")
    .get(userId) as { bytes: number };
  let bytes = Number(sourceBytes.bytes) || 0;

  const allClips = db
    .prepare("SELECT video_key, thumbnail_key FROM clips WHERE user_id = ?")
    .all(userId) as Array<{ video_key: string | null; thumbnail_key: string | null }>;
  for (const clip of allClips) {
    for (const key of [clip.video_key, clip.thumbnail_key]) {
      if (!key) continue;
      try {
        bytes += fs.statSync(resolveKey(key)).size;
      } catch {
        /* file may have been cleaned up */
      }
    }
  }

  if (storageCache.size > 500) storageCache.clear();
  storageCache.set(userId, { at: Date.now(), bytes });
  return bytes;
}

export default async function DashboardHome() {
  const user = await getCurrentUser();
  if (!user) return null;
  const db = getDb();

  const projectStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
              SUM(CASE WHEN status IN ('queued','processing','uploading') THEN 1 ELSE 0 END) as active
       FROM projects WHERE user_id = ?`,
    )
    .get(user.id) as { total: number; completed: number; active: number };

  const clipStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'rendered' THEN 1 ELSE 0 END) as rendered
       FROM clips WHERE user_id = ?`,
    )
    .get(user.id) as { total: number; rendered: number };

  const recentProjects = db
    .prepare("SELECT * FROM projects WHERE user_id = ? ORDER BY created_at DESC LIMIT 4")
    .all(user.id) as ProjectRow[];

  const activeJobs = db
    .prepare(
      `SELECT j.*, p.title as project_title FROM processing_jobs j
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.user_id = ? AND j.status IN ('queued','processing')
       ORDER BY j.created_at DESC LIMIT 4`,
    )
    .all(user.id) as Array<{
    id: string;
    stage: string;
    progress: number;
    status: string;
    project_id: string | null;
    project_title: string | null;
  }>;

  const recentClips = db
    .prepare(
      `SELECT c.*, p.title as project_title FROM clips c JOIN projects p ON p.id = c.project_id
       WHERE c.user_id = ? AND c.status = 'rendered' ORDER BY c.created_at DESC LIMIT 5`,
    )
    .all(user.id) as Array<ClipRow & { project_title: string }>;

  const recentExports = db
    .prepare("SELECT kind, clip_ids, created_at, status FROM exports WHERE user_id = ? ORDER BY created_at DESC LIMIT 3")
    .all(user.id) as Array<{ kind: string; clip_ids: string; created_at: string; status: string }>;

  const storageBytes = userStorageBytes(db, user.id);

  const firstName = (user.name || user.email).split(/[\s@]/)[0];
  const status = providerStatus(user.id);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Welcome back, {firstName}.</h1>
          <p className="mt-1 text-sm text-muted">
            {activeJobs.length
              ? `${activeJobs.length} job${activeJobs.length > 1 ? "s" : ""} running — you can safely close this tab.`
              : "Ready to turn a long recording into a set of short clips?"}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard/clips" className="btn btn-secondary btn-sm">
            <Film size={15} /> All clips
          </Link>
          <Link href="/dashboard/create" className="btn btn-primary btn-sm">
            <Plus size={15} /> Create clips
          </Link>
        </div>
      </div>

      {/* START CREATING */}
      <section className="card relative overflow-hidden p-5 sm:p-6">
        <div className="pointer-events-none absolute -top-24 -right-16 h-64 w-64 rounded-full bg-violet/20 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold sm:text-xl">Start creating</h2>
            <p className="mt-1 max-w-lg text-sm text-muted">
              Upload a video from your device, import one from a YouTube, Twitch or Kick link, or
              paste a direct file URL. 01CLIP handles the rest.
            </p>
          </div>
          <Badge tone={status.mode === "ai" ? "violet" : "warning"}>
            {status.mode === "ai" ? "AI mode active" : "Heuristic mode"}
          </Badge>
        </div>
        <div className="relative mt-5 grid gap-3 sm:grid-cols-2">
          <Link
            href="/dashboard/create?tab=upload"
            className="group flex items-center gap-3 rounded-xl border border-line bg-panel-2/60 p-4 transition hover:border-violet/50 hover:bg-panel-2"
          >
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-violet to-violet-bright text-white">
              <Upload size={19} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-mist">Upload a video</span>
              <span className="block text-xs text-muted">MP4, MOV or WebM · up to 500 MB</span>
            </span>
            <ArrowRight size={17} className="text-muted transition group-hover:translate-x-0.5 group-hover:text-mist" />
          </Link>
          <Link
            href="/dashboard/create?tab=link"
            className="group flex items-center gap-3 rounded-xl border border-line bg-panel-2/60 p-4 transition hover:border-violet-bright/50 hover:bg-panel-2"
          >
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-violet-deep to-violet-bright text-white">
              <Link2 size={19} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-mist">Import from a link</span>
              <span className="block text-xs text-muted">YouTube, Twitch, Kick or direct video links</span>
            </span>
            <ArrowRight size={17} className="text-muted transition group-hover:translate-x-0.5 group-hover:text-mist" />
          </Link>
        </div>
      </section>

      <ImportLink compact />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Videos processed" value={Number(projectStats.completed ?? 0)} hint={`${Number(projectStats.total ?? 0)} project${Number(projectStats.total ?? 0) === 1 ? "" : "s"} total`} icon={<Video size={17} />} />
        <StatCard label="Clips generated" value={Number(clipStats.rendered ?? 0)} hint={`${Number(clipStats.total ?? 0)} clip${Number(clipStats.total ?? 0) === 1 ? "" : "s"} in library`} icon={<Film size={17} />} />
        <StatCard label="Available credits" value={user.credits} hint="Daily, monthly and purchased balances" icon={<Sparkles size={17} />} />
        <StatCard label="Storage used" value={formatBytes(storageBytes)} hint="Source + rendered files" icon={<FolderOpen size={17} />} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">Recent projects</h2>
            <Link href="/dashboard/projects" className="text-xs font-semibold text-violet-soft hover:text-mist">
              View all
            </Link>
          </div>
          <div className="mt-4">
            {recentProjects.length ? (
              <ul className="divide-y divide-line/70">
                {recentProjects.map((project) => (
                  <li key={project.id}>
                    <Link href={`/dashboard/projects/${project.id}`} className="flex items-center gap-3 py-3 transition hover:opacity-90">
                      <span className="grid aspect-video w-24 shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-panel-2">
                        {project.thumbnail_key ? (
                          <img
                            src={signUrl(project.thumbnail_key, 60 * 60)}
                            alt=""
                            width={320}
                            height={180}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Video size={18} className="text-muted" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-mist">{project.title}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.72rem] text-muted">
                          <Clock size={11} />
                          {formatDuration(project.duration)} · {relativeTime(project.created_at)}
                        </span>
                      </span>
                      <Badge
                        tone={
                          project.status === "completed"
                            ? "success"
                            : project.status === "failed"
                              ? "danger"
                              : "warning"
                        }
                      >
                        {statusLabel(project.status)}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={<Video size={20} />}
                title="No projects yet"
                description="Your first upload will appear here with its processing status and generated clips."
                action={
                  <Link href="/dashboard/create" className="btn btn-primary btn-sm">
                    <Upload size={15} /> Upload a video
                  </Link>
                }
              />
            )}
          </div>
        </section>

        <div className="space-y-4">
          <section className="card p-5">
            <h2 className="text-base font-semibold">Processing jobs</h2>
            <div className="mt-3">
              {activeJobs.length ? (
                <ul className="space-y-3">
                  {activeJobs.map((job) => (
                    <li key={job.id} className="rounded-xl border border-line bg-panel-2/50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-mist">
                          {job.project_title ?? "Project"}
                        </span>
                        <Loader2 size={13} className="shrink-0 animate-spin text-violet-soft" />
                      </div>
                      <p className="mt-1 text-[0.68rem] text-muted capitalize">
                        {job.stage.replace(/_/g, " ")} · {job.progress}%
                      </p>
                      <ProgressBar value={job.progress} className="mt-2 h-1.5" />
                      {job.project_id && (
                        <Link
                          href={`/dashboard/projects/${job.project_id}`}
                          className="mt-2 inline-flex items-center gap-1 text-[0.68rem] font-semibold text-violet-soft hover:text-mist"
                        >
                          View progress <ArrowUpRight size={11} />
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-xl border border-dashed border-line p-4 text-xs text-muted">
                  Nothing processing right now. Jobs keep running if you refresh the page.
                </p>
              )}
            </div>
          </section>

          <section className="card p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Recent exports</h2>
              <Link href="/dashboard/clips" className="text-xs font-semibold text-violet-soft hover:text-mist">
                Download clips
              </Link>
            </div>
            {recentExports.length ? (
              <ul className="mt-3 space-y-2 text-xs">
                {recentExports.map((item, i) => (
                  <li key={i} className="flex items-center gap-2 rounded-lg border border-line/70 px-3 py-2">
                    <Download size={13} className="text-muted" />
                    <span className="flex-1 text-mist">
                      {item.kind.toUpperCase()} export ·{" "}
                      {(() => {
                        try {
                          return (JSON.parse(item.clip_ids) as string[]).length;
                        } catch {
                          return 0;
                        }
                      })()}{" "}
                      clip(s)
                    </span>
                    <span className="text-muted">{relativeTime(item.created_at)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 rounded-xl border border-dashed border-line p-4 text-xs text-muted">
                Exports you download will be listed here.
              </p>
            )}
          </section>
        </div>
      </div>

      {recentClips.length > 0 && (
        <section className="card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">Latest clips</h2>
            <Link href="/dashboard/clips" className="text-xs font-semibold text-violet-soft hover:text-mist">
              Open library
            </Link>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {recentClips.map((clip) => (
              <Link
                key={clip.id}
                href={`/dashboard/editor/${clip.id}`}
                className="group overflow-hidden rounded-xl border border-line bg-panel-2/60"
              >
                <span className="relative block aspect-[9/16] overflow-hidden bg-navy">
                  {clip.thumbnail_key ? (
                    <img
                      src={signUrl(clip.thumbnail_key, 60 * 60)}
                      alt=""
                      width={360}
                      height={640}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                  ) : (
                    <span className="grid h-full place-items-center text-muted"><Film size={20} /></span>
                  )}
                  <span className="absolute top-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[0.62rem] font-bold text-emerald-300">
                    {Math.round(clip.engagement_score)}
                  </span>
                </span>
                <span className="block p-2">
                  <span className="line-clamp-2 text-[0.72rem] font-medium text-mist">{clip.title}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
