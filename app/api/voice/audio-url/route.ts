import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { signUrl } from "@/lib/storage";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const key = url.searchParams.get("key") || "";
  if (!key) return Response.json({ error: "key is required." }, { status: 400 });
  const allowed =
    key.startsWith(`voiceovers/${user.id}/`) ||
    key.startsWith(`exports/${user.id}/`) ||
    key.startsWith("voice-previews/");
  if (!allowed) return Response.json({ error: "Forbidden" }, { status: 403 });
  return json({ url: signUrl(key, 60 * 60) });
}
