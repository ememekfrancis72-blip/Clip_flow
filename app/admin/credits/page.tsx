import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { getAdminCreditOverview } from "@/lib/credits";
import { AdminCreditsPanel } from "@/components/admin-credits";

export const dynamic = "force-dynamic";

export default async function AdminCreditsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin/credits");
  if (!hasPermission(user.id, "admin.credits.view")) redirect("/admin");
  const data = JSON.parse(JSON.stringify(getAdminCreditOverview())) as ReturnType<typeof getAdminCreditOverview>;
  return <AdminCreditsPanel initial={data} />;
}
