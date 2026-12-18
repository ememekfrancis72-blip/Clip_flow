import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { hasPermission } from "@/lib/entitlements";
import { adminOverview } from "@/lib/affiliate";
import { AdminAffiliatePanel } from "@/components/admin-affiliate";

export const dynamic = "force-dynamic";

export default async function AdminAffiliatePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin/affiliate");
  if (!hasPermission(user.id, "admin.affiliate.view")) redirect("/admin");
  const data = adminOverview();
  return <AdminAffiliatePanel data={data} />;
}
