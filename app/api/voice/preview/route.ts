import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getOrCreatePreview } from "@/lib/voice/providers";
import { signUrl } from "@/lib/storage";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!isFeatureEnabled(FEATURE_KEYS.voiceoverBeta, user.id)) {
    return Response.json({ error: "AI voiceover is turned off." }, { status: 403 });
  }
  const rl = rateLimit(`voice-preview:${user.id}:${clientIp(req)}`, 30, 60_000);
  if (!rl.ok) return Response.json({ error: "Too many preview requests. Try again shortly." }, { status: 429, headers: { "Retry-After": String(rl.retryAfter) } });
  const url = new URL(req.url);
  const provider = url.searchParams.get("provider") || "";
  const voiceId = url.searchParams.get("voiceId") || "";
  if (!provider || !voiceId) return Response.json({ error: "provider and voiceId are required." }, { status: 400 });
  try {
    const { key, cached } = await getOrCreatePreview(provider, voiceId);
    return json({ url: signUrl(key, 60 * 30), key, cached });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Preview failed." }, { status: 502 });
  }
}
