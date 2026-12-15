import { fail, isSameOrigin, json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { favouritesFor, setFavourite } from "@/lib/voice/core";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return json({ favourites: favouritesFor(user.id) });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const provider = String(body.provider ?? "");
  const voiceId = String(body.voiceId ?? "");
  const favourite = Boolean(body.favourite);
  if (!provider || !voiceId) return fail("provider and voiceId are required.");
  const favourites = setFavourite(user.id, provider, voiceId, favourite);
  return json({ favourites });
}
