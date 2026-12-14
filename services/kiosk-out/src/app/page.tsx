"use client";

/**
 * Smart Gate exit kiosk — QR or face terminal
 * ===========================================
 * This is kiosk 2, the exit gate. It is a copy of kiosk 1 with one difference:
 * every read is a time out. The gate reads the school-ID QR or a face, shows
 * the record with the time the person left, and writes the log with direction
 * "out".
 *
 * The kiosk drives no barrier and no controller. It reads the code, shows the
 * record and writes the log. All gate hardware is out of this app.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { decideQrAccess, type QrAccessDecision } from "@/lib/accessCard";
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
import { buildTemplatesForStudent, photoUrlsOf } from "@/lib/templates";
import {
  detectFaces,
  getFaceEmbedding,
  initFaceDetector,
  initFaceRecognizer,
  matchFace,
  type EnrolledFace,
} from "@/lib/face";
import { normalizeStudentId, parseQrPayload } from "@/lib/qr";
import { decodeQrText, decodeQrTextWithZxing } from "@/lib/qrScan";
import { fullSync, initSupabase, uploadLogs } from "@/lib/supabase";
import { startHeartbeat, stopHeartbeat } from "@/lib/heartbeat";
import { playCue, unlockAudio } from "@/lib/voice";

// ─── Timing ─────────────────────────────────────────────────

/** How long one record card stays up, then it clears by itself. */
const CARD_HOLD_MS = 5_000;

/** Two students can be on screen at once. A third one waits. */
const MAX_CARDS = 2;

/** How long the "please wait" note stays up. */
const WAIT_NOTICE_MS = 3_000;

/** Camera read interval — about 12 tries a second. */
const SCAN_INTERVAL_MS = 80;

/**
 * Side of the square ZXing reads, in pixels. The guide box fills about two
 * thirds of the frame, so 640 keeps the modules sharp and halves the work of
 * a 900 pixel square. A smaller square means the code is read sooner.
 */
const ZXING_SIZE = 640;

/** Which phone camera the terminal uses. The tablet keeps the choice. */
type CameraSide = "environment" | "user";
const CAMERA_SIDE_KEY = "smart-gate-camera-side";
/** The camera picked by name, for a laptop or a PC with two cameras. */
const CAMERA_ID_KEY = "smart-gate-camera-id";

/**
 * A code that the camera has not seen for this long counts as a new scan.
 * A code held up is read again only after it leaves the frame, so one held
 * ID is one record, and the card never comes back after it has cleared.
 */
const CODE_GAP_MS = 1_500;

/** How often the camera tries a face match. */
const FACE_INTERVAL_MS = 900;

/** The same face is ignored for this long, so one person is one record. */
const FACE_COOLDOWN_MS = 20_000;

/** A face must read at least this well before it is used. */
const FACE_MIN_DETECT = 0.5;

/** A face model that failed to load is tried again after this long. */
const FACE_RETRY_MS = 30_000;

type ScanMethod = "qr" | "face";

interface ScanRecord {
  /** Unique per card, so each card frees its own slot. */
  key: string;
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

/** Scan time as the card prints it, e.g. "12:14 AM". */
function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

/** First letters of the name, for a record with no photo. */function initialsOf(name: string | null | undefined): string {
  return (name ?? "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Keep the terminal upright. A phone honours this in an installed app or in
 * full screen; a browser that refuses keeps its own rotation, and the
 * "turn the device upright" cover shows instead.
 */
function lockPortrait(): void {
  try {
    // The lock is not in every browser or in the TypeScript types, so it is
    // asked for softly: a browser without it only rejects the promise.
    const orientation = screen.orientation as unknown as {
      lock?: (value: string) => Promise<void>;
    };
    const request = orientation.lock?.("portrait");
    if (request) void request.catch(() => {});
  } catch {
    // No orientation lock on this browser. The cover handles it.
  }
}

export default function QrTerminalPage() {
  const [started, setStarted] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  /** The back camera by default; the operator can pick the front one. */
  const [cameraSide, setCameraSide] = useState<CameraSide>("environment");
  /** Cameras the browser can see. The list arrives after the camera opens. */
  const [cameras, setCameras] = useState<{ id: string; label: string }[]>([]);
  /** The camera chosen by name. Empty means "use the side". */
  const [cameraId, setCameraId] = useState("");
  const [records, setRecords] = useState<ScanRecord[]>([]);
  /** A third student scanned while two cards were still up. */
  const [waitNotice, setWaitNotice] = useState(false);
  const [clock, setClock] = useState("");
  const [enrolled, setEnrolled] = useState(0);
  const [faceReady, setFaceReady] = useState(false);
  /** Why the face engine is not ready yet, shown in the health panel. */
  const [faceNote, setFaceNote] = useState("");
  /** Photos that failed to load, by URL, so one broken photo never hides both cards. */
  const [failedPhotos, setFailedPhotos] = useState<string[]>([]);
  /** Text of a code the camera read that is not a school ID. */
  const [otherCode, setOtherCode] = useState<string | null>(null);
  /** Live read-out, only when the address carries `?debug=1`. */
  const [debugLine, setDebugLine] = useState<string | null>(null);
  const debugRef = useRef(false);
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
  /** The camera on screen, kept here so a switch leaves it running. */
  const activeStreamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceCanvasRef = useRef<HTMLCanvasElement | null>(null);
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
  const otherCodeRef = useRef<string | null>(null);
  /** Cards on screen, newest last. A ref so a scan reads the count at once. */
  const recordsRef = useRef<ScanRecord[]>([]);
  /**
   * When each person last got a card. One person is one card: a second read
   * inside the five second hold shows nothing.
   */
  const lastShownRef = useRef<Map<string, number>>(new Map());
  /** One clear timer per card, so each card frees its own slot. */
  const holdTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const waitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Debug read-out ────────────────────────────────────────
  // `?debug=1` prints what the camera read, on the screen. It is how a gate
  // with a code that will not read gets looked at without a console.
  useEffect(() => {
    debugRef.current = new URLSearchParams(window.location.search).has("debug");
  }, []);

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

  // ── Camera side ───────────────────────────────────────────
  // Read the saved side before the camera starts, so the tablet opens the
  // same camera after a reload.
  useEffect(() => {
    const savedSide = window.localStorage.getItem(CAMERA_SIDE_KEY);
    if (savedSide === "environment" || savedSide === "user") setCameraSide(savedSide);
    setCameraId(window.localStorage.getItem(CAMERA_ID_KEY) ?? "");
  }, []);

  /** Flip between the back and the front camera and remember the choice. */
  const pickCameraSide = useCallback((side: CameraSide) => {
    window.localStorage.setItem(CAMERA_SIDE_KEY, side);
    window.localStorage.removeItem(CAMERA_ID_KEY);
    setCameraId("");
    setCameraSide(side);
  }, []);

  /** Read the camera list. Labels show only after the camera is allowed. */
  const listCameras = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameras(
        devices
          .filter((device) => device.kind === "videoinput")
          .map((device, index) => ({
            id: device.deviceId,
            label: device.label || `Camera ${index + 1}`,
          })),
      );
    } catch {
      // A browser without a camera list keeps the Back / Front buttons only.
    }
  }, []);

  /** Pick one camera by name, or go back to the browser's choice. */
  const pickCamera = useCallback((id: string) => {
    if (id) window.localStorage.setItem(CAMERA_ID_KEY, id);
    else window.localStorage.removeItem(CAMERA_ID_KEY);
    setCameraId(id);
  }, []);

  /**
   * Step to the next camera. The list is read at press time, because a camera
   * can be plugged in after the kiosk starts. A browser that hides the camera
   * ids gets the front/back switch instead, and the panel says which one ran.
   */
  const switchCameraDevice = useCallback(async () => {
    let list: MediaDeviceInfo[] = [];
    try {
      list = (await navigator.mediaDevices.enumerateDevices()).filter(
        (device) => device.kind === "videoinput",
      );
      setCameras(
        list.map((device, index) => ({
          id: device.deviceId,
          label: device.label || `Camera ${index + 1}`,
        })),
      );
    } catch {
      // No list at all: the side switch below still runs.
    }

    const usable = list.filter((device) => device.deviceId);
    console.info("[Camera] switch pressed", {
      seen: list.length,
      usable: usable.length,
      now: cameraId || cameraSide,
    });

    if (usable.length >= 2) {
      // Start from the camera on screen now, so one press changes the picture.
      const liveDevice = (() => {
        const stream = videoRef.current?.srcObject;
        return stream instanceof MediaStream
          ? (stream.getVideoTracks()[0]?.getSettings().deviceId ?? "")
          : "";
      })();
      const current = cameraId || liveDevice;
      const index = usable.findIndex((device) => device.deviceId === current);
      const next = usable[(index + 1) % usable.length];
      window.localStorage.setItem(CAMERA_ID_KEY, next.deviceId);
      setCameraId(next.deviceId);
      return;
    }

    // One camera, or no names to pick from: ask for the other side.
    const nextSide: CameraSide = cameraSide === "environment" ? "user" : "environment";
    window.localStorage.setItem(CAMERA_SIDE_KEY, nextSide);
    window.localStorage.removeItem(CAMERA_ID_KEY);
    setCameraId("");
    setCameraSide(nextSide);
  }, [cameraId, cameraSide]);

  // ── Camera ────────────────────────────────────────────────
  // The side and the camera name are dependencies: a new one reopens the
  // camera. The old camera stays open until the new one shows a frame,
  // because a camera that is stopped and asked for again at once answers
  // "busy" and the kiosk would stay on the old picture.
  useEffect(() => {
    if (!started) return;
    let cancelled = false;
    setCameraError(null);
    (async () => {
      try {
        const wanted: MediaTrackConstraints = {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        };
        if (cameraId) wanted.deviceId = { exact: cameraId };
        else wanted.facingMode = { ideal: cameraSide };

        // A camera that was just closed can stay busy for a moment.
        const openCamera = async (): Promise<MediaStream> => {
          try {
            return await navigator.mediaDevices.getUserMedia({ video: wanted, audio: false });
          } catch (err) {
            const name = err instanceof Error ? err.name : "";
            if (name !== "NotReadableError" && name !== "AbortError") throw err;
            await new Promise((resolve) => setTimeout(resolve, 450));
            return navigator.mediaDevices.getUserMedia({ video: wanted, audio: false });
          }
        };

        const stream = await openCamera();
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const previous = video.srcObject instanceof MediaStream ? video.srcObject : null;
        video.srcObject = stream;
        activeStreamRef.current = stream;
        await video.play().catch(() => {});
        // The old camera goes off only now, so the new one already runs.
        previous?.getTracks().forEach((t) => t.stop());
        // Auto focus and auto exposure. A held-up ID moves closer and further
        // every second, and a fixed focus leaves the code soft. A browser that
        // does not know these modes ignores them.
        stream
          .getVideoTracks()[0]
          ?.applyConstraints({
            advanced: [
              { focusMode: "continuous" },
              { exposureMode: "continuous" },
              { whiteBalanceMode: "continuous" },
            ] as unknown as MediaTrackConstraintSet[],
          })
          .catch(() => {});
        setCameraOn(true);
        // The list is read after the first frame, because a browser hides the
        // camera names until the camera is allowed.
        void listCameras();
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        // Only a camera that is really gone clears the saved name. A busy one
        // keeps it, so the next press of Switch goes to the same camera.
        const gone = name === "OverconstrainedError" || name === "NotFoundError";
        if (cameraId && gone) {
          window.localStorage.removeItem(CAMERA_ID_KEY);
          setCameraId("");
        }
        setCameraOn(false);
        setCameraError(
          name === "NotAllowedError"
            ? "Camera is blocked. Allow the camera, then reload."
            : name === "NotReadableError"
              ? "Camera is busy. Close the app that uses it, then press Switch."
              : cameraId
                ? "That camera did not open. Press Switch for the next one."
                : "No camera found. Check the camera cable.",
        );
      }
    })();
    // The old stream is stopped by the next run, once the new one plays.
    return () => {
      cancelled = true;
    };
  }, [started, cameraSide, cameraId, listCameras]);

  // The camera goes off when the terminal closes.
  useEffect(
    () => () => {
      activeStreamRef.current?.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
    },
    [],
  );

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
        kioskName: "Gate 02 · Exit",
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

  // ── Cards on screen ───────────────────────────────────────
  const commitRecords = useCallback((next: ScanRecord[]) => {
    recordsRef.current = next;
    setRecords(next);
  }, []);

  /** Take one card off the screen and free its slot. */
  const clearRecord = useCallback(
    (key: string) => {
      const timer = holdTimersRef.current.get(key);
      if (timer) {
        clearTimeout(timer);
        holdTimersRef.current.delete(key);
      }
      commitRecords(recordsRef.current.filter((item) => item.key !== key));
    },
    [commitRecords],
  );

  /** Two cards fill the screen. A third student is asked to wait. */
  const flashWait = useCallback(() => {
    if (waitTimerRef.current) clearTimeout(waitTimerRef.current);
    setWaitNotice(true);
    waitTimerRef.current = setTimeout(() => setWaitNotice(false), WAIT_NOTICE_MS);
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
    ) => {
      try {
        await addLog({
          person_id: person?.id ?? null,
          person_name: person?.name ?? null,
          person_type: (person?.uniform_type ?? "") === "guest" ? "guest" : "student",
          // This is the exit gate: every read is a time out.
          direction: "out",
          method,
          // `success` is the access decision. The kiosk drives no barrier, so
          // there is no gate state to report.
          success: decision.allowed,
          confidence,
          failure_reason: decision.allowed ? null : decision.reasonCode,
          uniform_ok: null,
          reason_code: decision.reasonCode,
          decision_note: decision.note,
          client_id: "kiosk-out",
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
    ) => {
      // Two cards are the limit. The third student waits for one to clear.
      if (recordsRef.current.length >= MAX_CARDS) {
        flashWait();
        return;
      }

      const now = Date.now();

      // One person, one card. A card that is still up for this person is not
      // drawn a second time, and the same person cannot fill both slots. The
      // hold counts from the moment the card appeared, so the next card for
      // this person is only possible after it has cleared.
      const personKey = person?.id ?? scannedId;
      const samePerson = (item: ScanRecord) =>
        (item.person?.id ?? item.scannedId) === personKey;
      if (recordsRef.current.some(samePerson)) return;
      if (now - (lastShownRef.current.get(personKey) ?? 0) < CARD_HOLD_MS) return;
      lastShownRef.current.set(personKey, now);

      const decision = decideQrAccess({
        found: !!person,
        isActive: person?.is_active ?? false,
        isGuest: (person?.uniform_type ?? "") === "guest",
        validUntil: person?.valid_until ?? null,
        now,
      });

      const key = `${method}-${scannedId}-${now}`;
      commitRecords([
        ...recordsRef.current,
        { key, person, scannedId, decision, method, at: now },
      ]);
      holdTimersRef.current.set(
        key,
        setTimeout(() => clearRecord(key), CARD_HOLD_MS),
      );

      playCue(
        decision.allowed ? "grant" : decision.status === "unknown" ? "unknown" : "deny",
      );
      await writeLog(person, decision, method, confidence);
    },
    [commitRecords, clearRecord, flashWait, writeLog],
  );

  // ── One code → record → log ───────────────────────────────
  const handleCode = useCallback(
    async (rawId: string) => {
      const key = normalizeStudentId(rawId);
      if (!key) return;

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

      await showRecord(person, key, "qr", null);
    },
    [showRecord],
  );

  // ── Face engine ───────────────────────────────────────────
  // A person may enter with the school-ID code OR with their face. The models
  // live on the tablet, but they download from a CDN the first time.
  useEffect(() => {
    if (!started) return;
    let alive = true;
    let retry: number | null = null;

    // The models download from a CDN, and a gate can start before the campus
    // link is up. A failed load is tried again, so a slow start does not leave
    // the camera blind to faces until someone reloads the tablet.
    const boot = async () => {
      const detector = await initFaceDetector().catch(() => false);
      if (!alive) return;
      if (!detector) {
        setFaceNote("No model · retrying");
        retry = window.setTimeout(() => void boot(), FACE_RETRY_MS);
        return;
      }
      const recognizer = await initFaceRecognizer().catch(() => false);
      if (!alive) return;
      if (!recognizer) {
        setFaceNote("No model · retrying");
        retry = window.setTimeout(() => void boot(), FACE_RETRY_MS);
        return;
      }
      const faces = await getEnrolledFaces();
      if (!alive) return;
      enrolledFacesRef.current = faces as unknown as EnrolledFace[];
      try {
        const settings = await getSyncSettings();
        matchThresholdRef.current = settings.matchThreshold;
      } catch {
        // Keep the default threshold.
      }
      setFaceNote("");
      setFaceReady(true);

      // A new or changed student arrives from the cloud with no template. Build
      // the missing ones now, in the background, so a fresh tablet can read
      // faces without anyone pressing a button first.
      const all = await getAllStudents();
      const missing = all.filter(
        (s) => s.embeddings.length === 0 && photoUrlsOf(s.photo_url).length > 0,
      );
      if (missing.length === 0 || !alive) return;

      // One profile at a time with a short pause between them: the gate stays
      // usable while the tablet fills in its templates.
      for (let i = 0; i < missing.length; i++) {
        if (!alive) return;
        await buildTemplatesForStudent(missing[i]);
        if (i === 0 || (i + 1) % 4 === 0) {
          enrolledFacesRef.current = (await getEnrolledFaces()) as unknown as EnrolledFace[];
        }
        setFaceNote(`Building faces · ${i + 1}/${missing.length}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!alive) return;
      enrolledFacesRef.current = (await getEnrolledFaces()) as unknown as EnrolledFace[];
      setFaceNote("");
    };

    void boot();
    return () => {
      alive = false;
      if (retry) window.clearTimeout(retry);
    };
  }, [started, enrolled]);

  // ── Face read loop ────────────────────────────────────────
  useEffect(() => {
    if (!started || !cameraOn || !faceReady) return;
    const timer = setInterval(async () => {
      if (faceBusyRef.current) return;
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
        if (!embedding) return;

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
        if (!person) return;

        lastFaceRef.current = { id: person.id, at: now };
        await showRecord(
          person,
          person.student_id,
          "face",
          Math.round(match.confidence * 100) / 100,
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
  // Reads about twelve times a second and never waits for the last read to
  // finish, so a slow frame drops instead of holding the queue.
  //
  // The browser's own barcode reader goes first. On Android it reads a tilted,
  // blurry or glarey code that a plain pixel decoder drops, and it costs far
  // less than one frame. jsQR then runs the cheap pass. Its clean-up passes —
  // sharper, stretched, turned, zoomed — run every fourth try, so the loop stays
  // light while a hard code still gets the extra work.
  //
  // The same loop watches the light. A dark frame asks the camera for the torch
  // and a bright frame turns it off again, so a gate at night still reads.
  useEffect(() => {
    if (!started || !cameraOn) return;

    interface NativeDetector {
      detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
    }
    const Detector = (
      window as unknown as {
        BarcodeDetector?: new (options: { formats: string[] }) => NativeDetector;
      }
    ).BarcodeDetector;
    let detector: NativeDetector | null = null;
    try {
      if (Detector) detector = new Detector({ formats: ["qr_code"] });
    } catch {
      detector = null;
    }

    const probe = document.createElement("canvas");
    probe.width = 64;
    probe.height = 36;
    const probeCtx = probe.getContext("2d", { willReadFrequently: true });

    /** Square cut from the middle of the camera picture, for ZXing. */
    const zxCanvas = document.createElement("canvas");

    let stopped = false;
    let busy = false;
    let attempt = 0;
    let torchOn = false;
    let darkTicks = 0;
    let brightTicks = 0;
    /** When each code was last seen in the frame, so a held card is one read. */
    const seenAt = new Map<string, number>();

    const videoTrack = (): MediaStreamTrack | null => {
      const video = videoRef.current;
      return video?.srcObject instanceof MediaStream ? video.srcObject.getVideoTracks()[0] : null;
    };

    const setTorch = (on: boolean) => {
      const track = videoTrack();
      if (!track) return;
      torchOn = on;
      track
        .applyConstraints({ advanced: [{ torch: on }] as unknown as MediaTrackConstraintSet[] })
        .catch(() => {
          torchOn = !on;
        });
    };

    /** Mean brightness of the frame, 0 (black) to 255 (white). */
    const luma = (video: HTMLVideoElement): number | null => {
      if (!probeCtx) return null;
      probeCtx.drawImage(video, 0, 0, probe.width, probe.height);
      const pixels = probeCtx.getImageData(0, 0, probe.width, probe.height).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum += (pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) / 1000;
      }
      return sum / (probe.width * probe.height);
    };

    /**
     * Ask the camera for a shorter or longer exposure. A phone screen held up
     * at full brightness throws a white glare across the code, and the white
     * modules melt into the white paper. A shorter exposure keeps them apart.
     * The request is clamped to what the camera offers, and a camera without
     * the control is left alone.
     */
    let exposure = 0;
    const setExposure = (value: number, shortest = false) => {
      if (!shortest && value === exposure) return;
      const track = videoTrack();
      if (!track) return;
      const caps = track.getCapabilities?.() as
        | (MediaTrackCapabilities & {
            exposureCompensation?: { min: number; max: number };
          })
        | undefined;
      const range = caps?.exposureCompensation;
      if (!range) return;
      const next = shortest
        ? range.min
        : Math.min(range.max, Math.max(range.min, value));
      if (next === exposure) return;
      exposure = next;
      track
        .applyConstraints({
          advanced: [{ exposureCompensation: next }] as unknown as MediaTrackConstraintSet[],
        })
        .catch(() => {
          exposure = 0;
        });
    };

    const run = async () => {
      if (stopped || busy) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return;

      busy = true;
      try {
        const width = 720;
        const height = Math.round((video.videoHeight / video.videoWidth) * width);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, width, height);

        attempt += 1;

        // Auto light, sampled every fifth try so the read stays cheap.
        if (attempt % 5 === 1) {
          const caps = videoTrack()?.getCapabilities?.() as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          const brightness = luma(video);
          if (brightness !== null) {
            if (brightness > 190) {
              // Glare. A phone screen at full brightness is the usual cause.
              // Ask for the shortest exposure the camera has, so the white of
              // the screen stops flooding the modules. The setting holds long
              // enough that the picture does not flicker between two values.
              brightTicks = 12;
              darkTicks = 0;
              setExposure(-4, true);
              if (torchOn) setTorch(false);
            } else if (brightness < 60) {
              // Dim gate. Longer exposure first, then the torch.
              darkTicks += 1;
              brightTicks = 0;
              setExposure(1);
              if (!torchOn && darkTicks >= 3 && caps?.torch) setTorch(true);
            } else if (torchOn && brightness > 130 && ++brightTicks >= 6) {
              // The torch did its job; the frame is lit.
              setTorch(false);
              brightTicks = 0;
            } else if (brightTicks > 0) {
              // Ease back to the camera's own exposure after the glare passes.
              brightTicks -= 1;
              darkTicks = 0;
              if (brightTicks === 0) setExposure(0);
            } else {
              darkTicks = 0;
            }
          }
        }

        let raw: string | null = null;
        if (detector) {
          try {
            const found = await detector.detect(video);
            raw = found.find((hit) => hit.rawValue)?.rawValue ?? null;
          } catch {
            // A browser that refuses the file format is no worse than none.
            detector = null;
          }
        }
        const deep = attempt % 4 === 1;
        const startedAt = performance.now();

        // Cheap jsQR first. It is the fastest reader on a clean code.
        if (!raw) raw = decodeQrText(canvas, false);
        const jsqrText = raw;

        // ZXing next, on every try. It is the reader that copes with low
        // contrast, glare and any angle. It reads a sharp square cut from the
        // middle of the camera picture — the part the box covers — and it is
        // quick enough to run on each tick once its WebAssembly is loaded.
        let zxingText: string | null = null;
        if (!raw) {
          const side = Math.round(Math.min(video.videoWidth, video.videoHeight) * 0.62);
          const cx = Math.round((video.videoWidth - side) / 2);
          const cy = Math.round((video.videoHeight - side) / 2);
          zxCanvas.width = ZXING_SIZE;
          zxCanvas.height = ZXING_SIZE;
          const zxCtx = zxCanvas.getContext("2d", { willReadFrequently: true });
          if (zxCtx) {
            zxCtx.drawImage(video, cx, cy, side, side, 0, 0, ZXING_SIZE, ZXING_SIZE);
            zxingText = await decodeQrTextWithZxing(
              zxCtx.getImageData(0, 0, ZXING_SIZE, ZXING_SIZE),
            );
            if (zxingText) raw = zxingText;
          }
        }

        // jsQR clean-up passes last: sharper, turned, pale. Rare now.
        if (!raw && deep) raw = decodeQrText(canvas, true);

        if (debugRef.current && deep) {
          const brightness = luma(video);
          const seen = raw ? ` · text "${raw.slice(0, 28)}"` : "";
          const which = jsqrText ? "jsQR" : zxingText ? "ZXing" : "none";
          setDebugLine(
            `frame ${canvas.width}x${canvas.height} · light ${brightness === null ? "?" : Math.round(brightness)} · read by ${which} · ${Math.round(performance.now() - startedAt)}ms${seen}`,
          );
        }

        // Any code reads. Only a school ID opens the gate. A code that is not
        // one is said out loud on the strip, so a student who holds up a shop
        // loyalty code sees why nothing happened.
        const id = parseQrPayload(raw);
        if (id) {
          if (otherCodeRef.current) {
            otherCodeRef.current = null;
            setOtherCode(null);
          }
          // A card that stays in the frame is one read, however long it stays.
          // The code must leave the camera for CODE_GAP_MS before the same
          // code counts again, so a card that is still up is never read twice
          // and the card never comes back after it has cleared.
          const at = performance.now();
          const lastSeen = seenAt.get(id) ?? 0;
          seenAt.set(id, at);
          if (at - lastSeen > CODE_GAP_MS) void handleCode(id);
        } else if (raw) {
          const text = raw.trim().slice(0, 40);
          if (text !== otherCodeRef.current) {
            otherCodeRef.current = text;
            setOtherCode(text);
          }
        } else if (otherCodeRef.current) {
          otherCodeRef.current = null;
          setOtherCode(null);
        }
      } finally {
        busy = false;
      }
    };

    const timer = window.setInterval(() => void run(), SCAN_INTERVAL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [started, cameraOn, handleCode]);

  // ── Dev-only test hook ────────────────────────────────────
  // `?testId=<id>` shows one record without a printed code, and a second
  // `testId` follows 1.2 s later, so the two-student screen can be seen. It is
  // compiled out of the production build, so the demo terminal has no way in
  // without a code. It waits for the tablet records, else the lookup finds
  // nothing.
  const testIdUsedRef = useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    if (testIdUsedRef.current || enrolled === 0) return;
    const ids = new URLSearchParams(window.location.search).getAll("testId");
    if (ids.length === 0) return;
    testIdUsedRef.current = true;
    setStarted(true);
    ids.forEach((id, index) => {
      window.setTimeout(() => void handleCode(id), index * 1_200);
    });
  }, [enrolled, handleCode]);

  // Drop every card timer when the terminal closes.
  useEffect(
    () => () => {
      holdTimersRef.current.forEach((timer) => clearTimeout(timer));
      holdTimersRef.current.clear();
      if (waitTimerRef.current) clearTimeout(waitTimerRef.current);
    },
    [],
  );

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
    // A camera plugged in after the start shows up here.
    void listCameras();
  };

  const openQueue = () => {
    setQueueOpen(true);
    void loadQueue();
  };

  const start = () => {
    unlockAudio();
    lockPortrait();
    setStarted(true);
  };

  const shown = records.length;
  const stripText = cameraError
    ? cameraError
    : shown === 1
      ? `${records[0].person?.name ?? "Unknown ID"} · record shown`
      : shown > 1
        ? `${shown} students on screen · record shown`
        : started
          ? otherCode
            ? `Not a QR pass · ${otherCode}`
            : "Looking for a QR pass"
          : "Ready";

  return (
    <main
      className={["qk-root", shown ? "has-record" : "", shown > 1 ? "has-pair" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      {debugLine && <p className="qk-debug">{debugLine}</p>}

      {/* A third code while two cards are still up. The gate asks the student
          to wait; no card and no log, so nobody is counted twice. */}
      {waitNotice && (
        <div className="qk-wait" role="status">
          <p className="qk-wait-kicker">Two students on screen</p>
          <p className="qk-wait-title">Please wait</p>
          <p className="qk-wait-note">Scan again when one card clears.</p>
        </div>
      )}
      <section className="qk-stage">
        <video ref={videoRef} className="qk-video" playsInline muted autoPlay />
        <canvas ref={canvasRef} className="qk-hidden" />
        <canvas ref={faceCanvasRef} className="qk-hidden" />
        <div className="qk-vignette" aria-hidden />

        <header className="qk-topbar">
          <div className="qk-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/isufst-logo-light.png"
              alt="ISUFST"
              className="qk-logo"
            />
            <div>
              <p className="qk-school">Iloilo State University of Fisheries Science and Technology</p>
              <p className="qk-sub">Smart Gate · Gate 02 · Exit Gate</p>
            </div>
          </div>
          <div className="qk-status">
            <span className="qk-clock">{clock}</span>
          </div>
        </header>

        <div className={`qk-scan ${shown ? "is-dim" : ""}`}>
          <div className="qk-frame">
            <span className="qk-corner qk-tl" />
            <span className="qk-corner qk-tr" />
            <span className="qk-corner qk-bl" />
            <span className="qk-corner qk-br" />
            <span className="qk-sweep" />
          </div>
          <div className="qk-scan-copy">
            <p className="qk-scan-kicker">Gate 02 · Exit gate</p>
            <h1 className="qk-scan-title">
              Show your <em>QR code</em>
            </h1>
            <span className="qk-scan-rule" aria-hidden />
            <p className="qk-scan-hint">
              {enrolled > 0
                ? `${enrolled} records on this terminal`
                : "Waiting for records to load"}
            </p>
          </div>
        </div>

        {/* While the records load, hold the shape of the card that will appear,
            so the screen never looks empty or frozen. */}
        {started && !shown && enrolled === 0 && (
          <div className="qk-skel" aria-hidden>
            <span className="qk-skel-photo" />
            <div className="qk-skel-lines">
              <span className="qk-skel-line" style={{ width: "38%" }} />
              <span className="qk-skel-line is-big" style={{ width: "68%" }} />
              <span className="qk-skel-line" style={{ width: "52%" }} />
            </div>
          </div>
        )}

        <div className={`qk-strip ${shown ? "is-hidden" : ""}`}>
          <span className="qk-dot-pulse" />
          {stripText}
        </div>
      </section>

      <section
        className={`qk-sheet ${shown ? "is-open" : ""} ${shown > 1 ? "is-pair" : ""}`}
        aria-hidden={!shown}
      >
        <div className={`qk-cards ${shown > 1 ? "is-pair" : ""}`}>
          {records.map((entry) => {
            const photo = firstPhotoUrl(entry.person?.photo_url);
            const photoOk = !!photo && !failedPhotos.includes(photo);
            const ok = entry.decision.allowed;
            // A guest carries a host name here; a student carries the school ID.
            const idNumber =
              entry.person?.uniform_type === "guest"
                ? entry.person?.host_name || entry.scannedId
                : entry.person?.student_id || entry.scannedId;
            return (
              <article className="qk-card" key={entry.key}>
                {/* Blue band: the time this person went out. */}
                <div className="qk-id-band">
                  <span className="qk-band-label">Time out</span>
                  <span className="qk-band-time">{timeLabel(entry.at)}</span>
                </div>

                {/* Printed-ID shape: the photo on the left, the school logo and
                    the verdict in the column to its right. */}
                <div className="qk-id-top">
                  <div className="qk-portrait" data-tone={ok ? "ok" : "no"}>
                    {photoOk ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={photo ?? ""}
                        alt={entry.person?.name ?? ""}
                        onError={() =>
                          setFailedPhotos((prev) =>
                            prev.includes(photo as string) ? prev : [...prev, photo as string],
                          )
                        }
                      />
                    ) : (
                      <span className="qk-initials">
                        {initialsOf(entry.person?.name) || "?"}
                      </span>
                    )}
                  </div>

                  <div className="qk-id-side">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/isufst-logo.png" alt="ISUFST" className="qk-id-logo" />
                    <span className="qk-id-campus">Dingle Campus</span>
                    <span className="qk-grant" data-ok={ok}>
                      {ok ? "Granted" : "Denied"}
                    </span>
                  </div>
                </div>

                <p className="qk-id-no">
                  <span>{entry.person?.uniform_type === "guest" ? "Host" : "ID No."}</span>
                  {/* A long number steps down a size, so it is never cut. */}
                  <strong data-long={String(idNumber).length > 9 ? "true" : undefined}>
                    {idNumber}
                  </strong>
                  {/* Three sharp chevrons past the open end of the strip, as
                      on the printed ID. */}
                  <svg
                    className="qk-id-chevrons"
                    viewBox="0 0 68 40"
                    preserveAspectRatio="none"
                    aria-hidden
                  >
                    <path d="M2 2 L18 20 L2 38" />
                    <path d="M26 2 L42 20 L26 38" />
                    <path d="M50 2 L66 20 L50 38" />
                  </svg>
                </p>

                <div className="qk-id-lines">
                  <h2 className="qk-name">{entry.person?.name ?? "ID not recognised"}</h2>
                  <p className="qk-id-course">
                    {entry.person?.uniform_type === "guest"
                      ? entry.person?.purpose || "Guest"
                      : entry.person?.department || "—"}
                  </p>
                  {/* The reason shows only when the card says no. */}
                  {!ok && <p className="qk-note">{entry.decision.note}</p>}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {started && !shown && (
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
                <dt>Camera side</dt>
                <dd>
                  <span className="qk-camera-switch">
                    <button
                      type="button"
                      onClick={() => pickCameraSide("environment")}
                      data-on={cameraSide === "environment"}
                      aria-pressed={cameraSide === "environment"}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={() => pickCameraSide("user")}
                      data-on={cameraSide === "user"}
                      aria-pressed={cameraSide === "user"}
                    >
                      Front
                    </button>
                  </span>
                </dd>
              </div>
              <div>
                <dt>Camera device</dt>
                <dd>
                  <span className="qk-camera-pick">
                    <select
                      className="qk-camera-select"
                      value={cameraId}
                      onChange={(event) => pickCamera(event.target.value)}
                      aria-label="Camera"
                    >
                      <option value="">Automatic</option>
                      {cameras.map((camera) => (
                        <option key={camera.id} value={camera.id}>
                          {camera.label}
                        </option>
                      ))}
                    </select>
                    <span className="qk-camera-switch">
                      <button type="button" onClick={() => void switchCameraDevice()}>
                        Switch
                      </button>
                    </span>
                  </span>
                </dd>
              </div>
              <div>
                <dt>Face engine</dt>
                <dd data-ok={faceReady}>{faceNote || (faceReady ? "Ready" : "Loading…")}</dd>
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

            <div className="qk-actions">
              <button type="button" className="qk-btn is-primary" onClick={forceSync} disabled={syncing}>
                {syncing ? "Syncing…" : "Force sync"}
              </button>
              <button type="button" className="qk-btn" onClick={() => window.location.reload()}>
                Reload terminal
              </button>
            </div>

            <p className="qk-drawer-foot">
              Smart Gate exit kiosk · Gate 02 · logs are kept on the tablet until they upload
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

      {/* A phone or tablet that stays sideways gets this cover. The terminal
          is built for the upright hold, and the browser cannot turn a phone
          that does not allow the lock. */}
      <div className="qk-rotate" role="presentation">
        <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <rect x="15" y="5" width="18" height="38" rx="3" />
          <path d="M21 39h6" />
        </svg>
        <p>Turn the device upright</p>
        <span>The terminal uses portrait only.</span>
      </div>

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
                <img src="/isufst-logo-light.png" alt="ISUFST" />
              </span>
            </div>

            <p className="qk-start-overline">
              Iloilo State University of Fisheries Science and Technology
            </p>
            <h1 className="qk-start-title">
              Tap to <em>scan</em>
            </h1>
            <span className="qk-start-rule" aria-hidden />
            <p className="qk-start-sub">Smart Gate · Time out terminal</p>
          </div>

          <footer className="qk-start-foot">
            <span>Gate 02 · Exit gate</span>
            <span className="qk-sep" aria-hidden />
            <span>{enrolled} records offline</span>
            <span className="qk-sep" aria-hidden />
            <span>QR pass</span>
          </footer>
        </button>
      )}
    </main>
  );
}
