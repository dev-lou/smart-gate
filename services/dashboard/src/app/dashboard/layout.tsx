"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";
import { ToastProvider } from "@/components/ToastProvider";
import { Skeleton } from "@/components/Skeleton";
import {
  LayoutDashboard,
  Users,
  ClipboardList,
  Activity,
  Settings,
  LogOut,
  ShieldCheck,
  MonitorSmartphone,
  UserRoundCog,
  Menu,
  X,
  ArrowUpRight,
} from "lucide-react";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/dashboard/students", label: "Students", icon: Users },
  { href: "/dashboard/logs", label: "Access Logs", icon: ClipboardList },
  { href: "/dashboard/health", label: "Kiosk Health", icon: Activity },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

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

type StationKey = "guard" | "kiosk";

const STATIONS: {
  key: StationKey;
  label: string;
  icon: typeof UserRoundCog;
  href: string;
  port: string;
}[] = [
  { key: "guard", label: "Guard Station", icon: UserRoundCog, href: GUARD_URL, port: "3001" },
  { key: "kiosk", label: "Kiosk", icon: MonitorSmartphone, href: KIOSK_URL, port: "3002" },
];

const STATION_STORAGE_KEY = "smartgate.lastStation";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2.5 pt-5 pb-2">
      <span className="text-[9.5px] font-black uppercase tracking-[0.18em] text-surface-500">
        {children}
      </span>
      <span className="h-px flex-1 bg-gradient-to-r from-white/10 to-transparent" />
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<{ email?: string } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [schoolName, setSchoolName] = useState(
    "Iloilo State University of Fisheries Science and Technology",
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** Which station app was opened last — highlighted in the rail. */
  const [activeStation, setActiveStation] = useState<StationKey | null>(null);

  // Branding from system_settings — same source the kiosk syncs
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
        /* keep fallback */
      }
    })();
  }, []);

  // Remember the station the operator used last, so the rail still shows it
  // after a reload instead of falling back to two anonymous links.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STATION_STORAGE_KEY);
      if (stored === "guard" || stored === "kiosk") setActiveStation(stored);
    } catch {
      /* storage can be blocked; not worth failing the layout */
    }
  }, []);

  function markStation(key: StationKey) {
    setActiveStation(key);
    try {
      window.localStorage.setItem(STATION_STORAGE_KEY, key);
    } catch {
      /* ignore */
    }
    setSidebarOpen(false);
  }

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

  const handleLogout = async () => {
    const supabase = getSupabase();
    if (supabase) await supabase.auth.signOut();
    router.push("/login");
  };

  // The session check draws the real shell with placeholder content, so the
  // rail and panel are already in place when the app appears.
  if (authLoading) {
    return (
      <div
        className="min-h-screen bg-surface-950 flex"
        role="status"
        aria-label="Starting the dashboard"
      >
        <div className="hidden w-[272px] shrink-0 flex-col gap-3 p-4 lg:flex">
          <div className="flex items-center gap-3">
            <Skeleton className="h-11 w-11 rounded-2xl opacity-10" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3.5 w-24 rounded-full opacity-10" />
              <Skeleton className="h-2.5 w-16 rounded-full opacity-10" />
            </div>
          </div>
          <div className="mt-6 space-y-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full rounded-xl opacity-10" />
            ))}
          </div>
          <div className="mt-auto">
            <Skeleton className="h-14 w-full rounded-2xl opacity-10" />
          </div>
        </div>

        <div className="relative flex-1 bg-surface-50 lg:rounded-l-[26px]">
          <div className="h-16 border-b border-surface-200/60 bg-white/80 lg:rounded-tl-[26px]" />
          <div className="p-4 sm:p-6 lg:p-8">
            <Skeleton className="h-8 w-52 rounded-xl" />
            <Skeleton className="mt-2 h-3.5 w-72 rounded-full" />
            <div className="mt-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-28 rounded-2xl" />
              ))}
            </div>
            <Skeleton className="mt-6 h-72 rounded-2xl" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <ToastProvider>
      {/* The dark rail is the page background, so the rounded white panel has
          something to sit on rather than a hard square join. */}
      <div className="min-h-screen bg-surface-950 flex">
        {/* ─── Mobile sidebar scrim ─── */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 bg-surface-950/60 backdrop-blur-sm z-40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* ─── Sidebar (drawer on mobile, static on desktop) ─── */}
        <aside
          className={`w-[272px] shrink-0 flex flex-col fixed lg:sticky top-0 h-screen z-50 transition-transform duration-300 lg:translate-x-0 bg-gradient-to-b from-surface-900 via-surface-950 to-surface-950 text-surface-100 ${
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          {/* Ambient light at the top + the lit hairline down the right edge */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <div className="absolute -left-20 -top-24 h-56 w-56 rounded-full bg-primary-600/25 blur-3xl" />
            <div className="absolute right-0 inset-y-0 w-px bg-gradient-to-b from-transparent via-white/15 to-transparent" />
          </div>

          {/* Brand */}
          <div className="relative px-4 pt-5 pb-1">
            <div className="flex items-center gap-3">
              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white p-1 shadow-lg shadow-primary-950/50 ring-1 ring-white/20">
                <img
                  src="/isufst-logo.png"
                  alt="ISUFST logo"
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="min-w-0">
                <h1 className="text-[15px] font-black tracking-tight text-white leading-tight">
                  Smart Gate
                </h1>
                <p className="text-[9.5px] font-black uppercase tracking-[0.16em] text-primary-300/80">
                  Admin Console
                </p>
              </div>
              <button
                onClick={() => setSidebarOpen(false)}
                className="ml-auto shrink-0 rounded-lg p-1.5 text-surface-400 transition-colors hover:bg-white/10 hover:text-white lg:hidden"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p
              className="mt-3 truncate text-[10px] font-bold uppercase tracking-[0.14em] text-surface-500"
              title={schoolName}
            >
              {schoolName}
            </p>
          </div>

          {/* Nav */}
          <nav className="relative flex-1 overflow-y-auto px-3 pb-2">
            <SectionLabel>Main menu</SectionLabel>
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/dashboard"
                  ? pathname === "/dashboard"
                  : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setSidebarOpen(false)}
                  aria-current={active ? "page" : undefined}
                  className={`group relative flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-bold transition-all cursor-pointer ${
                    active
                      ? "bg-white/[0.09] text-white ring-1 ring-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "text-surface-400 hover:bg-white/[0.05] hover:text-surface-100"
                  }`}
                >
                  {active && (
                    <span className="absolute left-0 inset-y-2 w-[3px] rounded-full bg-primary-400" />
                  )}
                  <span
                    className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors ${
                      active
                        ? "bg-primary-600 text-white shadow-md shadow-primary-950/60"
                        : "bg-white/[0.04] text-surface-400 group-hover:text-white"
                    }`}
                  >
                    <item.icon className="h-4 w-4" />
                  </span>
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}

            <SectionLabel>Stations</SectionLabel>
            {STATIONS.map((station) => {
              const selected = activeStation === station.key;
              return (
                <a
                  key={station.key}
                  href={station.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => markStation(station.key)}
                  className={`group relative flex items-center gap-3 rounded-xl px-2.5 py-2 transition-all cursor-pointer ${
                    selected
                      ? "bg-white/[0.09] text-white ring-1 ring-white/10"
                      : "text-surface-400 hover:bg-white/[0.05] hover:text-surface-100"
                  }`}
                >
                  {selected && (
                    <span className="absolute left-0 inset-y-2 w-[3px] rounded-full bg-emerald-400" />
                  )}
                  <span
                    className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors ${
                      selected
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-white/[0.04] text-surface-400 group-hover:text-white"
                    }`}
                  >
                    <station.icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{station.label}</span>
                    <span
                      className={`block text-[10px] font-semibold ${
                        selected ? "text-emerald-300/90" : "text-surface-500"
                      }`}
                    >
                      {selected ? "Opened" : "Open in new tab"}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-black tabular-nums text-surface-400 transition-colors group-hover:bg-white/10 group-hover:text-white">
                    {IS_DEV ? (
                      station.port
                    ) : (
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    )}
                  </span>
                </a>
              );
            })}
          </nav>

          {/* User */}
          <div className="relative p-3">
            <div className="rounded-2xl bg-white/[0.04] p-2.5 ring-1 ring-white/10">
              <div className="flex items-center gap-2.5">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-primary-500 to-primary-700 text-sm font-black text-white shadow-md shadow-primary-950/60">
                  {(user?.email || "A")[0].toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-bold text-white" title={user?.email}>
                    {user?.email}
                  </p>
                  <p className="flex items-center gap-1 text-[10px] font-semibold text-emerald-400">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Signed in
                  </p>
                </div>
                <button
                  onClick={handleLogout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="p-2 rounded-lg text-surface-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* ─── Main: the white page, with a lit seam against the rail ─── */}
        <div className="relative flex-1 min-w-0 flex flex-col bg-surface-50 lg:rounded-l-[26px] lg:shadow-[-28px_0_60px_-28px_rgba(2,6,23,0.85),inset_1px_0_0_rgba(255,255,255,0.9)]">
          {/* The seam: a lit indigo spine with a white hairline beside it,
              clipped to the panel's rounded corner. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-40 hidden overflow-hidden lg:block lg:rounded-l-[26px]"
          >
            <div className="absolute inset-y-0 left-0 w-[3px] bg-primary-500/60" />
            <div className="absolute inset-y-0 left-[3px] w-px bg-white/80" />
          </div>

          {/* Topbar. Opaque on purpose: a translucent, backdrop-blurred bar
              samples the dark rail beside it and smears a dark band over the
              panel's edge once it sticks. It carries the seam itself so the
              spine stays unbroken while scrolling. */}
          <header className="relative h-16 bg-white border-b border-surface-200/60 flex items-center justify-between gap-2 px-4 sm:px-6 lg:px-8 sticky top-0 z-30 lg:rounded-tl-[26px]">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 hidden w-[3px] bg-primary-500/60 lg:block"
            />
            <div className="flex items-center gap-2 text-surface-500 min-w-0">
              <button
                onClick={() => setSidebarOpen(true)}
                className="p-2 -ml-1 rounded-xl text-surface-600 hover:bg-surface-100 transition-colors lg:hidden shrink-0"
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <ShieldCheck className="w-4 h-4 text-primary-500 shrink-0" />
              <span
                className="text-xs font-bold uppercase tracking-widest truncate"
                title={schoolName}
              >
                {schoolName} — Smart Gate Management
              </span>
            </div>
            <div className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700 shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="hidden sm:inline">System Online</span>
              <span className="sm:hidden">Online</span>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-x-hidden">{children}</main>
        </div>
      </div>
    </ToastProvider>
  );
}
