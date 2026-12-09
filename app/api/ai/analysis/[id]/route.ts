import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getDb();
  const analysis = db.prepare("SELECT * FROM ai_analyses WHERE id = ? AND user_id = ?").get(id, user.id) as
    | {
        id: string;
        project_id: string;
        prompt: string;
        settings: string;
        status: string;
        stage: string;
        progress: number;
        error_message: string | null;
        model: string | null;
        token_usage: number;
        cost_estimate: number;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  if (!analysis) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const candidates = db
    .prepare("SELECT * FROM ai_candidates WHERE analysis_id = ? ORDER BY overall DESC")
    .all(id) as Array<Record<string, unknown>>;

  return NextResponse.json({
    analysis: {
      id: analysis.id,
      projectId: analysis.project_id,
      prompt: analysis.prompt,
      settings: JSON.parse(analysis.settings),
      status: analysis.status,
      stage: analysis.stage,
      progress: analysis.progress,
      error: analysis.error_message,
      model: analysis.model,
      tokenUsage: analysis.token_usage,
      costEstimate: analysis.cost_estimate,
      createdAt: analysis.created_at,
    },
    candidates: candidates.map((c) => ({
      id: c.id,
      start: c.start_time,
      end: c.end_time,
      title: c.title,
      description: c.description,
      reason: c.reason,
      promptMatch: c.prompt_match,
      engagement: c.engagement,
      emotional: c.emotional,
      storytelling: c.storytelling,
      hook: c.hook,
      context: c.context,
      visual: c.visual,
      overall: c.overall,
      selected: c.selected === 1,
      clipId: c.clip_id,
    })),
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getDb();
  const analysis = db.prepare("SELECT id FROM ai_analyses WHERE id = ? AND user_id = ?").get(id, user.id);
  if (!analysis) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // update candidate timestamps
  if (body.candidateId && (body.start !== undefined || body.end !== undefined)) {
    const cid = String(body.candidateId);
    const cand = db.prepare("SELECT start_time, end_time FROM ai_candidates WHERE id = ? AND analysis_id = ?").get(cid, id) as
      | { start_time: number; end_time: number }
      | undefined;
    if (!cand) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    const nextStart = body.start !== undefined ? Number(body.start) : cand.start_time;
    const nextEnd = body.end !== undefined ? Number(body.end) : cand.end_time;
    if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd <= nextStart) {
      return NextResponse.json({ error: "Invalid timestamps" }, { status: 400 });
    }
    db.prepare("UPDATE ai_candidates SET start_time = ?, end_time = ? WHERE id = ?").run(nextStart, nextEnd, cid);
    return NextResponse.json({ ok: true, start: nextStart, end: nextEnd });
  }

  // toggle candidate selection
  if (body.candidateId) {
    const cid = String(body.candidateId);
    const cand = db.prepare("SELECT selected FROM ai_candidates WHERE id = ? AND analysis_id = ?").get(cid, id) as
      | { selected: number }
      | undefined;
    if (!cand) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    const next = cand.selected === 1 ? 0 : 1;
    db.prepare("UPDATE ai_candidates SET selected = ? WHERE id = ?").run(next, cid);
    return NextResponse.json({ ok: true, selected: next === 1 });
  }

  // select all / none
  if (body.selectAll !== undefined) {
    db.prepare("UPDATE ai_candidates SET selected = ? WHERE analysis_id = ?").run(body.selectAll ? 1 : 0, id);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
}