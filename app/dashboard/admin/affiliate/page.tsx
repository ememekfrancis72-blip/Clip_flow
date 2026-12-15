import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { adminOverview, isAdmin } from "@/lib/affiliate";
import { AdminAffiliatePanel } from "@/components/admin-affiliate";

export const dynamic = "force-dynamic";

export default async function AdminAffiliatePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard/admin/affiliate");
  if (!isAdmin({ id: user.id, email: user.email })) redirect("/dashboard");
  const data = adminOverview();
  return <AdminAffiliatePanel data={data} />;
}
