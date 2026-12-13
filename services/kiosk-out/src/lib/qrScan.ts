"use client";

/**
 * Camera QR decoding
 * ==================
 * jsQR over a crop of the current frame. The kiosk already draws the camera
 * frame into a canvas for face detection, so this reuses it: no second camera
 * stream, no extra permissions.
 *
 * A phone held at arm's length at a gate is bad sensor input: soft focus, a
 * glossy screen, glare from the lobby light. So the read has two speeds.
 *
 * Every call runs the quick pass — 640 px, both polarities. That is the common
 * case and it costs about a frame. When it misses, the caller asks for a deep
 * pass, and this file spends real work on the picture before giving up:
 *
 *   1. 960 px, sharpened and contrast stretched. The unsharp mask puts an edge
 *      back on a soft module, and the stretch pulls the range back to full black
 *      and white, which is what glare and a dim bulb take away.
 *   2. The same crop turned a quarter turn, for a phone mounted on its side.
 *   3. Local black-and-white with a white border, for a pale code.
 *   4. The centre 60%, with the same clean-up passes, for a code small in the
 *      frame or held in the middle.
 *
 * A QR carries its own orientation marks, so an upside-down code reads without
 * extra work. A mirrored code is not a QR at all and is refused.
 */

import jsQR from "jsqr";
import { parseQrPayload } from "./qr";

/** Cheap pass: enough pixels for a code at arm's length. */
const QUICK_WIDTH = 640;

/** Deep pass: more pixels for a soft or glarey crop. */
const DEEP_WIDTH = 960;

/** Deep pass after a quarter turn. */
const TURNED_WIDTH = 640;

let scratch: HTMLCanvasElement | null = null;

/** A decoder crash is reported once, then swallowed — never every frame. */
let warned = false;

function scratchCanvas(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!scratch) scratch = document.createElement("canvas");
  return scratch;
}

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

/**
 * Stretch a crop's tonal range to full black-to-white, in place.
 *
 * A frame with under ~24 levels of range is flat — a covered lens, a blank wall
 * — and stretching that only invents edges that were never in the image, so it
 * is refused instead. Returns whether anything changed.
 */
export function stretchContrast(image: { data: Uint8ClampedArray }): boolean {
  const data = image.data;
  if (data.length < 4) return false;

  let low = 255;
  let high = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
    if (luma < low) low = luma;
    if (luma > high) high = luma;
  }

  if (high - low < 24) return false;

  const scale = 255 / (high - low);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clampByte((data[i] - low) * scale);
    data[i + 1] = clampByte((data[i + 1] - low) * scale);
    data[i + 2] = clampByte((data[i + 2] - low) * scale);
  }
  return true;
}

/**
 * Greyscale and sharpen a crop, in place.
 *
 * A hand-held phone softens the dark modules into the white ones. Five times the
 * pixel minus its four neighbours pushes that smear back to an edge, which is
 * what the jsQR locator looks for. Colour is not needed to read a black-and-white
 * code, so the pass works on one channel.
 */
export function sharpenInPlace(image: { data: Uint8ClampedArray; width: number; height: number }): void {
  const { data, width, height } = image;
  if (width < 3 || height < 3) return;

  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    gray[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const centre = gray[p];
      const left = gray[x > 0 ? p - 1 : p];
      const right = gray[x < width - 1 ? p + 1 : p];
      const up = gray[y > 0 ? p - width : p];
      const down = gray[y < height - 1 ? p + width : p];
      const edge = clampByte(centre * 5 - left - right - up - down);
      data[p * 4] = edge;
      data[p * 4 + 1] = edge;
      data[p * 4 + 2] = edge;
      data[p * 4 + 3] = 255;
    }
  }
}

/**
 * Cut the picture into black and white against each pixel's own
 * neighbourhood, and put a white border round it.
 *
 * A pale code — pale ink, or a phone screen at half brightness — has under
 * forty levels between its modules and its paper. One global cut cannot tell
 * them apart. The local mean can: every pixel is compared with the average of
 * the pixels around it, so a grey module on a light screen still goes black.
 *
 * The border is the quiet zone a QR needs to be found. A code that fills the
 * crop to its edge has none.
 */
export function binarizeWithQuietZone(image: {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}): { data: Uint8ClampedArray; width: number; height: number } | null {
  const { data, width, height } = image;
  if (width < 16 || height < 16) return null;

  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      rowSum += (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
      sum[(y + 1) * stride + (x + 1)] = sum[y * stride + (x + 1)] + rowSum;
    }
  }

  // The window must cover several modules, not one: inside a single module the
  // mean is that module, and nothing comes out black.
  const radius = Math.max(12, Math.round(width * 0.045));
  const offset = 14;

  const pad = Math.max(8, Math.round(width * 0.06));
  const outWidth = width + pad * 2;
  const outHeight = height + pad * 2;
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  out.fill(255);

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const total =
        sum[(y1 + 1) * stride + (x1 + 1)] -
        sum[y0 * stride + (x1 + 1)] -
        sum[(y1 + 1) * stride + x0] +
        sum[y0 * stride + x0];
      const mean = total / area;
      const i = (y * width + x) * 4;
      const luma = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
      const value = luma < mean - offset ? 0 : 255;
      const to = ((y + pad) * outWidth + (x + pad)) * 4;
      out[to] = value;
      out[to + 1] = value;
      out[to + 2] = value;
      out[to + 3] = 255;
    }
  }

  return { data: out, width: outWidth, height: outHeight };
}

/** Turn an image a quarter turn. A phone can sit on its side. */
function turnOf(image: ImageData): { data: Uint8ClampedArray; width: number; height: number } {
  const { data, width, height } = image;
  const turned = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4;
      const to = (x * height + (height - 1 - y)) * 4;
      turned[to] = data[from];
      turned[to + 1] = data[from + 1];
      turned[to + 2] = data[from + 2];
      turned[to + 3] = 255;
    }
  }
  return { data: turned, width: height, height: width };
}

/**
 * Raw text of the first QR inside a slice of the frame.
 * `from`/`to` are fractions of the width (0-1) and `top`/`bottom` of the height.
 * The default slice is the whole frame, which is the only region the kiosk reads.
 *
 * `deep` adds the clean-up passes. They cost several frames, so the caller runs
 * them only when the quick read missed.
 */
export function decodeQrTextInRegion(
  source: HTMLCanvasElement,
  from = 0,
  to = 1,
  top = 0,
  bottom = 1,
  zoom = true,
  deep = true,
): string | null {
  const canvas = scratchCanvas();
  if (!canvas || source.width === 0 || source.height === 0) return null;

  const fromX = Math.max(0, Math.min(1, from));
  const toX = Math.max(fromX, Math.min(1, to));
  const fromY = Math.max(0, Math.min(1, top));
  const toY = Math.max(fromY, Math.min(1, bottom));
  const sliceWidth = Math.round(source.width * (toX - fromX));
  const sliceHeight = Math.round(source.height * (toY - fromY));
  if (sliceWidth < 8 || sliceHeight < 8) return null;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  /** Draw the slice into the scratch canvas at a width, and read it back. */
  const grab = (targetWidth: number): ImageData => {
    const scale = Math.min(1, targetWidth / sliceWidth);
    const width = Math.max(1, Math.round(sliceWidth * scale));
    const height = Math.max(1, Math.round(sliceHeight * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(
      source,
      Math.round(source.width * fromX),
      Math.round(source.height * fromY),
      sliceWidth,
      sliceHeight,
      0,
      0,
      width,
      height,
    );
    return ctx.getImageData(0, 0, width, height);
  };

  /**
   * jsQR must never take the camera HUD down with it. This runs inside the
   * recognition loop, so a thrown decode used to abort the frame before the
   * overlay was drawn — the ovals and the face reticle silently disappeared
   * while the video kept playing, which looked like the UI had broken.
   */
  const decode = (
    image: { data: Uint8ClampedArray; width: number; height: number },
    mode: "dontInvert" | "onlyInvert" | "attemptBoth",
  ): string | null => {
    try {
      return jsQR(image.data, image.width, image.height, { inversionAttempts: mode })?.data || null;
    } catch (error) {
      if (!warned) {
        warned = true;
        console.warn("QR decode failed:", error);
      }
      return null;
    }
  };

  // Quick: one grab, both polarities. Most codes land here.
  const quick = grab(QUICK_WIDTH);
  const straight = decode(quick, "dontInvert");
  if (straight) return straight;

  const darkMode = decode(quick, "onlyInvert");
  if (darkMode) return darkMode;

  if (!deep) return null;

  // Deep 1: sharper, full tonal range, both polarities.
  const clean = grab(DEEP_WIDTH);
  sharpenInPlace(clean);
  if (stretchContrast(clean)) {
    const sharpened = decode(clean, "attemptBoth");
    if (sharpened) return sharpened;
  }

  // Deep 2: the crop a quarter turn round, for a phone on its side.
  const turned = turnOf(grab(TURNED_WIDTH));
  const rotated = decode(turned, "attemptBoth");
  if (rotated) return rotated;

  // Deep 3: local black-and-white with a white border, for a pale code on a
  // bright screen. This is the pass that reads ink that has faded.
  const flat = binarizeWithQuietZone(grab(DEEP_WIDTH));
  if (flat) {
    const pale = decode(flat, "attemptBoth");
    if (pale) return pale;
  }

  // Deep 4: the centre 60%, with the same clean-up passes. A code held in the
  // middle of the frame gets more pixels per module this way, which is what a
  // small or a polished-gloss ID needs.
  if (zoom) {
    const cx = (fromX + toX) / 2;
    const cy = (fromY + toY) / 2;
    const hw = ((toX - fromX) * 0.3);
    const hh = ((toY - fromY) * 0.3);
    const centred = decodeQrTextInRegion(
      source,
      cx - hw,
      cx + hw,
      cy - hh,
      cy + hh,
      false,
      true,
    );
    if (centred) return centred;
  }

  return null;
}

/** Whole-frame decode. */
export function decodeQrText(source: HTMLCanvasElement, deep = true): string | null {
  return decodeQrTextInRegion(source, 0, 1, 0, 1, true, deep);
}

/** Student ID from a school-ID QR in a slice of the frame. */
export function decodeStudentQrInRegion(
  source: HTMLCanvasElement,
  from = 0,
  to = 1,
  deep = true,
): string | null {
  const text = decodeQrTextInRegion(source, from, to, 0, 1, true, deep);
  return text ? parseQrPayload(text) : null;
}

/** Student ID from a school-ID QR anywhere in the frame. */
export function decodeStudentQr(source: HTMLCanvasElement, deep = true): string | null {
  return decodeStudentQrInRegion(source, 0, 1, deep);
}

/**
 * Second engine: ZXing, built to WebAssembly.
 *
 * jsQR reads a clean code well. This engine is the one that handles a hard
 * picture: a low-contrast code, a code turned any angle, a code lit by a phone
 * screen at full brightness. It has its own block-by-block black-and-white cut,
 * it tries the picture upside down, and it tries it inverted.
 *
 * The WebAssembly file ships with the app at /zxing_reader.wasm, so the gate
 * reads with no internet. It weighs about 1 MB and loads once, on the first
 * hard read, never inside the cheap loop.
 */
type ReadBarcodes = typeof import("zxing-wasm/reader")["readBarcodes"];

let zxing: Promise<ReadBarcodes> | null = null;

function loadZxing(): Promise<ReadBarcodes> {
  zxing ??= (async () => {
    const mod = await import("zxing-wasm/reader");
    mod.prepareZXingModule({
      overrides: {
        locateFile: (path: string) =>
          path.endsWith(".wasm") ? "/zxing_reader.wasm" : path,
      },
    });
    return mod.readBarcodes;
  })();
  return zxing;
}

/** Raw text of a QR in a frame, read by ZXing. */
export async function decodeQrTextWithZxing(
  image: ImageData,
): Promise<string | null> {
  try {
    const readBarcodes = await loadZxing();
    const results = await readBarcodes(image, {
      formats: ["QRCode"],
      tryHarder: true,
      tryRotate: true,
      tryInvert: true,
      maxNumberOfSymbols: 1,
    });
    const hit = results.find((result) => result.text);
    return hit?.text || null;
  } catch {
    return null;
  }
}

/** Student ID from a school-ID QR, read by ZXing. */
export async function decodeStudentQrWithZxing(image: ImageData): Promise<string | null> {
  const text = await decodeQrTextWithZxing(image);
  return text ? parseQrPayload(text) : null;
}
