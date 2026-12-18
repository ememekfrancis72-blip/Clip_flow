import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { listAllVoices } from "@/lib/voice/core";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, user.id)) {
    return Response.json({ error: "AI voiceover is turned off." }, { status: 403 });
  }
  const url = new URL(req.url);
  const provider = url.searchParams.get("provider");
  const data = await listAllVoices(provider);
  return json({ providers: data });
}
