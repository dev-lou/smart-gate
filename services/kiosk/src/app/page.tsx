"use client";

/**
 * Smart Gate kiosk — QR or face terminal
 * ======================================
 * Two ways in, either one is enough: the school-ID QR or a face that matches a
 * stored record. The camera fills the screen so the code is easy to line up and
 * the face is easy to read. The record rises from the bottom with the photo,
 * name, course and ID.
 *
 * The kiosk drives no barrier and no controller. It reads the code, shows the
 * record and writes the log. All gate hardware is out of this app.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { decideQrAccess, statusTitle, type QrAccessDecision } from "@/lib/accessCard";
import {
  addLog,
  getAllStudents,
  getDatabaseStats,
  getEnrolledFaces,
  getSyncSettings,
  getUnsyncedLogs,
  type StoredLog,
  type StoredStudent,
} from "@/lib/db";
import {
  detectFaces,
  getFaceEmbedding,
  initFaceDetector,
  initFaceRecognizer,
  matchFace,
  type EnrolledFace,
} from "@/lib/face";
import { normalizeStudentId } from "@/lib/qr";
import { decodeStudentQr } from "@/lib/qrScan";
import { fullSync, initSupabase, uploadLogs } from "@/lib/supabase";
import { startHeartbeat, stopHeartbeat } from "@/lib/heartbeat";
import { rebuildFaceTemplates } from "@/lib/templates";
import { playCue, unlockAudio } from "@/lib/voice";

// ─── Timing ─────────────────────────────────────────────────

/** How long the record stays up before the screen returns to scanning. */
const CARD_HOLD_MS = 10_000;

/** Camera read interval — about 4.5 tries a second. */
const SCAN_INTERVAL_MS = 220;

/** The same code is ignored for this long, so one held ID is one record. */
const SAME_CODE_MS = 8000;

/** How often the camera tries a face match. */
const FACE_INTERVAL_MS = 900;

/** The same face is ignored for this long, so one person is one record. */
const FACE_COOLDOWN_MS = 20_000;

/** A face must read at least this well before it is used. */
const FACE_MIN_DETECT = 0.5;

type ScanMethod = "qr" | "face";

interface ScanRecord {
  person: StoredStudent | null;
  scannedId: string;
  decision: QrAccessDecision;
  method: ScanMethod;
  at: number;
}

/**
 * `photo_url` holds a JSON array of enrollment shots for some rows and a plain
 * URL for others. Reading it raw put a `["https://…"]` string into `src` and
 * every portrait failed to load.
 */
function firstPhotoUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (text.startsWith("[")) {
    try {
      const list: unknown = JSON.parse(text);
      if (Array.isArray(list) && typeof list[0] === "string") return list[0];
    } catch {
      return null;
    }
    return null;
  }
  return text.startsWith("http") ? text : null;
}

export default function QrTerminalPage() {
  const [started, setStarted] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [record, setRecord] = useState<ScanRecord | null>(null);
  const [clock, setClock] = useState("");
  const [enrolled, setEnrolled] = useState(0);
  const [faceReady, setFaceReady] = useState(false);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [rebuildNote, setRebuildNote] = useState<string | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(true);
  const [stats, setStats] = useState({ students: 0, logs: 0, waiting: 0 });
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueLogs, setQueueLogs] = useState<StoredLog[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [syncInfo, setSyncInfo] = useState<{
    at: string | null;
    students: number;
    logs: number;
    error: string | null;
  }>({ at: null, students: 0, logs: 0, error: null });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const busyRef = useRef(false);
  const faceBusyRef = useRef(false);
  const enrolledFacesRef = useRef<EnrolledFace[]>([]);
  const matchThresholdRef = useRef(0.58);
  const lastFaceRef = useRef<{ id: string; at: number } | null>(null);
  const pushingRef = useRef(false);
  const heartbeatDataRef = useRef<{
    cameraOk: boolean;
    students: number;
    waiting: number;
    lastSync: string | null;
    error: string | null;
  }>({ cameraOk: false, students: 0, waiting: 0, lastSync: null, error: null });
  const lastCodeRef = useRef<{ id: string; at: number } | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flowRef = useRef(0);

  // ── Clock ─────────────────────────────────────────────────
  useEffect(() => {
    const tick = () =>
      setClock(
        new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }),
      );
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);

  // ── Local table + cloud sync ──────────────────────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (initSupabase()) {
          const result = await fullSync();
          if (alive)
            setSyncInfo({
              at: result.lastSync,
              students: result.studentsDownloaded,
              logs: result.logsUploaded,
              error: result.error,
            });
        }
      } catch {
        // Offline is the normal case at the gate; the local table still answers.
      }
      const dbStats = await getDatabaseStats();
      if (alive) {
        setEnrolled(dbStats.studentCount);
        setStats({
          students: dbStats.studentCount,
          logs: dbStats.logCount,
          waiting: dbStats.unsyncedCount,
        });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ── Network state, for the health panel ───────────────────
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // ── Camera ────────────────────────────────────────────────
  useEffect(() => {
    if (!started) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => {});
        setCameraOn(true);
      } catch (err) {
        setCameraOn(false);
        setCameraError(
          err instanceof Error && err.name === "NotAllowedError"
            ? "Camera is blocked. Allow the camera, then reload."
            : "No camera found. Check the camera cable.",
        );
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [started]);

  // ── Health ping ───────────────────────────────────────────
  // The admin Kiosk Health page reads this row. The kiosk drives no barrier,
  // so the gate fields stay empty.
  useEffect(() => {
    heartbeatDataRef.current = {
      cameraOk: cameraOn,
      students: stats.students,
      waiting: stats.waiting,
      lastSync: syncInfo.at,
      error: cameraError,
    };
  }, [cameraOn, stats.students, stats.waiting, syncInfo.at, cameraError]);

  useEffect(() => {
    if (!started || !initSupabase()) return;
    startHeartbeat(() => {
      const data = heartbeatDataRef.current;
      return {
        kioskName: "Gate 01",
        cameraOk: data.cameraOk,
        gateConnected: false,
        gateState: null,
        studentsCount: data.students,
        unsyncedLogs: data.waiting,
        lastSync: data.lastSync,
        fps: 0,
        lastError: data.error,
      };
    });
    return () => stopHeartbeat();
  }, [started]);

  // ── Reset back to scanning ────────────────────────────────
  const reset = useCallback(() => {
    flowRef.current += 1;
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = null;
    setRecord(null);
    lastCodeRef.current = null;
    busyRef.current = false;
  }, []);

  /**
   * Send the new log at once. The tablet queue still holds it until the cloud
   * takes it, so a failed push loses nothing and the next sync retries.
   */
  const pushLogsNow = useCallback(async () => {
    if (pushingRef.current) return;
    pushingRef.current = true;
    try {
      if (navigator.onLine) await uploadLogs();
    } catch {
      // Offline is the normal case at the gate; the queue keeps the log.
    } finally {
      pushingRef.current = false;
      try {
        const dbStats = await getDatabaseStats();
        setStats({
          students: dbStats.studentCount,
          logs: dbStats.logCount,
          waiting: dbStats.unsyncedCount,
        });
      } catch {
        // A stats read must never stop the next scan.
      }
    }
  }, []);

  const writeLog = useCallback(
    async (
      person: StoredStudent | null,
      decision: QrAccessDecision,
      method: ScanMethod,
      confidence: number | null,
      flow: number,
    ) => {
      if (flowRef.current !== flow) return;
      try {
        await addLog({
          person_id: person?.id ?? null,
          person_name: person?.name ?? null,
          person_type: (person?.uniform_type ?? "") === "guest" ? "guest" : "student",
          direction: "in",
          method,
          // `success` is the access decision. The kiosk drives no barrier, so
          // there is no gate state to report.
          success: decision.allowed,
          confidence,
          failure_reason: decision.allowed ? null : decision.reasonCode,
          uniform_ok: null,
          reason_code: decision.reasonCode,
          decision_note: decision.note,
          client_id: "kiosk-qr",
          gate_state: null,
          device_timestamp: new Date().toISOString(),
        });
      } catch {
        // Best effort: a failed log write must not stop the next scan.
      }
      void pushLogsNow();
    },
    // pushLogsNow is a stable declaration
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * One person → record card → log.
   * Both ways in land here: the school-ID code and the face match.
   */
  const showRecord = useCallback(
    async (
      person: StoredStudent | null,
      scannedId: string,
      method: ScanMethod,
      confidence: number | null,
      flow: number,
    ) => {
      const now = Date.now();
      const decision = decideQrAccess({
        found: !!person,
        isActive: person?.is_active ?? false,
        isGuest: (person?.uniform_type ?? "") === "guest",
        validUntil: person?.valid_until ?? null,
        now,
      });

      setPhotoFailed(false);
      setRecord({ person, scannedId, decision, method, at: now });

      playCue(
        decision.allowed ? "grant" : decision.status === "unknown" ? "unknown" : "deny",
      );
      await writeLog(person, decision, method, confidence, flow);

      if (flowRef.current === flow) {
        resetTimerRef.current = setTimeout(reset, CARD_HOLD_MS);
      } else {
        busyRef.current = false;
      }
    },
    // writeLog / reset are stable declarations
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── One code → record → log ───────────────────────────────
  const handleCode = useCallback(
    async (rawId: string) => {
      const key = normalizeStudentId(rawId);
      if (!key) return;

      const now = Date.now();
      const last = lastCodeRef.current;
      if (last && last.id === key && now - last.at < SAME_CODE_MS) return;

      busyRef.current = true;
      lastCodeRef.current = { id: key, at: now };
      const flow = flowRef.current + 1;
      flowRef.current = flow;

      let person: StoredStudent | null = null;
      try {
        const students = await getAllStudents();
        person =
          students.find((s) => normalizeStudentId(s.student_id) === key) ??
          students.find((s) => normalizeStudentId(s.id) === key) ??
          null;
      } catch {
        person = null;
      }

      await showRecord(person, key, "qr", null, flow);
    },
    // showRecord is a stable declaration
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── Face engine ───────────────────────────────────────────
  // A person may enter with the school-ID code OR with their face. The models
  // live on the tablet, but they download from a CDN the first time.
  useEffect(() => {
    if (!started) return;
    let alive = true;
    (async () => {
      const detector = await initFaceDetector().catch(() => false);
      if (!detector) return;
      const recognizer = await initFaceRecognizer().catch(() => false);
      if (!alive || !recognizer) return;
      const faces = await getEnrolledFaces();
      if (!alive) return;
      enrolledFacesRef.current = faces as unknown as EnrolledFace[];
      try {
        const settings = await getSyncSettings();
        matchThresholdRef.current = settings.matchThreshold;
      } catch {
        // Keep the default threshold.
      }
      setFaceReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [started, enrolled]);

  // ── Face read loop ────────────────────────────────────────
  useEffect(() => {
    if (!started || !cameraOn || !faceReady) return;
    const timer = setInterval(async () => {
      if (busyRef.current || faceBusyRef.current) return;
      const video = videoRef.current;
      const canvas = faceCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return;

      faceBusyRef.current = true;
      try {
        const faces = detectFaces(video, canvas).filter(
          (face) => face.confidence >= FACE_MIN_DETECT,
        );
        if (faces.length !== 1) return;
        const embedding = await getFaceEmbedding(video, faces[0].bbox, canvas);
        if (!embedding || busyRef.current) return;

        const match = matchFace(
          embedding,
          enrolledFacesRef.current,
          matchThresholdRef.current,
        );
        if (!match.matched || match.ambiguous || !match.person) return;

        const now = Date.now();
        const last = lastFaceRef.current;
        if (last && last.id === match.person.id && now - last.at < FACE_COOLDOWN_MS) return;

        const person =
          (await getAllStudents()).find((s) => s.id === match.person?.id) ?? null;
        if (!person || busyRef.current) return;

        busyRef.current = true;
        lastFaceRef.current = { id: person.id, at: now };
        const flow = flowRef.current + 1;
        flowRef.current = flow;
        await showRecord(
          person,
          person.student_id,
          "face",
          Math.round(match.confidence * 100) / 100,
          flow,
        );
      } catch {
        // A dropped frame is normal; the next try is a second away.
      } finally {
        faceBusyRef.current = false;
      }
    }, FACE_INTERVAL_MS);
    return () => clearInterval(timer);
    // showRecord is a stable declaration
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, cameraOn, faceReady]);

  // ── Camera read loop ──────────────────────────────────────
  useEffect(() => {
    if (!started || !cameraOn) return;
    const timer = setInterval(() => {
      if (busyRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;
      if (!video.videoWidth) return;

      const width = 640;
      const height = Math.round((video.videoHeight / video.videoWidth) * width);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, width, height);
      const id = decodeStudentQr(canvas);
      if (id) void handleCode(id);
    }, SCAN_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [started, cameraOn, handleCode]);

  // ── Dev-only test hook ────────────────────────────────────
  // `?testId=<id>` shows one record without a printed code. It is compiled out
  // of the production build, so the demo terminal has no way in without a code.
  // It waits for the tablet records, else the first lookup finds nothing.
  const testIdUsedRef = useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    if (testIdUsedRef.current || enrolled === 0) return;
    const id = new URLSearchParams(window.location.search).get("testId");
    if (!id) return;
    testIdUsedRef.current = true;
    setStarted(true);
    void handleCode(id);
  }, [enrolled, handleCode]);

  useEffect(() => () => reset(), [reset]);

  // ── Settings panel actions ────────────────────────────────
  const refreshStats = useCallback(async () => {
    const dbStats = await getDatabaseStats();
    setStats({
      students: dbStats.studentCount,
      logs: dbStats.logCount,
      waiting: dbStats.unsyncedCount,
    });
    setEnrolled(dbStats.studentCount);
  }, []);

  /** Read the logs that still sit on the tablet, newest first. */
  const loadQueue = useCallback(async () => {
    setQueueLoading(true);
    try {
      const logs = await getUnsyncedLogs();
      setQueueLogs(
        logs.sort((a, b) => (a.device_timestamp < b.device_timestamp ? 1 : -1)),
      );
    } catch {
      setQueueLogs([]);
    }
    setQueueLoading(false);
  }, []);

  /** Rebuild the face templates of every profile that has none. */
  const rebuildTemplates = useCallback(async () => {
    setRebuildBusy(true);
    setRebuildNote("Reading the stored photos…");
    try {
      const result = await rebuildFaceTemplates(false, (done, total) =>
        setRebuildNote(`Checked ${done} of ${total}…`),
      );
      setRebuildNote(
        result.built === 0
          ? "No new template. The photos show no clear face."
          : `${result.built} ${result.built === 1 ? "template" : "templates"} built from ${result.total} profiles.`,
      );
      const faces = await getEnrolledFaces();
      enrolledFacesRef.current = faces as unknown as EnrolledFace[];
      await refreshStats();
    } catch (err) {
      setRebuildNote(err instanceof Error ? err.message : "The rebuild failed.");
    }
    setRebuildBusy(false);
  }, [refreshStats]);

  const forceSync = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await fullSync();
      setSyncInfo({
        at: result.lastSync,
        students: result.studentsDownloaded,
        logs: result.logsUploaded,
        error: result.error,
      });
    } catch (err) {
      setSyncInfo((prev) => ({
        ...prev,
        error: err instanceof Error ? err.message : "Sync failed.",
      }));
    }
    await refreshStats();
    await loadQueue();
    setSyncing(false);
  }, [refreshStats, loadQueue]);

  const openPanel = () => {
    setPanelOpen(true);
    void refreshStats();
  };

  const openQueue = () => {
    setQueueOpen(true);
    void loadQueue();
  };

  const start = () => {
    unlockAudio();
    setStarted(true);
  };

  const allowed = record?.decision.allowed ?? false;
  const person = record?.person ?? null;
  const initials = (person?.name ?? "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  const stripText = cameraError
    ? cameraError
    : record
      ? `${person?.name ?? "Unknown ID"} · record shown`
      : started
        ? "Looking for a school ID or a face"
        : "Ready";

  return (
    <main className="qk-root">
      <section className="qk-stage">
        <video ref={videoRef} className="qk-video" playsInline muted autoPlay />
        <canvas ref={canvasRef} className="qk-hidden" />
        <canvas ref={faceCanvasRef} className="qk-hidden" />
        <div className="qk-vignette" aria-hidden />

        <header className="qk-topbar">
          <div className="qk-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/isufst-logo.png" alt="ISUFST" className="qk-logo" />
            <div>
              <p className="qk-school">Iloilo State University of Fisheries Science and Technology</p>
              <p className="qk-sub">Smart Gate · Gate 01 · Main Entrance</p>
            </div>
          </div>
          <div className="qk-status">
            <span className="qk-clock">{clock}</span>
          </div>
        </header>

        <div className={`qk-scan ${record ? "is-dim" : ""}`}>
          <div className="qk-frame">
            <span className="qk-corner qk-tl" />
            <span className="qk-corner qk-tr" />
            <span className="qk-corner qk-bl" />
            <span className="qk-corner qk-br" />
            <span className="qk-sweep" />
          </div>
          <div className="qk-scan-copy">
            <p className="qk-scan-kicker">Gate 01 · Main entrance</p>
            <h1 className="qk-scan-title">
              Show your school ID or <em>your face</em>
            </h1>
            <span className="qk-scan-rule" aria-hidden />
            <p className="qk-scan-hint">
              {enrolled > 0
                ? `${enrolled} records on this terminal · school ID or face`
                : "Waiting for records to load"}
            </p>
          </div>
        </div>

        {/* While the records load, hold the shape of the card that will appear,
            so the screen never looks empty or frozen. */}
        {started && !record && enrolled === 0 && (
          <div className="qk-skel" aria-hidden>
            <span className="qk-skel-photo" />
            <div className="qk-skel-lines">
              <span className="qk-skel-line" style={{ width: "38%" }} />
              <span className="qk-skel-line is-big" style={{ width: "68%" }} />
              <span className="qk-skel-line" style={{ width: "52%" }} />
            </div>
          </div>
        )}

        <div className={`qk-strip ${record ? "is-hidden" : ""}`}>
          <span className="qk-dot-pulse" />
          {stripText}
        </div>
      </section>

      <section className={`qk-sheet ${record ? "is-open" : ""}`} aria-hidden={!record}>
        {record && (
          <article className="qk-card">
            <div className="qk-portrait" data-tone={allowed ? "ok" : "no"}>
              {firstPhotoUrl(person?.photo_url) && !photoFailed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={firstPhotoUrl(person?.photo_url) ?? ""}
                  alt={person?.name ?? ""}
                  onError={() => setPhotoFailed(true)}
                />
              ) : (
                <span className="qk-initials">{initials || "?"}</span>
              )}
              <span className="qk-portrait-rail" />
            </div>

            <div className="qk-body">
              <p className="qk-eyebrow">
                {(person?.uniform_type ?? "") === "guest" ? "Guest pass" : "Student record"}
                <span> · </span>
                {record.scannedId}
                <span> · </span>
                {record.method === "face" ? "Face" : "School ID"}
              </p>
              <h2 className="qk-name">{person?.name ?? "ID not recognised"}</h2>
              <dl className="qk-meta">
                <div>
                  <dt>{person?.uniform_type === "guest" ? "Purpose" : "Course"}</dt>
                  <dd>{person?.purpose || person?.department || "—"}</dd>
                </div>
                <div>
                  <dt>{person?.uniform_type === "guest" ? "Host" : "Student ID"}</dt>
                  <dd>{person?.host_name || person?.student_id || "—"}</dd>
                </div>
                <div>
                  <dt>Time in</dt>
                  <dd>
                    {new Date(record.at).toLocaleTimeString("en-US", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </dd>
                </div>
              </dl>
              <p className="qk-note">{record.decision.note}</p>
            </div>

            <div className="qk-verdict">
              <span className={`qk-stamp ${allowed ? "is-ok" : "is-no"}`}>
                {statusTitle(record.decision)}
              </span>
              <button type="button" className="qk-next" onClick={reset}>
                Next student
              </button>
            </div>
          </article>
        )}
      </section>

      {started && !record && (
        <button
          type="button"
          className="qk-gear"
          onClick={openPanel}
          aria-label="Terminal settings and health"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12M20 17h0" />
            <circle cx="16" cy="7" r="2" />
            <circle cx="10" cy="12" r="2" />
            <circle cx="18" cy="17" r="2" />
          </svg>
        </button>
      )}

      {panelOpen && (
        <div className="qk-drawer-scrim" role="presentation" onClick={() => setPanelOpen(false)}>
          <aside
            className="qk-drawer"
            role="dialog"
            aria-label="Terminal settings and health"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="qk-drawer-head">
              <p className="qk-eyebrow">Terminal</p>
              <h2 className="qk-drawer-title">Settings &amp; health</h2>
              <button type="button" className="qk-drawer-close" onClick={() => setPanelOpen(false)}>
                Close
              </button>
            </header>

            {/* The queue is the first health check an operator wants: how many
                reads sit on the tablet and have not reached the cloud yet. */}
            <button
              type="button"
              className={`qk-queue ${stats.waiting > 0 ? "has-waiting" : ""}`}
              onClick={openQueue}
              aria-haspopup="dialog"
            >
              <span className="qk-queue-count">{stats.waiting}</span>
              <span className="qk-queue-copy">
                <span className="qk-queue-title">Offline queue</span>
                <span className="qk-queue-note">
                  {stats.waiting > 0
                    ? `${stats.waiting} ${stats.waiting === 1 ? "log waits" : "logs wait"} on the tablet. Tap to see each log.`
                    : "Empty. Every log reached the cloud."}
                </span>
              </span>
              <span className="qk-queue-arrow" aria-hidden>
                ›
              </span>
            </button>

            <dl className="qk-rows">
              <div>
                <dt>Camera</dt>
                <dd data-ok={cameraOn}>{cameraOn ? "Live" : (cameraError ?? "Not started")}</dd>
              </div>
              <div>
                <dt>Network</dt>
                <dd data-ok={online}>{online ? "Online" : "Offline"}</dd>
              </div>
              <div>
                <dt>Records on tablet</dt>
                <dd>{stats.students}</dd>
              </div>
              <div>
                <dt>Logs stored</dt>
                <dd>{stats.logs}</dd>
              </div>
              <div>
                <dt>Last sync</dt>
                <dd>
                  {syncInfo.at
                    ? new Date(syncInfo.at).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "Never"}
                </dd>
              </div>
            </dl>

            {syncInfo.error && <p className="qk-alert">Sync note: {syncInfo.error}</p>}
            {rebuildNote && <p className="qk-alert">{rebuildNote}</p>}

            <div className="qk-actions">
              <button type="button" className="qk-btn is-primary" onClick={forceSync} disabled={syncing}>
                {syncing ? "Syncing…" : "Force sync"}
              </button>
              <button
                type="button"
                className="qk-btn"
                onClick={() => void rebuildTemplates()}
                disabled={rebuildBusy}
              >
                {rebuildBusy ? "Building templates…" : "Rebuild face templates"}
              </button>
              <button type="button" className="qk-btn" onClick={() => window.location.reload()}>
                Reload terminal
              </button>
            </div>

            <p className="qk-drawer-foot">
              Smart Gate kiosk · Gate 01 · logs are kept on the tablet until they upload
            </p>
          </aside>
        </div>
      )}

      {/* The queue card opens this list: one row per log that waits on the
          tablet, so the operator can see the name, the type and the verdict. */}
      {queueOpen && (
        <div className="qk-modal-scrim" role="presentation" onClick={() => setQueueOpen(false)}>
          <div
            className="qk-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Logs waiting to sync"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="qk-modal-head">
              <div>
                <p className="qk-eyebrow">Offline queue</p>
                <h2 className="qk-modal-title">
                  {queueLogs.length === 0
                    ? "Nothing waits"
                    : `${queueLogs.length} ${queueLogs.length === 1 ? "log waits" : "logs wait"}`}
                </h2>
              </div>
              <button
                type="button"
                className="qk-drawer-close"
                onClick={() => setQueueOpen(false)}
              >
                Close
              </button>
            </header>

            <p className="qk-modal-note">
              These reads stay on the tablet until the cloud takes them. Force sync sends them
              now.
            </p>

            {queueLoading ? (
              <p className="qk-modal-note">Reading the tablet…</p>
            ) : queueLogs.length === 0 ? (
              <p className="qk-modal-empty">The queue is empty. Every log reached the cloud.</p>
            ) : (
              <ol className="qk-loglist">
                {queueLogs.map((log) => (
                  <li
                    key={log.sync_id}
                    className="qk-logitem"
                    data-ok={log.success ? "true" : "false"}
                  >
                    <span className="qk-log-who">{log.person_name ?? "Unknown ID"}</span>
                    <span className="qk-log-verdict">
                      {log.success ? "Access granted" : "Access denied"}
                    </span>
                    <span className="qk-log-meta">
                      {log.person_type === "guest" ? "Guest" : "Student"} ·{" "}
                      {new Date(log.device_timestamp).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </li>
                ))}
              </ol>
            )}

            <div className="qk-actions">
              <button
                type="button"
                className="qk-btn is-primary"
                onClick={() => void forceSync()}
                disabled={syncing}
              >
                {syncing ? "Syncing…" : "Force sync"}
              </button>
            </div>
          </div>
        </div>
      )}

      {!started && (
        <button type="button" className="qk-start" onClick={start}>
          <span className="qk-guilloche" aria-hidden />
          <span className="qk-watermark" aria-hidden>
            ISUFST
          </span>

          <header className="qk-start-top">
            <span className="qk-chip is-ghost">{clock}</span>
          </header>

          <div className="qk-start-core">
            <div className="qk-crest">
              <span className="qk-ring is-outer" />
              <span className="qk-ring is-dashed" />
              <span className="qk-ring" />
              <span className="qk-crest-plate">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/isufst-logo.png" alt="ISUFST" />
              </span>
            </div>

            <p className="qk-start-overline">
              Iloilo State University of Fisheries Science and Technology
            </p>
            <h1 className="qk-start-title">
              Tap to <em>scan</em>
            </h1>
            <span className="qk-start-rule" aria-hidden />
            <p className="qk-start-sub">Smart Gate · QR or face access terminal</p>
            <span className="qk-cta">
              <span className="qk-cta-dot" />
              Press anywhere to begin
            </span>
          </div>

          <footer className="qk-start-foot">
            <span>Gate 01 · Main entrance</span>
            <span className="qk-sep" aria-hidden />
            <span>{enrolled} records offline</span>
            <span className="qk-sep" aria-hidden />
            <span>School ID or face</span>
          </footer>
        </button>
      )}
    </main>
  );
}
