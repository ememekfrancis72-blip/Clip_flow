import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { planFor, type PlanId } from "@/lib/config";
import { createVoiceover } from "@/lib/voice/core";
import { isVoiceModeEnabled } from "@/lib/feature-flags";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as { items?: unknown[] } | null;
  if (!body || !Array.isArray(body.items) || !body.items.length) return fail("Provide an items array.");
  if (body.items.length > 20) return fail("Batch size is limited to 20 items.");
  for (const raw of body.items) {
    const mode = String(((raw ?? {}) as Record<string, unknown>).mode ?? "narrator");
    if (!isVoiceModeEnabled(mode, user.id)) {
      return fail(mode === "dub" ? "AI dubbing is turned off." : "AI voiceover is turned off.", 403);
    }
  }
  const plan = planFor(user.plan as PlanId);
  const results: unknown[] = [];
  const errors: unknown[] = [];
  for (const raw of body.items) {
    const item = (raw ?? {}) as Record<string, unknown>;
    try {
      const r = await createVoiceover(user.id, plan.id, {
        mode: String(item.mode ?? "narrator") as "narrator" | "explainer" | "dub",
        title: item.title ? String(item.title) : undefined,
        script: item.script ? String(item.script) : undefined,
        projectId: item.projectId ? String(item.projectId) : null,
        clipId: item.clipId ? String(item.clipId) : null,
        provider: String(item.provider ?? ""),
        voiceId: String(item.voiceId ?? ""),
        language: String(item.language ?? "en"),
        style: item.style ? String(item.style) : undefined,
        speed: item.speed != null ? Number(item.speed) : undefined,
        settings: (item.settings as Record<string, unknown>) ?? undefined,
        idempotencyKey: item.idempotencyKey ? String(item.idempotencyKey) : null,
      });
      results.push(r);
    } catch (e) {
      const err = e as { status?: number; message?: string; code?: string };
      errors.push({ message: err.message ?? "Failed", code: err.code });
    }
  }
  return json({ results, errors, queued: results.length, failed: errors.length }, 201);
}