import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { fail, isSameOrigin, json } from "@/lib/api";
import { reverseCommissionById } from "@/lib/affiliate";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.affiliate.manage")) return fail("Permission denied.", 403);

  const body = (await req.json().catch(() => ({}))) as { id?: string; reason?: string };
  const id = String(body.id || "");
  const reason = String(body.reason || "Administrator review").slice(0, 200);
  if (!id) return fail("A commission id is required.");
  const reversed = reverseCommissionById(id, reason, user.id);
  if (!reversed) return fail("Commission not found or already reversed.", 400);
  return json({ ok: true, reversed: true });
}
