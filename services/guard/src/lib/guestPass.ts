/**
 * Guest pass code
 * ===============
 * A guest record has no student ID, so the pass code comes from the record id:
 * stable for the life of the pass, short enough to read aloud over a phone,
 * and shaped like a student ID so the kiosk reader accepts it.
 *
 * This must stay identical to `guestPassCode` in the kiosk
 * (`services/kiosk/src/lib/qr.ts`), or the gate will not find the guest.
 */

export function guestPassCode(guestId: string): string {
  const clean = (guestId || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
  return `GST-${clean.slice(0, 8) || "UNKNOWN"}`;
}

/** The payload printed on a guest pass. The `SG1:` prefix is the kiosk's own. */
export function guestQrPayload(guestId: string): string {
  return `SG1:${guestPassCode(guestId)}`;
}
