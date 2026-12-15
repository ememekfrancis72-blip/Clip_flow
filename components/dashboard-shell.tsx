"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Clapperboard,
  CreditCard,
  FolderOpen,
  HandCoins,
  HelpCircle,
  Home,
  LayoutTemplate,
  LogOut,
  Menu,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
  Film,
} from "lucide-react";
import { Badge, Logo, cx } from "./ui";
import { ThemeToggle } from "./theme-toggle";

type User = {
  name: string;
  email: string;
  avatarUrl?: string;
  plan: string;
  credits: number;
};

const LINKS = [
  { href: "/dashboard", label: "Home", icon: Home, exact: true },
  { href: "/dashboard/create", label: "Create Clips", icon: Plus },
  { href: "/dashboard/projects", label: "My Projects", icon: FolderOpen },
  { href: "/dashboard/clips", label: "All Clips", icon: Film },
  { href: "/dashboard/affiliate", label: "Affiliate", icon: HandCoins },
  { href: "/dashboard/templates", label: "Brand Templates", icon: LayoutTemplate },
  { href: "/dashboard/subscription", label: "Subscription", icon: CreditCard },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
  { href: "/dashboard/help", label: "Help Center", icon: HelpCircle },
];

function Avatar({ user, size = 32 }: { user: User; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (user.avatarUrl && !broken) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="shrink-0 rounded-full object-cover ring-1 ring-white/15"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet to-cyan text-xs font-bold text-white"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {(user.name || user.email).slice(0, 1).toUpperCase()}
    </span>
  );
}

export function DashboardShell({ user, admin, children }: { user: User; admin?: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState<"header" | "footer" | null>(null);

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Element | null;
      if (!target?.closest("[data-account-menu]")) setMenuOpen(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(null);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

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
          onClick={() => {
            setOpen(false);
            setMenuOpen(null);
          }}
          className={cx("sidebar-link", isActive(link.href, link.exact) && "sidebar-link-active")}
        >
          <link.icon size={17} strokeWidth={2} />
          {link.label}
        </Link>
      ))}
      {admin && (
        <Link
          href="/dashboard/admin/affiliate"
          onClick={() => {
            setOpen(false);
            setMenuOpen(null);
          }}
          className={cx("sidebar-link", isActive("/dashboard/admin/affiliate") && "sidebar-link-active")}
        >
          <ShieldCheck size={17} strokeWidth={2} />
          Affiliate admin
        </Link>
      )}
    </nav>
  );

  const accountMenu = (
    <div
      className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-64 overflow-hidden rounded-xl border border-line bg-panel shadow-2xl dropdown-shell"
      role="menu"
      aria-label="Account menu"
    >
      <div className="border-b border-line/70 px-4 py-3">
        <div className="flex items-center gap-3">
          <Avatar user={user} size={38} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-mist">{user.name || "Account"}</p>
            <p className="truncate text-xs text-muted">{user.email}</p>
          </div>
        </div>
        <div className="mt-2.5 flex items-center gap-2 text-[0.68rem] text-muted">
          <Badge tone={user.plan === "pro" ? "violet" : "default"}>{user.plan}</Badge>
          <span>{user.credits} credits left</span>
        </div>
      </div>
      <div className="p-1.5">
        <Link
          href="/dashboard/settings"
          role="menuitem"
          onClick={() => setMenuOpen(null)}
          className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-mist hover:bg-panel-2"
        >
          <Settings size={15} className="text-muted" /> Account settings
        </Link>
        <Link
          href="/dashboard/subscription"
          role="menuitem"
          onClick={() => setMenuOpen(null)}
          className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-mist hover:bg-panel-2"
        >
          <CreditCard size={15} className="text-muted" /> Subscription
        </Link>
        <button
          type="button"
          role="menuitem"
          onClick={signOut}
          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-mist hover:bg-panel-2"
        >
          <LogOut size={15} className="text-muted" /> Sign out
        </button>
      </div>
    </div>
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
          className="mt-2 inline-flex items-center gap-1 text-[0.72rem] font-semibold text-violet-soft hover:text-mist"
        >
          <Sparkles size={12} /> {user.plan === "pro" ? "Manage plan" : "Upgrade for more"}
        </Link>
      </div>
      <div className="relative" data-account-menu>
        <button
          type="button"
          onClick={() => setMenuOpen((value) => (value === "footer" ? null : "footer"))}
          className="flex w-full items-center gap-2.5 rounded-xl border border-line/70 p-2 text-left hover:bg-panel-2/60"
          aria-haspopup="menu"
          aria-expanded={menuOpen === "footer"}
          aria-label="Open account menu"
        >
          <Avatar user={user} size={32} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-mist">{user.name || "Account"}</p>
            <p className="truncate text-[0.68rem] text-muted">{user.email}</p>
          </div>
          <span className="text-muted" aria-hidden>
            ⋯
          </span>
        </button>
        {menuOpen === "footer" && (
          <div className="absolute bottom-[calc(100%+0.5rem)] left-0 w-full">{accountMenu}</div>
        )}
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
        <header className="header-blur sticky top-0 z-40 flex h-16 items-center justify-between gap-3 border-b border-line/60 bg-void/85 px-4 backdrop-blur-md sm:px-6 lg:px-8">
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
            <ThemeToggle />
            <span className="hidden items-center gap-1.5 rounded-full border border-line bg-panel-2 px-3 py-1.5 text-xs font-semibold text-mist sm:inline-flex">
              <Sparkles size={13} className="text-violet-soft" />
              {user.credits} credits
            </span>
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Plus size={15} />
              <span className="hidden sm:inline">New clips</span>
              <span className="sm:hidden">Create</span>
            </Link>
            <div className="relative" data-account-menu>
              <button
                type="button"
                onClick={() => setMenuOpen((value) => (value === "header" ? null : "header"))}
                className="rounded-full ring-offset-2 ring-offset-void transition hover:ring-2 hover:ring-violet/50"
                aria-haspopup="menu"
                aria-expanded={menuOpen === "header"}
                aria-label="Open account menu"
                data-testid="account-menu-button"
              >
                <Avatar user={user} size={34} />
              </button>
              {menuOpen === "header" && accountMenu}
            </div>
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
