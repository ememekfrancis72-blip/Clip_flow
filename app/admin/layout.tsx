import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canAccessAdmin } from "@/lib/entitlements";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin");
  if (!canAccessAdmin(user.id)) redirect("/dashboard");
  return (
    <div className="min-h-screen bg-[#0b0613] text-white">
      <div className="flex">
        <aside className="hidden w-56 border-r border-white/10 p-4 md:block">
          <div className="mb-4 text-lg font-semibold text-purple-300">ClipFlow Admin</div>
          <nav className="space-y-1 text-sm">
            <a href="/admin" className="block rounded px-2 py-1 hover:bg-white/5">Dashboard</a>
            <a href="/admin/users" className="block rounded px-2 py-1 hover:bg-white/5">Users</a>
            <a href="/admin/team" className="block rounded px-2 py-1 hover:bg-white/5">Team</a>
            <a href="/admin/flags" className="block rounded px-2 py-1 hover:bg-white/5">Feature Flags</a>
            <a href="/admin/usage" className="block rounded px-2 py-1 hover:bg-white/5">Internal Usage</a>
            <a href="/admin/audit" className="block rounded px-2 py-1 hover:bg-white/5">Audit Log</a>
            <a href="/dashboard" className="block rounded px-2 py-1 hover:bg-white/5">Back to app</a>
          </nav>
        </aside>
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}