import { getCurrentUser } from "@/lib/auth";
import { canAccessAdmin } from "@/lib/entitlements";
import { fail } from "@/lib/api";
import { exportAffiliateCsv } from "@/lib/affiliate";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Admin access required.", 403);
  const csv = exportAffiliateCsv();
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="clipflow-affiliates-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
