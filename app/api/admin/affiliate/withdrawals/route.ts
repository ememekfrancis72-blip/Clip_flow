import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { fail, isSameOrigin, json } from "@/lib/api";
import { reviewWithdrawal } from "@/lib/affiliate";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.affiliate.manage")) return fail("Permission denied.", 403);

  const body = (await req.json().catch(() => ({}))) as {
    id?: string;
    action?: string;
    reason?: string;
    payoutReference?: string;
  };
  const id = String(body.id || "");
  const action = String(body.action || "");
  if (!id || !["approve", "reject", "paid"].includes(action)) {
    return fail("Provide a withdrawal id and action (approve, reject or paid).");
  }
  const result = reviewWithdrawal(
    user.id,
    id,
    action as "approve" | "reject" | "paid",
    { reason: body.reason, payoutReference: body.payoutReference },
  );
  if (!result.ok) return fail(result.error, 400);
  return json({ ok: true, withdrawal: result.withdrawal });
}
