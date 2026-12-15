import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { listAllVoices } from "@/lib/voice/core";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const provider = url.searchParams.get("provider");
  const data = await listAllVoices(provider);
  return json({ providers: data });
}
