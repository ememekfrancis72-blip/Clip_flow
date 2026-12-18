import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { providerStatusSummary } from "@/lib/voice/core";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, user.id) && !isFeatureEnabled(FEATURE_KEYS.dubbingBeta, user.id)) {
    return Response.json({ error: "AI voiceover is turned off." }, { status: 403 });
  }
  return json(providerStatusSummary());
}
