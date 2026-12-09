import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb, now, uid } from "@/lib/db";
import { enqueueJob } from "@/lib/queue";
import { transcriptTextForRange } from "@/lib/moments";
import { normalizeGeneratedClip } from "@/lib/ai-agent";
import { latestTranscript } from "@/lib/pipeline";
import type { ClipSettings } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getDb();
  const analysis = db.prepare("SELECT * FROM ai_analyses WHERE id = ? AND user_id = ?").get(id, user.id) as
    | { id: string; project_id: string; settings: string }
    | undefined;
  if (!analysis) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const settings = JSON.parse(analysis.settings) as {
    aspectRatio?: string;
    customMin?: number;
    customMax?: number;
    durationRange?: string;
  };
  const aspect = (settings.aspectRatio ?? "9:16") as "9:16" | "16:9" | "1:1" | "4:5";

  const projectRow = db
    .prepare("SELECT analysis_start, analysis_end, min_clip_duration, max_clip_duration, duration FROM projects WHERE id = ?")
    .get(analysis.project_id) as
    | { analysis_start: number | null; analysis_end: number | null; min_clip_duration: number | null; max_clip_duration: number | null; duration: number | null }
    | undefined;
  const rangeStart = projectRow?.analysis_start ?? 0;
  const rangeEnd = projectRow?.analysis_end ?? projectRow?.duration ?? 1e9;
  const sourceDuration = projectRow?.duration ?? rangeEnd;
  const minDur = projectRow?.min_clip_duration ?? settings.customMin ?? 5;
  const maxDur = projectRow?.max_clip_duration ?? settings.customMax ?? 1e9;

  let candidates = db
    .prepare("SELECT * FROM ai_candidates WHERE analysis_id = ? AND selected = 1")
    .all(id) as Array<{
    id: string;
    start_time: number;
    end_time: number;
    title: string;
    description: string;
    reason: string;
    overall: number;
  }>;

  if (!candidates.length) {
    candidates = db.prepare("SELECT * FROM ai_candidates WHERE analysis_id = ?").all(id) as typeof candidates;
  }
  if (!candidates.length) return NextResponse.json({ error: "No candidates" }, { status: 400 });

  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(analysis.project_id) as
    | { id: string; user_id: string; aspect_ratio: string; caption_preset: string }
    | undefined;
  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

  const transcript = latestTranscript(project.id);
  const clipSettings: ClipSettings = {
    aspectRatio: aspect,
    captionPreset: (project.caption_preset as ClipSettings["captionPreset"]) ?? "bold",
    resolution: 1080,
  };

  const created: string[] = [];
  const jobIds: string[] = [];
  for (const c of candidates) {
    const normalized = normalizeGeneratedClip(c, { rangeStart, rangeEnd, sourceDuration, minDur, maxDur });
    if (!normalized) continue;
    const start = normalized.start;
    const end = normalized.end;
    const clipId = uid();
    db.prepare(
      `INSERT INTO clips (id, project_id, user_id, title, description, start_time, end_time, duration, transcript, engagement_score, reason, status, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`,
    ).run(
      clipId,
      project.id,
      user.id,
      c.title,
      c.description,
      start,
      end,
      Math.round((end - start) * 100) / 100,
      transcript ? transcriptTextForRange(transcript, c.start_time, c.end_time) : "",
      c.overall,
      c.reason,
      JSON.stringify(clipSettings),
      now(),
      now(),
    );
    db.prepare("UPDATE ai_candidates SET clip_id = ? WHERE id = ?").run(clipId, c.id);
    const jobId = enqueueJob({ type: "render_clip", userId: user.id, projectId: project.id, clipId });
    created.push(clipId);
    jobIds.push(jobId);
  }

  return NextResponse.json({ created, jobIds, total: candidates.length });
}