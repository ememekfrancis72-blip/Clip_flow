"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Clapperboard,
  CreditCard,
  Film,
  FolderOpen,
  HandCoins,
  HelpCircle,
  Mic,
  Home,
  LayoutTemplate,
  LogOut,
  Menu,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Badge, Logo, cx } from "./ui";
import { ThemeToggle } from "./theme-toggle";

type User = {
  name: string;
  email: string;
  avatarUrl?: string;
  plan: string;
  credits: number;
  nextRefresh?: string | null;
};

const MAIN_LINKS = [
  { href: "/dashboard", label: "Home", icon: Home, exact: true },
  { href: "/dashboard/create", label: "Create Clips", icon: Plus },
  { href: "/dashboard/projects", label: "My Projects", icon: FolderOpen },
  { href: "/dashboard/clips", label: "All Clips", icon: Film },
];

const ACCOUNT_LINKS = [
  { href: "/dashboard/affiliate", label: "Affiliate", icon: HandCoins },
  { href: "/dashboard/templates", label: "Brand Templates", icon: LayoutTemplate },
  { href: "/dashboard/voiceover", label: "AI Voiceover", icon: Mic },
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
      className="grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-bright to-violet-deep text-xs font-bold text-white"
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

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  const renderLink = (link: (typeof MAIN_LINKS)[number]) => {
    const active = isActive(link.href, link.exact);
    return (
      <Link
        key={link.href}
        href={link.href}
        onClick={() => {
          setOpen(false);
          setMenuOpen(null);
        }}
        aria-current={active ? "page" : undefined}
        className={cx("sidebar-link", active && "sidebar-link-active")}
      >
        <link.icon size={17} strokeWidth={2} className={active ? "text-violet-soft" : undefined} />
        {link.label}
      </Link>
    );
  };

  const nav = (
    <nav className="space-y-6" aria-label="Dashboard navigation">
      <div>
        <p className="mb-2 px-3 text-[0.64rem] font-semibold uppercase tracking-[0.14em] text-muted/70">
          Workspace
        </p>
        <div className="space-y-1">{MAIN_LINKS.map(renderLink)}</div>
      </div>
      <div>
        <p className="mb-2 px-3 text-[0.64rem] font-semibold uppercase tracking-[0.14em] text-muted/70">
          Account
        </p>
        <div className="space-y-1">
          {ACCOUNT_LINKS.map(renderLink)}
          {admin && (
            <>
            <Link
              href="/dashboard/admin/affiliate"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/dashboard/admin/affiliate") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/dashboard/admin/affiliate") && "sidebar-link-active",
              )}
            >
              <ShieldCheck
                size={17}
                strokeWidth={2}
                className={isActive("/dashboard/admin/affiliate") ? "text-violet-soft" : undefined}
              />
              Affiliate admin
            </Link>
            <Link
              href="/dashboard/admin/credits"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/dashboard/admin/credits") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/dashboard/admin/credits") && "sidebar-link-active",
              )}
            >
              <Sparkles
                size={17}
                strokeWidth={2}
                className={isActive("/dashboard/admin/credits") ? "text-violet-soft" : undefined}
              />
              Credit admin
            </Link>
            <Link
              href="/dashboard/admin/voice"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/dashboard/admin/voice") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/dashboard/admin/voice") && "sidebar-link-active",
              )}
            >
              <Mic
                size={17}
                strokeWidth={2}
                className={isActive("/dashboard/admin/voice") ? "text-violet-soft" : undefined}
              />
              Voice admin
            </Link>
            </>
          )}
        </div>
      </div>
    </nav>
  );

  const accountMenu = (
    <div
      className="dropdown-shell absolute right-0 top-[calc(100%+0.5rem)] z-50 w-64 overflow-hidden rounded-xl border border-line bg-panel shadow-2xl shadow-black/40"
      role="menu"
      aria-label="Account menu"
    >
      <div className="border-b border-line px-4 py-3">
        <div className="flex items-center gap-3">
          <Avatar user={user} size={38} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-mist">{user.name || "Account"}</p>
            <p className="truncate text-xs text-muted">{user.email}</p>
          </div>
        </div>
        <div className="mt-2.5 flex items-center gap-2 text-[0.68rem] text-muted">
          <Badge tone={user.plan === "pro" ? "violet" : "default"}>{user.plan}</Badge>
          <span>{user.credits.toLocaleString()} credits left</span>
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
    <div className="space-y-3 pt-3">
      <div className="rounded-xl border border-line bg-gradient-to-br from-violet/18 via-panel-2/70 to-panel-2/50 p-3.5">
        <div className="flex items-center justify-between">
          <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted">ClipFlow Credits</span>
          <Badge tone={user.plan !== "free" ? "violet" : "default"}>{user.plan}</Badge>
        </div>
        <p className="mt-1.5 text-2xl font-bold tracking-tight text-mist">
          {user.credits.toLocaleString()}
          <span className="ml-1 text-[0.7rem] font-medium text-muted">credits</span>
        </p>
        {user.nextRefresh && (
          <p className="mt-0.5 text-[0.64rem] text-muted">
            Refreshes {new Date(user.nextRefresh).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link
            href="/dashboard/credits"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-1 text-[0.72rem] font-semibold text-violet-soft hover:text-mist"
          >
            <Sparkles size={12} /> Credit wallet
          </Link>
          <Link
            href="/dashboard/subscription"
            onClick={() => setOpen(false)}
            className="text-[0.72rem] font-semibold text-muted hover:text-mist"
          >
            {user.plan === "free" ? "Upgrade" : "Manage plan"}
          </Link>
        </div>
      </div>
      <div className="relative" data-account-menu>
        <button
          type="button"
          onClick={() => setMenuOpen((value) => (value === "footer" ? null : "footer"))}
          className="flex w-full items-center gap-2.5 rounded-xl border border-line p-2 text-left transition hover:bg-panel-2/70"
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
          <div className="absolute bottom-[calc(100%+0.5rem)] left-0 z-50 w-full">{accountMenu}</div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[264px_1fr]">
      <aside className="sticky top-0 hidden h-screen flex-col border-r border-line bg-navy/45 px-3 py-4 lg:flex">
        <Link href="/dashboard" className="mb-5 inline-flex shrink-0 px-2" aria-label="ClipFlow dashboard">
          <Logo />
        </Link>
        <div className="scroll-thin -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-3">{nav}</div>
        <div className="shrink-0 border-t border-line/70">{footer}</div>
      </aside>

      <div className="min-w-0">
        <header className="header-blur sticky top-0 z-40 flex h-16 items-center justify-between gap-3 border-b border-line px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="btn btn-secondary btn-icon lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>
            <Link href="/dashboard" className="shrink-0 lg:hidden" aria-label="ClipFlow dashboard">
              <Logo compact />
            </Link>
            <span className="hidden items-center gap-2 text-sm font-medium text-muted lg:flex">
              <Clapperboard size={15} className="text-violet-soft" />
              AI clipping workspace
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <ThemeToggle />
            <Link
              href="/dashboard/credits"
              title="Open credit wallet"
              className="hidden items-center gap-1.5 rounded-full border border-line bg-panel-2/70 px-3 py-1.5 text-xs font-semibold text-mist transition hover:border-violet-bright/50 sm:inline-flex"
            >
              <Sparkles size={13} className="text-violet-soft" />
              {user.credits.toLocaleString()} credits
            </Link>
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Plus size={15} />
              <span className="hidden sm:inline">New clips</span>
              <span className="sm:hidden">Create</span>
            </Link>
            <div className="relative" data-account-menu>
              <button
                type="button"
                onClick={() => setMenuOpen((value) => (value === "header" ? null : "header"))}
                className="rounded-full ring-offset-2 ring-offset-void transition hover:ring-2 hover:ring-violet-bright/50"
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

        <main className="page-enter px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-black/65 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="animate-drawer absolute inset-y-0 left-0 flex w-[86vw] max-w-[300px] flex-col border-r border-line bg-navy px-3 py-4 shadow-2xl">
            <div className="mb-5 flex shrink-0 items-center justify-between px-2">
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
            <div className="scroll-thin -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-3">{nav}</div>
            <div className="shrink-0 border-t border-line/70">{footer}</div>
          </div>
        </div>
      )}
    </div>
  );
}
