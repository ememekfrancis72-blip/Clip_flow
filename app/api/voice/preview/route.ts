import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getOrCreatePreview } from "@/lib/voice/providers";
import { signUrl } from "@/lib/storage";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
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
