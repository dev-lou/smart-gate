"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";
import { displayDecision } from "@/lib/decisionText";
import { personName } from "@/lib/personName";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Segmented from "@/components/ui/Tabs";
import Switch from "@/components/ui/Switch";
import ActionMenu from "@/components/ui/Menu";
import CountUp from "@/components/ui/CountUp";
import SplitText from "@/components/ui/SplitText";
import {
  Users,
  Activity,
  UserCheck,
  AlertTriangle,
  ChevronRight,
  ClipboardList,
  Settings,
  Plus,
  Wifi,
  WifiOff,
  RefreshCw,
  MoreHorizontal,
  Copy,
  ArrowUpRight,
} from "lucide-react";

interface DashboardStats {
  students: number;
  activeStudents: number;
  logsInRange: number;
  activeGates: number;
  totalGates: number;
  /** The freshest kiosk report: healthy, camera or sync trouble, or no report. */
  kioskHealth: "healthy" | "attention" | "offline";
  /** Seconds since the freshest kiosk report, for the card note. */
  kioskAge: number | null;
  /** Distinct people granted entry since midnight. */
  enteredToday: number;
  enteredStudents: number;
  enteredGuests: number;
}

interface RecentLog {
  id: string;
  person_name: string | null;
  success: boolean;
  method: string;
  failure_reason: string | null;
  reason_code: string | null;
  decision_note: string | null;
  created_at: string;
}

const EMPTY_STATS: DashboardStats = {
  students: 0,
  activeStudents: 0,
  logsInRange: 0,
  activeGates: 0,
  totalGates: 0,
  kioskHealth: "offline",
  kioskAge: null,
  enteredToday: 0,
  enteredStudents: 0,
  enteredGuests: 0,
};

const RANGES = [
  { value: "today", label: "Today", hours: 0, sub: "since midnight" },
  { value: "week", label: "7 days", hours: 168, sub: "last 7 days" },
  { value: "month", label: "30 days", hours: 720, sub: "last 30 days" },
] as const;

type RangeKey = (typeof RANGES)[number]["value"];

/** The first moment of the chosen range, in ISO form. */
function rangeStart(range: RangeKey): string {
  const now = new Date();
  if (range === "today") {
    now.setHours(0, 0, 0, 0);
    return now.toISOString();
  }
  const hours = range === "week" ? 168 : 720;
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

function timeAgo(ts: string) {
  const mins = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One word for how the person was read. */
function methodLabel(method: string | null): string {
  const value = (method || "").toLowerCase();
  if (value.includes("face")) return "Face";
  if (value.includes("qr")) return "QR";
  if (value.includes("id")) return "School ID";
  return method ? method : "Read";
}

interface Bucket {
  label: string;
  count: number;
  tick: boolean;
}

/** "3 PM" — a reader should never have to guess am or pm. */
function hourLabel(hour: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const clock = hour % 12 === 0 ? 12 : hour % 12;
  return `${clock} ${suffix}`;
}

/** Reads grouped for the chart: an hour for today, a day for a longer range. */
function buildBuckets(rows: { created_at: string }[], range: RangeKey): Bucket[] {
  const now = new Date();

  if (range === "today") {
    const buckets: Bucket[] = Array.from({ length: 24 }, (_, hour) => ({
      label: hourLabel(hour),
      count: 0,
      tick: hour % 6 === 0,
    }));
    for (const row of rows) {
      const hour = new Date(row.created_at).getHours();
      if (buckets[hour]) buckets[hour].count += 1;
    }
    return buckets;
  }

  const days = range === "week" ? 7 : 30;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);

  const buckets: Bucket[] = [];
  for (let back = days - 1; back >= 0; back--) {
    const day = new Date(startOfToday);
    day.setDate(day.getDate() - back);
    buckets.push({
      label: day.toLocaleDateString(undefined, { month: "numeric", day: "numeric" }),
      count: 0,
      tick: days === 7 || back % 7 === 0,
    });
  }

  for (const row of rows) {
    const day = new Date(row.created_at);
    day.setHours(0, 0, 0, 0);
    const daysAgo = Math.round((startOfToday.getTime() - day.getTime()) / 86_400_000);
    const index = days - 1 - daysAgo;
    if (index >= 0 && index < days) buckets[index].count += 1;
  }
  return buckets;
}

export default function DashboardPage() {
  const router = useRouter();
  const { pushToast } = useToast();
  const [stats, setStats] = useState<DashboardStats>(EMPTY_STATS);
  const [recentLogs, setRecentLogs] = useState<RecentLog[]>([]);
  const [range, setRange] = useState<RangeKey>("today");
  const [live, setLive] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [buckets, setBuckets] = useState<Bucket[]>([]);

  const rangeMeta = RANGES.find((r) => r.value === range) ?? RANGES[0];

  const load = useCallback(
    async (isRefresh = false) => {
      const supabase = getSupabase();
      if (!supabase) {
        router.push("/login");
        return;
      }
      if (isRefresh) setRefreshing(true);
      const since = rangeStart(range);

      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);

      const [students, activeStudents, logsInRange, rangeRows, heartbeats, logs, todayRows] =
        await Promise.all([
          supabase.from("students").select("id", { count: "exact", head: true }),
          supabase
            .from("students")
            .select("id", { count: "exact", head: true })
            .eq("is_active", true),
          supabase
            .from("access_logs")
            .select("id", { count: "exact", head: true })
            .gte("created_at", since),
          supabase.from("access_logs").select("success, created_at").gte("created_at", since),
          supabase
            .from("kiosk_heartbeats")
            .select("updated_at, camera_ok, last_error"),
          supabase
            .from("access_logs")
            .select(
              "id, person_name, success, method, failure_reason, reason_code, decision_note, created_at",
            )
            .order("created_at", { ascending: false })
            .limit(6),
          supabase
            .from("access_logs")
            .select("person_name, person_type, direction")
            .gte("device_timestamp", startOfToday.toISOString())
            .eq("success", true)
            .limit(1000),
        ]);

      const total = logsInRange.count || 0;
      const now = Date.now();
      const gates = (heartbeats.data ?? []) as {
        updated_at: string;
        camera_ok: boolean | null;
        last_error: string | null;
      }[];

      // The freshest report is the live kiosk. It is healthy when it arrived
      // inside the 90 s window, the camera is ready and it holds no error.
      const freshest = gates.reduce<(typeof gates)[number] | null>(
        (best, hb) => (!best || new Date(hb.updated_at) > new Date(best.updated_at) ? hb : best),
        null,
      );
      const ageMs = freshest ? now - new Date(freshest.updated_at).getTime() : null;
      const fresh = ageMs !== null && ageMs < 90_000;
      const kioskHealth: DashboardStats["kioskHealth"] = !fresh
        ? "offline"
        : freshest?.camera_ok === false || freshest?.last_error
          ? "attention"
          : "healthy";

      const enteredAll = new Set<string>();
      const enteredStudents = new Set<string>();
      const enteredGuests = new Set<string>();
      for (const row of (todayRows.data ?? []) as {
        person_name: string | null;
        person_type: string | null;
        direction: string | null;
      }[]) {
        // A time out from the exit kiosk is not an arrival.
        const direction = (row.direction || "").trim().toLowerCase();
        if (direction === "out" || direction === "exit") continue;
        const key = (row.person_name || "unknown").toLowerCase();
        enteredAll.add(key);
        if ((row.person_type || "") === "guest") enteredGuests.add(key);
        else enteredStudents.add(key);
      }

      setStats({
        students: students.count || 0,
        activeStudents: activeStudents.count || 0,
        logsInRange: total,
        activeGates: gates.filter((hb) => now - new Date(hb.updated_at).getTime() < 90_000)
          .length,
        totalGates: gates.length,
        kioskHealth,
        kioskAge: ageMs === null ? null : Math.max(0, Math.round(ageMs / 1000)),
        enteredToday: enteredAll.size,
        enteredStudents: enteredStudents.size,
        enteredGuests: enteredGuests.size,
      });
      setRecentLogs(logs.data ?? []);
      setBuckets(buildBuckets((rangeRows.data ?? []) as { created_at: string }[], range));
      setUpdatedAt(new Date());
      setRefreshing(false);
    },
    [range, router],
  );

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      router.push("/login");
      return;
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) {
        router.push("/login");
        return;
      }
      void load();
    });
    // The range drives a new query; the session check runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  // Live mode: re-read every 20 s so a gate that reports shows up without a
  // reload. Off means the page holds still until someone asks for new data.
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => void load(true), 20_000);
    return () => window.clearInterval(id);
  }, [live, load]);

  async function copySummary() {
    const text = [
      `Smart Gate — ${rangeMeta.label}`,
      `Students: ${stats.students} (${stats.activeStudents} active)`,
      `Reads: ${stats.logsInRange}`,
      `Entered today: ${stats.enteredToday} (${stats.enteredStudents} students, ${stats.enteredGuests} guests)`,
      `Kiosk health: ${stats.kioskHealth}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      pushToast("success", "Summary copied");
    } catch {
      pushToast("error", "The browser blocked the copy");
    }
  }

  /** A small line for the corner of a card. It reads the real counts. */
  const sparkPoints = (values: number[]) => {
    const top = Math.max(...values, 1);
    const step = 100 / Math.max(values.length - 1, 1);
    return values
      .map((value, i) => `${(i * step).toFixed(1)},${(34 - (value / top) * 32).toFixed(1)}`)
      .join(" ");
  };

  const cards = [
    {
      label: "Enrolled students",
      value: <CountUp value={stats.students} />,
      sub: `${stats.activeStudents} active`,
      icon: Users,
      tone: "navy" as const,
    },
    {
      label: `Reads · ${rangeMeta.label.toLowerCase()}`,
      value: <CountUp value={stats.logsInRange} />,
      sub: rangeMeta.sub,
      icon: Activity,
      tone: "blue" as const,
      spark: buckets.map((bucket) => bucket.count),
    },
    {
      label: "Entered today",
      value: <CountUp value={stats.enteredToday} />,
      sub:
        stats.enteredToday === 0
          ? "no entry since midnight"
          : `${stats.enteredStudents} students · ${stats.enteredGuests} guests`,
      icon: UserCheck,
      tone: "green" as const,
    },
    {
      label: "Kiosk health",
      value:
        stats.kioskHealth === "healthy"
          ? "Healthy"
          : stats.kioskHealth === "attention"
            ? "Check"
            : "Offline",
      sub:
        stats.kioskHealth === "healthy"
          ? `camera and sync OK · reported ${stats.kioskAge ?? 0} s ago`
          : stats.kioskHealth === "attention"
            ? "reporting · camera or sync needs a look"
            : "no report in the last 90 seconds",
      icon:
        stats.kioskHealth === "offline"
          ? WifiOff
          : stats.kioskHealth === "attention"
            ? AlertTriangle
            : Wifi,
      tone:
        stats.kioskHealth === "healthy"
          ? ("green" as const)
          : stats.kioskHealth === "attention"
            ? ("navy" as const)
            : ("slate" as const),
      live: stats.kioskHealth === "healthy",
    },
  ];

  const peak = buckets.reduce<Bucket>(
    (best, bucket) => (bucket.count > best.count ? bucket : best),
    { label: "", count: 0, tick: false },
  );

  return (
    <div>
      <div className="page-head">
        <p className="page-kicker">Admin console · Gate 01</p>
        <SplitText as="h1" className="page-title" text="Campus overview" />
        <p className="page-sub">Records, reads and station health at a glance.</p>
      </div>

      {/* One control bar: the range, the live switch and the row menu. */}
      <div className="mb-6 flex flex-wrap items-center gap-2.5">
        <Segmented
          value={range}
          onValueChange={(next) => setRange(next as RangeKey)}
          items={RANGES.map((r) => ({ value: r.value, label: r.label }))}
          ariaLabel="Time range"
        />
        <span title="Read the gate again every 20 seconds">
          <Switch inline checked={live} onCheckedChange={setLive} label="Auto-refresh" />
        </span>
        <span className="ml-auto flex items-center gap-2.5">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {updatedAt
              ? `Updated ${updatedAt.toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}`
              : "Reading…"}
          </span>
          <ActionMenu
            triggerLabel="More actions"
            trigger={<MoreHorizontal className="h-4 w-4" />}
            items={[
              { label: "Refresh now", icon: <RefreshCw className="h-4 w-4" />, onSelect: () => void load(true) },
              { label: "Copy summary", icon: <Copy className="h-4 w-4" />, onSelect: () => void copySummary() },
              {
                label: "Open access logs",
                icon: <ArrowUpRight className="h-4 w-4" />,
                onSelect: () => router.push("/dashboard/logs"),
              },
            ]}
          />
        </span>
      </div>

      {/* Stats */}
      <div className="mb-8 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="stat-card">
            <div className="flex items-start justify-between gap-3">
              <p className="stat-label">{card.label}</p>
              <span className={`stat-mark is-${card.tone}`}>
                <card.icon className="h-[18px] w-[18px]" />
              </span>
            </div>
            <p className="stat-value mt-4">{card.value}</p>
            <p className="stat-sub mt-2">{card.sub}</p>
            {"spark" in card && card.spark && card.spark.some((n) => n > 0) ? (
              <svg
                className="stat-spark"
                viewBox="0 0 100 36"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <polyline points={sparkPoints(card.spark)} />
              </svg>
            ) : null}
          </div>
        ))}
      </div>

      {/* The one chart the system earns from real data. */}
      <section className="panel mb-6">
        <div className="panel-head">
          <Activity className="h-3.5 w-3.5 text-slate-400" />
          <h2 className="panel-title">Reads over time</h2>
          <p className="panel-note">
            {peak.count > 0
              ? `Busiest ${peak.label} · ${peak.count} reads`
              : "No reads in this range"}
          </p>
        </div>
        {peak.count === 0 ? (
          <p className="px-5 py-7 text-[13px] font-medium text-slate-500 sm:px-6">
            No reads in this range yet. Each read at the gate appears here in the hour it
            happened.
          </p>
        ) : (
        <div className="chart">
          <div className="chart-plot">
            {[0, 1, 2, 3].map((line) => (
              <span key={line} className="chart-grid" style={{ bottom: `${line * 25}%` }} />
            ))}
            {buckets.map((bucket, index) => (
              <span
                key={`${bucket.label}-${index}`}
                className="chart-col"
                title={`${bucket.label} — ${bucket.count} ${bucket.count === 1 ? "read" : "reads"}`}
              >
                {bucket.count > 0 && <span className="chart-value">{bucket.count}</span>}
                <span
                  className={`chart-bar${bucket.count > 0 ? " is-on" : ""}${
                    peak.count > 0 && bucket.count === peak.count ? " is-peak" : ""
                  }`}
                  style={{
                    height:
                      bucket.count > 0 && peak.count > 0
                        ? `${Math.max(10, Math.round((bucket.count / peak.count) * 100))}%`
                        : "2px",
                  }}
                />
              </span>
            ))}
          </div>
          <div className="chart-axis">
            {buckets.map((bucket, index) => (
              <span key={`${bucket.label}-axis-${index}`} className="chart-tick">
                {bucket.tick ? bucket.label : ""}
              </span>
            ))}
          </div>
        </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
        {/* Recent activity */}
        <div className="panel xl:col-span-3" data-assist="recent-activity">
          <div className="panel-head">
            <Activity className="h-3.5 w-3.5 text-slate-400" />
            <h2 className="panel-title">Recent access activity</h2>
            <Link
              href="/dashboard/logs"
              className="ml-auto flex items-center gap-1 text-[11px] font-bold text-primary-700 transition-colors hover:text-primary-500"
            >
              View all
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {recentLogs.length === 0 ? (
            <div className="p-12 text-center">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-surface-100 bg-surface-50">
                <ClipboardList className="h-7 w-7 text-surface-300" />
              </div>
              <p className="text-sm font-bold text-surface-900">No access activity yet</p>
              <p className="mt-1 text-xs font-medium text-surface-500">
                Grants and denials from the kiosk appear here as they sync.
              </p>
              <Link href="/dashboard/students" className="mt-4 inline-flex">
                <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />}>
                  Enrol a student
                </Button>
              </Link>
            </div>
          ) : (
            <ul>
              {recentLogs.map((log) => (
                <li key={log.id} className="log-row">
                  <span className={`log-dot${log.success ? "" : " is-no"}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="log-name block">{personName(log.person_name)}</span>
                    <span className="log-meta block">
                      {methodLabel(log.method)} · {displayDecision(log)}
                    </span>
                  </span>
                  <span className="log-time">{timeAgo(log.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Quick links */}
        <div className="space-y-4 xl:col-span-2">
          {[
            {
              href: "/dashboard/students",
              title: "People",
              body: `Students and guests — ${stats.students} student profiles`,
              icon: Users,
              tone: "navy",
            },
            {
              href: "/dashboard/settings",
              title: "Settings",
              body: "Recognition threshold, entry policy & sync",
              icon: Settings,
              tone: "slate",
            },
            {
              href: "/dashboard/health",
              title: "Kiosk Health",
              body:
                stats.activeGates > 0
                  ? `${stats.activeGates} kiosk(s) online — camera and sync status`
                  : "No kiosk reporting yet — open the kiosk app to register",
              icon: stats.activeGates > 0 ? Wifi : WifiOff,
              tone: "blue",
            },
            {
              href: "/dashboard/logs",
              title: "Access Logs",
              body: "Every grant and denial, timed",
              icon: ClipboardList,
              tone: "green",
            },
          ].map((link) => (
            <Link key={link.href} href={link.href} className="quick-link">
              <span className={`stat-mark is-${link.tone}`}>
                <link.icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="quick-link-title">{link.title}</span>
                <span className="mt-0.5 block text-xs font-medium leading-relaxed text-surface-500">
                  {link.body}
                </span>
              </span>
              <ChevronRight className="quick-link-arrow h-4 w-4" />
            </Link>
          ))}
        </div>
      </div>

      {/* Quick action banner */}
      <div className="mt-8 flex flex-col justify-between gap-5 rounded-[18px] border border-[#123a82] bg-primary-950 p-6 sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] border border-white/15 bg-white/[0.07]">
            <Plus className="h-5 w-5 text-white" />
          </div>
          <div>
            <p className="display-serif text-[19px] font-semibold text-white">
              Need to enrol a student?
            </p>
            <p className="mt-0.5 text-[13px] font-medium text-primary-200/80">
              Same three steps as the Guard Station — photos, details, review.
            </p>
          </div>
        </div>
        <Link href="/dashboard/students" className="shrink-0">
          <Button
            variant="secondary"
            className="!border-white/20 !bg-white !text-primary-950 hover:!bg-primary-100"
            icon={<ChevronRight className="h-4 w-4" />}
            iconRight
          >
            Go to Students
          </Button>
        </Link>
      </div>

      {refreshing && <span className="sr-only">Refreshing the overview</span>}
    </div>
  );
}
