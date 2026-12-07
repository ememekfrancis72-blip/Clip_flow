"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Clapperboard,
  CreditCard,
  FolderOpen,
  HelpCircle,
  Home,
  LayoutTemplate,
  LogOut,
  Menu,
  Plus,
  Settings,
  Sparkles,
  X,
  Film,
} from "lucide-react";
import { Badge, Logo, cx } from "./ui";

type User = { name: string; email: string; plan: string; credits: number };

const LINKS = [
  { href: "/dashboard", label: "Home", icon: Home, exact: true },
  { href: "/dashboard/create", label: "Create Clips", icon: Plus },
  { href: "/dashboard/projects", label: "My Projects", icon: FolderOpen },
  { href: "/dashboard/clips", label: "All Clips", icon: Film },
  { href: "/dashboard/templates", label: "Brand Templates", icon: LayoutTemplate },
  { href: "/dashboard/subscription", label: "Subscription", icon: CreditCard },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
  { href: "/dashboard/help", label: "Help Center", icon: HelpCircle },
];

export function DashboardShell({ user, children }: { user: User; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  const nav = (
    <nav className="space-y-1">
      {LINKS.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          onClick={() => setOpen(false)}
          className={cx("sidebar-link", isActive(link.href, link.exact) && "sidebar-link-active")}
        >
          <link.icon size={17} strokeWidth={2} />
          {link.label}
        </Link>
      ))}
    </nav>
  );

  const footer = (
    <div className="space-y-3">
      <div className="rounded-xl border border-line bg-panel-2/70 p-3">
        <div className="flex items-center justify-between">
          <span className="text-[0.7rem] font-semibold tracking-wide text-muted uppercase">Credits</span>
          <Badge tone={user.plan === "pro" ? "violet" : "default"}>{user.plan}</Badge>
        </div>
        <p className="mt-1.5 text-xl font-bold text-mist">
          {user.credits}
          <span className="ml-1 text-[0.7rem] font-medium text-muted">minutes left</span>
        </p>
        <Link
          href="/dashboard/subscription"
          onClick={() => setOpen(false)}
          className="mt-2 inline-flex items-center gap-1 text-[0.72rem] font-semibold text-violet-soft hover:text-white"
        >
          <Sparkles size={12} /> {user.plan === "pro" ? "Manage plan" : "Upgrade for more"}
        </Link>
      </div>
      <div className="flex items-center gap-2.5 rounded-xl border border-line/70 p-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet to-cyan text-xs font-bold text-white">
          {(user.name || user.email).slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-mist">{user.name || "Account"}</p>
          <p className="truncate text-[0.68rem] text-muted">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={signOut}
          className="btn btn-ghost btn-icon shrink-0"
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut size={15} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
      <aside className="sticky top-0 hidden h-screen flex-col justify-between border-r border-line/60 px-3 py-4 lg:flex">
        <div>
          <Link href="/dashboard" className="mb-6 inline-flex px-2">
            <Logo />
          </Link>
          {nav}
        </div>
        {footer}
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-40 flex h-16 items-center justify-between gap-3 border-b border-line/60 bg-[#050811]/85 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="btn btn-secondary btn-icon lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>
            <Link href="/dashboard" className="lg:hidden">
              <Logo compact />
            </Link>
            <span className="hidden text-sm font-medium text-muted lg:block">
              <Clapperboard size={15} className="mr-1.5 inline -mt-0.5" />
              AI clipping workspace
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full border border-line bg-panel-2 px-3 py-1.5 text-xs font-semibold text-mist sm:inline-flex">
              <Sparkles size={13} className="text-violet-soft" />
              {user.credits} credits
            </span>
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Plus size={15} />
              <span className="hidden sm:inline">New clips</span>
              <span className="sm:hidden">Create</span>
            </Link>
          </div>
        </header>

        <main className="px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 flex w-[280px] animate-fade-up flex-col justify-between border-r border-line bg-navy px-3 py-4">
            <div>
              <div className="mb-6 flex items-center justify-between px-2">
                <Logo />
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="btn btn-ghost btn-icon"
                  aria-label="Close menu"
                >
                  <X size={18} />
                </button>
              </div>
              {nav}
            </div>
            {footer}
          </div>
        </div>
      )}
    </div>
  );
}
