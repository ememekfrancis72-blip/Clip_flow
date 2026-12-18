import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { planFor, type PlanId } from "@/lib/config";
import { getVoiceoverForUser, listSegments } from "@/lib/voice/core";
import { regenerateSegment } from "@/lib/voice/process";
import { isVoiceModeEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ id: string; segmentId: string }> };

export async function POST(req: Request, { params }: Params) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const { id, segmentId } = await params;
  const voiceover = getVoiceoverForUser(id, user.id);
  if (!isVoiceModeEnabled(String((voiceover as { mode?: string }).mode ?? "narrator"), user.id)) {
    return fail("AI voiceover is turned off.", 403);
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const plan = planFor(user.plan as PlanId);
  try {
    const result = await regenerateSegment(user.id, plan.id, voiceover, segmentId, {
      text: body?.text ? String(body.text) : undefined,
      translatedText: body?.translatedText ? String(body.translatedText) : undefined,
      startSec: body?.startSec != null ? Number(body.startSec) : undefined,
      endSec: body?.endSec != null ? Number(body.endSec) : undefined,
    });
    return json({ voiceover: getVoiceoverForUser(id, user.id), segments: listSegments(id), ...result });
  } catch (e) {
    const err = e as { status?: number; message?: string; code?: string; extra?: Record<string, unknown> };
    return Response.json({ error: err.message ?? "Segment regeneration failed.", code: err.code, ...(err.extra ?? {}) }, { status: err.status ?? 500 });
  }
}
