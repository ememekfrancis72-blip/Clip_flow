import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import { getVoiceoverConfig, updateVoiceoverConfig } from "@/lib/voice/config";
import { providerStatusSummary, monthlyVoiceUsage } from "@/lib/voice/core";
import { allProviders } from "@/lib/voice/providers";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.voice.view")) return fail("Forbidden", 403);
  const db = (await import("@/lib/db")).getDb();
  const config = getVoiceoverConfig();
  const summary = providerStatusSummary();
  const usage = db
    .prepare(
      "SELECT user_id, SUM(characters) AS characters, SUM(audio_seconds) AS seconds, SUM(cost_credits) AS credits, SUM(provider_cost_usd) AS provider_cost, COUNT(*) AS jobs FROM voiceover_usage GROUP BY user_id ORDER BY jobs DESC LIMIT 50",
    )
    .all();
  const jobs = db
    .prepare("SELECT * FROM processing_jobs WHERE type = 'voiceover_generate' ORDER BY created_at DESC LIMIT 50")
    .all();
  const voiceovers = db
    .prepare("SELECT id, user_id, mode, status, stage, provider, voice_id, language, audio_duration, credits_charged, error, created_at FROM voiceovers ORDER BY created_at DESC LIMIT 80")
    .all();
  const health = await Promise.all(
    allProviders().map(async (p) => ({ provider: p.id, label: p.label, ...(await p.healthCheck()) })),
  );
  return json({ config, summary, usage, jobs, voiceovers, health });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  if (!hasPermission(user.id, "admin.voice.manage")) return fail("Permission denied.", 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const action = String(body.action ?? "save_settings");
  if (action === "save_settings") {
    const next = updateVoiceoverConfig((body.config as Record<string, unknown>) ?? {}, user.id);
    return json({ config: next });
  }
  if (action === "clear_voice_cache") {
    const { clearVoiceListCache } = await import("@/lib/voice/providers");
    clearVoiceListCache(body.provider ? String(body.provider) : undefined);
    return json({ ok: true });
  }
  return fail("Unknown action.");
}
