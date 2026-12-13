"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import { TableSkeleton } from "@/components/Skeleton";
import {
  CheckCircle2,
  ClipboardList,
  RefreshCw,
  XCircle,
  SearchX,
  FileDown,
  Download,
  FileText,
  Search,
  X,
  Clock3,
} from "lucide-react";
import {
  collapseRepeats,
  formatRelative,
  formatScanTime,
  type AccessLogLike,
} from "@/lib/attendance";
import { displayDecision } from "@/lib/decisionText";
import { personName } from "@/lib/personName";
import Button from "@/components/ui/Button";
import SplitText from "@/components/ui/SplitText";
import Select from "@/components/ui/Select";
import Segmented from "@/components/ui/Tabs";
import Pagination from "@/components/ui/Pagination";

/** Ten rows a page: enough to read at a glance, short enough to scan. */
const PAGE_SIZE = 10;

/** The decision chip on the filter row. */
type Decision = "all" | "granted" | "denied";

interface AccessLog {
  id: string;
  person_name: string | null;
  person_type: string | null;
  method: string;
  success: boolean;
  confidence: number | null;
  failure_reason: string | null;
  reason_code: string | null;
  decision_note: string | null;
  gate_state: string | null;
  direction: string | null;
  device_timestamp: string;
  created_at: string;
}

/** A read is a time out when the exit kiosk (gate 02) wrote it. */
function isTimeOut(direction: string | null | undefined): boolean {
  const value = (direction || "").trim().toLowerCase();
  return value === "out" || value === "exit";
}

/** The direction in the words a reader expects. Old rows say "entry". */
function directionLabel(direction: string | null | undefined): string {
  return isTimeOut(direction) ? "Time out" : "Time in";
}

export default function LogsPage() {
  const router = useRouter();
  const [logs, setLogs] = useState<AccessLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [error, setError] = useState("");
  const RANGES = [
    { value: "1h", label: "Last hour" },
    { value: "24h", label: "Last 24 hours" },
    { value: "7d", label: "Last 7 days" },
    { value: "30d", label: "Last 30 days" },
    { value: "day", label: "Pick a day" },
    { value: "month", label: "Pick a month" },
  ] as const;
  type RangeMode = (typeof RANGES)[number]["value"];
  const [rangeMode, setRangeMode] = useState<RangeMode>("24h");
  /** "YYYY-MM-DD" for the picked day, and "YYYY-MM" for the picked month. */
  const [pickDay, setPickDay] = useState("");
  const [pickMonth, setPickMonth] = useState("");

  // Fill the two pickers on the first client render, so the server and the
  // browser start from the same markup.
  useEffect(() => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    setPickDay((v) => v || today);
    setPickMonth((v) => v || today.slice(0, 7));
  }, []);
  const [search, setSearch] = useState("");
  /** Every row, or only the grants, or only the denials. */
  const [decision, setDecision] = useState<Decision>("all");
  const [page, setPage] = useState(1);
  const [reportOpen, setReportOpen] = useState(false);
  /**
   * Today's granted reads, fetched separately from the table so the attendance
   * panel always covers the whole day regardless of the table's date filter.
   */
  const [todayGrants, setTodayGrants] = useState<AccessLogLike[]>([]);

  /** True when a row answers the search box. The table and the pairs share it. */
  function matchesSearch(log: AccessLog): boolean {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (log.person_name || "").toLowerCase().includes(q) ||
      (log.person_type || "").toLowerCase().includes(q) ||
      (log.method || "").toLowerCase().includes(q) ||
      (log.failure_reason || "").toLowerCase().includes(q) ||
      (log.reason_code || "").toLowerCase().includes(q) ||
      (log.decision_note || "").toLowerCase().includes(q) ||
      directionLabel(log.direction).toLowerCase().includes(q)
    );
  }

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

  useEffect(() => {
    if (authReady) void loadLogs();
  }, [authReady, rangeMode, pickDay, pickMonth]);

  /**
   * The window the table and the report cover. A picked day runs midnight to
   * midnight in local time; a picked month runs from the 1st to the 1st.
   */
  function rangeWindow(): { since: Date; until: Date | null } {
    if (rangeMode === "day" && pickDay) {
      const [y, m, d] = pickDay.split("-").map(Number);
      return { since: new Date(y, m - 1, d), until: new Date(y, m - 1, d + 1) };
    }
    if (rangeMode === "month" && pickMonth) {
      const [y, m] = pickMonth.split("-").map(Number);
      return { since: new Date(y, m - 1, 1), until: new Date(y, m, 1) };
    }
    const hours = rangeMode === "1h" ? 1 : rangeMode === "7d" ? 168 : rangeMode === "30d" ? 720 : 24;
    return { since: new Date(Date.now() - hours * 60 * 60 * 1000), until: null };
  }

  async function loadLogs() {
    const supabase = getSupabase();
    if (!supabase) return;
    setLoading(true);
    setError("");

    const { since, until } = rangeWindow();
    const longRange = rangeMode === "day" || rangeMode === "month";

    // Filter and sort on the SCAN time. `created_at` is only when the row
    // reached the cloud, so a kiosk that was offline makes yesterday's reads
    // look like they happened minutes ago.
    let query = supabase
      .from("access_logs")
      .select("*")
      .gte("device_timestamp", since.toISOString());

    if (until) query = query.lt("device_timestamp", until.toISOString());

    query = query
      .order("device_timestamp", { ascending: false })
      .limit(longRange ? 500 : 200);

    const { data, error: queryError } = await query;
    if (queryError) {
      setError(queryError.message);
      setLogs([]);
    } else {
      setLogs(data ?? []);
    }

    // Attendance panel data: today's grants only, ignoring the table filters.
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const { data: todayData } = await supabase
      .from("access_logs")
      .select("person_name, person_type, success, device_timestamp, direction")
      .gte("device_timestamp", startOfToday.toISOString())
      .eq("success", true)
      .order("device_timestamp", { ascending: true })
      .limit(1000);
    setTodayGrants((todayData ?? []) as AccessLogLike[]);

    setLoading(false);
  }

  // Distinct persons granted a time in today. A time out does not count as an
  // arrival, so the exit kiosk never inflates this number.
  const entriesToday = useMemo(() => {
    const seen = new Map<string, { name: string; type: string }>();
    for (const g of todayGrants as unknown as {
      person_name: string | null;
      person_type: string | null;
      direction: string | null;
    }[]) {
      if (isTimeOut(g.direction)) continue;
      const key = (g.person_name || "Unknown").toLowerCase();
      if (!seen.has(key))
        seen.set(key, { name: g.person_name || "Unknown", type: g.person_type || "" });
    }
    const all = [...seen.values()];
    return {
      total: all.length,
      students: all.filter((p) => p.type !== "guest").length,
      guests: all.filter((p) => p.type === "guest").length,
    };
  }, [todayGrants]);

  /**
   * Time in and time out, one line per person per day.
   * Gate 01 writes direction "in", gate 02 writes "out". The first grant in is
   * the time in and the last grant out is the time out. Denied reads are left
   * out: a denial is not a crossing.
   */
  const timePairs = useMemo(() => {
    const byPersonDay = new Map<
      string,
      { name: string; type: string; inAt: string | null; outAt: string | null }
    >();
    const ordered = [...logs]
      .filter(matchesSearch)
      .sort(
        (a, b) =>
          new Date(a.device_timestamp).getTime() - new Date(b.device_timestamp).getTime(),
      );
    for (const log of ordered) {
      if (!log.success) continue;
      const at = new Date(log.device_timestamp);
      if (Number.isNaN(at.getTime())) continue;
      const name = (log.person_name || "").trim() || "Unknown visitor";
      const day = `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
      const key = `${name.toLowerCase()}|${day}`;
      const row = byPersonDay.get(key) ?? {
        name,
        type: log.person_type || "",
        inAt: null,
        outAt: null,
      };
      if (isTimeOut(log.direction)) row.outAt = log.device_timestamp;
      else if (!row.inAt) row.inAt = log.device_timestamp;
      byPersonDay.set(key, row);
    }
    const seconds = (iso: string | null) => {
      if (!iso) return 0;
      const t = new Date(iso).getTime();
      return Number.isNaN(t) ? 0 : t;
    };
    return [...byPersonDay.values()].sort(
      (a, b) => seconds(b.outAt ?? b.inAt) - seconds(a.outAt ?? a.inAt),
    );
  }, [logs, search]);

  // ─── Client-side name search over the loaded (capped) rows ───
  const searched = useMemo(() => logs.filter(matchesSearch), [logs, search]);

  // The decision chip narrows the table and the report. The time in / time out
  // panel keeps its own rows, so a person's pair stays whole.
  const visibleLogs = useMemo(
    () =>
      decision === "all"
        ? searched
        : searched.filter((log) => (decision === "granted" ? log.success : !log.success)),
    [searched, decision],
  );

  const pageCount = Math.max(1, Math.ceil(visibleLogs.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => visibleLogs.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [visibleLogs, currentPage],
  );

  // A new filter starts at the first page: page 4 of a one-page list is empty.
  useEffect(() => setPage(1), [search, decision, rangeMode, pickDay, pickMonth]);

  // ─── Report (built from the same filtered rows as the table) ───
  const report = useMemo(() => {
    const byMethod: Record<string, number> = {};
    const byType: Record<string, number> = {};
    const names = new Set<string>();
    for (const l of visibleLogs) {
      byMethod[l.method || "unknown"] = (byMethod[l.method || "unknown"] || 0) + 1;
      byType[l.person_type || "unknown"] = (byType[l.person_type || "unknown"] || 0) + 1;
      names.add((l.person_name || "unknown").toLowerCase());
    }
    return {
      total: visibleLogs.length,
      people: names.size,
      byMethod,
      byType,
    };
  }, [visibleLogs]);

  // ─── Report rows: one arrival per person per session ───
  // The table above stays the raw audit trail (every grant logged), but the
  // printable report collapses Lou's seven same-hour grants into his single
  // first read of the session. Denied and nameless rows are always kept.
  const collapsedReport = useMemo(() => {
    const { rows, collapsed } = collapseRepeats(visibleLogs);
    const at = (iso: string) => {
      const t = new Date(iso).getTime();
      return Number.isNaN(t) ? 0 : t;
    };
    return {
      rows: [...rows].sort((a, b) => at(b.device_timestamp) - at(a.device_timestamp)),
      collapsed,
    };
  }, [visibleLogs]);

  /** The label for the active window, used by the report letterhead. */
  function rangeLabel(): string {
    if (rangeMode === "day" && pickDay) {
      return new Date(`${pickDay}T00:00:00`).toLocaleDateString(undefined, {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    }
    if (rangeMode === "month" && pickMonth) {
      return new Date(`${pickMonth}-01T00:00:00`).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      });
    }
    return RANGES.find((r) => r.value === rangeMode)?.label ?? "Last 24 hours";
  }

  function downloadCsv() {
    const header = [
      "Time",
      "Person",
      "Type",
      "Method",
      "Direction",
      "Status",
      "Reason Code",
      "Decision",
    ];
    const esc = (v: string | number | null | undefined) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = collapsedReport.rows.map((l) =>
      [
        formatScanTime(l.device_timestamp),
        l.person_name || "Unknown",
        l.person_type || "",
        l.method,
        directionLabel(l.direction),
        l.success ? "Granted" : "Denied",
        (l as AccessLog).reason_code || "",
        displayDecision(l as AccessLog),
      ]
        .map(esc)
        .join(","),
    );
    const note = `Collapses repeats: ${visibleLogs.length} reads -> ${collapsedReport.rows.length} lines (${collapsedReport.collapsed} repeat${collapsedReport.collapsed === 1 ? "" : "s"} hidden).`;
    const csv = [`# ${note}`, header.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `access-report-${rangeMode}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Download the report as a PDF, with no print dialog.
   *
   * The file is drawn straight onto an A4 page: seal and letterhead, the
   * summary, the table, then the signature lines. A long report continues on a
   * new page with the table header repeated.
   */
  async function downloadPdf() {
    const { jsPDF } = await import("jspdf");
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const pageW = 210;
    const pageH = 297;
    const left = 16;
    const right = pageW - 16;
    const centre = (left + right) / 2;
    let y = 16;

    // The seal already on screen, redrawn at print size so the file stays small.
    try {
      const seal = document.querySelector<HTMLImageElement>("#access-report .report-seal");
      if (seal?.complete && seal.naturalWidth > 0) {
        const canvas = document.createElement("canvas");
        canvas.width = 216;
        canvas.height = 216;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          // Keep the shape of the seal, as the page does with object-fit.
          const fit = Math.min(216 / seal.naturalWidth, 216 / seal.naturalHeight);
          const w = seal.naturalWidth * fit;
          const h = seal.naturalHeight * fit;
          ctx.drawImage(seal, (216 - w) / 2, (216 - h) / 2, w, h);
          doc.addImage(
            canvas.toDataURL("image/png"),
            "PNG",
            left + (18 - w / 12) / 2,
            y - 3 + (18 - h / 12) / 2,
            w / 12,
            h / 12,
          );
        }
      }
    } catch {
      /* a missing seal never stops the file */
    }

    const cx = centre + 8;
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text("Republic of the Philippines", cx, y + 2, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.text("Iloilo State University of Fisheries Science and Technology", cx, y + 7, {
      align: "center",
    });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("San Matias, Dingle, Iloilo", cx, y + 11.5, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.text("COLLEGE OF INFORMATICS AND COMPUTING INNOVATIONS", cx, y + 16, {
      align: "center",
    });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      "Website: isufst.edu.ph | Contact No. +639634638274 | Email: cict_dingle@isufst.edu.ph",
      cx,
      y + 20.5,
      { align: "center" },
    );

    y += 26;
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.6);
    doc.line(left, y, right, y);

    y += 9;
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("SMART GATE ACCESS REPORT", centre, y, { align: "center" });

    y += 5.5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `${rangeLabel()} · Generated ${new Date().toLocaleString()} · ${collapsedReport.rows.length} arrivals`,
      centre,
      y,
      { align: "center", maxWidth: right - left },
    );

    y += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      `${report.total} EVENTS  ·  ${report.people} PEOPLE  ·  ${collapsedReport.rows.length} ARRIVALS`,
      centre,
      y,
      { align: "center" },
    );

    const cols = [
      { label: "TIME", x: left, w: 30 },
      { label: "PERSON", x: left + 31, w: 52 },
      { label: "METHOD", x: left + 84, w: 20 },
      { label: "STATUS", x: left + 105, w: 22 },
      { label: "REASON", x: left + 128, w: right - (left + 128) },
    ];

    const drawHead = () => {
      y += 8;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7);
      doc.setTextColor(71, 85, 105);
      for (const col of cols) doc.text(col.label, col.x, y);
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.4);
      doc.line(left, y + 1.6, right, y + 1.6);
      y += 5;
    };

    drawHead();

    for (const row of collapsedReport.rows) {
      const reasonLines = doc.splitTextToSize(displayDecision(row), cols[4].w) as string[];
      const rowH = Math.max(6.5, reasonLines.length * 3.6 + 3);

      if (y + rowH > pageH - 42) {
        doc.addPage();
        y = 16;
        drawHead();
      }

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(formatScanTime(row.device_timestamp), cols[0].x, y);
      doc.setFont("helvetica", "bold");
      doc.text(row.person_name || "Unknown", cols[1].x, y, { maxWidth: cols[1].w });
      doc.setFont("helvetica", "normal");
      doc.text((row.method || "").toUpperCase(), cols[2].x, y);
      doc.setFont("helvetica", "bold");
      doc.text(row.success ? "GRANTED" : "DENIED", cols[3].x, y);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(71, 85, 105);
      doc.text(reasonLines, cols[4].x, y);

      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(left, y + rowH - 3, right, y + rowH - 3);
      y += rowH;
    }

    if (y > pageH - 60) {
      doc.addPage();
      y = 16;
    }
    y += 22;
    const half = (right - left) / 2;
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.3);
    doc.line(left + 8, y, left + half - 8, y);
    doc.line(right - half + 8, y, right - 8, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text("PREPARED BY", left + 8 + (half - 16) / 2, y + 4, { align: "center" });
    doc.text("NOTED BY", right - half + 8 + (half - 16) / 2, y + 4, { align: "center" });

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(left, pageH - 16, right, pageH - 16);
    doc.setFontSize(6);
    doc.setTextColor(148, 163, 184);
    doc.text(
      "Smart Gate admin console · Iloilo State University of Fisheries Science and Technology · San Matias, Dingle, Iloilo",
      centre,
      pageH - 12,
      { align: "center", maxWidth: right - left },
    );

    doc.save(`access-report-${rangeMode}-${new Date().toISOString().slice(0, 10)}.pdf`);
  }

  return (
    <div>
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">Audit trail</p>
          <SplitText as="h1" className="page-title" text="Access logs" />
          <p className="page-sub">
            {loading
              ? "Loading events…"
              : `${logs.length} events in selected period · ${entriesToday.total} entered today (${entriesToday.students} students, ${entriesToday.guests} guests)`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span data-assist="logs-report" className="inline-flex rounded-xl">
            <Button
              variant="primary"
              icon={<FileText className="h-4 w-4" />}
              onClick={() => setReportOpen(true)}
              disabled={loading || visibleLogs.length === 0}
            >
              Generate report
            </Button>
          </span>
          <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={loadLogs}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-6 px-4 py-3 rounded-xl text-sm font-bold bg-red-50 border border-red-200 text-red-700">
          {error}
        </div>
      )}

      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative flex-1 lg:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            data-assist="logs-search"
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, type, method or reason"
            className="form-input pl-9"
          />
        </div>
        <div data-assist="logs-decision">
          <Segmented
            value={decision}
            onValueChange={(next) => setDecision(next as Decision)}
            ariaLabel="Decision"
            items={[
              { value: "all", label: "All" },
              { value: "granted", label: "Granted" },
              { value: "denied", label: "Denied" },
            ]}
          />
        </div>
        <div data-assist="logs-range" className="rounded-xl lg:w-52">
          <Select
            value={rangeMode}
            onChange={(next) => setRangeMode(next as RangeMode)}
            options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
            ariaLabel="Date range"
            className="lg:w-52"
          />
        </div>
        {rangeMode === "day" && (
          <input
            type="date"
            value={pickDay}
            onChange={(e) => setPickDay(e.target.value)}
            aria-label="Pick a day"
            className="form-input lg:w-48"
          />
        )}
        {rangeMode === "month" && (
          <input
            type="month"
            value={pickMonth}
            onChange={(e) => setPickMonth(e.target.value)}
            aria-label="Pick a month"
            className="form-input lg:w-48"
          />
        )}
        {(search.trim() || rangeMode === "day" || rangeMode === "month") && (
          <span className="text-xs font-bold text-surface-500">
            Report follows: {rangeLabel()}
            {search.trim() ? ` · \u201c${search.trim()}\u201d` : ""}
          </span>
        )}
      </div>

      {/* Logs */}
      <div className="panel">
        {loading ? (
          <TableSkeleton rows={8} cols={8} />
        ) : visibleLogs.length === 0 ? (
          <div className="p-16 flex flex-col items-center justify-center text-center">
            <div className="w-20 h-20 bg-surface-50 rounded-full flex items-center justify-center mb-4 border border-surface-100">
              <SearchX className="w-10 h-10 text-surface-300" />
            </div>
            <h3 className="text-lg font-bold text-surface-900 mb-1">No access logs found</h3>
            <p className="text-surface-500 font-medium text-sm max-w-sm">
              There are no access attempts matching your current filters or date range.
            </p>
            {search || decision !== "all" || rangeMode !== "24h" ? (
              <button
                onClick={() => {
                  setSearch("");
                  setDecision("all");
                  setRangeMode("24h");
                }}
                className="btn-secondary mt-5 flex items-center gap-2 text-sm"
              >
                <X className="h-4 w-4" />
                Clear filters
              </button>
            ) : (
              <button
                onClick={loadLogs}
                className="btn-primary mt-5 flex items-center gap-2 text-sm"
              >
                <RefreshCw className="h-4 w-4" />
                Check again
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="log-table w-full">
              <thead>
                <tr className="border-b border-surface-100 bg-surface-50/50">
                  <th className="table-header">Time</th>
                  <th className="table-header">Person</th>
                  <th className="table-header">Type</th>
                  <th className="table-header">Method</th>
                  <th className="table-header">Direction</th>
                  <th className="table-header">Status</th>
                  <th className="table-header">Reason</th>
                  <th className="table-header">Decision</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((log) => (
                  <tr
                    key={log.id}
                    className="border-b border-surface-50 hover:bg-surface-50 transition-colors"
                  >
                    <td className="table-cell whitespace-nowrap">
                      <span className="block text-surface-900 font-bold text-xs">
                        {formatScanTime(log.device_timestamp)}
                      </span>
                      {/* Relative against the SCAN time, not the upload time. */}
                      <span className="block text-surface-400 font-medium text-[11px]">
                        {formatRelative(log.device_timestamp)}
                      </span>
                    </td>
                    <td className="table-cell">
                      <span className="person-name">{personName(log.person_name)}</span>
                    </td>
                    <td className="table-cell text-surface-500 font-medium text-xs">
                      {log.person_type || "—"}
                    </td>
                    <td className="table-cell">
                      <span className="text-xs font-bold font-mono text-surface-500 uppercase">
                        {log.method}
                      </span>
                    </td>
                    <td className="table-cell">
                      <span
                        className={`px-2 py-1 rounded-md text-[11px] font-black uppercase whitespace-nowrap border ${
                          isTimeOut(log.direction)
                            ? "bg-amber-50 text-amber-700 border-amber-200"
                            : "bg-emerald-50 text-emerald-700 border-emerald-200"
                        }`}
                      >
                        {directionLabel(log.direction)}
                      </span>
                    </td>
                    <td className="table-cell">
                      <span className="status-chip" data-ok={log.success ? "true" : "false"}>
                        {log.success ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <XCircle className="h-3 w-3" />
                        )}
                        {log.success ? "Granted" : "Denied"}
                      </span>
                    </td>
                    <td className="table-cell">
                      {log.reason_code || log.failure_reason ? (
                        <span className="px-2 py-1 rounded-md text-[11px] font-black bg-surface-100 text-surface-700 font-mono whitespace-nowrap">
                          {log.reason_code || "—"}
                        </span>
                      ) : (
                        <span className="text-surface-400 font-medium">—</span>
                      )}
                    </td>
                    <td className="table-cell text-surface-500 font-medium text-xs max-w-48 truncate">
                      {displayDecision(log)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && visibleLogs.length > 0 && (
          <Pagination
            page={currentPage}
            pageCount={pageCount}
            total={visibleLogs.length}
            pageSize={PAGE_SIZE}
            onPageChange={setPage}
            noun="logs"
          />
        )}
      </div>

      {/* ─── Time in and time out, one line per person per day ─── */}
      {!loading && timePairs.length > 0 && (
        <div className="panel mt-6">
          <div className="panel-head">
            <Clock3 className="h-3.5 w-3.5 text-primary-600" />
            <h2 className="panel-title">Time in and time out</h2>
            <p className="panel-note">{timePairs.length} people in this period</p>
          </div>
          <div className="overflow-x-auto">
            <table className="log-table w-full">
              <thead>
                <tr className="border-b border-surface-100 bg-surface-50/50">
                  <th className="table-header">Person</th>
                  <th className="table-header">Type</th>
                  <th className="table-header">Time in</th>
                  <th className="table-header">Time out</th>
                </tr>
              </thead>
              <tbody>
                {timePairs.map((row) => (
                  <tr
                    key={`${row.name}-${row.inAt}-${row.outAt}`}
                    className="border-b border-surface-50 hover:bg-surface-50 transition-colors"
                  >
                    <td className="table-cell">
                      <span className="person-name">{personName(row.name)}</span>
                    </td>
                    <td className="table-cell text-surface-500 font-medium text-xs">
                      {row.type || "—"}
                    </td>
                    <td className="table-cell whitespace-nowrap">
                      {row.inAt ? (
                        <span className="text-surface-900 font-bold text-xs">
                          {formatScanTime(row.inAt)}
                        </span>
                      ) : (
                        <span className="text-surface-400 font-medium text-xs">No time in</span>
                      )}
                    </td>
                    <td className="table-cell whitespace-nowrap">
                      {row.outAt ? (
                        <span className="text-surface-900 font-bold text-xs">
                          {formatScanTime(row.outAt)}
                        </span>
                      ) : (
                        <span className="text-surface-400 font-medium text-xs">Still inside</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ─── Printable report modal ─── */}
      {reportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-surface-900/40 no-print"
            onClick={() => setReportOpen(false)}
          />
          <div className="relative w-full max-w-3xl max-h-[90vh] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col">
            <div className="p-6 border-b border-surface-100 flex items-center justify-between no-print">
              <h2 className="text-xl font-bold text-surface-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-primary-500" />
                Access Report
              </h2>
              <button
                onClick={() => setReportOpen(false)}
                className="p-2 hover:bg-surface-100 rounded-full transition-colors text-surface-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Print-only + on-screen report body */}
            <div id="access-report" className="p-6 sm:p-8 overflow-y-auto">
              {/* Official letterhead, mirroring the college document template:
                  seal on the left, Republic / university / campus / college /
                  contact block beside it, then the report title. */}
              <div className="flex items-center gap-4 border-b-2 border-surface-900 pb-3 mb-4 report-letterhead">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/isufst-logo.png"
                  alt="ISUFST seal"
                  width={72}
                  height={72}
                  decoding="sync"
                  className="report-seal shrink-0"
                />
                <div className="flex-1 text-center leading-tight">
                  <p className="report-republic">Republic of the Philippines</p>
                  <p className="report-university">
                    Iloilo State University of Fisheries Science and Technology
                  </p>
                  <p className="report-campus">San Matias, Dingle, Iloilo</p>
                  <p className="report-college">COLLEGE OF INFORMATICS AND COMPUTING INNOVATIONS</p>
                  <p className="report-contact">
                    Website: isufst.edu.ph | Contact No. +639634638274 | Email:
                    cict_dingle@isufst.edu.ph
                  </p>
                </div>
              </div>

              <h1 className="text-center text-xl font-black text-surface-900 uppercase tracking-wide">
                Smart Gate Access Report
              </h1>
              <p className="text-center text-xs text-surface-600 font-medium mt-1 mb-5">
                {rangeLabel()}
                {search.trim() ? ` · Search: "${search.trim()}"` : ""} · Generated{" "}
                {new Date().toLocaleString()} · {collapsedReport.rows.length} arrival
                {collapsedReport.rows.length === 1 ? "" : "s"}
                {collapsedReport.collapsed > 0
                  ? ` (${collapsedReport.collapsed} repeat scan${collapsedReport.collapsed === 1 ? "" : "s"} collapsed — first read per person per session)`
                  : ""}
              </p>

              {/* One summary line, the way a paper report has it: no cards,
                  no boxes. The table below is the document. */}
              <div className="report-summary">
                <span>
                  <b>{report.total}</b> events
                </span>
                <span className="report-summary-dot" aria-hidden />
                <span>
                  <b>{report.people}</b> people
                </span>
                <span className="report-summary-dot" aria-hidden />
                <span>
                  <b>{collapsedReport.rows.length}</b> arrivals
                </span>
              </div>

              <table className="w-full text-sm report-table">
                <thead>
                  <tr className="border-b-2 border-surface-900">
                    <th className="text-left py-2 pr-3 font-bold">Time</th>
                    <th className="text-left py-2 pr-3 font-bold">Person</th>
                    <th className="text-left py-2 pr-3 font-bold">Method</th>
                    <th className="text-left py-2 pr-3 font-bold">Status</th>
                    <th className="text-left py-2 font-bold">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {collapsedReport.rows.map((l) => (
                    <tr key={l.id} className="border-b border-surface-100">
                      <td className="py-2 pr-3 whitespace-nowrap text-xs">
                        {formatScanTime(l.device_timestamp)}
                      </td>
                      <td className="py-2 pr-3 font-bold">{l.person_name || "Unknown"}</td>
                      <td className="py-2 pr-3 uppercase font-mono text-xs">{l.method}</td>
                      <td className="py-2 pr-3 font-bold">{l.success ? "GRANTED" : "DENIED"}</td>
                      <td className="py-2 text-xs text-surface-600">{displayDecision(l)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* A report on paper is signed. Two ruled lines, no boxes. */}
              <div className="report-sign">
                <div>
                  <span className="report-sign-line" />
                  <p className="report-sign-role">Prepared by</p>
                </div>
                <div>
                  <span className="report-sign-line" />
                  <p className="report-sign-role">Noted by</p>
                </div>
              </div>

              <p className="report-foot">
                Smart Gate admin console · Iloilo State University of Fisheries Science and
                Technology · San Matias, Dingle, Iloilo
              </p>
            </div>

            <div className="p-6 border-t border-surface-100 flex flex-col sm:flex-row justify-end gap-2 no-print">
              <button
                onClick={() => setReportOpen(false)}
                className="px-4 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors cursor-pointer"
              >
                Close
              </button>
              <button
                onClick={downloadCsv}
                className="px-5 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                Download CSV
              </button>
              <button
                onClick={() => void downloadPdf()}
                className="px-5 py-2.5 bg-primary-600 hover:bg-primary-500 text-white rounded-xl text-sm font-bold transition-colors flex items-center gap-2 cursor-pointer"
              >
                <FileDown className="w-4 h-4" />
                Download PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
