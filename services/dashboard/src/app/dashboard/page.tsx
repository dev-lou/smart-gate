"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";
import { displayDecision } from "@/lib/decisionText";
import {
  LayoutDashboard,
  Users,
  Activity,
  ShieldCheck,
  ChevronRight,
  ClipboardList,
  Settings,
  Plus,
  CheckCircle2,
  XCircle,
  Wifi,
  WifiOff,
} from "lucide-react";

interface DashboardStats {
  students: number;
  activeStudents: number;
  logsToday: number;
  successRate: string;
  activeGates: number;
  totalGates: number;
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

export default function DashboardPage() {
  const router = useRouter();
  const [stats, setStats] = useState<DashboardStats>({
    students: 0,
    activeStudents: 0,
    logsToday: 0,
    successRate: "—",
    activeGates: 0,
    totalGates: 0,
  });
  const [recentLogs, setRecentLogs] = useState<RecentLog[]>([]);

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

      const today = new Date().toISOString().split("T")[0];

      Promise.all([
        supabase.from("students").select("id", { count: "exact", head: true }),
        supabase
          .from("students")
          .select("id", { count: "exact", head: true })
          .eq("is_active", true),
        supabase
          .from("access_logs")
          .select("success", { count: "exact", head: true })
          .gte("created_at", today),
        supabase.from("access_logs").select("success").gte("created_at", today),
        supabase.from("kiosk_heartbeats").select("updated_at"),
        supabase
          .from("access_logs")
          .select(
            "id, person_name, success, method, failure_reason, reason_code, decision_note, created_at",
          )
          .order("created_at", { ascending: false })
          .limit(6),
      ]).then(([students, activeStudents, logsToday, todaySuccesses, heartbeats, logs]) => {
        const totalLogs = logsToday.count || 0;
        const successLogs = todaySuccesses.data?.filter((l) => l.success).length || 0;
        const now = Date.now();
        const allGates = heartbeats.data ?? [];
        const activeGates = allGates.filter(
          (hb: { updated_at: string }) => now - new Date(hb.updated_at).getTime() < 90_000,
        ).length;
        setStats({
          students: students.count || 0,
          activeStudents: activeStudents.count || 0,
          logsToday: totalLogs,
          successRate: totalLogs > 0 ? `${((successLogs / totalLogs) * 100).toFixed(0)}%` : "—",
          activeGates,
          totalGates: allGates.length,
        });
        setRecentLogs(logs.data ?? []);
      });
    });
  }, [router]);

  function timeAgo(ts: string) {
    const diff = Date.now() - new Date(ts).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  const statCards = [
    {
      label: "Enrolled Students",
      value: stats.students,
      sub: `${stats.activeStudents} active`,
      icon: Users,
      tint: "bg-primary-50 text-primary-600 border-primary-100",
    },
    {
      label: "Access Logs Today",
      value: stats.logsToday,
      sub: "entries recorded",
      icon: Activity,
      tint: "bg-green-50 text-green-600 border-green-100",
    },
    {
      label: "Success Rate",
      value: stats.successRate,
      sub: "grants vs denials",
      icon: ShieldCheck,
      tint: "bg-violet-50 text-violet-600 border-violet-100",
    },
    {
      label: "Kiosks Reporting",
      value: `${stats.activeGates}/${stats.totalGates}`,
      sub: stats.totalGates === 0 ? "no kiosk reporting yet" : "online in the last 15 minutes",
      icon: Wifi,
      tint: "bg-amber-50 text-amber-600 border-amber-100",
    },
  ];

  return (
    <div>
      {/* Header */}
      <div className="page-head">
        <p className="page-kicker">Admin console · Gate 01</p>
        <h1 className="page-title">Campus overview</h1>
        <p className="page-sub">
          Records, reads and station health at a glance.
        </p>
      </div>

      {/* Stats */}
      <div className="mb-8 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {statCards.map((card) => (
          <div key={card.label} className="stat-card">
            <div className="flex items-start justify-between gap-3">
              <p className="stat-label">{card.label}</p>
              <div
                className={`grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border ${card.tint}`}
              >
                <card.icon className="h-4 w-4" />
              </div>
            </div>
            <p className="stat-value mt-4">{card.value}</p>
            <p className="mt-2 text-[11.5px] font-semibold text-surface-400">{card.sub}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        {/* Recent activity */}
        <div className="panel xl:col-span-3">
          <div className="panel-head">
            <Activity className="h-3.5 w-3.5 text-primary-600" />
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
              <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-surface-50 border border-surface-100 flex items-center justify-center">
                <ClipboardList className="w-7 h-7 text-surface-300" />
              </div>
              <p className="font-bold text-surface-900 text-sm">No access activity yet</p>
              <p className="text-surface-500 font-medium text-xs mt-1">
                Grants and denials from the kiosk will appear here as they sync.
              </p>
              <Link
                href="/dashboard/students"
                className="btn-secondary mt-4 inline-flex items-center gap-2 text-sm"
              >
                Enrol a student
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-[#eef2f9]">
              {recentLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-[#f7fafe] sm:px-6"
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      log.success ? "bg-green-50 text-green-600" : "bg-red-50 text-red-500"
                    }`}
                  >
                    {log.success ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <XCircle className="w-4 h-4" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-surface-900 truncate">
                      {log.person_name || "Unknown person"}
                    </p>
                    <p className="text-[11px] font-semibold text-surface-400 uppercase">
                      {log.method} · {displayDecision(log)}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-surface-400 shrink-0">
                    {timeAgo(log.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Quick links */}
        <div className="xl:col-span-2 space-y-4">
          <Link
            href="/dashboard/students"
            className="glass-card p-5 hover:-translate-y-0.5 hover:shadow-md transition-all duration-200 group block"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="w-11 h-11 rounded-xl bg-primary-50 border border-primary-100 flex items-center justify-center">
                <Users className="w-5 h-5 text-primary-600" />
              </div>
              <ChevronRight className="w-4 h-4 text-surface-300 group-hover:text-primary-500 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-bold text-surface-900">Students</p>
            <p className="text-xs font-medium text-surface-500 mt-0.5">
              Enroll, edit, or manage access — {stats.students} profiles
            </p>
          </Link>

          <Link
            href="/dashboard/settings"
            className="glass-card p-5 hover:-translate-y-0.5 hover:shadow-md transition-all duration-200 group block"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="w-11 h-11 rounded-xl bg-surface-100 border border-surface-200 flex items-center justify-center">
                <Settings className="w-5 h-5 text-surface-600" />
              </div>
              <ChevronRight className="w-4 h-4 text-surface-300 group-hover:text-primary-500 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-bold text-surface-900">Settings</p>
            <p className="text-xs font-medium text-surface-500 mt-0.5">
              Recognition threshold, entry policy & sync
            </p>
          </Link>

          <Link
            href="/dashboard/health"
            className="glass-card p-5 hover:-translate-y-0.5 hover:shadow-md transition-all duration-200 group block"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="w-11 h-11 rounded-xl bg-violet-50 border border-violet-100 flex items-center justify-center">
                {stats.activeGates > 0 ? (
                  <Wifi className="w-5 h-5 text-violet-600" />
                ) : (
                  <WifiOff className="w-5 h-5 text-violet-400" />
                )}
              </div>
              <ChevronRight className="w-4 h-4 text-surface-300 group-hover:text-primary-500 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-bold text-surface-900">Kiosk Health</p>
            <p className="text-xs font-medium text-surface-500 mt-0.5">
              {stats.activeGates > 0
                ? `${stats.activeGates} kiosk(s) online — camera and sync status`
                : "No kiosk reporting yet — open the kiosk app to register"}
            </p>
          </Link>

          <Link
            href="/dashboard/logs"
            className="glass-card p-5 hover:-translate-y-0.5 hover:shadow-md transition-all duration-200 group block"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="w-11 h-11 rounded-xl bg-green-50 border border-green-100 flex items-center justify-center">
                <ClipboardList className="w-5 h-5 text-green-600" />
              </div>
              <ChevronRight className="w-4 h-4 text-surface-300 group-hover:text-primary-500 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-bold text-surface-900">Access Logs</p>
            <p className="text-xs font-medium text-surface-500 mt-0.5">
              Every grant and denial, timed
            </p>
          </Link>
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
        <Link
          href="/dashboard/students"
          className="shrink-0 rounded-xl border border-white/15 bg-white px-5 py-2.5 text-center text-[13px] font-bold text-primary-950 transition-colors hover:bg-primary-100"
        >
          Go to Students
        </Link>
      </div>
    </div>
  );
}
