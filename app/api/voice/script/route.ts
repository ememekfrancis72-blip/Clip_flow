import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { planFor, type PlanId } from "@/lib/config";
import { chargeScriptGeneration, canUseScriptGeneration, generateNarratorScript, generateExplainerScript } from "@/lib/voice/core";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, user.id)) {
    return fail("AI voiceover is turned off.", 403);
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const mode = String(body.mode ?? "narrator");
  const plan = planFor(user.plan as PlanId);
  if (!canUseScriptGeneration(plan.id)) {
    return fail("AI script generation is available on Pro and Premium plans.", 403);
  }
  try {
    if (mode === "explainer") {
      const result = await generateExplainerScript({
        userId: user.id,
        projectId: (body.projectId as string) || null,
        clipId: (body.clipId as string) || null,
        style: String(body.style ?? body.preset ?? "documentary"),
        tone: body.tone ? String(body.tone) : undefined,
        instructions: body.instructions ? String(body.instructions) : undefined,
        durationSec: Number(body.durationSec) || undefined,
        language: String(body.language ?? "en"),
      });
      const charge = chargeScriptGeneration(user.id, (body.projectId as string) || null, (body.clipId as string) || null);
      return json({ ...result, mode: "explainer", charge });
    }
    const result = await generateNarratorScript({
      topic: String(body.topic ?? body.prompt ?? ""),
      tone: body.tone ? String(body.tone) : undefined,
      audience: body.audience ? String(body.audience) : undefined,
      durationSec: Number(body.durationSec) || undefined,
      language: String(body.language ?? "en"),
      preset: body.preset ? String(body.preset) : undefined,
      instructions: body.instructions ? String(body.instructions) : undefined,
    });
    const charge = chargeScriptGeneration(user.id, (body.projectId as string) || null, (body.clipId as string) || null);
    return json({ ...result, mode: "narrator", charge });
  } catch (e) {
    const err = e as { status?: number; message?: string; code?: string; extra?: Record<string, unknown> };
    return Response.json({ error: err.message ?? "Script generation failed.", code: err.code, ...(err.extra ?? {}) }, { status: err.status ?? 500 });
  }
}
