import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb, now, uid } from "@/lib/db";
import { enqueueJob } from "@/lib/queue";
import { transcriptTextForRange } from "@/lib/moments";
import { normalizeGeneratedClip } from "@/lib/ai-agent";
import { latestTranscript } from "@/lib/pipeline";
import { planFor } from "@/lib/config";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";
import {
  defaultGenerationFeatures,
  estimateGeneration,
  releaseReservation,
  reserveCredits,
} from "@/lib/credits";
import type { ClipSettings } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFeatureEnabled(FEATURE_KEYS.aiAgent, user.id)) {
    return NextResponse.json({ error: "AI prompt analysis is turned off." }, { status: 403 });
  }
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
    | { id: string; user_id: string; aspect_ratio: string; caption_preset: string; title: string }
    | undefined;
  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

  const transcript = latestTranscript(project.id);
  const plan = planFor(user.plan);
  const quality = plan.id === "free" ? "standard" : "high";
  const resolution = plan.id === "free" ? 720 : 1080;
  const features = defaultGenerationFeatures(plan.id);

  // Normalise candidates first and price each clip with the Credit Engine.
  const prepared: Array<{
    candidate: (typeof candidates)[number];
    clipId: string;
    start: number;
    end: number;
    credits: number;
  }> = [];
  for (const c of candidates) {
    const normalized = normalizeGeneratedClip(c, { rangeStart, rangeEnd, sourceDuration, minDur, maxDur });
    if (!normalized) continue;
    const estimate = estimateGeneration({
      durationSec: Math.max(1, normalized.end - normalized.start),
      quality,
      resolution,
      features,
      planId: plan.id,
    });
    const credits = estimate.ok ? estimate.total : 0;
    prepared.push({
      candidate: c,
      clipId: uid(),
      start: normalized.start,
      end: normalized.end,
      credits,
    });
  }
  if (!prepared.length) return NextResponse.json({ error: "No valid clip candidates" }, { status: 400 });

  const totalCost = prepared.reduce((sum, item) => sum + item.credits, 0);
  const clientKey = (req.headers.get("idempotency-key") || "").trim().slice(0, 120);
  const idempotencyKey = clientKey ? `ai:${analysis.id}:${clientKey}` : `ai:${analysis.id}:${uid()}`;

  const reservation = reserveCredits({
    userId: user.id,
    amount: totalCost,
    idempotencyKey,
    description: `Generate ${prepared.length} AI clip(s) from “${project.title}”`,
    feature: "clip_generation",
    projectId: project.id,
    analysisId: analysis.id,
    holds: prepared.map((p) => ({ clipId: p.clipId, amount: p.credits })),
    breakdown: {
      quality,
      resolution,
      features,
      clips: prepared.map((p) => ({
        clipId: p.clipId,
        title: p.candidate.title,
        durationSec: Math.round((p.end - p.start) * 100) / 100,
        credits: p.credits,
      })),
    },
  });
  if (!reservation.ok) {
    return NextResponse.json(
      {
        error: reservation.message,
        code: reservation.error,
        required: reservation.required,
        available: reservation.available,
        shortfall: reservation.shortfall,
        nextRefresh: reservation.nextRefresh,
      },
      { status: reservation.error === "insufficient_credits" ? 402 : 400 },
    );
  }
  if (reservation.idempotent) {
    return NextResponse.json(
      { error: "This generation request was already started.", code: "duplicate_request" },
      { status: 409 },
    );
  }

  const clipSettings: ClipSettings = {
    aspectRatio: aspect,
    captionPreset: (project.caption_preset as ClipSettings["captionPreset"]) ?? "bold",
    resolution: resolution as 720 | 1080,
  };

  const created: string[] = [];
  const jobIds: string[] = [];
  try {
    for (const item of prepared) {
      const c = item.candidate;
      db.prepare(
        `INSERT INTO clips (id, project_id, user_id, title, description, start_time, end_time, duration, transcript, engagement_score, reason, status, settings, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`,
      ).run(
        item.clipId,
        project.id,
        user.id,
        c.title,
        c.description,
        item.start,
        item.end,
        Math.round((item.end - item.start) * 100) / 100,
        transcript ? transcriptTextForRange(transcript, c.start_time, c.end_time) : "",
        c.overall,
        c.reason,
        JSON.stringify(clipSettings),
        now(),
        now(),
      );
      db.prepare("UPDATE ai_candidates SET clip_id = ? WHERE id = ?").run(item.clipId, c.id);
    }
    for (const item of prepared) {
      const jobId = enqueueJob({ type: "render_clip", userId: user.id, projectId: project.id, clipId: item.clipId });
      created.push(item.clipId);
      jobIds.push(jobId);
    }
  } catch (error) {
    releaseReservation(reservation.reservation.id, "Could not queue generation — credits refunded");
    throw error;
  }

  return NextResponse.json({
    created,
    jobIds,
    total: prepared.length,
    cost: totalCost,
    reservationId: reservation.reservation.id,
    balances: reservation.balances,
    nextRefresh: reservation.nextRefresh,
  });
}
