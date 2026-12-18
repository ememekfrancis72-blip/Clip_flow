import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import {
  adminAdjustCredits,
  deleteCreditPackage,
  getAdminCreditOverview,
  updateCreditConfig,
  upsertCreditPackage,
  type CreditConfig,
  type CreditSource,
} from "@/lib/credits";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.credits.view")) return fail("Permission denied.", 403);
  return json(getAdminCreditOverview());
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Admin access required.", 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") return fail("Invalid request body.");

  if ((body.action === "save_settings" || body.action === "save_package" || body.action === "delete_package") && !hasPermission(user.id, "admin.settings.manage")) return fail("Permission denied.", 403);
  if (body.action === "adjust" && !hasPermission(user.id, "admin.credits.adjust")) return fail("Permission denied.", 403);
  if (body.action === "save_settings") {
    const patch = body.settings as Partial<CreditConfig> | undefined;
    if (!patch || typeof patch !== "object") return fail("Settings are required.");
    const settings = updateCreditConfig(patch, user.id);
    return json({ ok: true, settings });
  }
  if (body.action === "adjust") {
    const targetUserId = String(body.userId ?? "").trim();
    const source = String(body.source ?? "") as CreditSource;
    const amount = Number(body.amount);
    const reason = String(body.reason ?? "").trim();
    if (!targetUserId) return fail("Choose a user.");
    const result = adminAdjustCredits(user.id, { targetUserId, source, amount, reason });
    if (!result.ok) return fail(result.error);
    return json({ ok: true, balances: result.balances });
  }
  if (body.action === "save_package") {
    const pkg = body.package as Record<string, unknown> | undefined;
    if (!pkg) return fail("Package data is required.");
    const result = upsertCreditPackage(user.id, {
      id: pkg.id ? String(pkg.id) : undefined,
      name: String(pkg.name ?? ""),
      credits: Number(pkg.credits),
      priceMinor: Number(pkg.priceMinor),
      currency: String(pkg.currency ?? "NGN"),
      active: pkg.active !== false,
      sort: Number(pkg.sort) || 0,
    });
    if (!result.ok) return fail(result.error);
    return json({ ok: true, id: result.id });
  }
  if (body.action === "delete_package") {
    const id = String(body.id ?? "").trim();
    if (!id) return fail("Package id is required.");
    deleteCreditPackage(user.id, id);
    return json({ ok: true });
  }
  return fail("Unknown action.");
}
