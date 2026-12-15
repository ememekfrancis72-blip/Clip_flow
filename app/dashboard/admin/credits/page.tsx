import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/affiliate";
import { getAdminCreditOverview } from "@/lib/credits";
import { AdminCreditsPanel } from "@/components/admin-credits";

export const dynamic = "force-dynamic";

export default async function AdminCreditsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard/admin/credits");
  if (!isAdmin({ id: user.id, email: user.email })) redirect("/dashboard");
  const data = JSON.parse(JSON.stringify(getAdminCreditOverview())) as ReturnType<typeof getAdminCreditOverview>;
  return <AdminCreditsPanel initial={data} />;
}
