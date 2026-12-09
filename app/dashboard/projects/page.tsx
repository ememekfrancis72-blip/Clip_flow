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

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">My projects</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Every video you have processed.</h1>
          <p className="mt-1 text-sm text-muted">Open a project to see its clips, transcript and processing history.</p>
        </div>
        <Link href="/dashboard/create" className="btn btn-primary btn-sm">
          <Plus size={15} /> New project
        </Link>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<FolderOpen size={20} />}
          title="No projects yet"
          description="Upload a video or import a direct URL and ClipFlow will build your first set of clips."
          action={
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Video size={15} /> Create your first project
            </Link>
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((project) => (
            <Link
              key={project.id}
              href={`/dashboard/projects/${project.id}`}
              className="card card-hover group overflow-hidden"
            >
              <div className="relative aspect-video overflow-hidden bg-[#0a1222]">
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
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
                <span className="absolute top-2 right-2">
                  <Badge
                    tone={
                      project.status === "completed"
                        ? "success"
                        : project.status === "failed"
                          ? "danger"
                          : project.status === "uploading"
                            ? "default"
                            : "warning"
                    }
                  >
                    {statusLabel(project.status)}
                  </Badge>
                </span>
                <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[0.65rem] font-semibold text-white">
                  {formatDuration(project.duration)}
                </span>
              </div>
              <div className="p-4">
                <h3 className="line-clamp-2 text-sm font-semibold text-mist">{project.title}</h3>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.7rem] text-muted">
                  <span className="inline-flex items-center gap-1"><Film size={11} /> {Number(project.clip_count)} clips</span>
                  <span className="inline-flex items-center gap-1"><Clock size={11} /> {relativeTime(project.created_at)}</span>
                  <span>{project.aspect_ratio}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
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
