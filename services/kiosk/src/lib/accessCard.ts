/**
 * QR-only access decision
 * =======================
 * The kiosk no longer reads faces or uniforms. The school-ID QR is the single
 * factor, so this module is the whole policy: does the scanned ID exist, is the
 * profile active, and — for a guest — has the pass expired.
 *
 * Pure and framework-free so it can be tested without a camera or a browser.
 */

import { evaluateGuestPass } from "./accessPolicy";

export type QrAccessStatus = "granted" | "unknown" | "inactive" | "expired";

export interface QrAccessDecision {
  status: QrAccessStatus;
  allowed: boolean;
  /** Stable code written to the audit log. */
  reasonCode: string;
  /** Short sentence shown under the name on the ID card. */
  note: string;
}

export interface QrAccessInput {
  /** True when the scanned ID matched a stored profile. */
  found: boolean;
  /** Stored profile flag; ignored when `found` is false. */
  isActive: boolean;
  /** Guests live in the same table with uniform_type "guest". */
  isGuest: boolean;
  /** Guest E-Pass expiry, ISO-8601 instant. */
  validUntil?: string | null;
  now?: number;
}

/**
 * Decide the outcome for one scanned code.
 *
 * Order matters: a missing record is reported before an expiry, because saying
 * "expired" to someone the system has never seen is a lie the guard cannot act
 * on.
 */
export function decideQrAccess(args: QrAccessInput): QrAccessDecision {
  if (!args.found) {
    return {
      status: "unknown",
      allowed: false,
      reasonCode: "QR_UNKNOWN",
      note: "No record matches this ID.",
    };
  }
  if (!args.isActive) {
    return {
      status: "inactive",
      allowed: false,
      reasonCode: "QR_INACTIVE",
      note: "This profile is deactivated.",
    };
  }
  if (args.isGuest) {
    const pass = evaluateGuestPass(args.validUntil ?? null, args.now ?? Date.now());
    if (pass.expired) {
      return {
        status: "expired",
        allowed: false,
        reasonCode: "GUEST_EXPIRED",
        note: `Guest pass ended ${pass.expiryLabel}.`,
      };
    }
  }
  return {
    status: "granted",
    allowed: true,
    reasonCode: "QR_OK",
    note: args.isGuest ? "Guest pass is valid." : "School ID verified.",
  };
}

/** Title for the status stamp on the card. */
export function statusTitle(decision: QrAccessDecision): string {
  return decision.allowed ? "Access granted" : "Access denied";
}
