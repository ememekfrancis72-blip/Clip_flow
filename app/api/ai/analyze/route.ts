import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb, now, uid } from "@/lib/db";
import { enqueueJob } from "@/lib/queue";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFeatureEnabled(FEATURE_KEYS.aiAgent, user.id)) {
    return NextResponse.json({ error: "AI prompt analysis is turned off." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const projectId = String(body.projectId ?? "").trim();
  if (!projectId) return NextResponse.json({ error: "projectId required" }, { status: 400 });

  const db = getDb();
  const project = db.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?").get(projectId, user.id) as
    | { id: string }
    | undefined;
  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

  const prompt = String(body.prompt ?? "").trim();
  if (!prompt) return NextResponse.json({ error: "prompt required" }, { status: 400 });

  const settings = {
    prompt,
    durationRange: body.durationRange ?? "30-60",
    customMin: body.customMin,
    customMax: body.customMax,
    clipCount: body.clipCount ?? 5,
    selectionPreference: body.selectionPreference ?? "balanced",
    aspectRatio: body.aspectRatio ?? "9:16",
    quickCategories: Array.isArray(body.quickCategories) ? body.quickCategories : [],
  };

  const analysisId = uid();
  db.prepare(
    "INSERT INTO ai_analyses (id, project_id, user_id, prompt, settings, status, stage, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?)",
  ).run(analysisId, projectId, user.id, prompt, JSON.stringify(settings), now(), now());

  const jobId = enqueueJob({ type: "ai_analyze", userId: user.id, projectId, analysisId });

  return NextResponse.json({ analysisId, jobId });
}