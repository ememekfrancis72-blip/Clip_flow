import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { getVoicePreferences, setVoicePreferences } from "@/lib/voice/core";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return json({ preferences: getVoicePreferences(user.id) });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const provider = body.provider != null ? String(body.provider) : null;
  const voiceId = body.voiceId != null ? String(body.voiceId) : null;
  return json({ preferences: setVoicePreferences(user.id, provider, voiceId) });
}
