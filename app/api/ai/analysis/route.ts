import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const projectId = req.nextUrl.searchParams.get("projectId");
  if (!projectId) return NextResponse.json({ error: "projectId required" }, { status: 400 });
  const db = getDb();
  const analysis = db
    .prepare("SELECT * FROM ai_analyses WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(projectId, user.id) as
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
      }
    | undefined;
  if (!analysis) return NextResponse.json({ analysis: null, candidates: [] });

  const candidates = db
    .prepare("SELECT * FROM ai_candidates WHERE analysis_id = ? ORDER BY overall DESC")
    .all(analysis.id) as Array<Record<string, unknown>>;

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