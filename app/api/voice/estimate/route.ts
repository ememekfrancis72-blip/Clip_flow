import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { estimateVoiceover } from "@/lib/voice/core";
import { isVoiceModeEnabled } from "@/lib/feature-flags";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const mode = String(body.mode ?? "narrator") as "narrator" | "explainer" | "dub";
  if (!isVoiceModeEnabled(mode, user.id)) {
    return fail(mode === "dub" ? "AI dubbing is turned off." : "AI voiceover is turned off.", 403);
  }
  const result = estimateVoiceover({
    userId: user.id,
    mode,
    script: body.script ? String(body.script) : undefined,
    seconds: body.seconds != null ? Number(body.seconds) : undefined,
    speed: body.speed != null ? Number(body.speed) : undefined,
    characters: body.characters != null ? Number(body.characters) : undefined,
  });
  return json(result);
}
