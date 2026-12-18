import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { planFor, type PlanId } from "@/lib/config";
import { createVoiceover } from "@/lib/voice/core";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { isVoiceModeEnabled } from "@/lib/feature-flags";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const db = (await import("@/lib/db")).getDb();
  const rows = db
    .prepare("SELECT * FROM voiceovers WHERE user_id = ? ORDER BY created_at DESC LIMIT 100")
    .all(user.id);
  return json({ voiceovers: rows });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const rl = rateLimit(`voiceover-create:${user.id}:${clientIp(req)}`, 20, 60_000);
  if (!rl.ok) return fail("Too many generation requests. Try again shortly.", 429);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const mode = String(body.mode ?? "narrator");
  if (!isVoiceModeEnabled(mode, user.id)) {
    return fail(mode === "dub" ? "AI dubbing is turned off." : "AI voiceover is turned off.", 403);
  }
  const plan = planFor(user.plan as PlanId);
  try {
    const result = await createVoiceover(user.id, plan.id, {
      mode: String(body.mode ?? "narrator") as "narrator" | "explainer" | "dub",
      title: body.title ? String(body.title) : undefined,
      script: body.script ? String(body.script) : undefined,
      projectId: body.projectId ? String(body.projectId) : null,
      clipId: body.clipId ? String(body.clipId) : null,
      provider: String(body.provider ?? ""),
      voiceId: String(body.voiceId ?? ""),
      language: String(body.language ?? "en"),
      style: body.style ? String(body.style) : undefined,
      speed: body.speed != null ? Number(body.speed) : undefined,
      settings: (body.settings as Record<string, unknown>) ?? undefined,
      idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (req.headers.get("idempotency-key") ?? null),
    });
    return json(result, 201);
  } catch (e) {
    const err = e as { status?: number; message?: string; code?: string; extra?: Record<string, unknown> };
    return Response.json({ error: err.message ?? "Could not create voiceover.", code: err.code, ...(err.extra ?? {}) }, { status: err.status ?? 500 });
  }
}
