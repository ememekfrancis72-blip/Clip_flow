import { json } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { providerStatusSummary } from "@/lib/voice/core";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return json(providerStatusSummary());
}
