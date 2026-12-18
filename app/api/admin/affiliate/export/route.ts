import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { fail } from "@/lib/api";
import { exportAffiliateCsv } from "@/lib/affiliate";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!hasPermission(user.id, "admin.affiliate.view")) return fail("Permission denied.", 403);
  const csv = exportAffiliateCsv();
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="01clip-affiliates-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
