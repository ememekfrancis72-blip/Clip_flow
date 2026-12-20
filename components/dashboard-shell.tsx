"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useRef, type PointerEvent, type ReactNode } from "react";
import {
  Clapperboard,
  ChevronDown,
  CreditCard,
  Film,
  FolderOpen,
  HandCoins,
  HardDrive,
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
import { FloatingMenu } from "./floating-menu";
import { MENU_CLOSE_MS } from "./menu-presence";

type User = {
  name: string;
  email: string;
  avatarUrl?: string;
  plan: string;
  credits: number;
  nextRefresh?: string | null;
};

const CREATE_LINKS = [
  { href: "/dashboard", label: "Home", icon: Home, exact: true },
  { href: "/dashboard/projects", label: "My Projects", icon: FolderOpen },
  { href: "/dashboard/templates", label: "Brand Kit", icon: LayoutTemplate },
  { href: "/dashboard/clips", label: "Asset Library", icon: Film },
  { href: "/dashboard/files", label: "File Manager", icon: HardDrive },
];

const TOOL_LINKS = [
  { href: "/dashboard/create", label: "AI Video Clipper", icon: Plus },
  { href: "/dashboard/voiceover", label: "AI Voiceover Studio", icon: Mic },
];

const ACCOUNT_LINKS = [
  { href: "/dashboard/subscription", label: "Subscription", icon: CreditCard },
  { href: "/dashboard/credits", label: "Credit Usage", icon: Sparkles },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
  { href: "/dashboard/help", label: "Help Center", icon: HelpCircle },
  { href: "/dashboard/affiliate", label: "Affiliate", icon: HandCoins },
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

export function DashboardShell({
  user,
  admin,
  features,
  children,
}: {
  user: User;
  admin?: boolean;
  features?: { voiceover?: boolean };
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState<"header" | "sidebar" | null>(null);
  const [menuClosing, setMenuClosing] = useState(false);
  const menuCloseTimer = useRef<number | undefined>(undefined);
  const menuOpenRef = useRef<"header" | "sidebar" | null>(null);
  const headerAccountRef = useRef<HTMLButtonElement>(null);
  const sidebarAccountRef = useRef<HTMLButtonElement>(null);

  function trackGlass(event: PointerEvent<HTMLElement>) {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--glass-x", `${event.clientX - rect.left}px`);
    el.style.setProperty("--glass-y", `${event.clientY - rect.top}px`);
    el.style.setProperty("--glass-glow", "0.95");
    el.style.setProperty("--glass-shift", "0%");
  }

  function restGlass(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.setProperty("--glass-glow", "0.5");
    event.currentTarget.style.setProperty("--glass-shift", "115%");
  }

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  // The account menu stays mounted while it plays its close animation, then
  // unmounts. Opening again during that time cancels the close.
  useEffect(() => {
    menuOpenRef.current = menuOpen;
  }, [menuOpen]);

  function openAccountMenu(where: "header" | "sidebar") {
    window.clearTimeout(menuCloseTimer.current);
    setMenuClosing(false);
    setMenuOpen(where);
  }

  function closeAccountMenu() {
    if (!menuOpenRef.current || menuClosing) return;
    setMenuClosing(true);
    window.clearTimeout(menuCloseTimer.current);
    menuCloseTimer.current = window.setTimeout(() => {
      setMenuOpen(null);
      setMenuClosing(false);
    }, MENU_CLOSE_MS);
  }

  function toggleAccountMenu(where: "header" | "sidebar") {
    if (menuOpenRef.current === where && !menuClosing) closeAccountMenu();
    else openAccountMenu(where);
  }

  useEffect(() => () => window.clearTimeout(menuCloseTimer.current), []);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Element | null;
      // The panel lives in a portal, so it is checked separately.
      if (target?.closest('[aria-label="Account menu"]')) return;
      if (target?.closest("[data-account-menu]")) return;
      closeAccountMenu();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeAccountMenu();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
    // closeAccountMenu is recreated each render on purpose: it reads the
    // latest menu state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen, menuClosing]);

  useEffect(() => {
    if (!open) return;
    const previousBody = document.body.style.overflowY;
    const previousHtml = document.documentElement.style.overflowY;
    document.body.style.overflowY = "hidden";
    document.documentElement.style.overflowY = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflowY = previousBody;
      document.documentElement.style.overflowY = previousHtml;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  const renderLink = (link: (typeof CREATE_LINKS)[number]) => {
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
    <nav className="space-y-4" aria-label="Dashboard navigation">
      <div>
        <p className="mb-2 px-3 text-[0.64rem] font-semibold uppercase tracking-[0.14em] text-muted/70">
          Create
        </p>
        <div className="space-y-1">{CREATE_LINKS.map(renderLink)}</div>
      </div>
      <div>
        <p className="mb-2 px-3 text-[0.64rem] font-semibold uppercase tracking-[0.14em] text-muted/70">
          Tools
        </p>
        <div className="space-y-1">
          {TOOL_LINKS.filter((link) => link.href !== "/dashboard/voiceover" || features?.voiceover !== false).map(renderLink)}
        </div>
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
              href="/admin/affiliate"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/admin/affiliate") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/admin/affiliate") && "sidebar-link-active",
              )}
            >
              <ShieldCheck
                size={17}
                strokeWidth={2}
                className={isActive("/admin/affiliate") ? "text-violet-soft" : undefined}
              />
              Affiliate admin
            </Link>
            <Link
              href="/admin/credits"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/admin/credits") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/admin/credits") && "sidebar-link-active",
              )}
            >
              <Sparkles
                size={17}
                strokeWidth={2}
                className={isActive("/admin/credits") ? "text-violet-soft" : undefined}
              />
              Credit admin
            </Link>
            <Link
              href="/admin/voice"
              onClick={() => {
                setOpen(false);
                setMenuOpen(null);
              }}
              aria-current={isActive("/admin/voice") ? "page" : undefined}
              className={cx(
                "sidebar-link",
                isActive("/admin/voice") && "sidebar-link-active",
              )}
            >
              <Mic
                size={17}
                strokeWidth={2}
                className={isActive("/admin/voice") ? "text-violet-soft" : undefined}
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
      className={cx(
        "glass-surface glass-menu-float overflow-hidden rounded-2xl border border-line/70",
        menuClosing && "closing",
      )}
      style={{ width: 290, maxWidth: "100%" }}
      onPointerMove={trackGlass}
      onPointerLeave={restGlass}
      role="menu"
      aria-label="Account menu"
    >
      <div className="p-2">
        <Link
          href="/dashboard/credits"
          role="menuitem"
          onClick={() => closeAccountMenu()}
          className="inline-flex items-center gap-2 rounded-lg bg-panel-2 px-3 py-2 text-sm font-semibold text-mist hover:bg-panel-2/80"
        >
          <Sparkles size={14} className="text-violet-soft" /> Add more credits
        </Link>
      </div>
      <div className="border-t border-line/70 px-4 pt-3 pb-2">
        <p className="text-[0.68rem] font-medium text-muted">Accounts</p>
        <div className="mt-2 flex items-center gap-2.5">
          <Avatar user={user} size={30} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-mist">{user.name || user.email}</p>
            <p className="truncate text-[0.68rem] text-muted">{user.email}</p>
          </div>
          <Badge tone={user.plan === "pro" ? "violet" : "default"}>
            {user.plan === "pro" ? "Pro Plan" : "Free Plan"}
          </Badge>
        </div>
      </div>
      <div className="border-t border-line/70 p-1.5">
        <Link href="/dashboard/subscription" role="menuitem" onClick={() => setMenuOpen(null)} className="glass-option">
          <CreditCard size={16} className="text-muted" /> Subscription
        </Link>
        <Link href="/dashboard/credits" role="menuitem" onClick={() => setMenuOpen(null)} className="glass-option">
          <Sparkles size={16} className="text-muted" /> Credit usage history
        </Link>
        <Link href="/dashboard/settings" role="menuitem" onClick={() => setMenuOpen(null)} className="glass-option">
          <Settings size={16} className="text-muted" /> Settings
        </Link>
        <Link href="/dashboard/affiliate" role="menuitem" onClick={() => setMenuOpen(null)} className="glass-option">
          <HandCoins size={16} className="text-muted" /> Affiliate
        </Link>
        <Link href="/dashboard/help" role="menuitem" onClick={() => setMenuOpen(null)} className="glass-option">
          <HelpCircle size={16} className="text-muted" /> Help center
        </Link>
        <div className="my-1 border-t border-line/70" />
        <button type="button" role="menuitem" onClick={signOut} className="glass-option">
          <LogOut size={16} className="text-muted" /> Logout
        </button>
      </div>
    </div>
  );

  const accountCard = (
    <div className="relative" data-account-menu>
      <button
        type="button"
        onClick={() => toggleAccountMenu("sidebar")}
        className="flex w-full items-center gap-2.5 rounded-xl border border-line bg-panel-2/50 p-2.5 text-left transition hover:bg-panel-2/80"
        aria-haspopup="menu"
        aria-expanded={menuOpen === "sidebar" && !menuClosing}
        aria-label="Open account menu"
        ref={sidebarAccountRef}
      >
        <Avatar user={user} size={34} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-mist">{user.name || user.email}</p>
          <p className="flex items-center gap-1.5 truncate text-[0.68rem] text-muted">
            <Sparkles size={11} className="text-violet-soft" /> {user.credits.toLocaleString()}
            <span className="text-mist/80">{user.plan === "pro" ? "Pro" : "Free"}</span>
          </p>
        </div>
        <ChevronDown size={15} className="shrink-0 text-muted" />
      </button>
      {menuOpen === "sidebar" && (
        <FloatingMenu
          reference={sidebarAccountRef}
          menu={accountMenu}
          placement="right"
          align="start"
          maxWidth={320}
          maxHeight={360}
          zIndex={70}
        />
      )}
    </div>
  );

  const footer = (
    <div className="space-y-3 pt-3">
      <div className="rounded-xl border border-line bg-panel-2/50 p-3">
        <div className="flex items-center justify-between">
          <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted">01CLIP Credits</span>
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
    </div>
  );

  return (
    <div className="min-h-screen">
      <aside className="fixed top-0 left-0 bottom-0 z-30 hidden w-[264px] flex-col border-r border-line bg-navy/45 px-3 py-4 lg:flex">
        <Link href="/dashboard" className="mb-4 inline-flex shrink-0 px-2" aria-label="01CLIP dashboard">
          <Logo />
        </Link>
        <div className="mb-4 shrink-0">{accountCard}</div>
        <div className="scroll-thin -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-3">{nav}</div>
        <div className="shrink-0 border-t border-line/70">{footer}</div>
      </aside>

      <div className="min-w-0 lg:ml-[264px]">
        <header className="header-blur sticky top-0 z-40 flex min-h-16 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2 sm:h-16 sm:flex-nowrap sm:gap-3 sm:px-6 sm:py-0 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="btn btn-secondary btn-icon lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>
            <Link href="/dashboard" className="shrink-0 lg:hidden" aria-label="01CLIP dashboard">
              <Logo compact />
            </Link>
            <span className="hidden items-center gap-2 text-sm font-medium text-muted lg:flex">
              <Clapperboard size={15} className="text-violet-soft" />
              AI clipping workspace
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <ThemeToggle />
            <Link
              href="/dashboard/credits"
              title="Open credit wallet"
              className="inline-flex items-center gap-1 rounded-full border border-line bg-panel-2/70 px-2.5 py-1.5 text-xs font-semibold text-mist transition hover:border-violet-bright/50 sm:px-3"
            >
              <Sparkles size={13} className="text-violet-soft" />
              {user.credits.toLocaleString()}
              <span className="hidden sm:inline">credits</span>
            </Link>
            <Link href="/dashboard/create" className="btn btn-primary btn-sm">
              <Plus size={15} />
              <span className="hidden sm:inline">New clips</span>
              <span className="sm:hidden">Create</span>
            </Link>
            <div className="relative" data-account-menu>
              <button
                type="button"
                onClick={() => toggleAccountMenu("header")}
                className="rounded-full ring-offset-2 ring-offset-void transition hover:ring-2 hover:ring-violet-bright/50"
                aria-haspopup="menu"
                aria-expanded={menuOpen === "header" && !menuClosing}
                aria-label="Open account menu"
                data-testid="account-menu-button"
                ref={headerAccountRef}
              >
                <Avatar user={user} size={34} />
              </button>
              {menuOpen === "header" && (
                <FloatingMenu
                  reference={headerAccountRef}
                  menu={accountMenu}
                  placement="bottom"
                  align="end"
                  maxWidth={320}
                  maxHeight={360}
                  zIndex={70}
                />
              )}
            </div>
          </div>
        </header>

        <main className="page-enter px-4 py-6 pb-8 sm:px-6 sm:pb-8 lg:px-8 lg:py-8">{children}</main>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-black/65 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="animate-drawer liquid-glass liquid-glass-strong absolute left-0 top-0 flex h-[100dvh] w-[86vw] max-w-[300px] flex-col overflow-hidden rounded-r-2xl px-3 py-4 shadow-2xl">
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
