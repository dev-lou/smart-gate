"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { GuardLoginView } from "./guard-login";
import Select from "@/components/Select";
import DateTimeField from "@/components/DateTimeField";
import CountUp from "@/components/CountUp";
import SplitText from "@/components/SplitText";
import { guestPassCode, guestQrPayload } from "@/lib/guestPass";
import { brandedQrDataUrl } from "@/lib/qrMark";
import {
  ensureFaceBoxDetector,
  detectFaceBoxes,
  fileHasOneClearFace,
  hasOneClearFace,
  paintFaceBoxOverlay,
} from "@/lib/faceBox";
import {
  Shield,
  Camera,
  Image as ImageIcon,
  CameraIcon,
  RefreshCw,
  X,
  AlertTriangle,
  Lightbulb,
  CheckCircle2,
  XCircle,
  Lock,
  UserPlus,
  ClipboardList,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Upload,
  SwitchCamera,
  Clock,
  Users,
  Sparkles,
  Search,
  Pencil,
  Trash2,
  PhoneCall,
  Home,
  BookOpen,
  KeyRound,
  LogOut,
  Menu,
  Eye,
  Power,
  LayoutGrid,
  List,
  QrCode,
  Download,
} from "lucide-react";

// Demo operator account shown under the sign-in form. Hardcoded on purpose so
// deployed builds show it with no environment setup (capstone demo account).
const DEMO_EMAIL = "demo@isufst.edu.ph";
const DEMO_PASSWORD = "SmartGate2026!";

// ─── Types ──────────────────────────────────────────────────

interface Course {
  value: string;
  label: string;
}

// Department values used across enrollment + directory.
// Adjust labels to your school's full department names if desired.
const COURSES: Course[] = [
  { value: "CBMSD", label: "CBMSD" },
  { value: "CICI", label: "CICI" },
  { value: "COAG", label: "COAG" },
  { value: "Education", label: "Education" },
];

// 5 photo angles for enrollment
const PHOTO_ANGLES = [
  {
    id: "front",
    label: "Front",
    icon: <UserPlus className="w-6 h-6 text-primary-500" />,
    instruction: "Look straight at the camera",
    tip: "Face forward, natural expression",
  },
  {
    id: "left",
    label: "Left 45°",
    icon: <Camera className="w-6 h-6 text-primary-500" />,
    instruction: "Turn head slightly to the left",
    tip: "About 45-degree angle",
  },
  {
    id: "right",
    label: "Right 45°",
    icon: <Camera className="w-6 h-6 text-primary-500" />,
    instruction: "Turn head slightly to the right",
    tip: "About 45-degree angle",
  },
  {
    id: "up",
    label: "Up",
    icon: <ArrowUp className="w-6 h-6 text-primary-500" />,
    instruction: "Tilt your chin slightly up",
    tip: "Captures from below the chin",
  },
  {
    id: "down",
    label: "Down",
    icon: <ArrowDown className="w-6 h-6 text-primary-500" />,
    instruction: "Tilt your chin slightly down",
    tip: "Captures from above the forehead",
  },
] as const;

type PhotoAngle = (typeof PHOTO_ANGLES)[number];

interface PhotoSlot {
  angle: PhotoAngle;
  file: File | null;
  preview: string | null;
  capturing: boolean;
  /**
   * True when the photo holds one clear face, so the kiosk can build a
   * template from it. `null` means "not read yet".
   */
  faceOk: boolean | null;
}

// ─── Types ──────────────────────────────────────────────────

interface EnrollmentForm {
  name: string;
  purpose: string;
  /** True when the guard picked "Other…" and types the reason by hand. */
  purposeOther: boolean;
  contact: string;
  host_name: string;
  /** Preset pass length, or "custom" to use `valid_until`. */
  duration: string;
  valid_until: string;
  consent: boolean;
}

interface SyncStatus {
  status: "idle" | "syncing" | "success" | "error";
  message: string;
}

/** One row of the guest directory. `id` is what Edit and Deactivate act on. */
interface GuestRow {
  id: string;
  name: string;
  purpose: string;
  contact: string;
  host_name: string;
  valid_until: string;
  time: string;
  photos: number;
  photoUrls: string[];
  /** Raw `status` column ("active" / "inactive"). */
  status: string;
  /** Raw `is_active` column — the flag the kiosk sync filters on. */
  active: boolean;
}

/** How a guest stands right now, from the guard's point of view. */
type GuestState = "active" | "expired" | "inactive";

function guestState(guest: GuestRow): GuestState {
  if (!guest.active) return "inactive";
  if (guest.valid_until && new Date(guest.valid_until).getTime() < Date.now()) return "expired";
  return "active";
}

/**
 * Pass lengths a guard actually hands out. Picking "1 hour" beats typing a
 * date and time on a tablet keyboard, and `custom` is still there for the odd
 * case that needs an exact moment.
 */
/** Common reasons for a visit. The admin console offers the same list. */
const GUEST_PURPOSES = [
  "Parent-teacher meeting",
  "Official business",
  "Delivery",
  "Contractor work",
  "Job applicant",
  "Alumni visit",
];

const GUEST_DURATIONS = [
  { id: "1h", label: "1 hour" },
  { id: "4h", label: "4 hours" },
  { id: "eod", label: "Until 6 PM today" },
  { id: "1d", label: "1 day" },
  { id: "3d", label: "3 days" },
  { id: "1w", label: "1 week" },
  { id: "custom", label: "Custom…" },
] as const;

type GuestDuration = (typeof GUEST_DURATIONS)[number]["id"];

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

/** The database can hold a name in caps. Show it as a name, not a shout. */
function displayName(raw: string): string {
  const clean = (raw || "").trim();
  if (!clean) return "Guest";
  if (clean !== clean.toUpperCase()) return clean;
  return clean
    .toLowerCase()
    .replace(/(^|[\s-])([a-z])/g, (_m, lead: string, letter: string) => lead + letter.toUpperCase());
}

/** Status word on a white chip with a square dot. No yellow: green means the
 *  pass works, brick red means it expired, grey means it is switched off. */
function GuestStatusPill({ state }: { state: GuestState }) {
  const tone = state === "active" ? "ok" : state === "expired" ? "warn" : "off";
  const label =
    state === "active" ? "Can enter" : state === "expired" ? "Pass expired" : "Deactivated";
  return (
    <span className="state-badge" data-tone={tone}>
      <i />
      {label}
    </span>
  );
}

/** Preset pass lengths, with the date-time box only when "Custom" is picked. */
function DurationPicker({
  value,
  custom,
  onChange,
  onCustom,
}: {
  value: string;
  custom: string;
  onChange: (value: string) => void;
  onCustom: (value: string) => void;
}) {
  return (
    <div>
      <div className="duration-grid">
        {GUEST_DURATIONS.map((option) => {
          const selected = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onChange(option.id)}
              aria-pressed={selected}
              className="duration-chip"
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {value === "custom" && (
        <DateTimeField
          value={custom}
          onChange={onCustom}
          ariaLabel="Pass end date and time"
          className="mt-3"
        />
      )}
    </div>
  );
}

// ─── Component ──────────────────────────────────────────────

export default function GuardPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Overlay canvas for the detection-only face box (visual helper, no recognition). */
  const faceBoxCanvasRef = useRef<HTMLCanvasElement>(null);
  const faceBoxRafRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<number>(0);
  const cameraFacingRef = useRef<"user" | "environment">("user");

  const [form, setForm] = useState<EnrollmentForm>({
    name: "",
    purpose: "",
    purposeOther: false,
    contact: "",
    host_name: "",
    duration: "eod",
    valid_until: "",
    consent: false,
  });

  // 🔴 ACCURACY FIX #4: Multiple photo slots instead of single photo
  const [photoSlots, setPhotoSlots] = useState<PhotoSlot[]>(
    PHOTO_ANGLES.map((angle) => ({
      angle,
      file: null,
      preview: null,
      capturing: false,
      faceOk: null,
    })),
  );
  const [activeSlotIndex, setActiveSlotIndex] = useState<number | null>(null);
  const [isEnrollModalOpen, setIsEnrollModalOpen] = useState(false);
  const [enrollStep, setEnrollStep] = useState<1 | 2 | 3>(1);

  const [syncing, setSyncing] = useState<SyncStatus>({ status: "idle", message: "" });
  const [recentEnrollments, setRecentEnrollments] = useState<GuestRow[]>([]);
  const [guestViewing, setGuestViewing] = useState<GuestRow | null>(null);
  const [editingGuest, setEditingGuest] = useState<GuestRow | null>(null);
  const [deactivatingGuest, setDeactivatingGuest] = useState<GuestRow | null>(null);
  const [renewGuest, setRenewGuest] = useState<GuestRow | null>(null);
  const [renewDuration, setRenewDuration] = useState<string>("1h");
  const [renewCustom, setRenewCustom] = useState<string>("");
  const [guestActionBusy, setGuestActionBusy] = useState(false);
  // Edit is details only; the pass length belongs to Renew, so a typo in a
  // phone number can never silently change when someone is allowed in.
  const [editForm, setEditForm] = useState({
    name: "",
    purpose: "",
    contact: "",
    host_name: "",
  });
  const [lockdownOn, setLockdownOn] = useState(false);
  const [currentTime, setCurrentTime] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  /** The guest directory opens as a grid of pass cards; the list is for close work. */
  const [guestLayout, setGuestLayout] = useState<"grid" | "list">("grid");
  /** The pass QR of the guest on screen, as a PNG data URL. */
  const [guestQr, setGuestQr] = useState("");
  /** The guest whose pass QR is open on its own, from the QR action. */
  const [qrGuest, setQrGuest] = useState<GuestRow | null>(null);
  const qrTarget = qrGuest ?? guestViewing;

  useEffect(() => {
    if (!qrTarget?.id) {
      setGuestQr("");
      return;
    }
    let cancelled = false;
    // Level H, with the school mark in the middle: the same code the admin
    // console prints, so a guest pass looks the same from either desk.
    brandedQrDataUrl(guestQrPayload(qrTarget.id))
      .then((url) => {
        if (!cancelled) setGuestQr(url);
      })
      .catch(() => {
        if (!cancelled) setGuestQr("");
      });
    return () => {
      cancelled = true;
    };
  }, [qrTarget]);
  const [activeTab, setActiveTab] = useState<"home" | "directory" | "guide">("home");
  const [railOpen, setRailOpen] = useState(false);

  const TAB_LABELS = {
    home: "Station home",
    directory: "Guests",
    guide: "Campus guide",
  } as const;
  const tabLabel = TAB_LABELS[activeTab];

  /** One way in to the enroll wizard, so every button opens step 1. */
  const openEnroll = useCallback(() => {
    setEnrollStep(1);
    setIsEnrollModalOpen(true);
  }, []);

  useEffect(() => {
    const updateTime = () => {
      setCurrentTime(
        new Date().toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }),
      );
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // ─── Toasts (modern feedback UI) ───────────────────────

  type ToastType = "success" | "error" | "info";
  interface ToastItem {
    id: number;
    type: ToastType;
    message: string;
  }
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // ─── Branding (school name + initials from system_settings) ──
  const [schoolName, setSchoolName] = useState(
    "Iloilo State University of Fisheries Science and Technology",
  );
  const [schoolInitials, setSchoolInitials] = useState("ISUFST");

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    (async () => {
      try {
        const { data } = await supabase.from("system_settings").select("key, value");
        if (!data) return;
        const map: Record<string, string> = {};
        for (const row of data) map[row.key] = row.value;
        if (map.school_name && map.school_name !== "Smart Academy") {
          setSchoolName(map.school_name);
        }
        if (map.school_initials) setSchoolInitials(map.school_initials);
        if (map.lockdown_mode !== undefined) setLockdownOn(map.lockdown_mode === "true");
      } catch {
        /* offline — keep fallback branding */
      }
    })();
  }, []);

  // ─── Supabase Client ──────────────────────────────────

  const [guardUser, setGuardUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // ─── Camera ───────────────────────────────────────────

  const startCamera = useCallback(
    async (slotIndex: number, facing: "user" | "environment" = cameraFacingRef.current) => {
      try {
        // Stop any existing stream first
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;

        cameraFacingRef.current = facing;
        // Race the camera request against a timeout: on devices with no
        // camera (or a denied/hung permission prompt) getUserMedia can hang
        // forever with zero feedback. Fail loudly so the guard uses Upload.
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            video: { width: 1280, height: 720, facingMode: facing },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new DOMException("Camera timed out", "TimeoutError")), 10000),
          ),
        ]);
        // Keep the stream in a ref and mount the overlay; an effect below
        // attaches it to the <video> once it actually exists in the DOM.
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        setActiveSlotIndex(slotIndex);

        // Mark this slot as capturing
        setPhotoSlots((prev) =>
          prev.map((slot, i) => (i === slotIndex ? { ...slot, capturing: true } : slot)),
        );
      } catch (err) {
        console.error("Camera error:", err);
        pushToast("error", "Camera unavailable — use Upload instead");
      }
    },
    [pushToast],
  );

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setActiveSlotIndex(null);
    setPhotoSlots((prev) => prev.map((slot) => ({ ...slot, capturing: false })));
  }, []);

  // Attach the camera stream once the overlay's <video> is mounted
  // (the ref is null during the getUserMedia await, so this effect
  // is what actually wires the feed to the element).
  useEffect(() => {
    if (activeSlotIndex !== null && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [activeSlotIndex]);

  // Detection-only face box while the camera overlay is open. This never
  // identifies anyone — it only shows whether a face is in frame so the
  // subject can line up before capture.
  useEffect(() => {
    if (activeSlotIndex === null) return;
    let alive = true;
    void ensureFaceBoxDetector();
    const tick = () => {
      if (!alive) return;
      const video = videoRef.current;
      const overlay = faceBoxCanvasRef.current;
      if (video && overlay) {
        try {
          paintFaceBoxOverlay(overlay, video, detectFaceBoxes(video));
        } catch {
          /* overlay is best-effort — capture still works without it */
        }
      }
      faceBoxRafRef.current = requestAnimationFrame(tick);
    };
    faceBoxRafRef.current = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(faceBoxRafRef.current);
    };
  }, [activeSlotIndex]);

  // ─── Upload (file picker instead of camera) ──────────

  const openUpload = useCallback((slotIndex: number) => {
    uploadTargetRef.current = slotIndex;
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      pushToast("error", "Please choose an image file (JPG/PNG)");
      return;
    }
    const slotIndex = uploadTargetRef.current;
    // Revoke the old preview if one exists
    setPhotoSlots((prev) => {
      const old = prev[slotIndex];
      if (old.preview) URL.revokeObjectURL(old.preview);
      return prev.map((s, i) =>
        i === slotIndex
          ? { ...s, file, preview: URL.createObjectURL(file), capturing: false, faceOk: null }
          : s,
      );
    });
    // Read the picture the same way the kiosk will: only a photo with one clear
    // face can become a template there.
    void fileHasOneClearFace(file)
      .then((ok) =>
        setPhotoSlots((prev) =>
          prev.map((s, i) => (i === slotIndex && s.file === file ? { ...s, faceOk: ok } : s)),
        ),
      )
      .catch(() => undefined);
    setSyncing({ status: "idle", message: "" });
    // Allow picking the same file again later
    event.target.value = "";
  }, []);

  const capturePhoto = useCallback(() => {
    if (activeSlotIndex === null) return;

    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(video, 0, 0);
    const faceOk = hasOneClearFace(canvas);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `${PHOTO_ANGLES[activeSlotIndex].id}_${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        const previewUrl = URL.createObjectURL(blob);

        setPhotoSlots((prev) =>
          prev.map((slot, i) =>
            i === activeSlotIndex
              ? { ...slot, file, preview: previewUrl, capturing: false, faceOk }
              : slot,
          ),
        );

        stopCamera();
      },
      "image/jpeg",
      0.85,
    );
  }, [activeSlotIndex, stopCamera]);

  // ─── Form Handlers ────────────────────────────────────

  const handleInputChange = (field: keyof EnrollmentForm, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const removePhoto = (slotIndex: number) => {
    const slot = photoSlots[slotIndex];
    if (slot.preview) URL.revokeObjectURL(slot.preview);
    setPhotoSlots((prev) =>
      prev.map((s, i) =>
        i === slotIndex ? { ...s, file: null, preview: null, capturing: false, faceOk: null } : s,
      ),
    );
  };

  const resetForm = () => {
    // Clean up all previews
    photoSlots.forEach((slot) => {
      if (slot.preview) URL.revokeObjectURL(slot.preview);
    });
    setPhotoSlots(
      PHOTO_ANGLES.map((angle) => ({
        angle,
        file: null,
        preview: null,
        capturing: false,
        faceOk: null,
      })),
    );
    setForm({
      name: "",
      purpose: "",
      purposeOther: false,
      contact: "",
      host_name: "",
      duration: "eod",
      valid_until: "",
      consent: false,
    });
    setEnrollStep(1);
  };

  // ─── Submit ───────────────────────────────────────────

  const takenPhotos = photoSlots.filter((s) => s.file !== null);

  const handleSubmit = async () => {
    // Validation
    if (!form.name.trim()) {
      pushToast("error", "Guest name is required");
      return;
    }
    if (!form.purpose.trim()) {
      pushToast("error", "Purpose of visit is required");
      return;
    }
    if (takenPhotos.length === 0) {
      pushToast("error", "Please take at least one photo");
      return;
    }
    if (!form.consent) {
      pushToast(
        "error",
        "Data-privacy consent is required — the guest must agree before registration",
      );
      return;
    }

    setSyncing({ status: "syncing", message: "Registering guest..." });

    try {
      const supabase = getSupabase();
      if (!supabase) {
        setSyncing({ status: "error", message: "Supabase not configured. Check .env.local" });
        return;
      }

      // 🔴 ACCURACY FIX #4: Upload ALL photos to Supabase Storage
      const timestamp = Date.now();
      const photoUrls: string[] = [];

      for (let i = 0; i < takenPhotos.length; i++) {
        const slot = takenPhotos[i];
        if (!slot.file) continue;

        const photoPath = `guest_enrollments/${timestamp}_guest_${slot.angle.id}.jpg`;

        const { error: uploadError } = await supabase.storage
          .from("student-photos")
          .upload(photoPath, slot.file);

        if (uploadError) throw uploadError;

        const { data: urlData } = supabase.storage.from("student-photos").getPublicUrl(photoPath);

        photoUrls.push(urlData?.publicUrl || photoPath);
      }

      // Store all photo URLs as a JSON array in photo_url
      const photoUrlJson = JSON.stringify(photoUrls);

      // 2. Create guest record — personal details only.
      // Guests live in their own table (migration 011); the kiosk syncs it
      // and grants on face + live pass only.
      // 015 E-Pass: the guard picks a length (1 hour … 1 week) or a custom
      // moment; both resolve to one expiry. Default stays 6 PM today.
      const validUntil =
        durationToIso(form.duration, form.valid_until) ?? (durationToIso("eod", "") as string);
      // 015 fallback: if the migration hasn't been run yet the E-Pass
      // columns don't exist — insert the legacy shape instead so the
      // enrollment still succeeds (pass defaults apply after migration).
      const guestPayload: Record<string, unknown> = {
        name: form.name.trim(),
        purpose: form.purpose.trim(),
        contact: form.contact.trim() || null,
        host_name: form.host_name.trim() || null,
        valid_until: validUntil,
        status: "active",
        photo_url: photoUrlJson,
        is_active: true,
        consent_given: true,
        consent_at: new Date().toISOString(),
      };
      let insertError = (await supabase.from("guests").insert(guestPayload)).error;
      if (insertError && (insertError as { code?: string }).code === "42703") {
        console.warn(
          "[Guard] 015 not applied — saving guest without E-Pass columns. Run database/migrations/015_epass_lockdown_policy.sql.",
        );
        delete guestPayload.host_name;
        delete guestPayload.valid_until;
        delete guestPayload.status;
        delete guestPayload.consent_given;
        delete guestPayload.consent_at;
        insertError = (await supabase.from("guests").insert(guestPayload)).error;
      }

      if (insertError) throw insertError;

      // 3. Success — toast + refresh the recent list from the DB
      setSyncing({ status: "idle", message: "" });
      pushToast("success", `${form.name} registered as guest — ready for kiosk sync`);
      void loadRecentEnrollments();

      resetForm();
      setIsEnrollModalOpen(false);
    } catch (err) {
      console.error("Enrollment error:", err);
      setSyncing({ status: "idle", message: "" });
      pushToast("error", err instanceof Error ? err.message : "Failed to register guest");
    }
  };

  // ─── Authentication ────────────────────────────────────

  async function handleGuardLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthError("");
    setAuthSubmitting(true);

    const supabase = getSupabase();
    if (!supabase) {
      setAuthError("Supabase is not configured. Check .env.local.");
      setAuthSubmitting(false);
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: authEmail.trim(),
      password: authPassword,
    });

    if (error) {
      setAuthError(error.message);
    } else {
      setGuardUser(data.user);
      setAuthPassword("");
      pushToast("success", `Signed in as ${data.user.email}`);
    }
    setAuthSubmitting(false);
  }

  async function handleGuardLogout() {
    const supabase = getSupabase();
    if (supabase) await supabase.auth.signOut();
    setGuardUser(null);
  }

  // ─── Initialize ────────────────────────────────────────

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(({ data: { session }, error }) => {
      if (!mounted) return;
      if (error) setAuthError(error.message);
      setGuardUser(session?.user ?? null);
      setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setGuardUser(session?.user ?? null);
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  // Load the real recent enrollments from Supabase (persists across refreshes)
  useEffect(() => {
    if (guardUser) {
      loadRecentEnrollments();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guardUser]);

  async function loadRecentEnrollments() {
    const supabase = getSupabase();
    if (!supabase) return;

    try {
      // "Recent" = the newest guest enrollments, newest first (max 10).
      // Falls back to legacy columns when 015 hasn't been applied yet.
      let data: unknown[] | null = null;
      const recent = await supabase
        .from("guests")
        .select(
          "id, name, purpose, contact, host_name, valid_until, status, is_active, photo_url, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(10);
      if (!recent.error) {
        data = recent.data;
      } else if ((recent.error as { code?: string }).code === "42703") {
        const legacy = await supabase
          .from("guests")
          .select("id, name, purpose, contact, is_active, photo_url, created_at")
          .order("created_at", { ascending: false })
          .limit(10);
        if (legacy.error) {
          console.error("Failed to load recent enrollments:", legacy.error);
          return;
        }
        data = legacy.data;
      } else {
        console.error("Failed to load recent enrollments:", recent.error);
        return;
      }

      setRecentEnrollments(
        (data ?? []).map((s: any) => {
          let photos = 0;
          const raw = s.photo_url;
          if (typeof raw === "string" && raw.trim()) {
            try {
              const parsed = JSON.parse(raw);
              photos = Array.isArray(parsed) ? parsed.length : 1;
            } catch {
              photos = 1; // legacy single-URL format
            }
          }
          const photoUrls: string[] = [];
          if (typeof raw === "string" && raw.trim()) {
            try {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                photoUrls.push(...parsed.filter((u): u is string => typeof u === "string"));
              } else {
                photoUrls.push(raw);
              }
            } catch {
              photoUrls.push(raw);
            }
          }
          const date = s.created_at ? new Date(s.created_at) : null;
          return {
            id: String(s.id ?? ""),
            name: s.name ?? "Unknown",
            purpose: s.purpose ?? "",
            contact: s.contact ?? "",
            host_name: s.host_name ?? "",
            valid_until: s.valid_until ?? "",
            status: s.status ?? "active",
            active: s.is_active !== false && (s.status ?? "active") !== "inactive",
            time: date
              ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
                " · " +
                date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
              : "",
            photos,
            photoUrls,
          };
        }),
      );
    } catch (err) {
      console.error("Failed to load recent enrollments:", err);
    }
  }

  // ─── Cleanup ──────────────────────────────────────────

  useEffect(() => {
    return () => {
      stopCamera();
      photoSlots.forEach((slot) => {
        if (slot.preview) URL.revokeObjectURL(slot.preview);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopCamera]);

  // ─── Filtered Enrollments (search across guest name / purpose / contact) ──
  const filteredEnrollments = recentEnrollments.filter((e) => {
    const query = searchQuery.trim().toLowerCase();
    return (
      query === "" ||
      (e.name && e.name.toLowerCase().includes(query)) ||
      (e.purpose && e.purpose.toLowerCase().includes(query)) ||
      (e.contact && e.contact.toLowerCase().includes(query))
    );
  });

  // ─── Guest CRUD ───────────────────────────────────────
  // The guard is not a technical user: one obvious button per action, and each
  // one asks before it does something irreversible.

  /** ISO timestamp → the value a datetime-local input expects. */
  function toDateTimeLocal(iso: string): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /** Readable pass expiry for the table, e.g. "today 6:00 PM" or "Nov 14". */
  function formatGuestExpiry(iso: string): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const sameDay = new Date().toDateString() === d.toDateString();
    const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (sameDay) return `today, ${time}`;
    return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  }

  function openGuestEditor(guest: GuestRow) {
    setEditForm({
      name: guest.name,
      purpose: guest.purpose,
      contact: guest.contact,
      host_name: guest.host_name,
    });
    setEditingGuest(guest);
  }

  async function handleSaveGuestEdit() {
    if (!editingGuest) return;
    if (!editForm.name.trim()) {
      pushToast("error", "Guest name cannot be empty");
      return;
    }
    const supabase = getSupabase();
    if (!supabase) {
      pushToast("error", "Supabase not configured. Check .env.local");
      return;
    }

    setGuestActionBusy(true);
    // Details only — the pass length is changed through Renew, so fixing a
    // phone number can never extend or shorten someone's entry window.
    const payload: Record<string, unknown> = {
      name: editForm.name.trim(),
      purpose: editForm.purpose.trim() || null,
      contact: editForm.contact.trim() || null,
      host_name: editForm.host_name.trim() || null,
    };
    let { error } = await supabase.from("guests").update(payload).eq("id", editingGuest.id);
    if (error && (error as { code?: string }).code === "42703") {
      // 015 not applied yet: the E-Pass columns do not exist.
      delete payload.host_name;
      ({ error } = await supabase.from("guests").update(payload).eq("id", editingGuest.id));
    }
    setGuestActionBusy(false);

    if (error) {
      pushToast("error", `Could not save changes: ${error.message}`);
      return;
    }
    pushToast("success", `${editForm.name.trim()} updated`);
    setEditingGuest(null);
    void loadRecentEnrollments();
  }

  /**
   * Deactivate, never delete.
   *
   * The kiosk sync asks Supabase for `guests` where `is_active = true`, so one
   * flag takes the person out of recognition everywhere — while the record and
   * their photos stay, ready to be renewed instead of re-enrolled under a
   * second, duplicate name.
   */
  async function handleDeactivateGuest() {
    const guest = deactivatingGuest;
    if (!guest) return;
    const supabase = getSupabase();
    if (!supabase) {
      pushToast("error", "Supabase not configured. Check .env.local");
      return;
    }

    setGuestActionBusy(true);
    let { error } = await supabase
      .from("guests")
      .update({ is_active: false, status: "inactive" })
      .eq("id", guest.id);
    if (error && (error as { code?: string }).code === "42703") {
      // 015 not applied yet: `status` does not exist, `is_active` does.
      ({ error } = await supabase.from("guests").update({ is_active: false }).eq("id", guest.id));
    }
    setGuestActionBusy(false);

    if (error) {
      pushToast("error", `Could not deactivate ${guest.name}: ${error.message}`);
      return;
    }
    pushToast("success", `${guest.name} deactivated — the kiosk will not recognise them`);
    setDeactivatingGuest(null);
    void loadRecentEnrollments();
  }

  function openRenew(guest: GuestRow) {
    setRenewDuration("1h");
    setRenewCustom("");
    setRenewGuest(guest);
  }

  /** Switch an inactive guest back on without touching the pass end time. */
  async function handleActivateGuest(guest: GuestRow) {
    const supabase = getSupabase();
    if (!supabase) {
      pushToast("error", "Supabase not configured. Check .env.local");
      return;
    }
    setGuestActionBusy(true);
    let { error } = await supabase
      .from("guests")
      .update({ is_active: true, status: "active" })
      .eq("id", guest.id);
    if (error && (error as { code?: string }).code === "42703") {
      ({ error } = await supabase.from("guests").update({ is_active: true }).eq("id", guest.id));
    }
    setGuestActionBusy(false);

    if (error) {
      pushToast("error", `Could not activate ${guest.name}: ${error.message}`);
      return;
    }
    pushToast("success", `${guest.name} can enter again`);
    void loadRecentEnrollments();
  }

  /** Reactivate the same record with a fresh pass — no photos needed. */
  async function handleRenewGuest() {
    const guest = renewGuest;
    if (!guest) return;
    const supabase = getSupabase();
    if (!supabase) {
      pushToast("error", "Supabase not configured. Check .env.local");
      return;
    }

    const iso = durationToIso(renewDuration, renewCustom);
    if (!iso) {
      pushToast("error", "Pick how long the pass should last, or choose a custom time");
      return;
    }

    setGuestActionBusy(true);
    const { error } = await supabase
      .from("guests")
      .update({ is_active: true, status: "active", valid_until: iso })
      .eq("id", guest.id);
    setGuestActionBusy(false);

    if (error) {
      const code = (error as { code?: string }).code;
      pushToast(
        "error",
        code === "42703"
          ? "Renew needs migration 015 (valid_until + status). Run it in Supabase, then try again."
          : `Could not renew ${guest.name}: ${error.message}`,
      );
      return;
    }
    pushToast("success", `${guest.name} renewed — valid until ${formatGuestExpiry(iso)}`);
    setRenewGuest(null);
    void loadRecentEnrollments();
  }

  // ─── Render ───────────────────────────────────────────

  if (!isSupabaseConfigured()) {
    return (
      <div className="min-h-screen bg-surface-50 flex items-center justify-center p-4">
        <div className="text-center max-w-sm">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#fdf3f1] flex items-center justify-center shadow-sm border border-[#f0d7d2]">
            <AlertTriangle className="w-8 h-8 text-[#b04a3c]" />
          </div>
          <h1 className="text-2xl font-bold text-surface-900 flex items-center justify-center gap-2">
            <Shield className="w-6 h-6 text-primary-600" />
            Guard Station
          </h1>{" "}
          <p className="text-surface-500 text-sm mt-1 mb-6">Guest enrollment & registration</p>
          <div className="glass-card p-6">
            <p className="text-[#b04a3c] font-bold mb-2 flex items-center justify-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              Supabase Not Configured
            </p>
            <p className="text-surface-400 text-sm">
              Create a <code className="text-primary-400">.env.local</code> file with your Supabase
              credentials:
            </p>
            <pre className="mt-3 p-3 bg-surface-800 rounded-lg text-xs text-left text-surface-300 font-mono">
              NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co{`\n`}
              NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
            </pre>
          </div>
        </div>
      </div>
    );
  }

  // Draw the station shell straight away and fill it in, rather than showing a
  // spinner on an empty page.
  if (authLoading) {
    return (
      <div
        className="min-h-screen bg-surface-950 flex flex-col"
        role="status"
        aria-label="Checking Guard Station session"
      >
        <div className="mx-auto flex w-full max-w-[1440px] items-center gap-3 px-4 py-3.5 sm:px-6">
          <div className="skeleton h-11 w-11 rounded-2xl opacity-10" />
          <div className="space-y-2">
            <div className="skeleton h-3.5 w-36 rounded-full opacity-10" />
            <div className="skeleton h-2.5 w-28 rounded-full opacity-10" />
          </div>
          <div className="skeleton ml-auto h-9 w-64 rounded-xl opacity-10" />
        </div>
        <div className="relative flex-1 bg-surface-50 p-4 sm:rounded-t-[26px] sm:p-6">
          <div className="mx-auto w-full max-w-[1440px] space-y-4">
            <div className="skeleton h-40 rounded-2xl" />
            <div className="skeleton h-52 rounded-2xl" />
            <div className="skeleton h-16 rounded-2xl" />
          </div>
        </div>
      </div>
    );
  }

  if (!guardUser) {
    return (
      <GuardLoginView
        email={authEmail}
        password={authPassword}
        error={authError}
        submitting={authSubmitting}
        demoEmail={DEMO_EMAIL}
        demoPassword={DEMO_PASSWORD}
        onEmail={setAuthEmail}
        onPassword={setAuthPassword}
        onSubmit={handleGuardLogin}
        onFillDemo={() => {
          setAuthEmail(DEMO_EMAIL);
          setAuthPassword(DEMO_PASSWORD);
          setAuthError("");
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      {/* Hidden canvas for photo capture */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Hidden file input for Upload Photo */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileSelected}
        className="hidden"
      />

      {/* FULLSCREEN camera overlay when active */}
      {activeSlotIndex !== null && (
        <div className="fixed inset-0 z-[60] bg-black">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 w-full h-full object-cover"
          />
          {/* Detection-only face box (visual helper — no recognition). */}
          <canvas
            ref={faceBoxCanvasRef}
            className="absolute inset-0 w-full h-full pointer-events-none"
          />

          {/* Top instruction bar */}
          <div className="absolute top-0 inset-x-0 p-4 sm:p-6 pb-16 bg-gradient-to-b from-black/80 to-transparent text-center pointer-events-none">
            <div className="inline-flex items-center gap-2 text-white text-lg sm:text-2xl font-bold drop-shadow">
              {PHOTO_ANGLES[activeSlotIndex].icon}
              {PHOTO_ANGLES[activeSlotIndex].instruction}
            </div>
            <p className="text-white/70 text-sm sm:text-base mt-1 drop-shadow">
              {PHOTO_ANGLES[activeSlotIndex].tip}
            </p>
          </div>

          {/* Bottom controls */}
          <div className="absolute bottom-0 inset-x-0 p-5 sm:p-8 pt-16 bg-gradient-to-t from-black/80 to-transparent">
            <div className="flex items-end justify-center gap-4 sm:gap-6">
              <button
                onClick={stopCamera}
                className="px-6 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
              >
                <X className="w-5 h-5" />
                Cancel
              </button>

              <button
                onClick={capturePhoto}
                className="w-20 h-20 rounded-full border-4 border-white bg-white/20 backdrop-blur hover:bg-white/30 transition-all flex items-center justify-center cursor-pointer"
                aria-label="Capture photo"
              >
                <span className="w-14 h-14 rounded-full bg-white shadow-lg" />
              </button>

              <button
                onClick={() => {
                  if (activeSlotIndex === null) return;
                  const next = cameraFacingRef.current === "user" ? "environment" : "user";
                  startCamera(activeSlotIndex, next);
                }}
                className="px-5 py-3 bg-white/10 hover:bg-white/20 backdrop-blur border border-white/30 text-white rounded-full transition-colors flex items-center gap-2 cursor-pointer"
                aria-label="Switch camera"
              >
                <SwitchCamera className="w-5 h-5" />
                Flip
              </button>
            </div>
            <p className="text-center text-white/60 text-xs mt-4 font-medium">
              {PHOTO_ANGLES[activeSlotIndex].label} photo · {PHOTO_ANGLES[activeSlotIndex].tip}
            </p>
          </div>
        </div>
      )}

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
            <img src="/isufst-logo-light.png" alt="" className="h-full w-full object-contain" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="rail-wordmark block">Smart Gate</span>
            <span className="rail-sub block">Guard station</span>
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

        <nav className="rail-nav" aria-label="Guard station">
          <div>
            <p className="rail-label">Station</p>
            <button
              type="button"
              className="nav-link"
              aria-current={activeTab === "home" ? "page" : undefined}
              onClick={() => {
                setActiveTab("home");
                setRailOpen(false);
              }}
            >
              <span className="nav-icon">
                <Home className="h-4 w-4" />
              </span>
              Station home
            </button>
            <button
              type="button"
              className="nav-link"
              aria-current={activeTab === "directory" ? "page" : undefined}
              onClick={() => {
                setActiveTab("directory");
                setRailOpen(false);
              }}
            >
              <span className="nav-icon">
                <Users className="h-4 w-4" />
              </span>
              Guests
              <span className="nav-tag">{recentEnrollments.length}</span>
            </button>
            <button
              type="button"
              className="nav-link"
              aria-current={activeTab === "guide" ? "page" : undefined}
              onClick={() => {
                setActiveTab("guide");
                setRailOpen(false);
              }}
            >
              <span className="nav-icon">
                <BookOpen className="h-4 w-4" />
              </span>
              Campus guide
            </button>
          </div>

        </nav>

        <div className="rail-foot">
          <div className="rail-user">
            <span className="rail-avatar">{(guardUser?.email || "G")[0].toUpperCase()}</span>
            <span className="min-w-0 flex-1">
              <span className="rail-email block" title={guardUser?.email}>
                {guardUser?.email}
              </span>
              <span className="rail-role block">Gate guard</span>
            </span>
            <button
              type="button"
              className="rail-icon-btn"
              onClick={() => void handleGuardLogout()}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
          <p className="rail-school" title={schoolName}>
            {schoolName}
          </p>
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
            <span>Gate 01</span>
            <span className="crumb-sep">/</span>
            <strong>{tabLabel}</strong>
          </p>

          <div className="ml-auto flex items-center gap-3">
            <span className="topbar-clock" aria-label="Local time">
              {currentTime}
            </span>
            <button type="button" className="ui-btn is-primary is-sm" onClick={openEnroll}>
              <UserPlus className="h-3.5 w-3.5" />
              Enroll guest
            </button>
          </div>
        </header>

        <div className="app-body">
          <main className="app-main">

          {/* Edit guest details — only the fields the guard can safely change. The
          photos are untouched, so correcting a phone number never touches
          biometric data. */}
          {/* The QR action: the pass code on its own, ready to show or save.
              Every guest has one, because the code comes from the record id. */}
          {qrGuest && (
            <div className="dialog-backdrop">
              <div className="dialog-veil" onClick={() => setQrGuest(null)} />
              <div className="dialog-sheet max-w-[380px]">
                <div className="dialog-head">
                  <div className="min-w-0 flex-1">
                    <p className="page-kicker mb-1.5">Guest pass QR</p>
                    <h3 className="dialog-title truncate">{displayName(qrGuest.name)}</h3>
                    <p className="dialog-sub">{guestPassCode(qrGuest.id)}</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    className="dialog-close"
                    onClick={() => setQrGuest(null)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="dialog-body flex flex-col items-center gap-3">
                  {guestQr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={guestQr}
                      alt={`Pass QR for ${displayName(qrGuest.name)}`}
                      className="h-[220px] w-[220px] rounded-[10px] border border-[#e3eaf5] bg-white p-2"
                    />
                  ) : (
                    <span className="grid h-[220px] w-[220px] place-items-center rounded-[10px] border border-[#e3eaf5] bg-white text-[#93a3b8]">
                      <QrCode className="h-8 w-8" />
                    </span>
                  )}
                  <p className="text-center text-[11.5px] font-medium leading-relaxed text-[#64748b]">
                    The gate reads this code when the face is not clear. It stops working when
                    the pass ends.
                  </p>
                </div>

                <div className="dialog-foot">
                  <button
                    type="button"
                    onClick={() => setQrGuest(null)}
                    className="ui-btn is-secondary is-md flex-1"
                  >
                    Close
                  </button>
                  {guestQr && (
                    <a
                      href={guestQr}
                      download={`guest-pass-${guestPassCode(qrGuest.id)}.png`}
                      className="ui-btn is-primary is-md flex-1"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}

          {guestViewing && (
            <div className="dialog-backdrop">
              <div className="dialog-veil" onClick={() => setGuestViewing(null)} />
              <div className="dialog-sheet max-w-[520px]">
                <div className="dialog-head">
                  <div className="min-w-0 flex-1">
                    <p className="page-kicker mb-1.5">Guest pass</p>
                    <h3 className="dialog-title truncate">{displayName(guestViewing.name)}</h3>
                    <p className="dialog-sub">
                      {guestViewing.purpose
                        ? displayName(guestViewing.purpose)
                        : "No purpose recorded"}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    className="dialog-close"
                    onClick={() => setGuestViewing(null)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="dialog-body flex gap-4">
                  {guestViewing.photoUrls[0] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={guestViewing.photoUrls[0]}
                      alt=""
                      className="h-[128px] w-[96px] shrink-0 rounded-[10px] border border-[#e3eaf5] object-cover"
                    />
                  ) : (
                    <span className="grid h-[128px] w-[96px] shrink-0 place-items-center rounded-[10px] border border-[#e3eaf5] bg-[#f8fafd] text-[#93a3b8]">
                      <Users className="h-6 w-6" />
                    </span>
                  )}
                  <dl className="min-w-0 flex-1">
                    {[
                      {
                        label: "Status",
                        value:
                          guestState(guestViewing) === "active"
                            ? "Can enter"
                            : guestState(guestViewing) === "expired"
                              ? "Pass expired"
                              : "Deactivated",
                      },
                      { label: "Host", value: guestViewing.host_name || "—" },
                      { label: "Contact", value: guestViewing.contact || "—" },
                      {
                        label: "Pass ends",
                        value: guestViewing.valid_until
                          ? formatGuestExpiry(guestViewing.valid_until)
                          : "No end date",
                      },
                      { label: "Registered", value: guestViewing.time || "—" },
                      { label: "Photos", value: `${guestViewing.photos} on file` },
                    ].map((row) => (
                      <div
                        key={row.label}
                        className="flex items-baseline justify-between gap-3 border-b border-[#f1f5fb] py-2 last:border-0"
                      >
                        <dt className="text-[11.5px] font-semibold text-[#5b6b82]">
                          {row.label}
                        </dt>
                        <dd className="truncate text-[12.5px] font-semibold text-[#0f1b2d]">
                          {row.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>

                <div className="dialog-body">
                  <div className="flex items-center gap-4 rounded-[12px] border border-[#e3eaf5] bg-[#f8fafd] p-3">
                    {guestQr ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={guestQr}
                        alt={`Pass QR for ${displayName(guestViewing.name)}`}
                        className="h-[112px] w-[112px] shrink-0 rounded-[8px] bg-white p-1"
                      />
                    ) : (
                      <span className="grid h-[112px] w-[112px] shrink-0 place-items-center rounded-[8px] border border-[#e3eaf5] bg-white text-[#93a3b8]">
                        <QrCode className="h-6 w-6" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#5b6b82]">
                        Pass QR
                      </p>
                      <p className="mt-0.5 font-mono text-[13px] font-semibold text-[#0f1b2d]">
                        {guestPassCode(guestViewing.id)}
                      </p>
                      <p className="mt-1 text-[11.5px] font-medium leading-relaxed text-[#64748b]">
                        The gate reads this code when the face is not clear. It stops working when
                        the pass ends.
                      </p>
                      {guestQr && (
                        <a
                          href={guestQr}
                          download={`guest-pass-${guestPassCode(guestViewing.id)}.png`}
                          className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] font-bold text-[#14459f] hover:underline"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <div className="dialog-foot">
                  <button
                    type="button"
                    onClick={() => setGuestViewing(null)}
                    className="ui-btn is-secondary is-md flex-1"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const guest = guestViewing;
                      setGuestViewing(null);
                      openGuestEditor(guest);
                    }}
                    className="ui-btn is-primary is-md flex-1"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit details
                  </button>
                </div>
              </div>
            </div>
          )}

          {editingGuest && (
            <div className="dialog-backdrop">
              <div
                className="dialog-veil"
                onClick={() => {
                  if (!guestActionBusy) setEditingGuest(null);
                }}
              />
              <div className="dialog-sheet max-w-[520px]">
                <div className="dialog-head">
                  <div className="min-w-0 flex-1">
                    <p className="page-kicker mb-1.5">Guest details</p>
                    <h3 className="dialog-title truncate">{displayName(editingGuest.name)}</h3>
                    <p className="dialog-sub">
                      Fix what is wrong, then save. Their photos stay as they are.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    className="dialog-close"
                    onClick={() => setEditingGuest(null)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="dialog-body space-y-3.5">
                  <div>
                    <label className="field-label" htmlFor="edit-name">
                      Guest name
                    </label>
                    <input
                      id="edit-name"
                      type="text"
                      value={editForm.name}
                      onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="edit-purpose">
                      Purpose
                    </label>
                    <input
                      id="edit-purpose"
                      type="text"
                      value={editForm.purpose}
                      onChange={(e) => setEditForm((p) => ({ ...p, purpose: e.target.value }))}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="edit-contact">
                      Contact number
                    </label>
                    <input
                      id="edit-contact"
                      type="tel"
                      value={editForm.contact}
                      onChange={(e) => setEditForm((p) => ({ ...p, contact: e.target.value }))}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="edit-host">
                      Person they are visiting
                    </label>
                    <input
                      id="edit-host"
                      type="text"
                      value={editForm.host_name}
                      onChange={(e) => setEditForm((p) => ({ ...p, host_name: e.target.value }))}
                      className="field-input"
                    />
                  </div>
                  <p className="field-hint">
                    Need more time on the pass? Close this and press Renew instead.
                  </p>
                </div>

                <div className="dialog-foot">
                  <button
                    type="button"
                    onClick={() => setEditingGuest(null)}
                    disabled={guestActionBusy}
                    className="ui-btn is-secondary is-md flex-1"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveGuestEdit}
                    disabled={guestActionBusy}
                    className="ui-btn is-primary is-md flex-1"
                  >
                    {guestActionBusy ? "Saving…" : "Save changes"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Remove guest — names the person, explains what happens, and puts the
          safe answer (Keep) in the same size as the destructive one. */}
          {deactivatingGuest && (
            <div className="dialog-backdrop">
              <div
                className="dialog-veil"
                onClick={() => {
                  if (!guestActionBusy) setDeactivatingGuest(null);
                }}
              />
              <div className="dialog-sheet max-w-[460px]">
                <div className="dialog-head">
                  <div className="min-w-0 flex-1">
                    <p className="page-kicker mb-1.5">Stop entry</p>
                    <h3 className="dialog-title">
                      Deactivate {displayName(deactivatingGuest.name)}?
                    </h3>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    className="dialog-close"
                    onClick={() => setDeactivatingGuest(null)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="dialog-body">
                  <p className="text-[13px] font-medium leading-relaxed text-[#33415c]">
                    Their record and photos stay. The gate stops recognising them after the next
                    sync, so they cannot enter until someone renews the pass.
                  </p>
                </div>

                <div className="dialog-foot">
                  <button
                    type="button"
                    onClick={() => setDeactivatingGuest(null)}
                    disabled={guestActionBusy}
                    className="ui-btn is-secondary is-md flex-1"
                  >
                    Keep guest
                  </button>
                  <button
                    type="button"
                    onClick={handleDeactivateGuest}
                    disabled={guestActionBusy}
                    className="ui-btn is-danger is-md flex-1"
                  >
                    {guestActionBusy ? "Deactivating…" : "Yes, deactivate"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Renew pass — the same record and the same photos, just a new expiry.
          This is the path that keeps one guest from becoming two guests. */}
          {renewGuest && (
            <div className="dialog-backdrop">
              <div
                className="dialog-veil"
                onClick={() => {
                  if (!guestActionBusy) setRenewGuest(null);
                }}
              />
              <div className="dialog-sheet max-w-[480px]">
                <div className="dialog-head">
                  <div className="min-w-0 flex-1">
                    <p className="page-kicker mb-1.5">New pass</p>
                    <h3 className="dialog-title">Renew {displayName(renewGuest.name)}</h3>
                    <p className="dialog-sub">
                      Same record, same photos. You only pick the new pass length.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    className="dialog-close"
                    onClick={() => setRenewGuest(null)}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="dialog-body">
                  <p className="field-label">How long is the pass good for?</p>
                  <DurationPicker
                    value={renewDuration}
                    custom={renewCustom}
                    onChange={setRenewDuration}
                    onCustom={setRenewCustom}
                  />
                </div>

                <div className="dialog-foot">
                  <button
                    type="button"
                    onClick={() => setRenewGuest(null)}
                    disabled={guestActionBusy}
                    className="ui-btn is-secondary is-md flex-1"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleRenewGuest}
                    disabled={guestActionBusy}
                    className="ui-btn is-primary is-md flex-1"
                  >
                    {guestActionBusy ? "Activating…" : "Activate pass"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 🔴 Modal Implementation for Enrollment (3-Step Wizard, Global across tabs) */}
          {isEnrollModalOpen && (
            <div className="dialog-backdrop">
              <div
                className="dialog-veil"
                onClick={() => {
                  resetForm();
                  setIsEnrollModalOpen(false);
                }}
              />
              <div className="dialog-sheet flex max-w-4xl flex-col">
                {/* Modal Header & Step Indicator */}
                <div className="z-10 border-b border-[#eef3fa] bg-white px-6 py-5 sm:px-8">
                  <div className="mb-4 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="page-kicker mb-1.5">New guest</p>
                      <h2 className="dialog-title flex items-center gap-2.5">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] border border-[#dbe6f7] bg-[#f4f8ff] text-[#14459f]">
                          <UserPlus className="h-4 w-4" />
                        </span>
                        Enroll new guest
                      </h2>
                      <p className="dialog-sub">
                        {enrollStep === 1 && "Step 1 of 3 · Face photos"}
                        {enrollStep === 2 && "Step 2 of 3 · Guest information"}
                        {enrollStep === 3 && "Step 3 of 3 · Review and register"}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        resetForm();
                        setIsEnrollModalOpen(false);
                      }}
                      className="dialog-close"
                      aria-label="Close modal"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Stepper Progress Indicator */}
                  <div className="grid grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => setEnrollStep(1)}
                      className={`flex items-center gap-2 pb-1.5 border-b-2 transition-all text-left ${
                        enrollStep === 1
                          ? "border-primary-600 text-primary-700 font-bold"
                          : enrollStep > 1
                            ? "border-green-600 text-green-700 font-semibold cursor-pointer"
                            : "border-surface-200 text-surface-400 font-medium cursor-default"
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-xs ${
                          enrollStep > 1
                            ? "bg-green-600 text-white"
                            : enrollStep === 1
                              ? "bg-primary-600 text-white"
                              : "bg-surface-200 text-surface-500"
                        }`}
                      >
                        {enrollStep > 1 ? "✓" : "1"}
                      </span>
                      <span className="text-xs sm:text-sm">1. Photos</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (takenPhotos.length > 0) setEnrollStep(2);
                      }}
                      className={`flex items-center gap-2 pb-1.5 border-b-2 transition-all text-left ${
                        enrollStep === 2
                          ? "border-primary-600 text-primary-700 font-bold"
                          : enrollStep > 2
                            ? "border-green-600 text-green-700 font-semibold cursor-pointer"
                            : "border-surface-200 text-surface-400 font-medium cursor-default"
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-xs ${
                          enrollStep > 2
                            ? "bg-green-600 text-white"
                            : enrollStep === 2
                              ? "bg-primary-600 text-white"
                              : "bg-surface-200 text-surface-500"
                        }`}
                      >
                        {enrollStep > 2 ? "✓" : "2"}
                      </span>
                      <span className="text-xs sm:text-sm">2. Information</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (takenPhotos.length > 0 && form.name.trim() && form.purpose.trim()) {
                          setEnrollStep(3);
                        }
                      }}
                      className={`flex items-center gap-2 pb-1.5 border-b-2 transition-all text-left ${
                        enrollStep === 3
                          ? "border-primary-600 text-primary-700 font-bold"
                          : "border-surface-200 text-surface-400 font-medium cursor-default"
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-xs ${
                          enrollStep === 3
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

                {/* Modal Body - Scrollable */}
                <div className="flex-1 space-y-6 overflow-y-auto bg-[#f7fafe] px-6 py-6 sm:px-8">
                  {/* STEP 1: PHOTOS ONLY */}
                  {enrollStep === 1 && (
                    <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between mb-5">
                        <div>
                          <h3 className="text-lg font-bold text-surface-900 flex items-center gap-2">
                            <CameraIcon className="w-5 h-5 text-primary-500" />
                            Guest Photos
                          </h3>
                          <p className="text-xs text-surface-500 mt-0.5">
                            Capture face photos from 5 angles to ensure high biometric accuracy at
                            the kiosk.
                          </p>
                        </div>
                        <span
                          className={`text-xs sm:text-sm font-bold px-3 py-1 rounded-full ${
                            takenPhotos.length > 0
                              ? "bg-green-50 text-green-700 border border-green-200"
                              : "bg-surface-100 text-surface-600"
                          }`}
                        >
                          {takenPhotos.length}/{PHOTO_ANGLES.length} captured
                        </span>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
                        {PHOTO_ANGLES.map((angle, index) => {
                          const slot = photoSlots[index];
                          const isTaken = slot.file !== null;

                          return (
                            <div key={angle.id} className="flex flex-col items-center">
                              {/* Photo preview box */}
                              <div
                                className={`w-full aspect-[4/3] rounded-xl border-2 flex items-center justify-center overflow-hidden transition-all duration-200 ${
                                  isTaken
                                    ? "border-green-500/50 bg-green-500/5"
                                    : activeSlotIndex === index
                                      ? "border-primary-500 bg-primary-500/5"
                                      : "border-dashed border-surface-300 bg-surface-50"
                                }`}
                              >
                                {slot.preview ? (
                                  <img
                                    src={slot.preview}
                                    alt={angle.label}
                                    className="w-full h-full object-contain p-0.5"
                                  />
                                ) : (
                                  <div className="text-center p-2">
                                    <span className="text-2xl block mb-1 flex justify-center">
                                      {angle.icon}
                                    </span>
                                    <p className="text-surface-500 font-medium text-xs">
                                      {angle.label}
                                    </p>
                                  </div>
                                )}
                              </div>

                              {/* Photo status indicator */}
                              <div className="flex items-center gap-2 mt-2">
                                {isTaken && slot.faceOk === true ? (
                                  <>
                                    <CheckCircle2 className="w-4 h-4 text-green-600" />
                                    <span className="text-xs font-bold text-green-700">
                                      Face ready
                                    </span>
                                  </>
                                ) : isTaken && slot.faceOk === false ? (
                                  <>
                                    <AlertTriangle className="w-4 h-4 text-[#c0533f]" />
                                    <span className="text-xs font-bold text-[#b04a3c]">
                                      No clear face
                                    </span>
                                  </>
                                ) : isTaken ? (
                                  <>
                                    <CheckCircle2 className="w-4 h-4 text-surface-400" />
                                    <span className="text-xs font-bold text-surface-500">
                                      Checking…
                                    </span>
                                  </>
                                ) : activeSlotIndex === index ? (
                                  <>
                                    <span className="w-2 h-2 rounded-full bg-primary-500 animate-pulse" />
                                    <span className="text-xs font-bold text-primary-600">
                                      Capturing...
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="w-2 h-2 rounded-full bg-surface-300" />
                                    <span className="text-xs font-medium text-surface-500">
                                      Pending
                                    </span>
                                  </>
                                )}
                              </div>

                              {/* Action buttons */}
                              <div className="flex gap-2 mt-2 flex-wrap justify-center">
                                {isTaken ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        removePhoto(index);
                                        startCamera(index);
                                      }}
                                      className="text-xs px-3 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                    >
                                      <RefreshCw className="w-3 h-3" />
                                      Retake
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openUpload(index)}
                                      className="text-xs px-3 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                    >
                                      <Upload className="w-3 h-3" />
                                      Replace
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removePhoto(index)}
                                      className="text-xs px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 font-medium rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                    >
                                      <X className="w-3 h-3" />
                                      Remove
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => startCamera(index)}
                                      className="text-xs px-3 py-1.5 bg-primary-50 hover:bg-primary-100 text-primary-700 font-medium rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                    >
                                      <Camera className="w-3 h-3" />
                                      Take
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openUpload(index)}
                                      className="text-xs px-3 py-1.5 bg-white border border-surface-200 hover:bg-surface-50 text-surface-700 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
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

                      {/* Angle instructions */}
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

                  {/* STEP 2: GUEST INFORMATION (personal details only) */}
                  {enrollStep === 2 && (
                    <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7 animate-in fade-in duration-200">
                      <div className="mb-6 border-b border-[#eef3fa] pb-5">
                        <h3 className="flex items-center gap-2 text-[17px] font-semibold text-surface-900">
                          <ClipboardList className="h-[18px] w-[18px] text-primary-600" />
                          Guest Information
                        </h3>
                        <p className="mt-1 text-[13px] font-medium text-surface-500">
                          One guest record, one form: the gate and this console ask for the same
                          fields.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                        <div className="md:col-span-2">
                          <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                            Full name <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            value={form.name}
                            onChange={(e) => handleInputChange("name", e.target.value)}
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
                            value={form.purposeOther ? "Other" : form.purpose}
                            onChange={(value) =>
                              setForm((prev) => ({
                                ...prev,
                                purpose: value === "Other" ? "" : value,
                                purposeOther: value === "Other",
                              }))
                            }
                            options={[
                              ...GUEST_PURPOSES.map((purpose) => ({
                                value: purpose,
                                label: purpose,
                              })),
                              { value: "Other", label: "Other…" },
                            ]}
                            placeholder="Select a reason…"
                            ariaLabel="Purpose of visit"
                          />
                          {form.purposeOther && (
                            <input
                              type="text"
                              value={form.purpose}
                              onChange={(e) => handleInputChange("purpose", e.target.value)}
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
                            value={form.contact}
                            onChange={(e) => handleInputChange("contact", e.target.value)}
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
                            value={form.host_name}
                            onChange={(e) => handleInputChange("host_name", e.target.value)}
                            placeholder="e.g., Prof. Cruz, Registrar"
                            className="input-field"
                          />
                        </div>

                        <div className="md:col-span-2">
                          <label className="mb-1.5 block text-[13px] font-semibold text-surface-700">
                            Pass is good for
                          </label>
                          <Select
                            value={form.duration}
                            onChange={(value) => handleInputChange("duration", value)}
                            options={GUEST_DURATIONS.map((option) => ({
                              value: option.id,
                              label: option.label,
                            }))}
                            placeholder="Select a pass length…"
                            ariaLabel="Pass length"
                          />
                          {form.duration === "custom" && (
                            <DateTimeField
                            value={form.valid_until}
                            onChange={(next) => handleInputChange("valid_until", next)}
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

                  {/* STEP 3: REVIEW & CONFIRM */}
                  {enrollStep === 3 && (
                    <div className="space-y-5 animate-in fade-in duration-200">
                      {/* Student Info Card */}
                      <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                        <div className="mb-4 flex items-center justify-between border-b border-[#eef3fa] pb-3">
                          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-surface-900">
                            <ClipboardList className="w-5 h-5 text-primary-500" />
                            Review Guest Details
                          </h3>
                          <button
                            type="button"
                            onClick={() => setEnrollStep(2)}
                            className="text-xs text-primary-600 hover:text-primary-700 font-bold hover:underline cursor-pointer"
                          >
                            Edit Info
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">
                              Full Name
                            </span>
                            <span className="font-bold text-surface-900 text-base">
                              {form.name || "—"}
                            </span>
                          </div>
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">
                              Purpose of Visit
                            </span>
                            <span className="font-bold text-primary-700">
                              {form.purpose || "—"}
                            </span>
                          </div>
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">
                              Contact
                            </span>
                            <span className="font-mono font-bold text-surface-900">
                              {form.contact || "Not provided"}
                            </span>
                          </div>
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">Host</span>
                            <span className="font-bold text-surface-900">
                              {form.host_name || "—"}
                            </span>
                          </div>
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">
                              Valid until
                            </span>
                            <span className="font-bold text-surface-900">
                              {(() => {
                                const iso = durationToIso(form.duration, form.valid_until);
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
                            <span className="text-xs text-surface-500 font-medium block">
                              Visitor Type
                            </span>
                            <span className="font-semibold text-surface-800">Guest</span>
                          </div>
                          <div>
                            <span className="text-xs text-surface-500 font-medium block">
                              Policy Check
                            </span>
                            <span className="font-medium text-surface-800">Face, QR or pass</span>
                          </div>
                        </div>
                      </div>

                      {/* Biometric Photos Card */}
                      <div className="rounded-2xl border border-[#e2eaf6] bg-white p-6 sm:p-7">
                        <div className="mb-4 flex items-center justify-between border-b border-[#eef3fa] pb-3">
                          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-surface-900">
                            <CameraIcon className="w-5 h-5 text-primary-500" />
                            Biometric Photos ({takenPhotos.length}/{PHOTO_ANGLES.length})
                          </h3>
                          <button
                            type="button"
                            onClick={() => setEnrollStep(1)}
                            className="text-xs text-primary-600 hover:text-primary-700 font-bold hover:underline cursor-pointer"
                          >
                            Edit Photos
                          </button>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                          {photoSlots.map((slot) => (
                            <div key={slot.angle.id} className="text-center">
                              <div className="w-full aspect-[4/3] rounded-xl border-2 border-surface-200 overflow-hidden bg-surface-50 flex items-center justify-center">
                                {slot.preview ? (
                                  <img
                                    src={slot.preview}
                                    alt={slot.angle.label}
                                    className="w-full h-full object-contain p-0.5"
                                  />
                                ) : (
                                  <span className="text-xs text-surface-400 font-medium">
                                    Not taken
                                  </span>
                                )}
                              </div>
                              <div className="mt-2 flex items-center justify-center gap-1">
                                {slot.file ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-green-600" />
                                ) : (
                                  <span className="w-2 h-2 rounded-full bg-surface-300" />
                                )}
                                <span className="text-xs font-semibold text-surface-700">
                                  {slot.angle.label}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Data-Privacy Consent */}
                      <div className="bg-white rounded-2xl p-6 border border-surface-200 shadow-sm">
                        <label className="flex items-start gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.consent}
                            onChange={(e) =>
                              setForm((prev) => ({ ...prev, consent: e.target.checked }))
                            }
                            className="mt-1 h-4 w-4 shrink-0 accent-emerald-600"
                          />
                          <span className="text-sm text-surface-700 leading-relaxed">
                            <span className="font-bold text-surface-900">
                              Data-privacy consent * —{" "}
                            </span>
                            I have informed the guest and obtained their consent to collect their
                            name, contact details, and facial photos for gate access and campus
                            security, in line with the Data Privacy Act of 2012 (RA 10173).
                            Registration cannot proceed without it.
                          </span>
                        </label>
                      </div>

                      {/* Ready Notice */}
                      <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-3">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                        <p className="text-xs text-emerald-800 font-medium">
                          All steps completed. Submitting will register the guest and send the
                          pass to the gate terminal.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Form Actions Footer */}
                <div className="flex items-center justify-between p-6 border-t border-surface-100 bg-white z-10">
                  {enrollStep === 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          resetForm();
                          setIsEnrollModalOpen(false);
                        }}
                        className="ui-btn is-secondary is-md"
                      >
                        Cancel
                      </button>

                      <button
                        type="button"
                        onClick={() => setEnrollStep(2)}
                        disabled={takenPhotos.length === 0}
                        className="ui-btn is-primary is-md"
                      >
                        <span>Next: Guest info</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </>
                  )}

                  {enrollStep === 2 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEnrollStep(1)}
                        className="ui-btn is-secondary is-md"
                      >
                        <ArrowLeft className="w-4 h-4" />
                        <span>Back</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setEnrollStep(3)}
                        disabled={!form.name.trim() || !form.purpose.trim()}
                        className="ui-btn is-primary is-md"
                      >
                        <span>Next: Review</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </>
                  )}

                  {enrollStep === 3 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEnrollStep(2)}
                        className="ui-btn is-secondary is-md"
                      >
                        <ArrowLeft className="w-4 h-4" />
                        <span>Back</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleSubmit}
                        disabled={syncing.status === "syncing" || !form.consent}
                        className="ui-btn is-primary is-md"
                      >
                        {syncing.status === "syncing" ? (
                          <span className="flex items-center gap-2">
                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            Registering...
                          </span>
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            <span>
                              Confirm &amp; register ({takenPhotos.length} photo
                              {takenPhotos.length !== 1 ? "s" : ""})
                            </span>
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ─── Station home ─────────────────────────────────── */}
          {activeTab === "home" && (
            <div className="space-y-4">
              <header className="page-head">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="page-kicker">Gate 01 · Station home</p>
                    <SplitText as="h1" className="page-title" text="Station home" />
                    <p className="page-sub">
                      Enroll a visitor, check a pass, or renew one that has expired.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="ui-btn is-secondary is-md"
                      onClick={() => setActiveTab("directory")}
                    >
                      <Search className="h-4 w-4" />
                      Find a guest
                    </button>
                    <button type="button" className="ui-btn is-primary is-md" onClick={openEnroll}>
                      <UserPlus className="h-4 w-4" />
                      Enroll guest
                    </button>
                  </div>
                </div>
              </header>

              <section className="grid grid-cols-3 gap-2 sm:gap-4">
                <article className="stat-card">
                  <p className="stat-label">Guests today</p>
                  <p className="stat-value">
                    <CountUp value={recentEnrollments.length} />
                  </p>
                  <p className="stat-note">Registered at this station</p>
                </article>
                <article className="stat-card">
                  <p className="stat-label">Can enter</p>
                  <p className="stat-value">
                    <CountUp
                      value={recentEnrollments.filter((g) => guestState(g) === "active").length}
                    />
                  </p>
                  <p className="stat-note">Face match, QR or guest pass</p>
                </article>
                <article className="stat-card">
                  <p className="stat-label">Pass expired</p>
                  <p className="stat-value">
                    <CountUp
                      value={recentEnrollments.filter((g) => guestState(g) === "expired").length}
                    />
                  </p>
                  <p className="stat-note">Renew the pass to let them in</p>
                </article>
              </section>

              <div className="guard-columns">
                <section className="panel">
                  <div className="panel-head">
                    <span className="panel-title">Guests today</span>
                    <span className="panel-note">Gate 01</span>
                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void loadRecentEnrollments();
                          pushToast("info", "List updated");
                        }}
                        className="ui-btn is-secondary is-sm"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Refresh
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab("directory")}
                        className="ui-btn is-ghost is-sm"
                      >
                        All guests
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {recentEnrollments.length > 0 ? (
                    recentEnrollments.slice(0, 6).map((guest, idx) => (
                      <div className="guest-row" key={guest.id || idx}>
                        <span className="guest-avatar">
                          {guest.name
                            .split(" ")
                            .map((n) => n[0])
                            .slice(0, 2)
                            .join("")
                            .toUpperCase() || "GU"}
                        </span>

                        <div className="min-w-0 flex-1">
                          <p className="guest-name sm:truncate">{displayName(guest.name)}</p>
                          <p className="guest-meta truncate">
                            {[
                              guest.purpose,
                              guest.contact,
                              guest.time || "Just now",
                              `${guest.photos || 5} photos`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>

                        <GuestStatusPill state={guestState(guest)} />

                        {guestState(guest) !== "active" && (
                          <button
                            type="button"
                            onClick={() => openRenew(guest)}
                            className="ui-btn is-secondary is-sm"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Renew
                          </button>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="px-6 py-12 text-center">
                      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-[10px] border border-[#dbe6f7] bg-[#f4f8ff]">
                        <Users className="h-4 w-4 text-[#14459f]" />
                      </div>
                      <p className="display-serif text-[17px] font-semibold text-surface-900">
                        No guest today yet
                      </p>
                      <p className="mx-auto mt-1 max-w-xs text-[12px] font-medium text-surface-500">
                        Enroll the first visitor and the pass is ready at the gate at once.
                      </p>
                      <button
                        type="button"
                        className="ui-btn is-primary is-sm mx-auto mt-4"
                        onClick={openEnroll}
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        Enroll guest
                      </button>
                    </div>
                  )}
                </section>

                <aside className="space-y-4">
                  <section className="panel">
                    <div className="panel-head">
                      <span className="panel-title">Pass needs renewal</span>
                      <span className="panel-note">
                        {recentEnrollments.filter((g) => guestState(g) !== "active").length}
                      </span>
                    </div>

                    {recentEnrollments.filter((g) => guestState(g) !== "active").length > 0 ? (
                      recentEnrollments
                        .filter((g) => guestState(g) !== "active")
                        .slice(0, 4)
                        .map((guest) => (
                          <div className="side-row" key={`renew-${guest.id}`}>
                            <div className="min-w-0 flex-1">
                              <p className="side-name">{displayName(guest.name)}</p>
                              <p className="side-note">
                                {guestState(guest) === "expired"
                                  ? `Expired ${formatGuestExpiry(guest.valid_until)}`
                                  : "Deactivated"}
                              </p>
                            </div>
                            <button
                              type="button"
                              className="ui-btn is-secondary is-sm"
                              onClick={() => openRenew(guest)}
                            >
                              Renew
                            </button>
                          </div>
                        ))
                    ) : (
                      <p className="px-4 py-5 text-[12px] font-medium text-surface-500">
                        Every pass is current. Nothing to renew.
                      </p>
                    )}
                  </section>

                  <section className="panel">
                    <div className="panel-head">
                      <span className="panel-title">Guardhouse</span>
                      <span className="panel-note">Ext.</span>
                    </div>
                    <div className="contact-line">
                      <span>Security dispatch</span>
                      <strong>101</strong>
                    </div>
                    <div className="contact-line">
                      <span>IT / kiosk</span>
                      <strong>108</strong>
                    </div>
                    <div className="contact-line">
                      <span>Radio</span>
                      <strong>Channel 1</strong>
                    </div>
                    <div className="p-4">
                      <button
                        type="button"
                        className="ui-btn is-secondary is-sm w-full"
                        onClick={() => setActiveTab("guide")}
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        Campus & camera guide
                      </button>
                    </div>
                  </section>
                </aside>
              </div>
            </div>
          )}

          {/* ─── Guests ───────────────────────────────────────── */}
          {activeTab === "directory" && (
            <div className="space-y-4">
              <header className="page-head">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="page-kicker">Guest records</p>
                    <SplitText as="h1" className="page-title" text="Guests" />
                    <p className="page-sub">
                      Edit fixes details. Renew extends a pass. Deactivate blocks entry.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="ui-btn is-secondary is-md"
                      onClick={() => {
                        void loadRecentEnrollments();
                        pushToast("info", "Directory refreshed");
                      }}
                    >
                      <RefreshCw className="h-4 w-4" />
                      Refresh
                    </button>
                    <button type="button" className="ui-btn is-primary is-md" onClick={openEnroll}>
                      <UserPlus className="h-4 w-4" />
                      Enroll guest
                    </button>
                  </div>
                </div>
              </header>

              <section className="panel">
                <div className="panel-head">
                  <span className="panel-title">All guests</span>
                  <span className="panel-note">
                    {searchQuery
                      ? `${filteredEnrollments.length} of ${recentEnrollments.length}`
                      : `${recentEnrollments.length} registered`}
                  </span>

                  <div className="view-switch ml-auto" role="group" aria-label="View">
                    <button
                      type="button"
                      className={guestLayout === "grid" ? "is-on" : ""}
                      onClick={() => setGuestLayout("grid")}
                      aria-pressed={guestLayout === "grid"}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      Grid
                    </button>
                    <button
                      type="button"
                      className={guestLayout === "list" ? "is-on" : ""}
                      onClick={() => setGuestLayout("list")}
                      aria-pressed={guestLayout === "list"}
                    >
                      <List className="h-3.5 w-3.5" />
                      List
                    </button>
                  </div>

                  <div className="search-field w-full sm:w-72">
                    <Search />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search name, purpose or contact"
                      aria-label="Search guests"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        aria-label="Clear search"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {filteredEnrollments.length > 0 ? (
                  <>
                    {guestLayout === "grid" && (
                      <div className="guest-grid">
                        {filteredEnrollments.map((guest) => (
                          <article className="guest-card" key={`grid-${guest.id}`}>
                            <div className="guest-card-media">
                              {guest.photoUrls?.[0] ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={guest.photoUrls[0]}
                                  alt=""
                                  className="guest-card-photo"
                                />
                              ) : (
                                <span className="guest-card-photo is-empty">
                                  <Users className="h-7 w-7" />
                                </span>
                              )}
                              <span className="guest-card-pill">
                                <GuestStatusPill state={guestState(guest)} />
                              </span>
                            </div>
                            <div className="guest-card-body">
                              <p className="guest-card-name">{displayName(guest.name)}</p>
                              <p className="guest-card-meta">
                                {guest.purpose ? displayName(guest.purpose) : "No purpose recorded"}
                              </p>
                              <p className="guest-card-meta">
                                {guest.contact ? `Phone ${guest.contact}` : "No contact"}
                              </p>
                              <p className="guest-card-meta">
                                {guest.host_name ? `Visits ${guest.host_name}` : "No host"}
                              </p>
                              <p className="guest-card-meta">
                                {guest.valid_until
                                  ? `Pass until ${formatGuestExpiry(guest.valid_until)}`
                                  : "No end date"}
                              </p>
                            </div>
                            <div className="guest-card-actions">
                              <button
                                type="button"
                                onClick={() => setQrGuest(guest)}
                                className="icon-btn"
                                title={`QR pass for ${displayName(guest.name)}`}
                                aria-label={`QR pass for ${displayName(guest.name)}`}
                              >
                                <QrCode className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setGuestViewing(guest)}
                                className="icon-btn"
                                title={`View pass for ${displayName(guest.name)}`}
                                aria-label={`View pass for ${displayName(guest.name)}`}
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openGuestEditor(guest)}
                                className="icon-btn"
                                title={`Edit ${displayName(guest.name)}`}
                                aria-label={`Edit ${displayName(guest.name)}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openRenew(guest)}
                                className="icon-btn"
                                title={`Renew pass for ${displayName(guest.name)}`}
                                aria-label={`Renew pass for ${displayName(guest.name)}`}
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  guest.active
                                    ? setDeactivatingGuest(guest)
                                    : handleActivateGuest(guest)
                                }
                                disabled={guestActionBusy}
                                className={guest.active ? "icon-btn is-danger" : "icon-btn"}
                                title={
                                  guest.active
                                    ? `Deactivate ${displayName(guest.name)}`
                                    : `Activate ${displayName(guest.name)}`
                                }
                                aria-label={
                                  guest.active
                                    ? `Deactivate ${displayName(guest.name)}`
                                    : `Activate ${displayName(guest.name)}`
                                }
                              >
                                <Power className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}

                    {guestLayout === "list" && (
                    <div className="hidden overflow-x-auto lg:block">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr>
                            <th className="table-header">Guest</th>
                            <th className="table-header">Purpose</th>
                            <th className="table-header">Contact</th>
                            <th className="table-header">Pass</th>
                            <th className="table-header">Registered</th>
                            <th className="table-header text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredEnrollments.map((guest) => (
                            <tr className="data-row" key={guest.id}>
                              <td className="table-cell">
                                <div className="flex items-center gap-3">
                                  {guest.photoUrls?.[0] ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={guest.photoUrls[0]}
                                      alt=""
                                      className="h-9 w-9 shrink-0 rounded-[9px] border border-[#e3eaf5] object-cover"
                                    />
                                  ) : (
                                    <span className="guest-avatar">
                                      {guest.name
                                        .split(" ")
                                        .map((n) => n[0])
                                        .slice(0, 2)
                                        .join("")
                                        .toUpperCase() || "GU"}
                                    </span>
                                  )}
                                  <span className="min-w-0">
                                    <span className="block truncate font-semibold text-surface-900">
                                      {displayName(guest.name)}
                                    </span>
                                    <span className="block text-[11px] font-medium text-surface-400">
                                      {guest.host_name ? `Visits ${guest.host_name}` : "Guest"}
                                    </span>
                                  </span>
                                </div>
                              </td>
                              <td className="table-cell">
                                {guest.purpose ? (
                                  <span className="chip chip-muted max-w-[190px] truncate">
                                    {guest.purpose}
                                  </span>
                                ) : (
                                  <span className="text-surface-400">—</span>
                                )}
                              </td>
                              <td className="table-cell font-mono text-[11.5px]">
                                {guest.contact || <span className="text-surface-400">—</span>}
                              </td>
                              <td className="table-cell">
                                <GuestStatusPill state={guestState(guest)} />
                                {guest.valid_until && (
                                  <span className="mt-1 block font-mono text-[10px] text-surface-400">
                                    until {formatGuestExpiry(guest.valid_until)}
                                  </span>
                                )}
                              </td>
                              <td className="table-cell whitespace-nowrap text-surface-500">
                                {guest.time || "Recently"}
                              </td>
                              <td className="table-cell">
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setQrGuest(guest)}
                                    className="icon-btn"
                                    title={`QR pass for ${displayName(guest.name)}`}
                                    aria-label={`QR pass for ${displayName(guest.name)}`}
                                  >
                                    <QrCode className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setGuestViewing(guest)}
                                    className="icon-btn"
                                    title={`View pass for ${displayName(guest.name)}`}
                                    aria-label={`View pass for ${displayName(guest.name)}`}
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openGuestEditor(guest)}
                                    className="icon-btn"
                                    title={`Edit ${displayName(guest.name)}`}
                                    aria-label={`Edit ${displayName(guest.name)}`}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openRenew(guest)}
                                    className="icon-btn"
                                    title={`Renew pass for ${displayName(guest.name)}`}
                                    aria-label={`Renew pass for ${displayName(guest.name)}`}
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      guest.active
                                        ? setDeactivatingGuest(guest)
                                        : handleActivateGuest(guest)
                                    }
                                    disabled={guestActionBusy}
                                    className={guest.active ? "icon-btn is-danger" : "icon-btn"}
                                    title={
                                      guest.active
                                        ? `Deactivate ${displayName(guest.name)}`
                                        : `Activate ${displayName(guest.name)}`
                                    }
                                    aria-label={
                                      guest.active
                                        ? `Deactivate ${displayName(guest.name)}`
                                        : `Activate ${displayName(guest.name)}`
                                    }
                                  >
                                    <Power className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    )}

                    {guestLayout === "list" && (
                    <div className="lg:hidden">
                      {filteredEnrollments.map((guest) => (
                        <div className="guest-row items-start" key={`card-${guest.id}`}>
                          {guest.photoUrls?.[0] ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={guest.photoUrls[0]}
                              alt=""
                              className="h-9 w-9 shrink-0 rounded-[9px] border border-[#e3eaf5] object-cover"
                            />
                          ) : (
                            <span className="guest-avatar">
                              {guest.name
                                .split(" ")
                                .map((n) => n[0])
                                .slice(0, 2)
                                .join("")
                                .toUpperCase() || "GU"}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="guest-name">{displayName(guest.name)}</p>
                              <GuestStatusPill state={guestState(guest)} />
                            </div>
                            <p className="guest-meta">
                              {[guest.purpose, guest.contact].filter(Boolean).join(" · ") || "Guest"}
                            </p>
                            {guest.valid_until && (
                              <p className="mt-1 font-mono text-[10.5px] text-surface-400">
                                Pass until {formatGuestExpiry(guest.valid_until)}
                              </p>
                            )}
                            <div className="mt-3 grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setGuestViewing(guest)}
                                className="ui-btn is-secondary is-sm"
                              >
                                <Eye className="h-3.5 w-3.5" />
                                View
                              </button>
                              <button
                                type="button"
                                onClick={() => openGuestEditor(guest)}
                                className="ui-btn is-secondary is-sm"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => openRenew(guest)}
                                className="ui-btn is-secondary is-sm"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                Renew
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  guest.active
                                    ? setDeactivatingGuest(guest)
                                    : handleActivateGuest(guest)
                                }
                                className="ui-btn is-secondary is-sm"
                              >
                                <Power className="h-3.5 w-3.5" />
                                {guest.active ? "Deactivate" : "Activate"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                    )}
                  </>
                ) : (
                  <div className="px-6 py-14 text-center">
                    <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-[10px] border border-[#dbe6f7] bg-[#f4f8ff]">
                      <Users className="h-4 w-4 text-[#14459f]" />
                    </div>
                    <p className="display-serif text-[17px] font-semibold text-surface-900">
                      {searchQuery ? "No guest matches" : "No guests yet"}
                    </p>
                    <p className="mx-auto mt-1 max-w-xs text-[12px] font-medium text-surface-500">
                      {searchQuery
                        ? "Try a shorter name, or clear the search."
                        : "Press Enroll guest to register the first visitor."}
                    </p>
                    <button
                      type="button"
                      className="ui-btn is-secondary is-sm mx-auto mt-4"
                      onClick={() => (searchQuery ? setSearchQuery("") : openEnroll())}
                    >
                      {searchQuery ? "Clear search" : "Enroll guest"}
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ─── Campus & photo guide ─────────────────────────── */}
          {activeTab === "guide" && (
            <div className="space-y-4">
              <header className="page-head">
                <p className="page-kicker">Reference</p>
                <SplitText as="h1" className="page-title" text="Campus & photo guide" />
                <p className="page-sub">
                  The photo rules for a clean face match, and who to call at the gate.
                </p>
              </header>

              <div className="grid gap-4 lg:grid-cols-2">
                <section className="panel">
                  <div className="panel-head">
                    <span className="panel-title">A good photo</span>
                    <span className="panel-note">Matches at the gate</span>
                  </div>
                  <ul className="guide-list" data-tone="ok">
                    <li>
                      <CheckCircle2 />
                      Keep the face centred inside the frame guide.
                    </li>
                    <li>
                      <CheckCircle2 />
                      Use even light. No hard shadow across the face.
                    </li>
                    <li>
                      <CheckCircle2 />
                      The guest looks straight at the camera, face calm.
                    </li>
                    <li>
                      <CheckCircle2 />
                      Take all five angles: front, left 45°, right 45°, up, down.
                    </li>
                    <li>
                      <CheckCircle2 />
                      Ask the guest to remove a cap, sunglasses and face mask.
                    </li>
                  </ul>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <span className="panel-title">A photo that fails</span>
                    <span className="panel-note">No match at the gate</span>
                  </div>
                  <ul className="guide-list" data-tone="no">
                    <li>
                      <XCircle />
                      A blurry or shaken photo.
                    </li>
                    <li>
                      <XCircle />
                      Strong backlight from an open door or a window.
                    </li>
                    <li>
                      <XCircle />
                      Hair or a hand covers the eyes, chin or face edge.
                    </li>
                    <li>
                      <XCircle />
                      A head tilt past 45°.
                    </li>
                    <li>
                      <XCircle />
                      A photo of a photo, or of an ID card.
                    </li>
                  </ul>
                </section>
              </div>

              <section className="panel">
                <div className="panel-head">
                  <span className="panel-title">Gate 01 guardhouse</span>
                  <span className="panel-note">Support</span>
                </div>
                <div className="contact-line">
                  <span>Security dispatch</span>
                  <strong>Ext. 101</strong>
                </div>
                <div className="contact-line">
                  <span>IT & turnstile support</span>
                  <strong>Ext. 108</strong>
                </div>
                <div className="contact-line">
                  <span>Radio</span>
                  <strong>Channel 1</strong>
                </div>
                <div className="p-4">
                  <button
                    type="button"
                    className="ui-btn is-secondary is-sm"
                    onClick={() => setActiveTab("home")}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to station home
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* ─── Toast viewport ─────────────────────────────── */}
          <div className="pointer-events-none fixed bottom-5 right-5 z-[70] w-80 max-w-[calc(100vw-2.5rem)] space-y-2.5">
            {toasts.map((t) => (
              <div key={t.id} className="station-toast toast-enter" data-tone={t.type} role="status">
                <span
                  className={`mt-0.5 shrink-0 ${
                    t.type === "success"
                      ? "text-[#0f7a45]"
                      : t.type === "error"
                        ? "text-[#b3261e]"
                        : "text-[#1a56c4]"
                  }`}
                >
                  {t.type === "success" ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : t.type === "error" ? (
                    <XCircle className="h-4 w-4" />
                  ) : (
                    <AlertTriangle className="h-4 w-4" />
                  )}
                </span>
                <p>{t.message}</p>
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
                  aria-label="Dismiss notification"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          </main>
        </div>
      </div>
    </div>
  );
}
