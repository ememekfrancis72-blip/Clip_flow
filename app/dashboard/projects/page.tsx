import Link from "next/link";
import { Clock, Film, FolderOpen, Plus, Video } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { signUrl } from "@/lib/storage";
import { formatDuration, relativeTime, statusLabel } from "@/lib/format";
import { Badge, EmptyState } from "@/components/ui";
import type { ProjectRow } from "@/lib/types";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 24;

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) return null;
  const { page: pageParam } = await searchParams;
  const page = Math.max(1, Math.floor(Number(pageParam)) || 1);
  const db = getDb();
  const total = (
    db.prepare("SELECT COUNT(*) as n FROM projects WHERE user_id = ?").get(user.id) as { n: number }
  ).n;
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM clips c WHERE c.project_id = p.id) as clip_count
       FROM projects p WHERE p.user_id = ? ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(user.id, PAGE_SIZE, (page - 1) * PAGE_SIZE) as Array<ProjectRow & { clip_count: number }>;
  const totalPages = Math.max(1, Math.ceil((Number(total) || 0) / PAGE_SIZE));

  // Storage total for the header indicator
  let storageBytes = 0;
  try {
    const r = db.prepare("SELECT COALESCE(SUM(file_size), 0) as b FROM projects WHERE user_id = ?").get(user.id) as { b: number };
    storageBytes = Number(r.b) || 0;
  } catch {
    /* ignore */
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">My projects</h1>
          <p className="mt-1 text-sm text-muted">Open a project to see its clips, transcript and processing history.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/dashboard/create" className="btn btn-primary btn-sm">
            <Plus size={15} /> Upload New Video
          </Link>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<FolderOpen size={20} />}
          title="No projects yet"
          description="Upload a video or import a direct URL and 01CLIP will build your first set of clips."
          action={
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Video size={15} /> Upload your first video
            </Link>
          }
        />
      ) : (
        <>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-mist">Projects</p>
          <span className="text-xs text-muted">
            {Math.round(storageBytes / (1024 * 1024))} MB used · {Number(total) || 0} project{Number(total) === 1 ? "" : "s"}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {/* Upload new video card */}
          <Link
            href="/dashboard/create"
            className="card card-hover group flex aspect-video flex-col items-center justify-center gap-1.5 self-start rounded-2xl border-dashed text-center"
          >
            <span className="text-muted transition group-hover:text-mist">
              <Plus size={24} />
            </span>
            <span className="text-sm font-medium text-muted transition group-hover:text-mist">Upload new video</span>
          </Link>
          {rows.map((project) => (
            <Link
              key={project.id}
              href={`/dashboard/projects/${project.id}`}
              className="group min-w-0"
            >
              <div className="relative aspect-video overflow-hidden rounded-2xl border border-line bg-panel-2">
                {project.thumbnail_key ? (
                  <img
                    src={signUrl(project.thumbnail_key, 3600)}
                    alt=""
                    width={640}
                    height={360}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="grid h-full place-items-center text-muted">
                    <Video size={24} />
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                {project.status !== "completed" && (
                  <span className="absolute top-2 left-2">
                    <Badge
                      tone={project.status === "failed" ? "danger" : "warning"}
                    >
                      {statusLabel(project.status)}
                    </Badge>
                  </span>
                )}
                <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[0.65rem] font-semibold text-white">
                  {formatDuration(project.duration)}
                </span>
              </div>
              <div className="mt-2 px-0.5">
                <h3 className="line-clamp-2 text-sm font-medium text-mist">{project.title}</h3>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.7rem] text-muted">
                  <span className="inline-flex items-center gap-1"><Film size={11} /> {Number(project.clip_count)} clips</span>
                  <span aria-hidden>·</span>
                  <span className="inline-flex items-center gap-1"><Clock size={11} /> {relativeTime(project.created_at)}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
        </>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 text-xs text-muted">
          <span>
            Page {page} of {totalPages} · {Number(total) || 0} projects
          </span>
          <div className="flex gap-2">
            {page > 1 ? (
              <Link href={`/dashboard/projects?page=${page - 1}`} className="btn btn-secondary btn-sm">
                Previous
              </Link>
            ) : (
              <span className="btn btn-secondary btn-sm pointer-events-none opacity-40">Previous</span>
            )}
            {page < totalPages ? (
              <Link href={`/dashboard/projects?page=${page + 1}`} className="btn btn-secondary btn-sm">
                Next
              </Link>
            ) : (
              <span className="btn btn-secondary btn-sm pointer-events-none opacity-40">Next</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
