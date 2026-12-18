import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { fail, isSameOrigin, json } from "@/lib/api";
import { audit } from "@/lib/affiliate";
import { getDb, now } from "@/lib/db";

export async function PATCH(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.affiliate.manage")) return fail("Permission denied.", 403);

  const body = (await req.json().catch(() => ({}))) as { userId?: string; status?: string };
  const userId = String(body.userId || "");
  const status = String(body.status || "");
  if (!userId || !["active", "suspended"].includes(status)) {
    return fail("Provide a user and a valid status (active or suspended).");
  }
  const result = getDb()
    .prepare("UPDATE affiliates SET status = ?, updated_at = ? WHERE user_id = ?")
    .run(status, now(), userId);
  if (!result.changes) return fail("Affiliate not found.", 404);
  audit(user.id, "affiliate.status", userId, { status });
  return json({ ok: true, userId, status });
}
