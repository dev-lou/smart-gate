"use client";

import { ListSkeleton, TableSkeleton } from "@/components/Skeleton";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import {
  ensureFaceBoxDetector,
  detectFaceBoxes,
  paintFaceBoxOverlay,
  fileHasOneClearFace,
} from "@/lib/faceBox";
import { useToast } from "@/components/ToastProvider";
import QRCode from "qrcode";
import { encodeStudentQr } from "@/lib/qrPayload";
import EnrollmentWizard from "@/components/EnrollmentWizard";
import Select from "@/components/Select";
import Dialog from "@/components/ui/Dialog";
import Button from "@/components/ui/Button";
import DateTimeField from "@/components/ui/DateTimeField";
import SplitText from "@/components/ui/SplitText";
import { personName, sentenceCase } from "@/lib/personName";
import { guestPassCode } from "@/lib/guestPass";
import Pagination from "@/components/ui/Pagination";
import {
  Users,
  UserPlus,
  Plus,
  Search,
  Eye,
  Pencil,
  Trash2,
  X,
  UserX,
  GraduationCap,
  CheckCircle2,
  XCircle,
  Power,
  Camera,
  UserRound,
  PhoneCall,
  RefreshCw,
  LayoutGrid,
  List,
  Upload,
  Image as ImageIcon,
  QrCode,
  SwitchCamera,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ClipboardList,
  Lightbulb,
} from "lucide-react";

/** Ten people a page, the same count Access logs uses. */
const PEOPLE_PAGE_SIZE = 10;

interface Student {
  id: string;
  name: string;
  student_id: string | null;
  department: string | null;
  grade: string | null;
  section: string | null;
  uniform_type: string | null;
  photo_url: string | null;
  person_type: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

interface Guest {
  id: string;
  name: string;
  purpose: string | null;
  contact: string | null;
  host_name?: string | null;
  photo_url: string | null;
  is_active: boolean;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
}

/** Used until the course list loads, or when the courses table is not set up. */
const DEPARTMENTS = ["ALL", "CBMSD", "CICI", "COAG", "Education"];

/** Common reasons for a visit. The guard station offers the same list. */
const GUEST_PURPOSES = [
  "Parent-teacher meeting",
  "Official business",
  "Delivery",
  "Contractor work",
  "Job applicant",
  "Alumni visit",
];

/** Pass lengths for a guest. The guard station offers the same list. */
const PASS_DURATIONS = [
  { value: "1h", label: "1 hour" },
  { value: "4h", label: "4 hours" },
  { value: "eod", label: "Until 6 PM today" },
  { value: "1d", label: "1 day" },
  { value: "3d", label: "3 days" },
  { value: "1w", label: "1 week" },
  { value: "custom", label: "Custom date and time…" },
];

/** Resolve a preset (or a custom local date-time) to one expiry timestamp. */
function durationToIso(duration: string, customLocal: string): string | null {
  if (duration === "custom") {
    if (!customLocal.trim()) return null;
    const d = new Date(customLocal);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const end = new Date();
  switch (duration) {
    case "1h":
      end.setHours(end.getHours() + 1);
      break;
    case "4h":
      end.setHours(end.getHours() + 4);
      break;
    case "1d":
      end.setDate(end.getDate() + 1);
      break;
    case "3d":
      end.setDate(end.getDate() + 3);
      break;
    case "1w":
      end.setDate(end.getDate() + 7);
      break;
    case "eod":
    default:
      end.setHours(18, 0, 0, 0);
      if (end.getTime() <= Date.now()) end.setDate(end.getDate() + 1);
      break;
  }
  return end.toISOString();
}

const EDIT_PHOTO_LABELS = ["Front", "Left 45°", "Right 45°", "Up", "Down"] as const;
const MAX_EDIT_PHOTOS = 5;

interface EditPhoto {
  preview: string | null;
  file: File | null;
  keptUrl: string | null;
}

function emptyEditPhotos(): EditPhoto[] {
  return Array.from({ length: MAX_EDIT_PHOTOS }, () => ({
    preview: null,
    file: null,
    keptUrl: null,
  }));
}

function editPhotosFromUrls(urls: string[]): EditPhoto[] {
  const slots = emptyEditPhotos();
  urls.slice(0, MAX_EDIT_PHOTOS).forEach((url, i) => {
    slots[i] = { preview: url, file: null, keptUrl: url };
  });
  return slots;
}

function parsePhotos(photoUrl: string | null): string[] {
  if (!photoUrl) return [];
  try {
    const parsed = JSON.parse(photoUrl);
    if (Array.isArray(parsed)) return parsed.filter((p) => typeof p === "string");
    return [photoUrl];
  } catch {
    return [photoUrl];
  }
}

/** Load an image for the canvas. A missing image resolves to null, so a code
    without the school mark still shows and still scans. */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function formatDate(ts: string): string {
  const d = new Date(ts);
  return (
    d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) +
    " · " +
    d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  );
}

/** Date alone, for the first line of a stacked table cell. */
function dateLine(ts: string): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Time alone, for the second line of a stacked table cell. */
function timeLine(ts: string): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export default function StudentsPage() {
  const router = useRouter();
  const { pushToast } = useToast();
  const [students, setStudents] = useState<Student[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  /** Page number for each tab; the two lists scroll apart. */
  const [studentPage, setStudentPage] = useState(1);
  const [guestPage, setGuestPage] = useState(1);
  const [deptFilter, setDeptFilter] = useState("ALL");
  /** The course codes the console keeps on the Courses page. */
  const [courseCodes, setCourseCodes] = useState<string[]>(DEPARTMENTS.filter((d) => d !== "ALL"));
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [viewing, setViewing] = useState<Student | null>(null);
  const [editing, setEditing] = useState<Student | null>(null);
  const [deleting, setDeleting] = useState<Student | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [personTab, setPersonTab] = useState<"students" | "guests">("students");
  /** The grid opens every time the page loads; the list is for close work. */
  const [view, setView] = useState<"list" | "grid">("grid");

  // ─── Guests (guard app + admin both register here) ───
  const [guests, setGuests] = useState<Guest[]>([]);
  const [guestsLoading, setGuestsLoading] = useState(true);
  const [guestDeleting, setGuestDeleting] = useState<Guest | null>(null);
  /** A guest pass about to get a new end time. */
  const [guestRenewing, setGuestRenewing] = useState<Guest | null>(null);
  const [guestRenewDuration, setGuestRenewDuration] = useState("1h");
  const [guestRenewCustom, setGuestRenewCustom] = useState("");
  /** A guest pass opened for reading, with no edit in reach. */
  const [guestViewing, setGuestViewing] = useState<Guest | null>(null);
  /** A guest pass opened for editing. */
  const [guestEditing, setGuestEditing] = useState<Guest | null>(null);
  const [guestEditSaving, setGuestEditSaving] = useState(false);
  const [guestEditForm, setGuestEditForm] = useState({
    name: "",
    purpose: "",
    contact: "",
    host_name: "",
    valid_until: "",
  });
  /**
   * The pass QR on screen: a student ID from their card, or a guest pass code
   * made from the guest record. Both go through the same kiosk reader.
   */
  const [qrStudent, setQrStudent] = useState<Student | null>(null);
  const [qrGuest, setQrGuest] = useState<Guest | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");

  const qrPerson = qrGuest
    ? { name: qrGuest.name, code: guestPassCode(qrGuest.id), guest: true }
    : qrStudent
      ? { name: qrStudent.name, code: qrStudent.student_id ?? "", guest: false }
      : null;

  function closeQr() {
    setQrStudent(null);
    setQrGuest(null);
  }

  // The guide opens the guest tab by link, so a guest question lands on the
  // guest list in one press. The query is watched, not read once: the guide can
  // ask for the guest tab while People is already open on the student list.
  const searchParams = useSearchParams();
  useEffect(() => {
    const tab = searchParams.get("tab");
    if (tab === "guests" || tab === "students") setPersonTab(tab);
  }, [searchParams]);

  useEffect(() => {
    const code = qrGuest ? guestPassCode(qrGuest.id) : (qrStudent?.student_id ?? "");
    if (!code) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    const payload = encodeStudentQr(code);

    // Level H recovers about 30% of the code, so the school mark in the middle
    // does not stop the kiosk camera from reading it.
    const plain = () =>
      QRCode.toDataURL(payload, { width: 512, margin: 2, errorCorrectionLevel: "H" });

    // Draw the code on a canvas, then set the school mark on a white plate in
    // the middle. The plate is about a fifth of the code, which keeps the
    // modules along the edges clear.
    const branded = async () => {
      const [url, logo] = await Promise.all([plain(), loadImage("/qr-mark.png")]);
      const qrImage = await loadImage(url);
      if (!qrImage || !logo) return url;
      const canvas = document.createElement("canvas");
      canvas.width = qrImage.width;
      canvas.height = qrImage.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return url;
      ctx.drawImage(qrImage, 0, 0);

      const plate = Math.round(canvas.width * 0.2);
      const pad = Math.round(plate * 0.14);
      const x = Math.round((canvas.width - plate) / 2);
      const y = Math.round((canvas.height - plate) / 2);
      const radius = Math.round(plate * 0.2);

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(x, y, plate, plate, radius);
      } else {
        ctx.rect(x, y, plate, plate);
      }
      ctx.fill();

      // Keep the shape of the mark: fit it inside the plate, never squeeze it.
      const box = plate - pad * 2;
      const ratio = logo.naturalWidth / (logo.naturalHeight || 1) || 1;
      const drawW = ratio >= 1 ? box : Math.round(box * ratio);
      const drawH = ratio >= 1 ? Math.round(box / ratio) : box;
      ctx.drawImage(
        logo,
        x + Math.round((plate - drawW) / 2),
        y + Math.round((plate - drawH) / 2),
        drawW,
        drawH
      );
      return canvas.toDataURL("image/png");
    };

    branded()
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() =>
        // If the mark cannot be drawn, show the plain code: it always reads.
        plain()
          .then((url) => {
            if (!cancelled) setQrDataUrl(url);
          })
          .catch(() => {
            if (!cancelled) setQrDataUrl("");
          })
      );

    return () => {
      cancelled = true;
    };
  }, [qrStudent, qrGuest]);
  const [guestOpen, setGuestOpen] = useState(false);
  const [guestForm, setGuestForm] = useState({
    name: "",
    purpose: "",
    /** True when the admin picked "Other…" and types the reason by hand. */
    purposeOther: false,
    contact: "",
    host_name: "",
    duration: "eod",
    valid_until: "",
    consent: false,
  });
  const [guestPhotos, setGuestPhotos] = useState<EditPhoto[]>(emptyEditPhotos);
  const [guestCameraIndex, setGuestCameraIndex] = useState<number | null>(null);
  const [guestSaving, setGuestSaving] = useState(false);
  const [guestStep, setGuestStep] = useState<1 | 2 | 3>(1);
  /** Photo slots that hold a picture; the guest wizard needs at least one. */
  const guestPhotoCount = guestPhotos.filter((p) => p.preview !== null).length;
  /** Per slot: does the picture hold one clear face? null = not read yet. */
  const [guestFaceOk, setGuestFaceOk] = useState<(boolean | null)[]>(
    emptyEditPhotos().map(() => null),
  );
  const guestVideoRef = useRef<HTMLVideoElement>(null);
  const guestCanvasRef = useRef<HTMLCanvasElement>(null);
  const guestStreamRef = useRef<MediaStream | null>(null);
  const guestFileInputRef = useRef<HTMLInputElement>(null);
  const guestUploadTargetRef = useRef<number>(0);
  const guestCameraFacingRef = useRef<"user" | "environment">("user");
  /** Detection-only face-box overlay canvases (visual helper, no recognition). */
  const guestFaceBoxRef = useRef<HTMLCanvasElement>(null);
  const editFaceBoxRef = useRef<HTMLCanvasElement>(null);

  // ─── Edit form state ────────────────────────────────
  const [editForm, setEditForm] = useState({
    name: "",
    student_id: "",
    department: "",
    grade: "",
    section: "",
  });
  const [editSaving, setEditSaving] = useState(false);
  const [editPhotos, setEditPhotos] = useState<EditPhoto[]>(emptyEditPhotos);
  const [editCameraIndex, setEditCameraIndex] = useState<number | null>(null);
  const editVideoRef = useRef<HTMLVideoElement>(null);
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const editStreamRef = useRef<MediaStream | null>(null);
  const editFileInputRef = useRef<HTMLInputElement>(null);
  const editUploadTargetRef = useRef<number>(0);
  const editCameraFacingRef = useRef<"user" | "environment">("user");

  /** The course list the console keeps; the built-in four stand in if the
      courses table is not there yet. */
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    let mounted = true;
    (async () => {
      const { data, error: courseError } = await supabase
        .from("courses")
        .select("code, is_active")
        .eq("is_active", true)
        .order("code", { ascending: true });
      if (!mounted || courseError || !data || data.length === 0) return;
      setCourseCodes(data.map((row) => row.code as string));
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const loadStudents = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setLoading(true);
    setError("");
    const { data, error: queryError } = await supabase
      .from("students")
      .select("*")
      .order("created_at", { ascending: false });
    if (queryError) {
      setError(queryError.message);
    } else {
      setStudents(data ?? []);
    }
    setLoading(false);
  }, []);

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
      void loadStudents();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Actions ────────────────────────────────────────

  async function toggleActive(s: Student) {
    setBusyId(s.id);
    const supabase = getSupabase();
    if (!supabase) return;
    const { error: err } = await supabase
      .from("students")
      .update({ is_active: !s.is_active })
      .eq("id", s.id);
    if (err) {
      pushToast("error", err.message);
    } else {
      pushToast("success", `${s.name} ${s.is_active ? "deactivated" : "activated"}`);
      void loadStudents();
    }
    setBusyId(null);
  }

  async function deleteStudent() {
    if (!deleting) return;
    const supabase = getSupabase();
    if (!supabase) return;
    setBusyId(deleting.id);
    const { error: err } = await supabase.from("students").delete().eq("id", deleting.id);
    if (err) {
      pushToast("error", err.message);
    } else {
      pushToast("success", `${deleting.name} deleted`);
      setDeleting(null);
      if (viewing?.id === deleting.id) setViewing(null);
      void loadStudents();
    }
    setBusyId(null);
  }

  // ─── Guests ───────────────────────────────────────────

  const loadGuests = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setGuestsLoading(true);
    const { data, error: queryError } = await supabase
      .from("guests")
      .select("*")
      .order("created_at", { ascending: false });
    if (queryError) {
      pushToast("error", `Guests: ${queryError.message}`);
    } else {
      setGuests(data ?? []);
    }
    setGuestsLoading(false);
  }, [pushToast]);

  // Loaded on mount as well as on tab switch: the tab label shows
  // `guests.length`, and a count nobody has fetched can only ever read 0.
  useEffect(() => {
    void loadGuests();
  }, [personTab, loadGuests]);

  function openGuestModal() {
    setGuestForm({
      name: "",
      purpose: "",
      purposeOther: false,
      contact: "",
      host_name: "",
      duration: "eod",
      valid_until: "",
      consent: false,
    });
    setGuestPhotos(emptyEditPhotos());
    setGuestFaceOk(emptyEditPhotos().map(() => null));
    setGuestCameraIndex(null);
    setGuestStep(1);
    setGuestOpen(true);
  }

  function closeGuestModal() {
    guestStreamRef.current?.getTracks().forEach((t) => t.stop());
    guestStreamRef.current = null;
    setGuestCameraIndex(null);
    setGuestStep(1);
    setGuestPhotos((prev) => {
      prev.forEach((p) => {
        if (p.file && p.preview) URL.revokeObjectURL(p.preview);
      });
      return prev;
    });
    setGuestOpen(false);
  }

  function removeGuestPhoto(slotIndex: number) {
    setGuestPhotos((prev) => {
      const old = prev[slotIndex];
      if (old.file && old.preview) URL.revokeObjectURL(old.preview);
      return prev.map((p, i) =>
        i === slotIndex ? { preview: null, file: null, keptUrl: null } : p,
      );
    });
    setGuestFaceOk((prev) => prev.map((v, i) => (i === slotIndex ? null : v)));
  }

  function openGuestUpload(slotIndex: number) {
    guestUploadTargetRef.current = slotIndex;
    guestFileInputRef.current?.click();
  }

  function handleGuestFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      pushToast("error", "Please choose an image file (JPG/PNG)");
      return;
    }
    const slotIndex = guestUploadTargetRef.current;
    setGuestPhotos((prev) => {
      const old = prev[slotIndex];
      if (old.file && old.preview) URL.revokeObjectURL(old.preview);
      return prev.map((p, i) =>
        i === slotIndex ? { preview: URL.createObjectURL(file), file, keptUrl: null } : p,
      );
    });
    // Read the picture the same way the kiosk will, so both desks give the
    // same warning about a photo with no clear face.
    setGuestFaceOk((prev) => prev.map((v, i) => (i === slotIndex ? null : v)));
    void fileHasOneClearFace(file)
      .then((ok) => setGuestFaceOk((prev) => prev.map((v, i) => (i === slotIndex ? ok : v))))
      .catch(() => undefined);
    event.target.value = "";
  }

  const startGuestCamera = useCallback(
    async (slotIndex: number, facing: "user" | "environment" = guestCameraFacingRef.current) => {
      try {
        guestStreamRef.current?.getTracks().forEach((t) => t.stop());
        guestStreamRef.current = null;
        guestCameraFacingRef.current = facing;
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            video: { width: 1280, height: 720, facingMode: facing },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new DOMException("Camera timed out", "TimeoutError")), 10000),
          ),
        ]);
        guestStreamRef.current = stream;
        if (guestVideoRef.current) guestVideoRef.current.srcObject = stream;
        setGuestCameraIndex(slotIndex);
      } catch {
        pushToast("error", "Camera unavailable — use Upload instead");
      }
    },
    [pushToast],
  );

  const stopGuestCamera = useCallback(() => {
    guestStreamRef.current?.getTracks().forEach((t) => t.stop());
    guestStreamRef.current = null;
    setGuestCameraIndex(null);
  }, []);

  function captureGuestPhoto() {
    if (guestCameraIndex === null) return;
    const video = guestVideoRef.current;
    const canvas = guestCanvasRef.current;
    if (!video || !canvas) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `guest_${Date.now()}.jpg`, { type: "image/jpeg" });
        const previewUrl = URL.createObjectURL(blob);
        const slotIndex = guestCameraIndex;
        setGuestPhotos((prev) => {
          const old = prev[slotIndex];
          if (old.file && old.preview) URL.revokeObjectURL(old.preview);
          return prev.map((p, i) =>
            i === slotIndex ? { preview: previewUrl, file, keptUrl: null } : p,
          );
        });
        setGuestFaceOk((prev) => prev.map((v, i) => (i === slotIndex ? null : v)));
        void fileHasOneClearFace(file)
          .then((ok) => setGuestFaceOk((prev) => prev.map((v, i) => (i === slotIndex ? ok : v))))
          .catch(() => undefined);
        stopGuestCamera();
      },
      "image/jpeg",
      0.85,
    );
  }

  async function saveGuest() {
    if (!guestForm.name.trim()) {
      pushToast("error", "Guest name is required");
      return;
    }
    if (!guestForm.purpose.trim()) {
      pushToast("error", "Purpose of visit is required");
      return;
    }
    const filled = guestPhotos.filter((p) => p.file !== null);
    if (filled.length === 0) {
      pushToast("error", "Please take or upload at least one photo");
      return;
    }
    if (!guestForm.consent) {
      pushToast(
        "error",
        "Data-privacy consent is required — the guest must agree before registration",
      );
      return;
    }
    setGuestSaving(true);
    const supabase = getSupabase();
    if (!supabase) {
      setGuestSaving(false);
      return;
    }
    try {
      const timestamp = Date.now();
      const photoUrls: string[] = [];
      for (let i = 0; i < guestPhotos.length; i++) {
        const slot = guestPhotos[i];
        if (!slot.file) continue;
        const photoPath = `guest_enrollments/${timestamp}_admin_slot${i + 1}.jpg`;
        const { error: uploadError } = await supabase.storage
          .from("student-photos")
          .upload(photoPath, slot.file);
        if (uploadError) throw uploadError;
        const { data: urlData } = supabase.storage.from("student-photos").getPublicUrl(photoPath);
        photoUrls.push(urlData?.publicUrl || photoPath);
      }
      const validUntil =
        durationToIso(guestForm.duration, guestForm.valid_until) ??
        (durationToIso("eod", "") as string);
      const guestPayload: Record<string, unknown> = {
        name: guestForm.name.trim(),
        purpose: guestForm.purpose.trim(),
        contact: guestForm.contact.trim() || null,
        host_name: guestForm.host_name.trim() || null,
        valid_until: validUntil,
        status: "active",
        photo_url: JSON.stringify(photoUrls),
        is_active: true,
        consent_given: true,
        consent_at: new Date().toISOString(),
      };
      let insertError = (await supabase.from("guests").insert(guestPayload)).error;
      if (insertError && (insertError.code === "42703" || insertError.code === "PGRST204")) {
        // Later migrations not applied yet — save the base shape so the
        // enrollment still succeeds.
        console.warn("[Dashboard] Guest pass columns missing — saving the base record.");
        delete guestPayload.consent_given;
        delete guestPayload.consent_at;
        delete guestPayload.host_name;
        delete guestPayload.valid_until;
        delete guestPayload.status;
        insertError = (await supabase.from("guests").insert(guestPayload)).error;
      }
      if (insertError) throw insertError;
      pushToast("success", `${guestForm.name} registered as guest`);
      closeGuestModal();
      void loadGuests();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to register guest");
    } finally {
      setGuestSaving(false);
    }
  }

  async function toggleGuestActive(g: Guest) {
    const supabase = getSupabase();
    if (!supabase) return;
    setBusyId(g.id);
    const { error: err } = await supabase
      .from("guests")
      .update({ is_active: !g.is_active })
      .eq("id", g.id);
    if (err) {
      pushToast("error", err.message);
    } else {
      pushToast("success", `${g.name} ${g.is_active ? "deactivated" : "activated"}`);
      void loadGuests();
    }
    setBusyId(null);
  }

  function openGuestRenew(guest: Guest) {
    setGuestRenewDuration("1h");
    setGuestRenewCustom("");
    setGuestRenewing(guest);
  }

  /** The same record and the same photos, with a new end time. */
  async function renewGuest() {
    if (!guestRenewing) return;
    const supabase = getSupabase();
    if (!supabase) return;
    const iso = durationToIso(guestRenewDuration, guestRenewCustom);
    if (!iso) {
      pushToast("error", "Pick how long the pass should last");
      return;
    }
    setBusyId(guestRenewing.id);
    const { error: err } = await supabase
      .from("guests")
      .update({ is_active: true, valid_until: iso })
      .eq("id", guestRenewing.id);
    if (err) {
      pushToast("error", err.message);
    } else {
      pushToast("success", `${guestRenewing.name} renewed`);
      setGuestRenewing(null);
      void loadGuests();
    }
    setBusyId(null);
  }

  async function deleteGuest() {
    if (!guestDeleting) return;
    const supabase = getSupabase();
    if (!supabase) return;
    setBusyId(guestDeleting.id);
    const { error: err } = await supabase.from("guests").delete().eq("id", guestDeleting.id);
    if (err) {
      pushToast("error", err.message);
    } else {
      pushToast("success", `${guestDeleting.name} removed`);
      setGuestDeleting(null);
      void loadGuests();
    }
    setBusyId(null);
  }

  /** "2026-12-12T15:30" for a datetime-local field, in local time. */
  function toLocalInput(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function openGuestEdit(guest: Guest) {
    setGuestEditForm({
      name: guest.name,
      purpose: guest.purpose ?? "",
      contact: guest.contact ?? "",
      host_name: guest.host_name ?? "",
      valid_until: guest.valid_until ? toLocalInput(guest.valid_until) : "",
    });
    setGuestEditing(guest);
  }

  async function saveGuestEdit() {
    if (!guestEditing) return;
    if (!guestEditForm.name.trim()) {
      pushToast("error", "Guest name is required");
      return;
    }
    setGuestEditSaving(true);
    const supabase = getSupabase();
    if (!supabase) {
      setGuestEditSaving(false);
      return;
    }
    const payload: Record<string, unknown> = {
      name: guestEditForm.name.trim(),
      purpose: guestEditForm.purpose.trim() || null,
      contact: guestEditForm.contact.trim() || null,
      host_name: guestEditForm.host_name.trim() || null,
      valid_until: guestEditForm.valid_until
        ? new Date(guestEditForm.valid_until).toISOString()
        : null,
    };
    try {
      let error = (await supabase.from("guests").update(payload).eq("id", guestEditing.id)).error;
      if (error && (error.code === "42703" || error.code === "PGRST204")) {
        // A database from an earlier version has no host or expiry column yet.
        delete payload.host_name;
        delete payload.valid_until;
        error = (await supabase.from("guests").update(payload).eq("id", guestEditing.id)).error;
      }
      if (error) throw error;
      pushToast("success", `${guestEditForm.name} updated`);
      setGuestEditing(null);
      void loadGuests();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Could not save the guest");
    } finally {
      setGuestEditSaving(false);
    }
  }

  function openEdit(s: Student) {
    setEditing(s);
    setEditForm({
      name: s.name,
      student_id: s.student_id || "",
      department: s.department || "",
      grade: s.grade || "",
      section: s.section || "",
    });
    setEditPhotos(editPhotosFromUrls(parsePhotos(s.photo_url)));
    setEditCameraIndex(null);
  }

  function closeEdit() {
    editStreamRef.current?.getTracks().forEach((t) => t.stop());
    editStreamRef.current = null;
    setEditCameraIndex(null);
    setEditPhotos((prev) => {
      prev.forEach((p) => {
        if (p.file && p.preview) URL.revokeObjectURL(p.preview);
      });
      return prev;
    });
    setEditing(null);
  }

  function removeEditPhoto(slotIndex: number) {
    setEditPhotos((prev) => {
      const old = prev[slotIndex];
      if (old.file && old.preview) URL.revokeObjectURL(old.preview);
      return prev.map((p, i) =>
        i === slotIndex ? { preview: null, file: null, keptUrl: null } : p,
      );
    });
  }

  function openEditUpload(slotIndex: number) {
    editUploadTargetRef.current = slotIndex;
    editFileInputRef.current?.click();
  }

  function handleEditFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      pushToast("error", "Please choose an image file (JPG/PNG)");
      return;
    }
    const slotIndex = editUploadTargetRef.current;
    setEditPhotos((prev) => {
      const old = prev[slotIndex];
      if (old.file && old.preview) URL.revokeObjectURL(old.preview);
      return prev.map((p, i) =>
        i === slotIndex ? { preview: URL.createObjectURL(file), file, keptUrl: null } : p,
      );
    });
    event.target.value = "";
  }

  const startEditCamera = useCallback(
    async (slotIndex: number, facing: "user" | "environment" = editCameraFacingRef.current) => {
      try {
        editStreamRef.current?.getTracks().forEach((t) => t.stop());
        editStreamRef.current = null;
        editCameraFacingRef.current = facing;
        // Timeout: on camera-less devices getUserMedia can hang forever.
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            video: { width: 1280, height: 720, facingMode: facing },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new DOMException("Camera timed out", "TimeoutError")), 10000),
          ),
        ]);
        editStreamRef.current = stream;
        if (editVideoRef.current) editVideoRef.current.srcObject = stream;
        setEditCameraIndex(slotIndex);
      } catch {
        pushToast("error", "Camera unavailable — use Upload instead");
      }
    },
    [pushToast],
  );

  const stopEditCamera = useCallback(() => {
    editStreamRef.current?.getTracks().forEach((t) => t.stop());
    editStreamRef.current = null;
    setEditCameraIndex(null);
  }, []);

  useEffect(() => {
    if (editCameraIndex !== null && editVideoRef.current && editStreamRef.current) {
      editVideoRef.current.srcObject = editStreamRef.current;
    }
  }, [editCameraIndex]);

  useEffect(() => {
    if (guestCameraIndex !== null && guestVideoRef.current && guestStreamRef.current) {
      guestVideoRef.current.srcObject = guestStreamRef.current;
    }
  }, [guestCameraIndex]);

  // Detection-only face boxes while either camera overlay is open. Never
  // identifies anyone — only shows whether a face is in frame for capture.
  useEffect(() => {
    const video = guestCameraIndex !== null ? guestVideoRef.current : editVideoRef.current;
    const overlay = guestCameraIndex !== null ? guestFaceBoxRef.current : editFaceBoxRef.current;
    if (guestCameraIndex === null && editCameraIndex === null) return;
    let alive = true;
    let raf = 0;
    void ensureFaceBoxDetector();
    const tick = () => {
      if (!alive) return;
      const v = guestCameraIndex !== null ? guestVideoRef.current : editVideoRef.current;
      const o = guestCameraIndex !== null ? guestFaceBoxRef.current : editFaceBoxRef.current;
      if (v && o) {
        try {
          paintFaceBoxOverlay(o, v, detectFaceBoxes(v));
        } catch {
          /* overlay is best-effort — capture still works without it */
        }
      }
      raf = requestAnimationFrame(tick);
    };
    void video;
    void overlay;
    raf = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [guestCameraIndex, editCameraIndex]);

  useEffect(() => {
    return () => {
      editStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function captureEditPhoto() {
    if (editCameraIndex === null) return;
    const video = editVideoRef.current;
    const canvas = editCanvasRef.current;
    if (!video || !canvas) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File(
          [blob],
          `edit_${EDIT_PHOTO_LABELS[editCameraIndex].replace(/[^a-z0-9]+/gi, "_").toLowerCase()}_${Date.now()}.jpg`,
          {
            type: "image/jpeg",
          },
        );
        const previewUrl = URL.createObjectURL(blob);
        const slotIndex = editCameraIndex;
        setEditPhotos((prev) => {
          const old = prev[slotIndex];
          if (old.file && old.preview) URL.revokeObjectURL(old.preview);
          return prev.map((p, i) =>
            i === slotIndex ? { preview: previewUrl, file, keptUrl: null } : p,
          );
        });
        stopEditCamera();
      },
      "image/jpeg",
      0.85,
    );
  }

  async function saveEdit() {
    if (!editing) return;
    if (!editForm.name.trim()) {
      pushToast("error", "Name is required");
      return;
    }
    const filledPhotos = editPhotos.filter((p) => p.preview !== null);
    if (filledPhotos.length === 0) {
      pushToast("error", "Keep at least one photo or add a new one");
      return;
    }
    setEditSaving(true);
    const supabase = getSupabase();
    if (!supabase) {
      setEditSaving(false);
      return;
    }
    try {
      const timestamp = Date.now();
      const photoUrls: string[] = [];
      for (let i = 0; i < editPhotos.length; i++) {
        const slot = editPhotos[i];
        if (!slot.preview) continue;
        if (slot.file) {
          const photoPath = `enrollments/${timestamp}_${editForm.student_id.trim() || editing.student_id || "edit"}_slot${i + 1}.jpg`;
          const { error: uploadError } = await supabase.storage
            .from("student-photos")
            .upload(photoPath, slot.file);
          if (uploadError) throw uploadError;
          const { data: urlData } = supabase.storage.from("student-photos").getPublicUrl(photoPath);
          photoUrls.push(urlData?.publicUrl || photoPath);
        } else if (slot.keptUrl) {
          photoUrls.push(slot.keptUrl);
        }
      }
      const { error: err } = await supabase
        .from("students")
        .update({
          name: editForm.name.trim(),
          student_id: editForm.student_id.trim() || null,
          department: editForm.department || null,
          grade: editForm.grade || null,
          section: editForm.section || null,
          // The course IS the uniform: the kiosk accepts any uniform of the
          // course (blazer/female/male all verify a CICI student).
          uniform_type: editForm.department || "default",
          photo_url: JSON.stringify(photoUrls),
        })
        .eq("id", editing.id);
      if (err) throw err;
      pushToast("success", `${editForm.name} updated`);
      editStreamRef.current?.getTracks().forEach((t) => t.stop());
      editStreamRef.current = null;
      setEditCameraIndex(null);
      setEditing(null);
      void loadStudents();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save changes");
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Filtering ──────────────────────────────────────

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      const matchesSearch =
        q === "" ||
        s.name.toLowerCase().includes(q) ||
        s.student_id?.toLowerCase().includes(q) ||
        s.department?.toLowerCase().includes(q);
      const matchesDept =
        deptFilter === "ALL" || (s.department || "").toUpperCase() === deptFilter.toUpperCase();
      return matchesSearch && matchesDept;
    });
  }, [students, search, deptFilter]);

  const activeCount = students.filter((s) => s.is_active).length;

  // ─── Pages: the same slice feeds the grid and the table ───
  const studentPageCount = Math.max(1, Math.ceil(filtered.length / PEOPLE_PAGE_SIZE));
  const studentCurrentPage = Math.min(studentPage, studentPageCount);
  const studentRows = filtered.slice(
    (studentCurrentPage - 1) * PEOPLE_PAGE_SIZE,
    studentCurrentPage * PEOPLE_PAGE_SIZE,
  );
  const guestPageCount = Math.max(1, Math.ceil(guests.length / PEOPLE_PAGE_SIZE));
  const guestCurrentPage = Math.min(guestPage, guestPageCount);
  const guestRows = guests.slice(
    (guestCurrentPage - 1) * PEOPLE_PAGE_SIZE,
    guestCurrentPage * PEOPLE_PAGE_SIZE,
  );

  // A new search or department starts at page 1: page 3 of a one-page list is empty.
  useEffect(() => setStudentPage(1), [search, deptFilter, personTab]);
  useEffect(() => setGuestPage(1), [personTab]);

  /**
   * A newly enrolled student's code is generated from the student ID they just
   * typed, so show it straight away — the operator can print it before the
   * student leaves the counter.
   */
  async function handleEnrolled() {
    await loadStudents();
    const supabase = getSupabase();
    if (!supabase) return;
    const { data } = await supabase
      .from("students")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data) setQrStudent(data as Student);
  }

  return (
    <div>
      <EnrollmentWizard
        open={enrollOpen}
        onClose={() => setEnrollOpen(false)}
        onEnrolled={handleEnrolled}
      />

      {/* Header */}
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">Roster</p>
          <SplitText as="h1" className="page-title" text="People" />
          <p className="page-sub">
            {loading
              ? "Loading the roster…"
              : `${students.length} enrolled · ${activeCount} active — manage profiles & access`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={openGuestModal}
            data-assist="new-guest"
            className="btn-secondary text-sm flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            New Guest
          </button>
          <button
            onClick={() => setEnrollOpen(true)}
            data-assist="new-enrollment"
            className="btn-primary text-sm flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            New Enrollment
          </button>
        </div>
      </div>

      {/* Students / Guests tabs, and the List / Grid switch */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1.5 bg-white border border-surface-200 rounded-xl p-1 w-max max-w-full overflow-x-auto">
        {(
          [
            // Counts stay off the labels until the data is in; a zero that
            // nobody has fetched yet reads as "no guests".
            {
              id: "students",
              label: loading ? "Students" : `Students (${students.length})`,
            },
            {
              id: "guests",
              label: guestsLoading ? "Guests" : `Guests (${guests.length})`,
            },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            data-assist={t.id === "guests" ? "tab-guests" : "tab-students"}
            onClick={() => setPersonTab(t.id)}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              personTab === t.id
                ? "bg-primary-600 text-white shadow-sm"
                : "text-surface-600 hover:bg-surface-50"
            }`}
          >
            {t.label}
            </button>
          ))}
        </div>
        <div className="view-switch" role="group" aria-label="View">
          <button
            type="button"
            onClick={() => setView("grid")}
            className={view === "grid" ? "is-on" : ""}
            aria-pressed={view === "grid"}
          >
            <LayoutGrid className="h-4 w-4" />
            Grid
          </button>
          <button
            type="button"
            onClick={() => setView("list")}
            className={view === "list" ? "is-on" : ""}
            aria-pressed={view === "list"}
          >
            <List className="h-4 w-4" />
            List
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-6 px-4 py-3 rounded-xl text-sm font-bold bg-red-50 border border-red-200 text-red-700">
          {error}
        </div>
      )}

      {personTab === "students" && (
        <>
          {/* Filters */}
          <div className="flex flex-col sm:flex-row gap-3 mb-6">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-surface-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, ID, or department..."
                className="input-field pl-10"
              />
            </div>
            <div className="flex gap-1.5 bg-white border border-surface-200 rounded-xl p-1 self-start max-w-full overflow-x-auto">
              {["ALL", ...courseCodes].map((d) => (
                <button
                  key={d}
                  onClick={() => setDeptFilter(d)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    deptFilter === d
                      ? "bg-primary-600 text-white shadow-sm"
                      : "text-surface-600 hover:bg-surface-50"
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>

          {/* Grid: one card per student, for a quick look */}
          {view === "grid" && filtered.length > 0 && (
            <div className="person-grid">
              {studentRows.map((s) => {
                const photos = parsePhotos(s.photo_url);
                return (
                  <article key={s.id} className="person-card">
                    <div className="person-card-media">
                      {photos.length > 0 ? (
                        <img src={photos[0]} alt={s.name} className="person-card-photo" />
                      ) : (
                        <span className="person-card-photo is-empty">
                          <UserRound className="h-7 w-7" />
                        </span>
                      )}
                      <span
                        className="state-badge person-card-chip"
                        data-tone={s.is_active ? "on" : "off"}
                      >
                        <i />
                        {s.is_active ? "Active" : "Inactive"}
                      </span>
                    </div>
                    <p className="person-card-name">{personName(s.name)}</p>
                    <p className="person-card-id">
                      {s.student_id || "No ID"}
                      {s.person_type === "staff" ? " · Staff" : ""}
                    </p>
                    <dl className="person-card-facts">
                      <div>
                        <dt>Course</dt>
                        <dd>{s.department || "—"}</dd>
                      </div>
                      <div>
                        <dt>Year · Section</dt>
                        <dd>
                          {s.grade || "—"}
                          {s.section ? ` · ${s.section}` : ""}
                        </dd>
                      </div>
                    </dl>
                    <div className="person-card-actions">
                      <button
                        onClick={() => setQrStudent(s)}
                        title="Show school-ID QR"
                        className="icon-btn"
                      >
                        <QrCode className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => setViewing(s)}
                        title="View profile"
                        className="icon-btn"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button onClick={() => openEdit(s)} title="Edit" className="icon-btn">
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => toggleActive(s)}
                        disabled={busyId === s.id}
                        title={s.is_active ? "Deactivate" : "Activate"}
                        className="icon-btn"
                      >
                        <Power className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => setDeleting(s)}
                        title="Delete"
                        className="icon-btn is-danger"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {view === "grid" && filtered.length > 0 && (
            <Pagination
              page={studentCurrentPage}
              pageCount={studentPageCount}
              total={filtered.length}
              pageSize={PEOPLE_PAGE_SIZE}
              onPageChange={setStudentPage}
              noun="students"
              className="mt-4 rounded-xl border border-[#e3eaf5] bg-white"
            />
          )}

          {/* Table */}
          <div className={`panel overflow-x-auto ${view === "grid" && filtered.length > 0 ? "hidden" : ""}`}>
            {loading ? (
              <TableSkeleton rows={7} cols={7} />
            ) : filtered.length === 0 ? (
              <div className="p-16 flex flex-col items-center justify-center text-center">
                <div className="w-20 h-20 bg-surface-50 rounded-full flex items-center justify-center mb-4 border border-surface-100">
                  <UserX className="w-10 h-10 text-surface-300" />
                </div>
                <h3 className="text-lg font-bold text-surface-900 mb-1">
                  {search || deptFilter !== "ALL" ? "No matches found" : "No students enrolled"}
                </h3>
                <p className="text-surface-500 font-medium text-sm max-w-sm">
                  {search || deptFilter !== "ALL"
                    ? "Try adjusting your search or department filter."
                    : "Get started by enrolling your first student — photos and profile are captured in a guided 3-step flow."}
                </p>
                {search || deptFilter !== "ALL" ? (
                  <button
                    onClick={() => {
                      setSearch("");
                      setDeptFilter("ALL");
                    }}
                    className="btn-secondary mt-5 flex items-center gap-2 text-sm"
                  >
                    <X className="h-4 w-4" />
                    Clear filters
                  </button>
                ) : (
                  <button
                    onClick={() => setEnrollOpen(true)}
                    className="btn-primary mt-5 flex items-center gap-2 text-sm"
                  >
                    <Plus className="h-4 w-4" />
                    Enrol first student
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="roster-table w-full">
                  <thead>
                    <tr className="border-b border-surface-100 bg-surface-50/50">
                      <th className="table-header">Student</th>
                      <th className="table-header">ID</th>
                      <th className="table-header">Course</th>
                      <th className="table-header hidden md:table-cell">Year · Section</th>
                      <th className="table-header">Status</th>
                      <th className="table-header text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {studentRows.map((s) => {
                      const photos = parsePhotos(s.photo_url);
                      return (
                        <tr
                          key={s.id}
                          className="border-b border-surface-50 hover:bg-surface-50 transition-colors"
                        >
                          <td className="table-cell">
                            <div className="flex items-center gap-3">
                              {photos.length > 0 ? (
                                <img
                                  src={photos[0]}
                                  alt={s.name}
                                  className="w-10 h-10 rounded-xl object-cover border border-surface-200 bg-surface-100"
                                />
                              ) : (
                                <div className="w-10 h-10 rounded-xl bg-surface-100 border border-surface-200 flex items-center justify-center">
                                  <UserRound className="w-5 h-5 text-surface-400" />
                                </div>
                              )}
                              <div>
                                <p className="person-name">{personName(s.name)}</p>
                                {s.person_type === "staff" && (
                                  <p className="text-[10px] font-bold text-violet-600 uppercase">
                                    Staff
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="table-cell whitespace-nowrap font-mono text-xs font-medium text-surface-500">
                            {s.student_id || "—"}
                          </td>
                          <td className="table-cell text-surface-700 font-medium text-sm">
                            {s.department || "—"}
                          </td>
                          <td className="table-cell hidden whitespace-nowrap text-xs font-medium text-surface-600 md:table-cell">
                            {s.grade || "—"}
                            {s.section ? ` · ${s.section}` : ""}
                          </td>
                          <td className="table-cell">
                            <span className="state-badge" data-tone={s.is_active ? "on" : "off"}>
                              <i />
                              {s.is_active ? "Active" : "Inactive"}
                            </span>
                          </td>
                          {/* Five actions in a fixed 110px column: three fit on the
                              first row, two drop to the second, so the column never
                              gets cut off at the right edge. */}
                          <td className="table-cell">
                            <div className="ml-auto flex w-[110px] flex-wrap justify-end gap-1.5">
                              <button
                                onClick={() => setQrStudent(s)}
                                title="Show school-ID QR"
                                className="icon-btn"
                              >
                                <QrCode className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => setViewing(s)}
                                title="View profile"
                                className="icon-btn"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                              <button onClick={() => openEdit(s)} title="Edit" className="icon-btn">
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => toggleActive(s)}
                                disabled={busyId === s.id}
                                title={s.is_active ? "Deactivate" : "Activate"}
                                className="icon-btn"
                              >
                                <Power className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => setDeleting(s)}
                                title="Delete"
                                className="icon-btn is-danger"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {!loading && filtered.length > 0 && (
              <Pagination
                page={studentCurrentPage}
                pageCount={studentPageCount}
                total={filtered.length}
                pageSize={PEOPLE_PAGE_SIZE}
                onPageChange={setStudentPage}
                noun="students"
              />
            )}
          </div>
        </>
      )}

      {/* ─── Guests tab ─── */}
      {personTab === "guests" && (
        <>
        {/* Grid: one card per guest, for a quick look */}
        {view === "grid" && guests.length > 0 && (
          <div className="person-grid">
            {guestRows.map((g) => {
              const photos = parsePhotos(g.photo_url);
              const expiry = g.valid_until ? new Date(g.valid_until) : null;
              const hasExpiry = !!expiry && !Number.isNaN(expiry.getTime());
              const expired = hasExpiry && expiry!.getTime() < Date.now();
              const guestStatus = !g.is_active ? "inactive" : expired ? "expired" : "active";
              return (
                <article key={g.id} className="person-card">
                  <div className="person-card-media">
                    {photos.length > 0 ? (
                      <img src={photos[0]} alt={g.name} className="person-card-photo" />
                    ) : (
                      <span className="person-card-photo is-empty">
                        <UserRound className="h-7 w-7" />
                      </span>
                    )}
                    <span
                      className="state-badge person-card-chip"
                      data-tone={
                        guestStatus === "active" ? "on" : guestStatus === "expired" ? "warn" : "off"
                      }
                    >
                      <i />
                      {guestStatus === "active"
                        ? "Can enter"
                        : guestStatus === "expired"
                          ? "Pass expired"
                          : "Deactivated"}
                    </span>
                  </div>
                  <p className="person-card-name">{personName(g.name)}</p>
                  <p className="person-card-id">{g.contact || "Guest"}</p>
                  <dl className="person-card-facts">
                    <div>
                      <dt>Purpose</dt>
                      <dd>{sentenceCase(g.purpose) || "—"}</dd>
                    </div>
                    <div>
                      <dt>Pass</dt>
                      <dd>
                        {hasExpiry
                          ? `${expired ? "Ended " : "Until "}${formatDate(g.valid_until!)}`
                          : "—"}
                      </dd>
                    </div>
                  </dl>
                  <div className="person-card-actions">
                    <button
                      onClick={() => setQrGuest(g)}
                      title={`QR pass for ${personName(g.name)}`}
                      className="icon-btn"
                    >
                      <QrCode className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setGuestViewing(g)}
                      title={`View pass for ${personName(g.name)}`}
                      className="icon-btn"
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => openGuestEdit(g)}
                      title={`Edit ${personName(g.name)}`}
                      className="icon-btn"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => openGuestRenew(g)}
                      title={`Renew pass for ${personName(g.name)}`}
                      className="icon-btn"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => toggleGuestActive(g)}
                      disabled={busyId === g.id}
                      title={g.is_active ? "Deactivate" : "Activate"}
                      className="icon-btn"
                    >
                      <Power className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => setGuestDeleting(g)}
                      title={`Delete ${personName(g.name)}`}
                      className="icon-btn is-danger"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {view === "grid" && guests.length > 0 && (
          <Pagination
            page={guestCurrentPage}
            pageCount={guestPageCount}
            total={guests.length}
            pageSize={PEOPLE_PAGE_SIZE}
            onPageChange={setGuestPage}
            noun="guests"
            className="mt-4 rounded-xl border border-[#e3eaf5] bg-white"
          />
        )}
        <div className={`panel ${view === "grid" && guests.length > 0 ? "hidden" : ""}`}>
          {guestsLoading ? (
            <ListSkeleton rows={2} />
          ) : guests.length === 0 ? (
            <div className="p-16 flex flex-col items-center justify-center text-center">
              <div className="w-20 h-20 bg-surface-50 rounded-full flex items-center justify-center mb-4 border border-surface-100">
                <UserX className="w-10 h-10 text-surface-300" />
              </div>
              <h3 className="text-lg font-bold text-surface-900 mb-1">No guests registered</h3>
              <p className="text-surface-500 font-medium text-sm max-w-sm">
                Register visitors from the guard station or with the New Guest button above — no
                course needed.
              </p>
              <button
                onClick={openGuestModal}
                className="mt-5 btn-primary text-sm flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                Register first guest
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="roster-table w-full">
                <thead>
                  <tr className="border-b border-surface-100 bg-surface-50/50">
                    <th className="table-header">Guest</th>
                    <th className="table-header">Purpose</th>
                    <th className="table-header hidden md:table-cell">Contact</th>
                    <th className="table-header hidden xl:table-cell">Photos</th>
                    <th className="table-header">Status</th>
                    <th className="table-header text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {guestRows.map((g) => {
                    const photos = parsePhotos(g.photo_url);
                    const expiry = g.valid_until ? new Date(g.valid_until) : null;
                    const hasExpiry = !!expiry && !Number.isNaN(expiry.getTime());
                    const expired = hasExpiry && expiry!.getTime() < Date.now();
                    const guestStatus = !g.is_active ? "inactive" : expired ? "expired" : "active";
                    return (
                      <tr
                        key={g.id}
                        className="border-b border-surface-50 hover:bg-surface-50 transition-colors"
                      >
                        <td className="table-cell">
                          <div className="flex items-center gap-3">
                            {photos.length > 0 ? (
                              <img
                                src={photos[0]}
                                alt={g.name}
                                className="w-10 h-10 rounded-xl object-cover border border-surface-200 bg-surface-100"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                                <UserRound className="w-5 h-5 text-amber-500" />
                              </div>
                            )}
                            <div>
                              <p className="person-name">{personName(g.name)}</p>
                              <p className="text-[11px] font-semibold text-slate-400">Guest</p>
                            </div>
                          </div>
                        </td>
                        <td className="table-cell text-surface-700 font-medium text-sm max-w-48 truncate">
                          {sentenceCase(g.purpose) || "—"}
                        </td>
                        <td className="table-cell hidden whitespace-nowrap font-mono text-xs font-medium text-surface-500 md:table-cell">
                          {g.contact || "—"}
                        </td>
                        <td className="table-cell hidden xl:table-cell">
                          <span className="text-[12px] font-semibold text-slate-500">
                            {photos.length} photo{photos.length === 1 ? "" : "s"}
                          </span>
                        </td>
                        <td className="table-cell">
                          <span
                            className="state-badge"
                            data-tone={
                              guestStatus === "active"
                                ? "on"
                                : guestStatus === "expired"
                                  ? "warn"
                                  : "off"
                            }
                          >
                            <i />
                            {guestStatus === "active"
                              ? "Can enter"
                              : guestStatus === "expired"
                                ? "Pass expired"
                                : "Deactivated"}
                          </span>
                          {hasExpiry && (
                            <p className="text-[10px] font-semibold text-surface-400 mt-1">
                              {expired ? "Pass ended " : "Pass until "}
                              {formatDate(g.valid_until!)}
                            </p>
                          )}
                        </td>
                        <td className="table-cell">
                          <div className="ml-auto flex justify-end gap-1.5">
                            <button
                              onClick={() => setQrGuest(g)}
                              title={`QR pass for ${personName(g.name)}`}
                              aria-label={`QR pass for ${personName(g.name)}`}
                              className="icon-btn"
                            >
                              <QrCode className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => setGuestViewing(g)}
                              title={`View pass for ${personName(g.name)}`}
                              aria-label={`View pass for ${personName(g.name)}`}
                              className="icon-btn"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => openGuestEdit(g)}
                              title={`Edit ${personName(g.name)}`}
                              aria-label={`Edit ${personName(g.name)}`}
                              className="icon-btn"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => openGuestRenew(g)}
                              title={`Renew pass for ${personName(g.name)}`}
                              aria-label={`Renew pass for ${personName(g.name)}`}
                              className="icon-btn"
                            >
                              <RefreshCw className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => toggleGuestActive(g)}
                              disabled={busyId === g.id}
                              title={
                                g.is_active
                                  ? `Deactivate ${personName(g.name)}`
                                  : `Activate ${personName(g.name)}`
                              }
                              aria-label={
                                g.is_active
                                  ? `Deactivate ${personName(g.name)}`
                                  : `Activate ${personName(g.name)}`
                              }
                              className={g.is_active ? "icon-btn is-danger" : "icon-btn"}
                            >
                              <Power className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                                  </tbody>
                </table>
              </div>
            )}
            {!guestsLoading && guests.length > 0 && (
              <Pagination
                page={guestCurrentPage}
                pageCount={guestPageCount}
                total={guests.length}
                pageSize={PEOPLE_PAGE_SIZE}
                onPageChange={setGuestPage}
                noun="guests"
              />
            )}
          </div>
        </>
      )}

      {/* ─── Guest: read a pass ─── */}
      <Dialog
        open={!!guestViewing}
        onOpenChange={(open) => {
          if (!open) setGuestViewing(null);
        }}
        kicker="Guest pass"
        title={guestViewing ? personName(guestViewing.name) : ""}
        description={guestViewing?.purpose ?? undefined}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setGuestViewing(null)}>
              Close
            </Button>
            <Button
              variant="primary"
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => {
                if (!guestViewing) return;
                const guest = guestViewing;
                setGuestViewing(null);
                openGuestEdit(guest);
              }}
            >
              Edit pass
            </Button>
          </>
        }
      >
        {guestViewing && (
          <div className="flex gap-4">
            {parsePhotos(guestViewing.photo_url).length > 0 ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={parsePhotos(guestViewing.photo_url)[0]}
                alt=""
                className="h-32 w-24 shrink-0 rounded-lg border border-[#e3eaf5] object-cover"
              />
            ) : (
              <span className="grid h-32 w-24 shrink-0 place-items-center rounded-lg border border-[#e3eaf5] bg-[#f8fafd] text-slate-400">
                <UserRound className="h-6 w-6" />
              </span>
            )}
            <dl className="min-w-0 flex-1">
              {[
                {
                  label: "Status",
                  value: !guestViewing.is_active
                    ? "Inactive"
                    : guestViewing.valid_until &&
                        new Date(guestViewing.valid_until).getTime() < Date.now()
                      ? "Expired"
                      : "Active",
                },
                { label: "Host", value: guestViewing.host_name || "—" },
                { label: "Contact", value: guestViewing.contact || "—" },
                {
                  label: "Pass ends",
                  value: guestViewing.valid_until
                    ? formatDate(guestViewing.valid_until)
                    : "No end date",
                },
                { label: "Registered", value: formatDate(guestViewing.created_at) },
                { label: "Photos", value: `${parsePhotos(guestViewing.photo_url).length} on file` },
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-baseline justify-between gap-3 border-b border-[#f1f5fb] py-2 last:border-0"
                >
                  <dt className="text-[11.5px] font-semibold text-slate-500">{row.label}</dt>
                  <dd className="truncate text-[12.5px] font-semibold text-slate-800">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </Dialog>

      {/* ─── Guest: edit a pass ─── */}
      <Dialog
        open={!!guestEditing}
        onOpenChange={(open) => {
          if (!open) setGuestEditing(null);
        }}
        kicker="Guest pass"
        title={guestEditing ? `Edit ${personName(guestEditing.name)}` : "Edit guest"}
        description="The kiosk reads a guest by face. A change reaches it on the next sync."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setGuestEditing(null)}
              disabled={guestEditSaving}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void saveGuestEdit()}
              disabled={guestEditSaving}
            >
              {guestEditSaving ? "Saving…" : "Save pass"}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="form-row-label">Full name</span>
            <input
              className="form-input mt-1.5"
              value={guestEditForm.name}
              onChange={(event) =>
                setGuestEditForm((prev) => ({ ...prev, name: event.target.value }))
              }
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="form-row-label">Purpose of visit</span>
            <input
              className="form-input mt-1.5"
              value={guestEditForm.purpose}
              onChange={(event) =>
                setGuestEditForm((prev) => ({ ...prev, purpose: event.target.value }))
              }
            />
          </label>
          <label className="block">
            <span className="form-row-label">Host</span>
            <input
              className="form-input mt-1.5"
              value={guestEditForm.host_name}
              onChange={(event) =>
                setGuestEditForm((prev) => ({ ...prev, host_name: event.target.value }))
              }
            />
          </label>
          <label className="block">
            <span className="form-row-label">Contact</span>
            <input
              className="form-input mt-1.5"
              value={guestEditForm.contact}
              onChange={(event) =>
                setGuestEditForm((prev) => ({ ...prev, contact: event.target.value }))
              }
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="form-row-label">Pass ends</span>
            <DateTimeField
              value={guestEditForm.valid_until}
              onChange={(next) => setGuestEditForm((prev) => ({ ...prev, valid_until: next }))}
              ariaLabel="Pass end date and time"
              className="mt-1.5"
            />
          </label>
        </div>
      </Dialog>

      {/* ─── Guest: renew a pass ─── */}
      <Dialog
        open={!!guestRenewing}
        onOpenChange={(open) => {
          if (!open) setGuestRenewing(null);
        }}
        kicker="New pass"
        title={guestRenewing ? `Renew ${personName(guestRenewing.name)}` : "Renew pass"}
        description="Same record, same photos. Pick the new pass length."
        footer={
          <>
            <Button variant="secondary" onClick={() => setGuestRenewing(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void renewGuest()}>
              Activate pass
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {PASS_DURATIONS.map((option) => {
            const selected = guestRenewDuration === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onClick={() => setGuestRenewDuration(option.value)}
                className={`rounded-[10px] border px-3 py-2.5 text-[12.5px] font-semibold transition-colors ${
                  selected
                    ? "border-[#0b2a5b] bg-[#0b2a5b] text-white"
                    : "border-[#dde6f4] bg-white text-[#33415c] hover:bg-[#f4f8ff]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {guestRenewDuration === "custom" && (
          <DateTimeField
            value={guestRenewCustom}
            onChange={setGuestRenewCustom}
            ariaLabel="New pass end date and time"
            className="mt-3"
          />
        )}
      </Dialog>

      {/* ─── View modal ─── */}
      {viewing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-surface-900/40 backdrop-blur-sm"
            onClick={() => setViewing(null)}
          />
          <div className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[26px] border border-[#dbe6f7] bg-white shadow-[0_40px_90px_-40px_rgba(11,42,91,0.55)]">
            <div className="p-6 border-b border-surface-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-primary-50 border border-primary-100 flex items-center justify-center">
                  <Users className="w-6 h-6 text-primary-600" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-surface-900">{viewing.name}</h2>
                  <p className="text-xs font-medium text-surface-500">
                    Student profile · enrolled {formatDate(viewing.created_at)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setViewing(null)}
                className="p-2 hover:bg-surface-100 rounded-full transition-colors text-surface-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6">
              {/* Photos */}
              <div>
                <h3 className="text-sm font-bold text-surface-900 mb-3 flex items-center gap-2">
                  <Camera className="w-4 h-4 text-primary-500" />
                  Enrollment Photos ({parsePhotos(viewing.photo_url).length})
                </h3>
                {parsePhotos(viewing.photo_url).length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {parsePhotos(viewing.photo_url).map((p, i) => (
                      <img
                        key={i}
                        src={p}
                        alt={`${viewing.name} photo ${i + 1}`}
                        className="w-full aspect-[4/3] object-cover rounded-xl border border-surface-200"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="p-8 bg-surface-50 rounded-xl text-center text-sm font-medium text-surface-400 border border-dashed border-surface-200">
                    No photos on file
                  </div>
                )}
              </div>

              {/* Info grid */}
              <div className="grid grid-cols-2 gap-4">
                {[
                  {
                    icon: <UserRound className="w-4 h-4" />,
                    label: "Student ID",
                    value: viewing.student_id || "—",
                  },
                  {
                    icon: <GraduationCap className="w-4 h-4" />,
                    label: "Course",
                    value: viewing.department || "—",
                  },
                  {
                    icon: <Users className="w-4 h-4" />,
                    label: "Year Level",
                    value: viewing.grade || "—",
                  },
                  {
                    icon: <Users className="w-4 h-4" />,
                    label: "Section",
                    value: viewing.section || "—",
                  },
                  {
                    icon: <PhoneCall className="w-4 h-4" />,
                    label: "Person Type",
                    value: viewing.person_type || "student",
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="bg-surface-50 border border-surface-100 rounded-xl p-4"
                  >
                    <p className="text-[10px] font-black uppercase tracking-wider text-surface-400 flex items-center gap-1.5 mb-1">
                      {row.icon}
                      {row.label}
                    </p>
                    <p className="text-sm font-bold text-surface-900">{row.value}</p>
                  </div>
                ))}
              </div>

              <div
                className={`px-4 py-3 rounded-xl text-sm font-bold flex items-center gap-2 border ${
                  viewing.is_active
                    ? "bg-green-50 border-green-200 text-green-700"
                    : "bg-red-50 border-red-200 text-red-600"
                }`}
              >
                {viewing.is_active ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                {viewing.is_active
                  ? "Active — recognized at kiosks on next sync"
                  : "Inactive — access revoked at kiosks on next sync"}
              </div>
            </div>

            <div className="p-6 border-t border-surface-100 flex justify-end gap-2">
              <button
                onClick={() => setViewing(null)}
                className="px-4 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors cursor-pointer"
              >
                Close
              </button>
              <button
                onClick={() => {
                  const s = viewing;
                  setViewing(null);
                  openEdit(s);
                }}
                className="px-4 py-2.5 bg-primary-600 hover:bg-primary-500 text-white rounded-xl text-sm font-bold transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Pencil className="w-4 h-4" />
                Edit Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Edit modal ─── */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <canvas ref={editCanvasRef} className="hidden" />
          <input
            ref={editFileInputRef}
            type="file"
            accept="image/*"
            onChange={handleEditFileSelected}
            className="hidden"
          />
          {editCameraIndex !== null && (
            <div className="fixed inset-0 z-[60] bg-black">
              <video
                ref={editVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              {/* Detection-only face box (visual helper — no recognition). */}
              <canvas
                ref={editFaceBoxRef}
                className="absolute inset-0 w-full h-full pointer-events-none"
              />
              <div className="absolute top-0 inset-x-0 p-6 pb-16 bg-gradient-to-b from-black/80 to-transparent text-center pointer-events-none">
                <p className="text-white text-lg sm:text-2xl font-bold drop-shadow">
                  Retake — {EDIT_PHOTO_LABELS[editCameraIndex]}
                </p>
                <p className="text-white/70 text-sm mt-1 drop-shadow">
                  Align the face, then capture
                </p>
              </div>
              <div className="absolute bottom-0 inset-x-0 p-8 pt-16 bg-gradient-to-t from-black/80 to-transparent">
                <div className="flex items-end justify-center gap-6">
                  <button
                    onClick={stopEditCamera}
                    className="px-6 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                    Cancel
                  </button>
                  <button
                    onClick={captureEditPhoto}
                    className="w-20 h-20 rounded-full border-4 border-white bg-white/20 backdrop-blur hover:bg-white/30 transition-all flex items-center justify-center cursor-pointer"
                    aria-label="Capture photo"
                  >
                    <span className="w-14 h-14 rounded-full bg-white shadow-lg" />
                  </button>
                  <button
                    onClick={() => {
                      if (editCameraIndex === null) return;
                      const next = editCameraFacingRef.current === "user" ? "environment" : "user";
                      void startEditCamera(editCameraIndex, next);
                    }}
                    className="px-5 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
                    aria-label="Switch camera"
                  >
                    <SwitchCamera className="w-5 h-5" />
                    Flip
                  </button>
                </div>
              </div>
            </div>
          )}
          <div
            className="absolute inset-0 bg-surface-900/40 backdrop-blur-sm"
            onClick={closeEdit}
          />
          <div className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[26px] border border-[#dbe6f7] bg-white shadow-[0_40px_90px_-40px_rgba(11,42,91,0.55)]">
            <div className="p-6 border-b border-surface-100 flex items-center justify-between">
              <h2 className="display-serif flex items-center gap-2.5 text-[22px] font-semibold tracking-[-0.01em] text-surface-900">
                <span className="grid h-9 w-9 place-items-center rounded-lg border border-[#dbe6f7] bg-[#f4f8ff] text-primary-600">
                  <Pencil className="h-[18px] w-[18px]" />
                </span>
                Edit Student
              </h2>
              <button
                onClick={closeEdit}
                className="p-2 hover:bg-surface-100 rounded-full transition-colors text-surface-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div>
                <label className="block text-sm text-surface-700 mb-1.5 font-bold">
                  Full Name *
                </label>
                <input
                  type="text"
                  value={editForm.name}
                  onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                  className="input-field"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-surface-700 mb-1.5 font-bold">
                    Student ID
                  </label>
                  <input
                    type="text"
                    value={editForm.student_id}
                    onChange={(e) => setEditForm((f) => ({ ...f, student_id: e.target.value }))}
                    className="input-field"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                    Course
                  </label>
                  <Select
                    value={editForm.department}
                    onChange={(value) => setEditForm((f) => ({ ...f, department: value }))}
                    options={courseCodes.map((d) => ({ value: d, label: d }))}
                    placeholder="Select course…"
                    ariaLabel="Course"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                    Year Level
                  </label>
                  <Select
                    value={editForm.grade}
                    onChange={(value) => setEditForm((f) => ({ ...f, grade: value }))}
                    options={["1st Year", "2nd Year", "3rd Year", "4th Year"].map((y) => ({
                      value: y,
                      label: y,
                    }))}
                    placeholder="Select year…"
                    ariaLabel="Year level"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                    Section
                  </label>
                  <Select
                    value={editForm.section}
                    onChange={(value) => setEditForm((f) => ({ ...f, section: value }))}
                    options={["A", "B", "C", "D"].map((s) => ({ value: s, label: s }))}
                    placeholder="Select section…"
                    ariaLabel="Section"
                  />
                </div>
              </div>
              {editForm.department && (
                <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-primary-50 border border-primary-100 text-xs font-bold text-primary-800">
                  <CheckCircle2 className="w-4 h-4 text-primary-600 shrink-0" />
                  Course: {editForm.department || "—"} on record for this student
                </div>
              )}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-surface-900 flex items-center gap-2">
                    <Camera className="w-4 h-4 text-primary-500" />
                    Enrollment Photos ({editPhotos.filter((p) => p.preview).length}/
                    {MAX_EDIT_PHOTOS})
                  </h3>
                  <span className="text-[11px] font-medium text-surface-400">
                    Retake, replace, or remove — at least 1 required
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {editPhotos.map((photo, index) => {
                    const isFilled = photo.preview !== null;
                    return (
                      <div key={index} className="flex flex-col items-center">
                        <div
                          className={`w-full aspect-[4/3] rounded-xl border-2 flex items-center justify-center overflow-hidden ${
                            isFilled
                              ? "border-green-500/50 bg-green-500/5"
                              : "border-dashed border-surface-300 bg-surface-50"
                          }`}
                        >
                          {photo.preview ? (
                            <img
                              src={photo.preview}
                              alt={`${EDIT_PHOTO_LABELS[index]} photo`}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="text-center p-2">
                              <Camera className="w-5 h-5 text-surface-300 mx-auto mb-1" />
                              <p className="text-surface-500 font-medium text-[11px]">
                                {EDIT_PHOTO_LABELS[index]}
                              </p>
                            </div>
                          )}
                        </div>
                        <p className="text-[11px] font-bold text-surface-600 mt-1.5">
                          {EDIT_PHOTO_LABELS[index]}
                        </p>
                        <div className="flex gap-1.5 mt-1.5 flex-wrap justify-center">
                          {isFilled ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void startEditCamera(index)}
                                title="Retake with camera"
                                className="text-[11px] px-2.5 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                Retake
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditUpload(index)}
                                title="Upload a new photo"
                                className="text-[11px] px-2.5 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                              >
                                {photo.file ? (
                                  <ImageIcon className="w-3 h-3" />
                                ) : (
                                  <Upload className="w-3 h-3" />
                                )}
                                {photo.file ? "Replace" : "Upload"}
                              </button>
                              <button
                                type="button"
                                onClick={() => removeEditPhoto(index)}
                                title="Remove this photo"
                                className="text-[11px] px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 font-medium rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                                Remove
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void startEditCamera(index)}
                                className="text-[11px] px-2.5 py-1.5 bg-primary-50 hover:bg-primary-100 text-primary-700 font-medium rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                              >
                                <Camera className="w-3 h-3" />
                                Take
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditUpload(index)}
                                className="text-[11px] px-2.5 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3 h-3" />
                                Upload
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-surface-100 flex justify-end gap-2">
              <button
                onClick={closeEdit}
                className="px-4 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={saveEdit}
                disabled={editSaving}
                className="px-5 py-2.5 bg-primary-600 hover:bg-primary-500 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-50 flex items-center gap-2 cursor-pointer"
              >
                {editSaving ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Guest registration modal: the same three steps as the guard station ─── */}
      {guestOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
          <canvas ref={guestCanvasRef} className="hidden" />
          <input
            ref={guestFileInputRef}
            type="file"
            accept="image/*"
            onChange={handleGuestFileSelected}
            className="hidden"
          />
          {guestCameraIndex !== null && (
            <div className="fixed inset-0 z-[60] bg-black">
              <video
                ref={guestVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              {/* Detection-only face box (visual helper — no recognition). */}
              <canvas
                ref={guestFaceBoxRef}
                className="absolute inset-0 w-full h-full pointer-events-none"
              />
              <div className="absolute top-0 inset-x-0 p-6 pb-16 bg-gradient-to-b from-black/80 to-transparent text-center pointer-events-none">
                <p className="text-white text-lg sm:text-2xl font-bold drop-shadow">
                  Guest photo — {EDIT_PHOTO_LABELS[guestCameraIndex]}
                </p>
                <p className="text-white/70 text-sm mt-1 drop-shadow">
                  Align the face, then capture
                </p>
              </div>
              <div className="absolute bottom-0 inset-x-0 p-8 pt-16 bg-gradient-to-t from-black/80 to-transparent">
                <div className="flex items-end justify-center gap-6">
                  <button
                    onClick={stopGuestCamera}
                    className="px-6 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                    Cancel
                  </button>
                  <button
                    onClick={captureGuestPhoto}
                    className="w-20 h-20 rounded-full border-4 border-white bg-white/20 backdrop-blur hover:bg-white/30 transition-all flex items-center justify-center cursor-pointer"
                    aria-label="Capture photo"
                  >
                    <span className="w-14 h-14 rounded-full bg-white shadow-lg" />
                  </button>
                  <button
                    onClick={() => {
                      if (guestCameraIndex === null) return;
                      const next = guestCameraFacingRef.current === "user" ? "environment" : "user";
                      void startGuestCamera(guestCameraIndex, next);
                    }}
                    className="px-5 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
                    aria-label="Switch camera"
                  >
                    <SwitchCamera className="w-5 h-5" />
                    Flip
                  </button>
                </div>
              </div>
            </div>
          )}
          <div
            className="absolute inset-0 bg-surface-900/40 backdrop-blur-sm"
            onClick={closeGuestModal}
          />
          <div className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[26px] border border-[#dbe6f7] bg-white shadow-[0_40px_90px_-40px_rgba(11,42,91,0.55)]">
            {/* Header + step bar */}
            <div className="z-10 border-b border-[#eef3fa] bg-white px-6 py-5">
              <div className="mb-4 flex items-start justify-between gap-4">
                <div>
                  <h2 className="display-serif flex items-center gap-2.5 text-[22px] font-semibold tracking-[-0.01em] text-surface-900">
                    <span className="grid h-9 w-9 place-items-center rounded-lg border border-[#dbe6f7] bg-[#f4f8ff] text-primary-600">
                      <UserPlus className="h-[18px] w-[18px]" />
                    </span>
                    Enroll New Guest
                  </h2>
                  <p className="mt-1 text-[13px] font-medium text-surface-500">
                    {guestStep === 1 && "Step 1 of 3: Capture Biometric Photos"}
                    {guestStep === 2 && "Step 2 of 3: Guest Information"}
                    {guestStep === 3 && "Step 3 of 3: Review & Finalize Registration"}
                  </p>
                </div>
                <button
                  onClick={closeGuestModal}
                  className="cursor-pointer rounded-full p-2 text-surface-500 transition-colors hover:bg-surface-100"
                  aria-label="Close modal"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => setGuestStep(1)}
                  className={`flex items-center gap-2 border-b-2 pb-1.5 text-left transition-all ${
                    guestStep === 1
                      ? "border-primary-600 font-bold text-primary-700"
                      : guestStep > 1
                        ? "cursor-pointer border-green-600 font-semibold text-green-700"
                        : "cursor-default border-surface-200 font-medium text-surface-400"
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-xs ${
                      guestStep > 1
                        ? "bg-green-600 text-white"
                        : guestStep === 1
                          ? "bg-primary-600 text-white"
                          : "bg-surface-200 text-surface-500"
                    }`}
                  >
                    {guestStep > 1 ? "✓" : "1"}
                  </span>
                  <span className="text-xs sm:text-sm">1. Photos</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (guestPhotoCount > 0) setGuestStep(2);
                  }}
                  className={`flex items-center gap-2 border-b-2 pb-1.5 text-left transition-all ${
                    guestStep === 2
                      ? "border-primary-600 font-bold text-primary-700"
                      : guestStep > 2
                        ? "cursor-pointer border-green-600 font-semibold text-green-700"
                        : "cursor-default border-surface-200 font-medium text-surface-400"
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-xs ${
                      guestStep > 2
                        ? "bg-green-600 text-white"
                        : guestStep === 2
                          ? "bg-primary-600 text-white"
                          : "bg-surface-200 text-surface-500"
                    }`}
                  >
                    {guestStep > 2 ? "✓" : "2"}
                  </span>
                  <span className="text-xs sm:text-sm">2. Information</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (guestPhotoCount > 0 && guestForm.name.trim() && guestForm.purpose.trim()) {
                      setGuestStep(3);
                    }
                  }}
                  className={`flex items-center gap-2 border-b-2 pb-1.5 text-left transition-all ${
                    guestStep === 3
                      ? "border-primary-600 font-bold text-primary-700"
                      : "cursor-default border-surface-200 font-medium text-surface-400"
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-xs ${
                      guestStep === 3
                        ? "bg-primary-600 text-white"
                        : "bg-surface-200 text-surface-500"
                    }`}
                  >
                    3
                  </span>
                  <span className="text-xs sm:text-sm">3. Review</span>
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-6 overflow-y-auto bg-[#f7fafe] px-6 py-6">
              {/* STEP 1: PHOTOS */}
              {guestStep === 1 && (
                <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                  <div className="mb-5 flex items-start justify-between gap-4">
                    <div>
                      <h3 className="flex items-center gap-2 text-[17px] font-semibold text-surface-900">
                        <Camera className="h-4 w-4 text-primary-600" />
                        Guest Photos
                      </h3>
                      <p className="mt-1 text-[13px] font-medium text-surface-500">
                        Capture face photos from 5 angles to ensure high biometric accuracy at the
                        kiosk.
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${
                        guestPhotoCount > 0
                          ? "border border-green-200 bg-green-50 text-green-700"
                          : "bg-surface-100 text-surface-600"
                      }`}
                    >
                      {guestPhotoCount}/{MAX_EDIT_PHOTOS} captured
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
                    {guestPhotos.map((photo, index) => {
                      const isFilled = photo.preview !== null;
                      return (
                        <div key={index} className="flex flex-col items-center">
                          <div
                            className={`flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl border-2 ${
                              isFilled
                                ? "border-green-500/50 bg-green-500/5"
                                : "border-dashed border-surface-300 bg-surface-50"
                            }`}
                          >
                            {photo.preview ? (
                              <img
                                src={photo.preview}
                                alt={`${EDIT_PHOTO_LABELS[index]} photo`}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="p-2 text-center">
                                <Camera className="mx-auto mb-1 h-5 w-5 text-surface-300" />
                                <p className="text-[11px] font-medium text-surface-500">
                                  {EDIT_PHOTO_LABELS[index]}
                                </p>
                              </div>
                            )}
                          </div>

                          <div className="mt-2 flex items-center gap-2">
                            {isFilled && guestFaceOk[index] === true ? (
                              <>
                                <CheckCircle2 className="h-4 w-4 text-green-600" />
                                <span className="text-xs font-bold text-green-700">Face ready</span>
                              </>
                            ) : isFilled && guestFaceOk[index] === false ? (
                              <>
                                <AlertTriangle className="h-4 w-4 text-[#c0533f]" />
                                <span className="text-xs font-bold text-[#b04a3c]">
                                  No clear face
                                </span>
                              </>
                            ) : isFilled ? (
                              <>
                                <CheckCircle2 className="h-4 w-4 text-surface-400" />
                                <span className="text-xs font-bold text-surface-500">
                                  Checking…
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="h-2 w-2 rounded-full bg-surface-300" />
                                <span className="text-xs font-medium text-surface-500">
                                  Pending
                                </span>
                              </>
                            )}
                          </div>

                          <div className="mt-2 flex flex-wrap justify-center gap-2">
                            {isFilled ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void startGuestCamera(index)}
                                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-surface-200 bg-white px-3 py-1.5 text-xs text-surface-700 transition-colors hover:bg-surface-50"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Retake
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openGuestUpload(index)}
                                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-surface-200 bg-white px-3 py-1.5 text-xs text-surface-700 transition-colors hover:bg-surface-50"
                                >
                                  <ImageIcon className="h-3 w-3" />
                                  Replace
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeGuestPhoto(index)}
                                  className="flex cursor-pointer items-center gap-1 rounded-lg bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-100"
                                >
                                  <X className="h-3 w-3" />
                                  Remove
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void startGuestCamera(index)}
                                  className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-50 px-3 py-1.5 text-xs font-medium text-primary-700 transition-colors hover:bg-primary-100"
                                >
                                  <Camera className="h-3 w-3" />
                                  Take
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openGuestUpload(index)}
                                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-surface-200 bg-white px-3 py-1.5 text-xs text-surface-700 transition-colors hover:bg-surface-50"
                                >
                                  <ImageIcon className="h-3 w-3" />
                                  Upload
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-6 rounded-xl border border-[#d8e6fb] bg-[#f4f8ff] p-4">
                    <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-primary-800">
                      <Lightbulb className="h-4 w-4 text-primary-600" />
                      For best face recognition accuracy:
                    </p>
                    <ul className="space-y-2 text-[12.5px] font-medium text-primary-700">
                      <li>Take 5 photos from different angles.</li>
                      <li>Use good light and keep shadows off the face.</li>
                      <li>The guest looks at the camera with a neutral face.</li>
                      <li>At least 1 photo is needed to go on.</li>
                    </ul>
                  </div>
                </div>
              )}

              {/* STEP 2: INFORMATION */}
              {guestStep === 2 && (
                <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                  <div className="mb-6 border-b border-[#eef3fa] pb-5">
                    <h3 className="flex items-center gap-2 text-[17px] font-semibold text-surface-900">
                      <ClipboardList className="h-[18px] w-[18px] text-primary-600" />
                      Guest Information
                    </h3>
                    <p className="mt-1 text-[13px] font-medium text-surface-500">
                      One guest record, one form: the gate and this console ask for the same fields.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                    <div className="md:col-span-2">
                      <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                        Full name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={guestForm.name}
                        onChange={(e) => setGuestForm((f) => ({ ...f, name: e.target.value }))}
                        placeholder="e.g., Juan Dela Cruz"
                        className="input-field"
                      />
                      <p className="mt-1.5 text-[11.5px] font-medium text-surface-400">
                        Write the name as it appears on the visitor&apos;s ID.
                      </p>
                    </div>

                    <div className="md:col-span-2">
                      <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                        Purpose of visit <span className="text-red-500">*</span>
                      </label>
                      <Select
                        value={guestForm.purposeOther ? "Other" : guestForm.purpose}
                        onChange={(value) =>
                          setGuestForm((f) => ({
                            ...f,
                            purpose: value === "Other" ? "" : value,
                            purposeOther: value === "Other",
                          }))
                        }
                        options={[
                          ...GUEST_PURPOSES.map((purpose) => ({ value: purpose, label: purpose })),
                          { value: "Other", label: "Other…" },
                        ]}
                        placeholder="Select a reason…"
                        ariaLabel="Purpose of visit"
                      />
                      {guestForm.purposeOther && (
                        <input
                          type="text"
                          value={guestForm.purpose}
                          onChange={(e) => setGuestForm((f) => ({ ...f, purpose: e.target.value }))}
                          placeholder="Write the reason for the visit"
                          className="input-field mt-2"
                        />
                      )}
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                        Contact number{" "}
                        <span className="font-medium text-surface-400">(optional)</span>
                      </label>
                      <input
                        type="text"
                        value={guestForm.contact}
                        onChange={(e) => setGuestForm((f) => ({ ...f, contact: e.target.value }))}
                        placeholder="e.g., 0917-123-4567"
                        className="input-field"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                        Host / Person to visit{" "}
                        <span className="font-medium text-surface-400">(optional)</span>
                      </label>
                      <input
                        type="text"
                        value={guestForm.host_name}
                        onChange={(e) => setGuestForm((f) => ({ ...f, host_name: e.target.value }))}
                        placeholder="e.g., Prof. Cruz, Registrar"
                        className="input-field"
                      />
                    </div>

                    <div className="md:col-span-2">
                      <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                        Pass is good for
                      </label>
                      <Select
                        value={guestForm.duration}
                        onChange={(value) => setGuestForm((f) => ({ ...f, duration: value }))}
                        options={PASS_DURATIONS}
                        placeholder="Select a pass length…"
                        ariaLabel="Pass length"
                      />
                      {guestForm.duration === "custom" && (
                        <DateTimeField
                          value={guestForm.valid_until}
                          onChange={(next) => setGuestForm((f) => ({ ...f, valid_until: next }))}
                          ariaLabel="Pass end date and time"
                          className="mt-2"
                        />
                      )}
                      <p className="mt-1.5 text-[11.5px] font-medium text-surface-400">
                        The pass stops working at this time. The kiosk denies an expired pass.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 3: REVIEW */}
              {guestStep === 3 && (
                <div className="space-y-5">
                  <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                    <div className="mb-4 flex items-center justify-between border-b border-[#eef3fa] pb-3">
                      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-surface-900">
                        <ClipboardList className="h-4 w-4 text-primary-600" />
                        Review Guest Details
                      </h3>
                      <button
                        type="button"
                        onClick={() => setGuestStep(2)}
                        className="cursor-pointer text-xs font-semibold text-primary-600 hover:underline"
                      >
                        Edit info
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
                      <div>
                        <span className="block text-xs font-medium text-surface-500">
                          Full Name
                        </span>
                        <span className="text-base font-semibold text-surface-900">
                          {guestForm.name || "—"}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">
                          Purpose of Visit
                        </span>
                        <span className="font-semibold text-primary-700">
                          {guestForm.purpose || "—"}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">Contact</span>
                        <span className="font-mono font-semibold text-surface-900">
                          {guestForm.contact || "Not provided"}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">Host</span>
                        <span className="font-semibold text-surface-900">
                          {guestForm.host_name || "—"}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">
                          Valid until
                        </span>
                        <span className="font-semibold text-surface-900">
                          {(() => {
                            const iso = durationToIso(guestForm.duration, guestForm.valid_until);
                            if (!iso) return "Pick a custom time";
                            return new Date(iso).toLocaleString("en-US", {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            });
                          })()}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">
                          Visitor Type
                        </span>
                        <span className="font-semibold text-surface-800">Guest</span>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-surface-500">
                          Policy Check
                        </span>
                        <span className="font-medium text-surface-800">Face, QR or pass</span>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                    <div className="mb-4 flex items-center justify-between border-b border-[#eef3fa] pb-3">
                      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-surface-900">
                        <Camera className="h-4 w-4 text-primary-600" />
                        Biometric Photos ({guestPhotoCount}/{MAX_EDIT_PHOTOS})
                      </h3>
                      <button
                        type="button"
                        onClick={() => setGuestStep(1)}
                        className="cursor-pointer text-xs font-semibold text-primary-600 hover:underline"
                      >
                        Edit photos
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                      {guestPhotos.map((photo, index) => (
                        <div key={index} className="text-center">
                          <div className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl border-2 border-[#e2eaf6] bg-[#f7fafe]">
                            {photo.preview ? (
                              <img
                                src={photo.preview}
                                alt={`${EDIT_PHOTO_LABELS[index]} photo`}
                                className="h-full w-full object-contain p-0.5"
                              />
                            ) : (
                              <span className="text-xs font-medium text-surface-400">
                                Not taken
                              </span>
                            )}
                          </div>
                          <div className="mt-2 flex items-center justify-center gap-1">
                            {photo.preview ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-green-600" />
                            ) : (
                              <span className="h-2 w-2 rounded-full bg-surface-300" />
                            )}
                            <span className="text-xs font-semibold text-surface-700">
                              {EDIT_PHOTO_LABELS[index]}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                    <label className="flex cursor-pointer items-start gap-3">
                      <input
                        type="checkbox"
                        checked={guestForm.consent}
                        onChange={(e) => setGuestForm((f) => ({ ...f, consent: e.target.checked }))}
                        className="mt-1 h-4 w-4 shrink-0 accent-emerald-600"
                      />
                      <span className="text-sm leading-relaxed text-surface-700">
                        <span className="font-semibold text-surface-900">
                          Data-privacy consent * —{" "}
                        </span>
                        I have informed the guest and obtained their consent to collect their name,
                        contact details, and facial photos for gate access and campus security, in
                        line with the Data Privacy Act of 2012 (RA 10173). Registration cannot
                        proceed without it.
                      </span>
                    </label>
                  </div>

                  <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                    <p className="text-xs font-medium text-emerald-800">
                      All steps completed. Submitting will register the guest and send the pass to
                      the gate terminal.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-[#eef3fa] bg-white px-6 py-4">
              {guestStep > 1 ? (
                <button
                  type="button"
                  onClick={() => setGuestStep((s) => (s - 1) as 1 | 2 | 3)}
                  className="flex cursor-pointer items-center gap-2 rounded-xl border border-surface-200 bg-white px-5 py-2.5 text-sm font-semibold text-surface-700 transition-colors hover:bg-surface-50"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </button>
              ) : (
                <button
                  type="button"
                  onClick={closeGuestModal}
                  className="cursor-pointer rounded-xl border border-surface-200 bg-white px-5 py-2.5 text-sm font-semibold text-surface-700 transition-colors hover:bg-surface-50"
                >
                  Cancel
                </button>
              )}

              {guestStep === 1 && (
                <button
                  type="button"
                  disabled={guestPhotoCount === 0}
                  onClick={() => setGuestStep(2)}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next: Guest Info
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
              {guestStep === 2 && (
                <button
                  type="button"
                  disabled={!guestForm.name.trim() || !guestForm.purpose.trim()}
                  onClick={() => setGuestStep(3)}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next: Review
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
              {guestStep === 3 && (
                <button
                  type="button"
                  disabled={guestSaving || !guestForm.consent}
                  onClick={saveGuest}
                  className="flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {guestSaving ? (
                    <>
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                      Registering…
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      Confirm &amp; register ({guestPhotoCount} photo
                      {guestPhotoCount === 1 ? "" : "s"})
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── Guest delete confirm ─── */}
      {/* ─── Pass QR: a student ID, or a guest pass code ─── */}
      {qrPerson && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="qr-print-area bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 text-center">
            <div className="flex items-start justify-between mb-2">
              <div className="text-left">
                <h3 className="font-bold text-surface-900 text-lg">{qrPerson.name}</h3>
                <p className="text-xs font-mono font-bold text-surface-500">
                  {qrPerson.code || (qrPerson.guest ? "No pass code" : "No student ID")}
                </p>
              </div>
              <button
                onClick={closeQr}
                className="p-2 rounded-lg hover:bg-surface-50 text-surface-400 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code for ${qrPerson.name}`}
                className="w-64 h-64 mx-auto my-4"
              />
            ) : (
              <p className="my-10 text-sm font-semibold text-rose-600">
                {qrPerson.guest || qrPerson.code
                  ? "Could not generate the QR code."
                  : "Add a student ID to generate a QR code."}
              </p>
            )}
            <p className="text-xs text-surface-500 font-medium">
              The kiosk reads this code. For a guest it also checks the pass end date.
            </p>
            <div className="flex gap-2 mt-4 no-print">
              <button
                onClick={() => window.print()}
                className="flex-1 rounded-xl bg-primary-600 text-white font-bold py-2.5 text-sm hover:bg-primary-500 cursor-pointer"
              >
                Print
              </button>
              {qrDataUrl && (
                <a
                  href={qrDataUrl}
                  download={`${qrPerson.code}-qr.png`}
                  className="flex-1 rounded-xl border border-surface-200 text-surface-700 font-bold py-2.5 text-sm text-center hover:bg-surface-50"
                >
                  Download
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {guestDeleting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-surface-900/40 backdrop-blur-sm"
            onClick={() => setGuestDeleting(null)}
          />
          <div className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden">
            <div className="p-6 text-center">
              <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center">
                <Trash2 className="w-7 h-7 text-red-500" />
              </div>
              <h2 className="text-lg font-bold text-surface-900 mb-1">Remove guest?</h2>
              <p className="text-sm font-medium text-surface-500">
                <span className="font-bold text-surface-900">{guestDeleting.name}</span> will be
                removed and lose biometric access. This cannot be undone.
              </p>
            </div>
            <div className="p-6 pt-0 flex gap-2 justify-center">
              <button
                onClick={() => setGuestDeleting(null)}
                className="px-5 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={deleteGuest}
                disabled={busyId === guestDeleting.id}
                className="px-5 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-50 cursor-pointer"
              >
                {busyId === guestDeleting.id ? "Removing..." : "Remove"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Delete confirm ─── */}
      {deleting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-surface-900/40 backdrop-blur-sm"
            onClick={() => setDeleting(null)}
          />
          <div className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden">
            <div className="p-6 text-center">
              <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center">
                <Trash2 className="w-7 h-7 text-red-500" />
              </div>
              <h2 className="text-lg font-bold text-surface-900 mb-1">Delete student?</h2>
              <p className="text-sm font-medium text-surface-500">
                <span className="font-bold text-surface-900">{deleting.name}</span> will be
                permanently removed and lose access at all kiosks. This cannot be undone.
              </p>
            </div>
            <div className="p-6 pt-0 flex gap-2 justify-center">
              <button
                onClick={() => setDeleting(null)}
                className="px-5 py-2.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-xl text-sm font-bold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={deleteStudent}
                disabled={busyId === deleting.id}
                className="px-5 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-50 cursor-pointer"
              >
                {busyId === deleting.id ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
