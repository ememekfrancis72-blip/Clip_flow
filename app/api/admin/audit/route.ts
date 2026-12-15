import { getCurrentUser } from "@/lib/auth";
import { fail, json } from "@/lib/api";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import { listAudit } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  if (!hasPermission(user.id, "admin.audit.view")) return fail("Permission denied.", 403);
  return json({ audit: listAudit() });
}