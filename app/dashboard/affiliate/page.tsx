import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getAffiliateDashboard } from "@/lib/affiliate";
import { AffiliateDashboard } from "@/components/affiliate-dashboard";

export const dynamic = "force-dynamic";

export default async function AffiliatePage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard/affiliate");
  const { page } = await searchParams;
  const pageNumber = Math.max(1, Math.trunc(Number(page) || 1));
  const data = getAffiliateDashboard(user.id, pageNumber);
  return <AffiliateDashboard data={data} />;
}
