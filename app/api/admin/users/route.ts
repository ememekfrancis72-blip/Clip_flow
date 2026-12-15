import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import { listUsers, getUserDetail, setSuspended, adjustUserCredits } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  const url = new URL(req.url);
  const q = url.searchParams.get("q") || "";
  const id = url.searchParams.get("id");
  if (id) return json(getUserDetail(id));
  return json({ users: listUsers(q) });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid body.");
  const action = String(body.action || "");
  if (action === "suspend" || action === "restore") {
    if (!hasPermission(user.id, "admin.users.manage")) return fail("Permission denied.", 403);
    const target = String(body.userId || "");
    setSuspended(user.id, target, action === "suspend", String(body.reason || ""));
    return json({ ok: true });
  }
  if (action === "adjust_credits") {
    if (!hasPermission(user.id, "admin.credits.adjust")) return fail("Permission denied.", 403);
    const target = String(body.userId || "");
    const amount = Number(body.amount);
    adjustUserCredits(user.id, target, amount, String(body.reason || ""));
    return json({ ok: true });
  }
  return fail("Unknown action.");
}