"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";
import { ToastProvider } from "@/components/ToastProvider";
import CommandPalette, { type PaletteCommand } from "@/components/CommandPalette";
import Assistant from "@/components/Assistant";
import {
  LayoutDashboard,
  Users,
  ClipboardList,
  Activity,
  Settings,
  LogOut,
  MonitorSmartphone,
  UserRoundCog,
  Menu,
  X,
  Search,
  ArrowUpRight,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";

const NAV_GROUPS = [
  {
    label: "Workspace",
    items: [
      { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
      { href: "/dashboard/students", label: "People", icon: Users },
      { href: "/dashboard/logs", label: "Access logs", icon: ClipboardList },
    ],
  },
  {
    label: "Station",
    items: [{ href: "/dashboard/health", label: "Kiosk health", icon: Activity }],
  },
  {
    label: "System",
    items: [{ href: "/dashboard/settings", label: "Settings", icon: Settings }],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

// The station apps run on fixed ports in development and on their own deployed
// origins in production. Override either one with NEXT_PUBLIC_GUARD_URL /
// NEXT_PUBLIC_KIOSK_URL if a station moves host.
const IS_DEV = process.env.NODE_ENV !== "production";
const GUARD_URL =
  process.env.NEXT_PUBLIC_GUARD_URL ||
  (IS_DEV ? "http://localhost:3001" : "https://smart-gate-guard.vercel.app");
const KIOSK_URL =
  process.env.NEXT_PUBLIC_KIOSK_URL ||
  (IS_DEV ? "http://localhost:3002" : "https://smart-gate-kiosk.vercel.app");

const STATIONS = [
  { key: "guard", label: "Guard station", icon: UserRoundCog, href: GUARD_URL, port: "3001" },
  { key: "kiosk", label: "Kiosk", icon: MonitorSmartphone, href: KIOSK_URL, port: "3002" },
];

/** The wall clock, in the same mono face as every gate timestamp. */
function useClock() {
  const [time, setTime] = useState("");
  useEffect(() => {
    const tick = () =>
      setTime(
        new Date().toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        }),
      );
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  return time;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const clock = useClock();
  const [user, setUser] = useState<{ email?: string } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [schoolName, setSchoolName] = useState(
    "Iloilo State University of Fisheries Science and Technology",
  );
  const [railOpen, setRailOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Icon-only rail, as the reference console has it. */
  const [railMini, setRailMini] = useState(false);

  // Branding from system_settings — the same source the kiosk syncs.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    (async () => {
      try {
        const { data } = await supabase.from("system_settings").select("key, value");
        if (!data) return;
        const map: Record<string, string> = {};
        for (const row of data) map[row.key] = row.value;
        if (map.school_name && map.school_name !== "Smart Academy") setSchoolName(map.school_name);
      } catch {
        /* keep the fallback name */
      }
    })();
  }, []);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      router.push("/login");
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      if (!session) {
        router.push("/login");
        return;
      }
      setUser(session.user);
      setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      if (!session) {
        router.push("/login");
        return;
      }
      setUser(session.user);
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [router]);

  const handleLogout = useCallback(async () => {
    const supabase = getSupabase();
    if (supabase) await supabase.auth.signOut();
    router.push("/login");
  }, [router]);

  // Close the mobile rail on every route change.
  useEffect(() => {
    setRailOpen(false);
  }, [pathname]);

  // The rail keeps the width the operator chose, across reloads.
  useEffect(() => {
    try {
      setRailMini(window.localStorage.getItem("smartgate:rail") === "mini");
    } catch {
      /* a browser that blocks storage keeps the full rail */
    }
  }, []);

  const toggleRail = useCallback(() => {
    setRailMini((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("smartgate:rail", next ? "mini" : "full");
      } catch {
        /* the choice still holds for this page */
      }
      return next;
    });
  }, []);

  // ⌘K / Ctrl+K opens the palette from anywhere in the console.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const current = useMemo(() => {
    const match = NAV_ITEMS.filter((item) => item.href !== "/dashboard").find((item) =>
      pathname.startsWith(item.href),
    );
    if (match) return match.label;
    return "Overview";
  }, [pathname]);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      ...NAV_ITEMS.map((item) => ({
        id: item.href,
        label: `Go to ${item.label}`,
        group: "Pages",
        hint: item.href.replace("/dashboard", "") || "/",
        icon: <item.icon className="h-4 w-4" />,
        run: () => router.push(item.href),
      })),
      ...STATIONS.map((station) => ({
        id: `station-${station.key}`,
        label: `Open ${station.label}`,
        group: "Stations",
        hint: "New tab",
        icon: <station.icon className="h-4 w-4" />,
        run: () => window.open(station.href, "_blank", "noopener,noreferrer"),
      })),
      {
        id: "sign-out",
        label: "Sign out",
        group: "Session",
        hint: user?.email ?? "",
        icon: <LogOut className="h-4 w-4" />,
        run: () => void handleLogout(),
      },
    ],
    [handleLogout, router, user?.email],
  );

  // The session check draws the shell it is about to use, so nothing jumps.
  if (authLoading) {
    return (
      <div className="app-shell" role="status" aria-label="Starting the console">
        <aside className="app-rail hidden lg:flex" />
        <div className="app-workspace">
          <header className="app-topbar" />
          <div className="app-body">
            <div className="app-main space-y-4">
              <div className="skeleton h-3 w-32 rounded-full" />
              <div className="skeleton h-8 w-64 rounded-lg" />
              <div className="mt-8 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="skeleton h-32 rounded-2xl" />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ToastProvider>
      <div className="app-shell" data-rail={railMini ? "mini" : "full"}>
        {railOpen && (
          <div
            className="fixed inset-0 z-40 bg-[#04122a]/60 lg:hidden"
            onClick={() => setRailOpen(false)}
            aria-hidden="true"
          />
        )}

        <aside
          className={`app-rail fixed inset-y-0 left-0 z-50 transition-transform duration-200 lg:sticky lg:top-0 lg:h-[100dvh] lg:translate-x-0 ${
            railOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <div className="rail-brand">
            <span className="rail-logo">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/isufst-logo.png" alt="" className="h-full w-full object-contain" />
            </span>
            <span className="rail-brand-text min-w-0 flex-1">
              <span className="rail-wordmark block">Smart Gate</span>
              <span className="rail-sub block">Admin console</span>
            </span>
            <button
              type="button"
              className="rail-icon-btn lg:hidden"
              onClick={() => setRailOpen(false)}
              aria-label="Close the menu"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="rail-nav" aria-label="Console">
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="rail-label">{group.label}</p>
                {group.items.map((item) => {
                  const active =
                    item.href === "/dashboard"
                      ? pathname === "/dashboard"
                      : pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="nav-link"
                      aria-current={active ? "page" : undefined}
                    >
                      <span className="nav-icon">
                        <item.icon className="h-5 w-5" />
                      </span>
                      <span className="nav-text">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            ))}

            <div className="rail-stations">
              <p className="rail-label">Open station</p>
              {STATIONS.map((station) => (
                <a
                  key={station.key}
                  href={station.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nav-link"
                >
                  <span className="nav-icon">
                    <station.icon className="h-5 w-5" />
                  </span>
                  <span className="nav-text">{station.label}</span>
                  <span className="nav-tag">
                    {IS_DEV ? station.port : <ArrowUpRight className="h-3 w-3" />}
                  </span>
                </a>
              ))}
            </div>
          </nav>

          <div className="rail-foot">
            <div className="rail-user">
              <span className="rail-avatar">{(user?.email || "A")[0].toUpperCase()}</span>
              <span className="rail-user-text min-w-0 flex-1">
                <span className="rail-email block" title={user?.email}>
                  {user?.email}
                </span>
                <span className="rail-role block">Administrator</span>
              </span>
              <button
                type="button"
                className="rail-icon-btn"
                onClick={() => void handleLogout()}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
            <p className="rail-school" title={schoolName}>
              {schoolName}
            </p>
            <div className="rail-foot-actions">
              <button
                type="button"
                className="rail-toggle"
                onClick={toggleRail}
                aria-label={railMini ? "Show the menu labels" : "Hide the menu labels"}
                aria-pressed={railMini}
                title={railMini ? "Show labels" : "Hide labels"}
              >
                {railMini ? (
                  <PanelLeftOpen className="h-[18px] w-[18px]" />
                ) : (
                  <PanelLeftClose className="h-[18px] w-[18px]" />
                )}
              </button>
            </div>
          </div>
        </aside>

        <div className="app-workspace">
          <header className="app-topbar">
            <button
              type="button"
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 lg:hidden"
              onClick={() => setRailOpen(true)}
              aria-label="Open the menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <p className="crumb">
              <span>Admin</span>
              <span className="crumb-sep">/</span>
              <strong>{current}</strong>
            </p>

            <div className="ml-auto flex items-center gap-3">
              <button
                type="button"
                className="palette-trigger"
                onClick={() => setPaletteOpen(true)}
                aria-label="Search and commands"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="palette-trigger-text hidden sm:inline">Search</span>
                <span className="kbd">⌘K</span>
              </button>
              <span className="topbar-clock" aria-label="Local time">
                {clock}
              </span>
            </div>
          </header>

          <div className="app-body">
            <main className="app-main">{children}</main>
          </div>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} commands={commands} />
      <Assistant />
    </ToastProvider>
  );
}
