import { getCurrentUser } from "@/lib/auth";
import { canAccessAdmin } from "@/lib/entitlements";
import { fail, isSameOrigin, json } from "@/lib/api";
import { getAffiliateSettings, updateAffiliateSettings, type AffiliateSettings } from "@/lib/affiliate";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Admin access required.", 403);
  return json({ settings: getAffiliateSettings() });
}

export async function PATCH(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Admin access required.", 403);
  const body = (await req.json().catch(() => null)) as Partial<AffiliateSettings> | null;
  if (!body || typeof body !== "object") return fail("Invalid request body.");
  const settings = updateAffiliateSettings(body, user.id);
  return json({ settings });
}
