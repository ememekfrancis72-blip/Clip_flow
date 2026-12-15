import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import { listFlags, updateFlag } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  return json({ flags: listFlags() });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  if (!hasPermission(user.id, "admin.settings.manage")) return fail("Permission denied.", 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid body.");
  const key = String(body.key || "");
  updateFlag(user.id, key, {
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
    beta: body.beta !== undefined ? Boolean(body.beta) : undefined,
    allowedRoles: Array.isArray(body.allowedRoles) ? body.allowedRoles.map(String) : undefined,
    name: body.name !== undefined ? String(body.name) : undefined,
    description: body.description !== undefined ? String(body.description) : undefined,
  });
  return json({ ok: true });
}