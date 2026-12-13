"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import { Skeleton } from "@/components/Skeleton";
import Button from "@/components/ui/Button";
import SplitText from "@/components/ui/SplitText";
import {
  Activity,
  Camera,
  RefreshCw,
  Wifi,
  WifiOff,
  AlertTriangle,
  MonitorSmartphone,
  Clock3,
} from "lucide-react";

interface Heartbeat {
  kiosk_id: string;
  kiosk_name: string | null;
  camera_ok: boolean;
  students_count: number;
  unsynced_logs: number;
  last_sync: string | null;
  fps: number | null;
  last_error: string | null;
  updated_at: string;
}

/** A kiosk is OFFLINE when it hasn't reported within this window. */
const OFFLINE_AFTER_MS = 90_000;
const POLL_INTERVAL_MS = 15_000;

function isOnline(hb: Heartbeat, now: number): boolean {
  return now - new Date(hb.updated_at).getTime() < OFFLINE_AFTER_MS;
}

function lastSeen(ts: string): string {
  const mins = Math.floor((Date.now() - new Date(ts).getTime()) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ts).toLocaleDateString();
}

function secondsAgo(now: number, ts: string): number {
  return Math.max(0, Math.round((now - new Date(ts).getTime()) / 1000));
}

export default function HealthPage() {
  const router = useRouter();
  const [heartbeats, setHeartbeats] = useState<Heartbeat[]>([]);
  const [loading, setLoading] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      router.push("/login");
      return;
    }

    supabase.auth.getSession().then(({ data: { session }, error: sessionError }) => {
      if (sessionError) setError(sessionError.message);
      if (!session) {
        router.push("/login");
        return;
      }
      setAuthReady(true);
    });
  }, [router]);

  const loadHeartbeats = useCallback(async (isRefresh = false) => {
    const supabase = getSupabase();
    if (!supabase) return;
    if (isRefresh) setRefreshing(true);
    setError("");

    const { data, error: queryError } = await supabase
      .from("kiosk_heartbeats")
      .select("*")
      .order("updated_at", { ascending: false });

    if (queryError) {
      setError(queryError.message);
    } else {
      setHeartbeats(data ?? []);
    }
    setNow(Date.now());
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (!authReady) return;
    void loadHeartbeats();

    // The page stays current on its own; the clock drives "just now".
    const poll = window.setInterval(() => {
      setNow(Date.now());
      void loadHeartbeats();
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(poll);
  }, [authReady, loadHeartbeats]);

  // Single-kiosk deployment: the freshest heartbeat IS the kiosk. Anything
  // older is a leftover row from a previous install or test browser.
  const live = heartbeats.length > 0 ? heartbeats[0] : null;
  const stale = heartbeats.length > 1 ? heartbeats.slice(1) : [];
  const online = live ? isOnline(live, now) : false;

  const rows = live
    ? [
        {
          label: "Camera",
          value: live.camera_ok ? "Live" : "Not working",
          tone: live.camera_ok ? "ok" : "no",
        },
        { label: "Profiles on the tablet", value: String(live.students_count), tone: "plain" },
        {
          label: "Logs waiting to upload",
          value: String(live.unsynced_logs),
          tone: live.unsynced_logs > 0 ? "warn" : "plain",
        },
        {
          label: "Last sync",
          value: live.last_sync ? lastSeen(live.last_sync) : "Never",
          tone: "plain",
        },
        { label: "Heartbeat", value: lastSeen(live.updated_at), tone: "plain" },
        ...(live.fps !== null
          ? [{ label: "Frame rate", value: `${Math.round(live.fps)} fps`, tone: "plain" }]
          : []),
      ]
    : [];

  return (
    <div>
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">Station health</p>
          <SplitText as="h1" className="page-title" text="Kiosk health" />
          <p className="page-sub">
            The Gate 01 tablet reports every 60 seconds. This page reads every 15.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {live ? `Checked ${secondsAgo(now, live.updated_at)} s ago` : "No report yet"}
          </span>
          <Button
            variant="secondary"
            icon={<RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />}
            onClick={() => void loadHeartbeats(true)}
            disabled={refreshing}
          >
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-6 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] font-semibold text-red-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {loading ? (
        <div className="panel p-6" role="status" aria-label="Loading the kiosk">
          <div className="flex items-center gap-4">
            <Skeleton className="h-11 w-11 shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-32 rounded-full" />
              <Skeleton className="h-3 w-20 rounded-full" />
            </div>
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-4 w-40 rounded-full" />
            ))}
          </div>
        </div>
      ) : !live ? (
        <div className="panel flex flex-col items-center px-6 py-16 text-center">
          <span className="mb-4 grid h-14 w-14 place-items-center rounded-2xl border border-[#e3eaf5] bg-[#f8fafd]">
            <MonitorSmartphone className="h-6 w-6 text-slate-400" />
          </span>
          <h2 className="text-[16px] font-bold text-slate-900">No kiosk has reported yet</h2>
          <p className="mt-1.5 max-w-md text-[13px] font-medium leading-relaxed text-slate-500">
            Open the kiosk app once with internet. The tablet then writes a heartbeat every minute,
            and this page shows its camera, its queue and its last sync.
          </p>
        </div>
      ) : (
        <section className="panel">
          <div className="panel-head">
            <Wifi className="h-3.5 w-3.5 text-primary-600" />
            <h2 className="panel-title">Gate 01 · Main entrance</h2>
            <p className="panel-note">Single-kiosk deployment</p>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-b border-[#eef2f9] px-5 py-5 sm:px-6">
            <span
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl border ${
                online
                  ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                  : "border-red-100 bg-red-50 text-red-600"
              }`}
            >
              {online ? <Wifi className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
            </span>
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-slate-900">
                {live.kiosk_name || "Gate 01 kiosk"}
              </p>
              <p className="font-mono text-[11px] font-medium text-slate-400">{live.kiosk_id}</p>
            </div>
            <span className="state-badge ml-auto" data-tone={online ? "on" : "off"}>
              <i />
              {online ? "Online" : "Offline"}
            </span>
          </div>

          <dl className="px-5 sm:px-6">
            {rows.map((row) => (
              <div
                key={row.label}
                className="flex items-baseline justify-between gap-4 border-b border-[#f1f5fb] py-3 last:border-0"
              >
                <dt className="text-[12.5px] font-semibold text-slate-500">{row.label}</dt>
                <dd
                  className={`font-mono text-[12px] font-semibold tabular-nums ${
                    row.tone === "ok"
                      ? "text-emerald-700"
                      : row.tone === "no"
                        ? "text-red-600"
                        : row.tone === "warn"
                          ? "text-amber-700"
                          : "text-slate-800"
                  }`}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>

          {live.last_error && (
            <div className="m-5 flex items-start gap-2 rounded-lg border-l-2 border-[#c8a45c] bg-[#fdf9f0] px-3.5 py-2.5 text-[12px] font-medium text-[#6b5220] sm:mx-6">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Last error: {live.last_error}
            </div>
          )}
        </section>
      )}

      {stale.length > 0 && (
        <section className="mt-6 panel">
          <div className="panel-head">
            <Activity className="h-3.5 w-3.5 text-slate-500" />
            <h2 className="panel-title">
              {stale.length} older record{stale.length === 1 ? "" : "s"}
            </h2>
            <p className="panel-note">Not live kiosks</p>
          </div>
          <div className="px-5 py-2 sm:px-6">
            <p className="py-3 text-[12.5px] font-medium leading-relaxed text-slate-500">
              Leftover rows from a previous install or a test browser. The card above is the real
              kiosk. To clear them, run this in Supabase:{" "}
              <code className="rounded bg-[#f2f6fc] px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                delete from kiosk_heartbeats where kiosk_id != &apos;gate-01&apos;
              </code>
            </p>
            {stale.map((hb) => (
              <div
                key={hb.kiosk_id}
                className="flex items-center justify-between gap-3 border-t border-[#f1f5fb] py-3"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Clock3 className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                  <span className="truncate text-[13px] font-bold text-slate-700">
                    {hb.kiosk_name || "Unnamed"}
                  </span>
                  <span className="truncate font-mono text-[11px] text-slate-400">
                    {hb.kiosk_id}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10.5px] font-medium text-slate-400">
                  {lastSeen(hb.updated_at)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
