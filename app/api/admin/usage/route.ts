import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { canAccessAdmin } from "@/lib/entitlements";
import { listInternalUsage } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  return json({ usage: listInternalUsage() });
}