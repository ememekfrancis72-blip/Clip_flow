import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import {
  defaultGenerationFeatures,
  estimateFeature,
  estimateGeneration,
  getWalletSummary,
} from "@/lib/credits";
import { planFor } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * POST /api/credits/estimate
 * The single source of truth for cost previews. The frontend never guesses a
 * price: it shows exactly what this endpoint returns, and the charging code
 * calls the same engine with the same inputs.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as
    | {
        durationSec?: number;
        quality?: string;
        resolution?: number | string;
        features?: string[];
        clips?: Array<{ durationSec?: number; quality?: string; resolution?: number | string; features?: string[] }>;
        feature?: string;
      }
    | null;
  if (!body) return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  const planId = planFor(user.plan).id;
  const wallet = getWalletSummary(user.id);

  if (body.feature) {
    const feature = estimateFeature(body.feature, planId);
    if (!feature.ok) return NextResponse.json({ error: feature.error }, { status: 400 });
    return NextResponse.json({
      feature: { key: feature.key, label: feature.label, credits: feature.credits },
      total: feature.credits,
      wallet,
      remainingAfter: Math.max(0, wallet.available - feature.credits),
      shortfall: Math.max(0, feature.credits - wallet.available),
      sufficient: wallet.available >= feature.credits,
    });
  }

  if (Array.isArray(body.clips) && body.clips.length) {
    const lines = [];
    let total = 0;
    for (const clip of body.clips) {
      const est = estimateGeneration({
        durationSec: Number(clip.durationSec) || 0,
        quality: clip.quality,
        resolution: clip.resolution,
        features: clip.features ?? defaultGenerationFeatures(planId),
        planId,
      });
      if (!est.ok) return NextResponse.json({ error: est.error }, { status: 400 });
      lines.push(est);
      total += est.total;
    }
    return NextResponse.json({
      clips: lines,
      total,
      wallet,
      remainingAfter: Math.max(0, wallet.available - total),
      shortfall: Math.max(0, total - wallet.available),
      sufficient: wallet.available >= total,
    });
  }

  const est = estimateGeneration({
    durationSec: Number(body.durationSec) || 0,
    quality: body.quality,
    resolution: body.resolution,
    features: body.features ?? defaultGenerationFeatures(planId),
    planId,
  });
  if (!est.ok) return NextResponse.json({ error: est.error }, { status: 400 });
  return NextResponse.json({
    estimate: est,
    total: est.total,
    wallet,
    remainingAfter: Math.max(0, wallet.available - est.total),
    shortfall: Math.max(0, est.total - wallet.available),
    sufficient: wallet.available >= est.total,
  });
}
