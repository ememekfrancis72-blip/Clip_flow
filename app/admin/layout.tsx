import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canAccessAdmin, hasPermission, type Permission } from "@/lib/entitlements";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin");
  if (!canAccessAdmin(user.id)) redirect("/dashboard");
  const links: Array<{ href: string; label: string; permission?: Permission }> = [
    { href: "/admin", label: "Dashboard" },
    { href: "/admin/users", label: "Users" },
    { href: "/admin/team", label: "Team" },
    { href: "/admin/flags", label: "Feature Flags" },
    { href: "/admin/credits", label: "Credits", permission: "admin.credits.view" },
    { href: "/admin/affiliate", label: "Affiliate", permission: "admin.affiliate.view" },
    { href: "/admin/voice", label: "Voice", permission: "admin.voice.view" },
    { href: "/admin/usage", label: "Internal Usage" },
    { href: "/admin/audit", label: "Audit Log", permission: "admin.audit.view" },
  ];
  const visible = links.filter((link) => !link.permission || hasPermission(user.id, link.permission));
  return (
    <div className="min-h-screen bg-[#0b0613] text-white">
      <div className="flex">
        <aside className="hidden w-56 shrink-0 border-r border-white/10 p-4 md:block">
          <div className="mb-4 text-lg font-semibold text-purple-300">01CLIP Admin</div>
          <nav className="space-y-1 text-sm">
            {visible.map((link) => (
              <a key={link.href} href={link.href} className="block rounded px-2 py-1 hover:bg-white/5">
                {link.label}
              </a>
            ))}
            <a href="/dashboard" className="block rounded px-2 py-1 hover:bg-white/5">Back to app</a>
          </nav>
        </aside>
        <main className="min-w-0 flex-1 p-4 md:p-6">{children}</main>
      </div>
      <nav className="flex gap-1 overflow-x-auto border-b border-white/10 p-2 text-sm md:hidden" aria-label="Admin navigation">
        {visible.map((link) => (
          <a key={link.href} href={link.href} className="shrink-0 rounded px-2 py-1 hover:bg-white/5">
            {link.label}
          </a>
        ))}
      </nav>
    </div>
  );
}