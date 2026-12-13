"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import { Skeleton } from "@/components/Skeleton";
import Button from "@/components/ui/Button";
import SplitText from "@/components/ui/SplitText";
import {
  Activity,
  RefreshCw,
  Wifi,
  AlertTriangle,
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

/**
 * The two gates of this campus. Each one always gets a card, online or not.
 * `url` is the deployed kiosk app behind that gate: the page pings it, so a
 * gate is only healthy when its tablet reports AND its site answers.
 */
const GATES = [
  {
    id: "gate-01",
    name: "Gate 01",
    duty: "Time in",
    url: "https://smart-gate-kiosk.vercel.app",
  },
  {
    id: "gate-02",
    name: "Gate 02 · Exit",
    duty: "Time out",
    url: "https://smart-gate-kiosk-2.vercel.app",
  },
];

/** A kiosk is OFFLINE when it hasn't reported within this window. */
const OFFLINE_AFTER_MS = 90_000;
const POLL_INTERVAL_MS = 15_000;
/** The deployed links change only when a deploy lands, so a minute is enough. */
const SITE_POLL_INTERVAL_MS = 60_000;

/** What the page knows about one deployed kiosk link. */
type SiteState = {
  state: "checking" | "up" | "down";
  ms: number | null;
};

/**
 * Ask a deployed kiosk if it answers. The request is `no-cors`, so the browser
 * hides the response body; it still fails when the host cannot be reached, and
 * that is the only fact this page needs.
 */
async function pingSite(url: string): Promise<{ up: boolean; ms: number }> {
  const started = performance.now();
  try {
    await fetch(url, {
      method: "GET",
      mode: "no-cors",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    return { up: true, ms: Math.round(performance.now() - started) };
  } catch {
    return { up: false, ms: Math.round(performance.now() - started) };
  }
}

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
  /** One entry per gate id: does its deployed kiosk answer? */
  const [sites, setSites] = useState<Record<string, SiteState>>({});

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

  /** Ping both deployed kiosk links and keep the answer per gate. */
  const checkSites = useCallback(async () => {
    const results = await Promise.all(
      GATES.map(async (gate) => {
        const ping = await pingSite(gate.url);
        return [gate.id, { state: ping.up ? "up" : "down", ms: ping.ms } as SiteState] as const;
      }),
    );
    setSites(Object.fromEntries(results));
  }, []);

  useEffect(() => {
    if (!authReady) return;
    void checkSites();
    const sitePoll = window.setInterval(() => void checkSites(), SITE_POLL_INTERVAL_MS);
    return () => window.clearInterval(sitePoll);
  }, [authReady, checkSites]);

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

  // Two kiosks report now: gate-01 times people in, gate-02 times them out.
  // Both always show a card. A gate that has sent no heartbeat at all still
  // gets one, marked never reported, so the page never hides a gate.
  const live = heartbeats.filter((hb) => isOnline(hb, now));
  const latest = live.length > 0 ? live[0] : null;
  const byId = new Map(heartbeats.map((hb) => [hb.kiosk_id, hb]));
  const gates = GATES.map((gate) => {
    const hb = byId.get(gate.id) ?? null;
    return { gate, hb, online: hb ? isOnline(hb, now) : false };
  });
  const extras = heartbeats.filter((hb) => !GATES.some((gate) => gate.id === hb.kiosk_id));

  /** One list of health rows per kiosk. Healthy means camera live and no error. */
  const rowsOf = (hb: Heartbeat, site: SiteState | undefined) => [
    {
      label: "Deployed site",
      value:
        site?.state === "up"
          ? `Answers · ${site.ms} ms`
          : site?.state === "down"
            ? "No answer"
            : "Checking…",
      tone: site?.state === "up" ? "ok" : site?.state === "down" ? "no" : "plain",
    },
    {
      label: "Camera",
      value: hb.camera_ok ? "Live" : "Not working",
      tone: hb.camera_ok ? "ok" : "no",
    },
    { label: "Profiles on the tablet", value: String(hb.students_count), tone: "plain" },
    {
      label: "Logs waiting to upload",
      value: String(hb.unsynced_logs),
      tone: hb.unsynced_logs > 0 ? "warn" : "plain",
    },
    { label: "Last sync", value: hb.last_sync ? lastSeen(hb.last_sync) : "Never", tone: "plain" },
    { label: "Heartbeat", value: lastSeen(hb.updated_at), tone: "plain" },
    ...(hb.fps !== null
      ? [{ label: "Frame rate", value: `${Math.round(hb.fps)} fps`, tone: "plain" }]
      : []),
  ];

  /** What a gate shows before it has ever sent a heartbeat. */
  const noReportRows = (site: SiteState | undefined) => [
    {
      label: "Deployed site",
      value:
        site?.state === "up"
          ? `Answers · ${site.ms} ms`
          : site?.state === "down"
            ? "No answer"
            : "Checking…",
      tone: site?.state === "up" ? "ok" : site?.state === "down" ? "no" : "plain",
    },
    { label: "Camera", value: "—", tone: "plain" },
    { label: "Profiles on the tablet", value: "—", tone: "plain" },
    { label: "Logs waiting to upload", value: "—", tone: "plain" },
    { label: "Last sync", value: "Never", tone: "plain" },
    { label: "Heartbeat", value: "Never", tone: "plain" },
  ];

  return (
    <div>
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">Station health</p>
          <SplitText as="h1" className="page-title" text="Kiosk health" />
          <p className="page-sub">
            The tablets report every 60 seconds. This page reads every 15 and pings both deployed
            kiosk links every minute.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {latest ? `Checked ${secondsAgo(now, latest.updated_at)} s ago` : "No report yet"}
          </span>
          <span data-assist="health-refresh" className="inline-flex rounded-xl">
            <Button
              variant="secondary"
              icon={<RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />}
              onClick={() => void loadHeartbeats(true)}
              disabled={refreshing}
            >
              Refresh
            </Button>
          </span>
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
      ) : (
        <div className="grid gap-6">
          {gates.map(({ gate, hb, online }) => {
            const site = sites[gate.id];
            // A gate that is not checked yet leans on its heartbeat alone.
            const siteUp = site ? site.state === "up" : true;
            const healthy = !!hb && online && hb.camera_ok && !hb.last_error && siteUp;
            return (
              <section className="panel" key={gate.id}>
                <div className="panel-head">
                  <Wifi className="h-3.5 w-3.5 text-primary-600" />
                  <h2 className="panel-title">{hb?.kiosk_name || gate.name}</h2>
                  <p className="panel-note">{gate.id}</p>
                </div>

                <div className="flex flex-wrap items-center gap-4 border-b border-[#eef2f9] px-5 py-5 sm:px-6">
                  <span
                    className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl border ${
                      online
                        ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                        : "border-[#e3eaf5] bg-[#f8fafd] text-slate-400"
                    }`}
                  >
                    {online ? <Wifi className="h-5 w-5" /> : <Clock3 className="h-5 w-5" />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[15px] font-bold text-slate-900">
                      {online ? "Reporting now" : hb ? "Not reporting" : "Never reported"}
                    </p>
                    <p className="font-mono text-[11px] font-medium text-slate-400">
                      {gate.duty}
                      {hb && !online ? ` · ${lastSeen(hb.updated_at)}` : ""}
                    </p>
                  </div>
                  <span
                    className="state-badge ml-auto"
                    data-tone={healthy ? "on" : online ? "warn" : "off"}
                  >
                    <i />
                    {healthy ? "Healthy" : online ? "Check" : "Offline"}
                  </span>
                </div>

                <dl className="px-5 sm:px-6">
                  {(hb ? rowsOf(hb, site) : noReportRows(site)).map((row) => (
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

                {hb?.last_error && (
                  <div className="m-5 flex items-start gap-2 rounded-lg border-l-2 border-[#c8a45c] bg-[#fdf9f0] px-3.5 py-2.5 text-[12px] font-medium text-[#6b5220] sm:mx-6">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Last error: {hb.last_error}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {extras.length > 0 && (
        <section className="mt-6 panel">
          <div className="panel-head">
            <Activity className="h-3.5 w-3.5 text-slate-500" />
            <h2 className="panel-title">
              {extras.length} other tablet{extras.length === 1 ? "" : "s"}
            </h2>
            <p className="panel-note">Not one of the two gates</p>
          </div>
          <div className="px-5 py-2 sm:px-6">
            <p className="py-3 text-[12.5px] font-medium leading-relaxed text-slate-500">
              A leftover row from a test browser shows here. The two gates above always keep their
              card.
            </p>
            {extras.map((hb) => (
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
