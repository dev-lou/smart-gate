/**
 * School-ID QR payloads
 * =====================
 * The QR is derived from the student ID printed on the school ID: `SG1:<id>`.
 * The prefix exists so an arbitrary QR code (a menu, a poster, someone else's
 * unrelated code) can never be mistaken for a student ID.
 *
 * Pure functions only — the camera decode lives in `qrScan.ts` so this module
 * stays testable without a DOM.
 */

export const QR_PREFIX = "SG1:";

/** A scanned code counts as "presented" for this long after it was read. */
export const QR_FRESH_MS = 5000;

/** Longer than any real school ID, short enough to reject junk payloads. */
export const MAX_QR_LENGTH = 128;

export interface QrSignal {
  studentId: string;
  /** When the code was last decoded from the camera. */
  seenAt: number;
}

/** What the code in front of the camera resolved to. */
export type QrOutcome =
  | { code: "DISABLED" }
  | { code: "NO_CODE" }
  | { code: "STALE" }
  | { code: "ENROLLED"; studentId: string }
  | { code: "UNKNOWN"; studentId: string };

export function normalizeStudentId(id: string | null | undefined): string {
  // Guest profiles carry no student ID; callers pass every enrolled profile.
  if (typeof id !== "string") return "";
  return id.trim().toUpperCase();
}

/** Build the payload printed on a student's ID. */
export function encodeStudentQr(studentId: string): string {
  return `${QR_PREFIX}${studentId.trim()}`;
}

/**
 * The pass code a guest carries.
 *
 * A guest record has no student ID, so the code comes from the record id:
 * stable for the life of the pass, short enough to read aloud over a phone,
 * and shaped like a student ID so the same reader accepts it.
 */
export function guestPassCode(guestId: string): string {
  const clean = (guestId || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
  return `GST-${clean.slice(0, 8) || "UNKNOWN"}`;
}

/** Build the payload printed on a guest pass. */
export function encodeGuestQr(guestId: string): string {
  return encodeStudentQr(guestPassCode(guestId));
}

/** The shape of a student ID: letters, digits, dashes, no spaces. */
const ID_SHAPE = /^[A-Z0-9][A-Z0-9._-]{2,31}$/;

/**
 * Extract a student ID from a decoded payload, or null if it is not ours.
 *
 * Three shapes are accepted, because the code in a student's hand may come
 * from this console, from the printer that made the printed ID, or from a
 * sheet of labels:
 *
 *   SG1:ISUFST-2026-00042   the code this console prints
 *   ISUFST-2026-00042       a bare student ID
 *   https://…/ISUFST-2026-00042   a link that ends in the student ID
 *
 * A code with no digit in it, or with spaces, is refused, so a menu code, a
 * vCard or a plain web link cannot be taken for a student. The kiosk still
 * checks the ID against the records, so a wrong match shows "not enrolled".
 */
export function parseQrPayload(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text || text.length > MAX_QR_LENGTH) return null;

  if (text.toUpperCase().startsWith(QR_PREFIX)) {
    const id = text.slice(QR_PREFIX.length).trim();
    if (!id || id.length > MAX_QR_LENGTH - QR_PREFIX.length) return null;
    return id;
  }

  const candidate = /^https?:\/\//i.test(text)
    ? (text.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "")
    : text;
  const id = candidate.trim().toUpperCase();
  if (!ID_SHAPE.test(id) || !/\d/.test(id)) return null;
  return id;
}

/** True while a code read at `seenAt` still counts as presented. */
export function isQrFresh(seenAt: number, now: number, windowMs: number = QR_FRESH_MS): boolean {
  if (!Number.isFinite(seenAt) || seenAt <= 0) return false;
  const age = now - seenAt;
  return age >= 0 && age <= windowMs;
}

/**
 * Resolve the school-ID code in front of the camera.
 *
 * The QR is a FALLBACK, not a second factor: a recognised face opens the gate
 * on its own, and the code exists so a student whose face cannot be read is
 * not stuck at the barrier. An unrecognised code is reported separately so the
 * kiosk can say "this ID is not enrolled" instead of silently ignoring it.
 */
export function evaluateScannedQr(args: {
  allowQr: boolean;
  qr: QrSignal | null;
  now: number;
  enrolledStudentIds: readonly string[];
}): QrOutcome {
  if (!args.allowQr) return { code: "DISABLED" };
  if (!args.qr) return { code: "NO_CODE" };
  if (!isQrFresh(args.qr.seenAt, args.now)) return { code: "STALE" };

  const scanned = normalizeStudentId(args.qr.studentId);
  const match = args.enrolledStudentIds.find((id) => normalizeStudentId(id) === scanned);
  if (!match) return { code: "UNKNOWN", studentId: args.qr.studentId };
  return { code: "ENROLLED", studentId: match };
}
