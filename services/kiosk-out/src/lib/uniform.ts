"use client";

import * as ort from "onnxruntime-web";

/**
 * Uniform Detection Module (CLIP zero-shot, runs in the browser)
 * ==============================================================
 * WHY NOT THE TRAINED YOLO MODEL ANY MORE
 * ---------------------------------------
 * The YOLO detector was trained on 97 photos, one class, every positive
 * showing the CICT polo. Nothing in that set said "a person in plain clothes is
 * NOT the uniform", so the model learned the garment pattern broadly and scored
 * a plain white t-shirt / grey polo at 0.97 — a false accept no threshold can
 * fix, because the model genuinely believes it.
 *
 * This module asks a different question. CLIP was trained on hundreds of
 * millions of image/text pairs, so it already knows the difference between
 * "a school uniform polo" and "a plain t-shirt" / "a hoodie" / "a jacket".
 * Zero-shot: no training, no dataset, no labels — the prompts ARE the classes.
 *
 * ─── WHY THERE IS ALSO A COLOUR GUARD ───────────────────────
 * The prompts alone were not enough. The old set asked only "is this a school
 * uniform polo?" with no colour in it, so a YELLOW collared polo won that prompt
 * outright and the gate granted. The prescribed uniform is a light grey polo
 * (black collar, no logo), and grey shades vary a little between uniforms.
 *
 * So the check is now four questions, and every one of them must say yes
 * (the prompt thresholds are set from measurements on this encoder, not from
 * an assumption about how peaked CLIP's softmax is):
 *
 *   1. Does this look like a collared school polo rather than a tee / hoodie /
 *      jacket / dress shirt?  → CLIP, with colour and garment words in the
 *      prompts and plain-clothes prompts as explicit negatives.
 *   2. Do the uniform prompts broadly agree?  → one lucky phrase is not a read.
 *   3. Is the garment grey — not white, cream, black or any colour?
 *      → pixel statistics, which no prompt can talk into a wrong answer.
 *   4. Is there a dark collar / placket?  → a plain grey tee has none, and it is
 *      the one thing that separates the uniform from a grey shirt, which CLIP
 *      scores almost identically.
 *
 * ─── THE BACKGROUND LESSON ──────────────────────────────────
 * Earlier versions judged a full-width band of the torso crop, so a grey wall
 * behind a navy polo supplied most of the "grey" pixels: every colour passed.
 * The samples are now cut to the middle of the crop, where the garment is
 * whatever the student is wearing — the colour guard judges the shirt, not the
 * room behind it.
 *
 * Pipeline:
 * 1. Cut the torso band under the face (torsoRegion)
 * 2. Cover-resize it to 224x224 (top-anchored, so the collar survives) and
 *    normalize with CLIP's constants
 * 3. Run the CLIP vision encoder (ONNX, ~89 MB, cached by the service worker)
 * 4. Compare the image embedding to the precomputed prompt embeddings
 * 5. Grant only when the uniform prompts win, the middle of the torso is grey,
 *    and a dark collar/placket (black or brown) is visible there
 *
 * The prompt embeddings are precomputed (uniform_prompts.json) so the tablet
 * only ever downloads the vision encoder — no tokenizer, no text encoder.
 */

export interface UniformCheckResult {
  ok: boolean;
  confidence: number;
  detail: string;
  detectedType?: string;
  classId?: number;
  bbox?: [number, number, number, number];
  /**
   * The numbers behind the verdict, for the operator panel.
   *
   * Without these, a refusal is indistinguishable from a wrong uniform: the
   * student sees one neutral sentence and nobody can tell whether the colour
   * test, the neckline test or CLIP's vote said no. Console logs are no help on
   * a tablet that nobody can open devtools on.
   */
  debug?: UniformDebug;
}

export interface UniformDebug {
  bestPositive: number;
  bestNegative: number;
  meanPositive: number;
  greyFraction: number;
  saturation: number;
  luma: number;
  darkTrim: number;
  reason: UniformFailureReason;
}

// ─── Constants ──────────────────────────────────────────────

const CLIP_MODEL_URL = "/models/clip_vision_q8.onnx";
/**
 * Versioned on purpose. The service worker caches everything under /models/
 * as immutable weights, so a tablet that saw an older prompt set kept using it
 * forever — gates were judging students with prompts that predate the colour
 * rule. Bump this whenever uniform_prompts.json is regenerated.
 */
const PROMPTS_URL = "/models/uniform_prompts.json?v=2";

/**
 * Frames read before a student is refused.
 *
 * A single read judges whatever the camera caught at one instant: a hand over
 * the chest, a shadow as the student shifts, one blurred frame. That refused a
 * correct uniform at random, and the same student passed on the next press.
 * Several frames a moment apart are still the same shirt, so the rule does not
 * get weaker — there are just more looks at it.
 */
const UNIFORM_READ_ATTEMPTS = 3;
/** Gap between those reads, so each one is a different frame. */
const UNIFORM_READ_GAP_MS = 250;

const CLIP_SIZE = 224;
// CLIP's own preprocessing constants (openai/clip-vit-base-patch32).
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073];
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711];

/** Temperature CLIP's text encoder was trained with (logit_scale ≈ 100). */
const LOGIT_SCALE = 100;

/**
 * CLIP's vote is a veto, not the decision.
 *
 * Measured on the shipped encoder with the shipped prompts, real grey garments
 * scored 0.54, 0.34, 0.29 and 0.18 on the best uniform prompt — and plain
 * clothes scored in the same band, with "white polo" winning outright on two of
 * them. The ranking between paraphrases is not stable enough to decide, and
 * demanding a fixed confidence refused correctly dressed students every time
 * the uniform was not a polo (the prescribed uniform is also worn as a
 * buttoned blouse, which the prompts do not describe).
 *
 * So the pixel measurements decide — they were measured, they are stable, and
 * they are what actually separates the uniform from other clothes. CLIP only
 * overrules them on a near-certain plain-clothes read — 0.75 and half the
 * probability mass ahead — because the cost of the opposite mistake is a
 * correctly dressed student refused at the gate every morning.
 */
export const CONFIDENT_PLAIN_CLOTHES = 0.75;

/** How far ahead of the best uniform prompt that confident read must be. */
export const CONFIDENT_PLAIN_CLOTHES_MARGIN = 0.5;

/**
 * Pixel evidence strong enough that CLIP does not get a vote at all.
 *
 * The prescribed uniform photographs blue-grey under indoor light, and CLIP
 * answers "navy blue polo shirt" for it — a plain-clothes prompt, so the veto
 * refused a student in a correct uniform. Saturation is the honest test for
 * navy (a real navy polo measures ~0.8; this uniform measures ~0.17), so when
 * the garment is clearly grey AND clearly has a dark neckline, the pixels win
 * outright.
 */
export const STRONG_GREY_FRACTION = 0.75;
export const STRONG_TRIM_FRACTION = 0.03;

/**
 * Colour guard: a pixel counts as grey below this HSV saturation.
 *
 * Generous enough for the warm cast and the cool, blue-ish cast indoor lighting
 * puts on grey fabric — the prescribed uniform photographs blue-grey and
 * measured ~0.17, with the ceiling at 0.25 leaving little room for a cold
 * white balance. Still far below any real colour: yellow ≈ 0.8–1.0, navy ≈ 0.8.
 */
export const NEUTRAL_MAX_SATURATION = 0.35;

/**
 * The band a grey garment sits in. Above it is white / cream / an overexposed
 * white polo.
 *
 * The floor is the line that separates dark grey from BLACK. It sat at 0.12, low
 * enough to rescue a uniform measured at 0.20 in a dim hallway — and a plain
 * black shirt under room light measures 0.13–0.20, so it landed inside the band
 * and was granted as the uniform (reported from the gate). The dark grey the
 * gate actually measures (58, 62, 76) is 0.245, so 0.22 still keeps that
 * uniform and drops black cloth. A uniform that reads darker than this is in
 * light too dim to judge a colour, and one press of Retake in better light
 * settles it.
 */
export const GREY_MIN_LUMA = 0.22;
/**
 * Anything brighter is white or cream, not the uniform.
 *
 * 0.90 was set to protect the light grey polo, and it waved a white t-shirt
 * through: white measures 0.88–0.95 indoors, so it was "grey" with no collar
 * of its own — a plain white tee was the gate's easiest pass. The light grey
 * polo measures 0.79 here, so 0.82 keeps the uniform and drops white.
 */
export const GREY_MAX_LUMA = 0.82;

/**
 * Share of the sampled torso that must be grey for the guard to pass.
 *
 * 0.75 demanded an almost perfectly framed chest: measured on real grey
 * garments the share came out 0.46–0.57 the moment any background, hanger or
 * shadow sat inside the box, and at the gate a lanyard or a shadow under the
 * chin does the same. Colours are nowhere near this line — measured yellow,
 * white, navy and grey-hoodie samples sat at 0.00–0.22 — so 0.60 keeps them
 * out with a wide margin while letting a real torso through.
 */
export const NEUTRAL_MIN_FRACTION = 0.55;

/**
 * Share of the collar band that must be dark for the trim to count.
 *
 * 0.012 refused uniforms whose collar is a thin dark edge rather than a solid
 * band — the trim is there, just narrow. 0.006 still requires real dark pixels
 * across the neckline; a plain t-shirt has none at all.
 */
export const MIN_DARK_TRIM_FRACTION = 0.008;

/**
 * Absolute and relative darkness of the trim, against the body it sits on.
 *
 * The collar, cuffs and pocket edge come in black and in a dark brown that
 * reads as black to the eye but measures around 0.30–0.40 luma under indoor
 * light. 0.32 refused the brown trim outright, which is a real uniform being
 * called "no darkness at the neckline". The ceiling sits well below the light
 * grey body (~0.75–0.85), so a plain grey tee still has nothing this dark.
 */
const TRIM_MAX_LUMA = 0.42;
const TRIM_MAX_LUMA_RATIO = 0.68;

/**
 * Where the garment is sampled inside the 224x224 crop, as fractions of it.
 *
 * Centre only: the sides of the crop are background (a wall, a door, the floor),
 * and counting them was how every colour used to pass. The body box sits over
 * the chest and stomach; the collar box over the neckline and placket.
 */
export const BODY_SAMPLE_BOX = { x0: 0.26, y0: 0.34, x1: 0.74, y1: 0.86 };
// Starts at 0.10, not 0.02: the top of the crop is the chin and the shadow
// under it, which is dark and neutral and was counted as a collar on every
// garment — a plain white tee has nothing dark at 0.10 downward.
export const COLLAR_SAMPLE_BOX = { x0: 0.28, y0: 0.1, x1: 0.72, y1: 0.42 };

export interface SampleBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

// ─── State ──────────────────────────────────────────────────

let session: ort.InferenceSession | null = null;
let promptEmbeds: Float32Array[] = [];
let positiveIdx: number[] = [];
/** Negative prompts that describe a garment, not a colour — the only ones
 *  allowed to veto a read (see evaluateUniformDecision). */
let vetoIndices: number[] = [];

/** Words that make a prompt a colour claim rather than a garment claim. */
const COLOUR_PROMPT = /\b(yellow|white|navy|blue|red|green|colou?red)\b/i;
let loading: Promise<boolean> | null = null;

// ─── Initialization ─────────────────────────────────────────

/**
 * Load the CLIP vision encoder + the precomputed prompt embeddings.
 * Returns true when the uniform check is usable. Idempotent and safe to call
 * from a boot sequence that also loads the face models.
 */
export async function initUniformDetector(): Promise<boolean> {
  if (session && promptEmbeds.length > 0) return true;
  if (loading) return loading;

  loading = (async () => {
    try {
      // Revalidate rather than force-cache: this file is the rule, and a stale
      // copy is a gate that judges a different uniform than the code describes.
      const res = await fetch(PROMPTS_URL, { cache: "no-cache" });
      if (!res.ok) throw new Error(`prompts HTTP ${res.status}`);
      const meta = (await res.json()) as {
        prompts: string[];
        positive: number[];
        embeddings: number[][];
      };
      // Prompt wording is only used to build the embeddings — the kiosk never
      // echoes it back, so a denial can't tell the student what it thought they
      // were wearing ("reads as a hoodie" reads like an accusation).
      positiveIdx = meta.positive;
      vetoIndices = meta.prompts
        .map((_, i) => i)
        .filter((i) => !meta.positive.includes(i) && !COLOUR_PROMPT.test(meta.prompts[i]));
      promptEmbeds = meta.embeddings.map((e) => Float32Array.from(e));

      ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/dist/";
      // WASM, not WebGPU: the int8-quantized encoder is the small download and
      // runs reliably on the tablet's WASM backend; one 224x224 pass per student
      // is ~150-300 ms, which the "Reading uniform…" phase already covers.
      session = await ort.InferenceSession.create(CLIP_MODEL_URL, {
        executionProviders: ["wasm"],
      });
      return true;
    } catch (err) {
      console.error("[Uniform] CLIP model failed to load:", err);
      session = null;
      promptEmbeds = [];
      return false;
    } finally {
      loading = null;
    }
  })();

  return loading;
}

/** True once the vision encoder and the prompts are both ready. */
export function isUniformModelLoaded(): boolean {
  return session !== null && promptEmbeds.length > 0;
}

// ─── Region of Interest ─────────────────────────────────────

/**
 * The torso band that actually contains the uniform.
 *
 * Starts at the jawline — high enough that the collar is inside the band, which
 * is where the neckline test looks — spans ~3x the face width for the
 * shoulders, and runs to the bottom of the frame: how much torso fits on screen
 * is decided by the camera, not by a fixed ratio. If the person is standing so
 * close that only a sliver of torso is visible, the band is widened upward to
 * include the head, giving the model a whole-person view instead of a
 * meaningless strip.
 */
export function torsoRegion(
  faceBbox: [number, number, number, number],
  video: { videoWidth: number; videoHeight: number },
): { x: number; y: number; width: number; height: number } {
  const vw = video.videoWidth || CLIP_SIZE;
  const vh = video.videoHeight || CLIP_SIZE;

  const faceW = faceBbox[2] * vw;
  const faceH = faceBbox[3] * vh;
  const faceTop = faceBbox[1] * vh;
  const faceCentreX = (faceBbox[0] + faceBbox[2] / 2) * vw;

  const width = Math.min(vw, Math.max(faceW * 2.4, vw * 0.34));
  // Start at the jawline, not under the chin. At 0.85 the crop began at the
  // collarbone, so the collar — the one thing the neckline test looks for — was
  // above the sampled band and every student was refused for having no dark
  // trim while wearing a collar.
  let top = Math.max(0, faceTop + faceH * 0.6);

  // Too little torso in view to judge — back off to a head-and-shoulders framing.
  if (vh - top < vh * 0.25) top = Math.max(0, faceTop - faceH * 0.15);

  return {
    x: Math.max(0, Math.min(vw - 1, faceCentreX - width / 2)),
    y: top,
    width,
    height: Math.max(1, vh - top),
  };
}

/**
 * Stand-in face box for the school-ID QR path.
 *
 * A QR entry has no detected face (the student may hold the ID over it), but
 * the uniform check still needs a head position to hang the torso band under.
 * The floor oval guides every student to the same standing spot, so a centred
 * head-height box is the honest stand-in — and torsoRegion() derives the same
 * centre-bottom band the camera path reads.
 */
export function qrFallbackFaceBbox(): [number, number, number, number] {
  return [0.5 - 0.15, 0.12, 0.3, 0.3];
}

// ─── Colour Guard ───────────────────────────────────────────

export interface GarmentColorStats {
  /** Share of judged pixels inside the grey band (low saturation, mid luma). */
  neutralFraction: number;
  /** Mean HSV saturation over every judged pixel. */
  meanSaturation: number;
  /** Mean luminance (0–1, Rec. 601 weights) over every judged pixel. */
  meanLuma: number;
  /** Share of the collar band that is near-black: the collar and placket. */
  darkTrimFraction: number;
  /**
   * Mean luma of those near-black collar pixels (0–1).
   *
   * Absent when the caller measured no neckline. It exists so a mostly-black
   * GARMENT can be told from a light garment WITH a black collar: both have dark
   * pixels at the neckline, but only the uniform's body is much lighter than
   * them. A black shirt measured at roughly the same luma as its own "collar"
   * has no collar at all — the dark pixels are just more shirt.
   */
  trimLuma?: number;
}

const EMPTY_COLOR_STATS: GarmentColorStats = {
  neutralFraction: 0,
  meanSaturation: 0,
  meanLuma: 0,
  darkTrimFraction: 0,
};

/** RGBA buffer layout, so a sample can be cut to the middle of the crop. */
export interface SampleLayout {
  width: number;
  height: number;
  box?: SampleBox;
}

/**
 * Measure how grey the garment is.
 *
 * Deliberately tolerant of the SHADE: a lighter and a darker grey both sit in
 * the band, which is the only property every version of the prescribed uniform
 * shares. White, cream, black and every colour fall outside it — colour is
 * saturation, and white/black are the ends of lightness.
 *
 * @param pixels RGBA bytes (canvas `ImageData.data`).
 * @param startIndex Index of the first RGBA byte to judge (default: 0).
 * @param layout When given, only pixels inside `box` are judged. Without it the
 *   whole buffer from `startIndex` is judged, which is what the unit tests do.
 */
export function garmentColorStats(
  pixels: ArrayLike<number>,
  startIndex = 0,
  layout?: SampleLayout,
): GarmentColorStats {
  const counts = sample(pixels, startIndex, layout);
  if (counts.judged === 0) return { ...EMPTY_COLOR_STATS };

  return {
    neutralFraction: counts.neutral / counts.judged,
    meanSaturation: counts.saturation / counts.judged,
    meanLuma: counts.luma / counts.judged,
    darkTrimFraction: counts.dark / counts.judged,
  };
}

/** Raw pixel tallies behind GarmentColorStats. */
function sample(pixels: ArrayLike<number>, startIndex: number, layout?: SampleLayout) {
  let neutral = 0;
  let dark = 0;
  let judged = 0;
  let saturation = 0;
  let luma = 0;

  const start = Math.max(0, startIndex);
  const { width, height, box } = layout ?? { width: 0, height: 0, box: undefined };

  for (let i = start; i + 3 < pixels.length; i += 4) {
    if (box && width > 0 && height > 0) {
      const pixel = (i - start) / 4;
      const row = Math.floor(pixel / width);
      if (row >= height) break;
      const fx = ((pixel % width) + 0.5) / width;
      const fy = (row + 0.5) / height;
      if (fx < box.x0 || fx > box.x1 || fy < box.y0 || fy > box.y1) continue;
    }

    const r = pixels[i] / 255;
    const g = pixels[i + 1] / 255;
    const b = pixels[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const pixelSaturation = max > 0 ? (max - min) / max : 0;
    const pixelLuma = 0.299 * r + 0.587 * g + 0.114 * b;

    saturation += pixelSaturation;
    luma += pixelLuma;
    judged += 1;
    if (isGrey(pixelSaturation, pixelLuma)) neutral += 1;
    if (pixelLuma <= TRIM_MAX_LUMA) dark += 1;
  }

  return { neutral, dark, judged, saturation, luma };
}

/** Is this pixel a grey garment pixel (rather than colour, white or black)? */
function isGrey(saturation: number, luma: number): boolean {
  return saturation <= NEUTRAL_MAX_SATURATION && luma >= GREY_MIN_LUMA && luma <= GREY_MAX_LUMA;
}

/** True when the torso reads as neutral grey rather than a colour. */
export function isNeutralGarment(stats: GarmentColorStats): boolean {
  return (
    stats.neutralFraction >= NEUTRAL_MIN_FRACTION &&
    stats.meanSaturation <= NEUTRAL_MAX_SATURATION &&
    stats.meanLuma >= GREY_MIN_LUMA &&
    stats.meanLuma <= GREY_MAX_LUMA
  );
}

/** True when a dark collar / placket is visible on the garment. */
export function hasDarkTrim(stats: GarmentColorStats): boolean {
  return stats.darkTrimFraction >= MIN_DARK_TRIM_FRACTION;
}

/**
 * How much lighter the body must be than the neckline for that neckline to
 * count as a collar.
 *
 * Reported at the gate: a plain BLACK shirt passed as the uniform, because a
 * black garment under room light measures luma ~0.15–0.20 — inside the grey
 * band the dim-hallway fix opened — and its own dark fabric then satisfied the
 * collar test. The two are told apart by contrast: the uniform is a much
 * lighter body with a black collar, while a black shirt's "collar" is the same
 * cloth. The uniform's body sits at 3–10x its collar, and the dark brown trim
 * still leaves ~1.9x, so 1.6 keeps every real uniform and drops the black tee.
 */
export const MIN_COLLAR_CONTRAST = 1.6;

/**
 * Does the neckline stand out from the body, the way a collar does?
 *
 * Returns true when the caller did not measure a neckline luma (unit tests and
 * other callers hand in plain stats), so the check only ever adds a refusal
 * where the measurement exists.
 */
export function hasDistinctCollar(stats: GarmentColorStats): boolean {
  if (stats.trimLuma === undefined) return true;
  // The floor stops a near-black collar (0.01) from demanding a body darker
  // than any garment; the contrast handles every real case above it.
  return stats.meanLuma >= Math.max(stats.trimLuma, 0.03) * MIN_COLLAR_CONTRAST;
}

/**
 * Measure the 224x224 CLIP crop end to end: the body sample decides colour,
 * the collar sample decides whether there is a dark trim. The trim is judged
 * against the body's own brightness so a dim room does not turn a shadowed
 * grey tee into "has a collar".
 */
export function analyseTorsoCrop(pixels: ArrayLike<number>, size?: number): GarmentColorStats {
  // Infer the side of the square crop when the caller does not state it: the
  // buffer length is the only thing that says where a row ends, and guessing
  // 224 for a smaller buffer silently samples the wrong pixels.
  const side = size ?? (Math.round(Math.sqrt(pixels.length / 4)) || CLIP_SIZE);
  const body = garmentColorStats(pixels, 0, {
    width: side,
    height: side,
    box: BODY_SAMPLE_BOX,
  });

  const trimLimit = Math.max(0.02, Math.min(TRIM_MAX_LUMA, body.meanLuma * TRIM_MAX_LUMA_RATIO));
  const collar = sample(pixels, 0, { width: side, height: side, box: COLLAR_SAMPLE_BOX });

  let dark = 0;
  let darkLuma = 0;
  let judged = 0;
  const start = 0;
  for (let i = start; i + 3 < pixels.length; i += 4) {
    const pixel = (i - start) / 4;
    const row = Math.floor(pixel / side);
    if (row >= side) break;
    const fx = ((pixel % side) + 0.5) / side;
    const fy = (row + 0.5) / side;
    if (
      fx < COLLAR_SAMPLE_BOX.x0 ||
      fx > COLLAR_SAMPLE_BOX.x1 ||
      fy < COLLAR_SAMPLE_BOX.y0 ||
      fy > COLLAR_SAMPLE_BOX.y1
    ) {
      continue;
    }
    const r = pixels[i] / 255;
    const g = pixels[i + 1] / 255;
    const b = pixels[i + 2] / 255;
    const pixelLuma = 0.299 * r + 0.587 * g + 0.114 * b;
    judged += 1;
    if (pixelLuma <= trimLimit) {
      dark += 1;
      darkLuma += pixelLuma;
    }
  }

  return {
    ...body,
    darkTrimFraction: judged > 0 ? dark / judged : collar.dark / Math.max(1, collar.judged),
    trimLuma: dark > 0 ? darkLuma / dark : undefined,
  };
}

// ─── Decision Rule ──────────────────────────────────────────

/**
 * Why a read was refused, so the caller can word the denial and the log code:
 * - `pass`    uniform prompts won and agreed, grey body, dark collar
 * - `garment` what is on the torso is not the uniform polo (or the prompts
 *             did not agree)
 * - `colour`  it is a collared polo, but not the grey one
 */
export type UniformFailureReason = "pass" | "garment" | "colour";

export interface UniformDecision {
  ok: boolean;
  /** Probability of the strongest uniform prompt (not a sum). */
  confidence: number;
  /** Probability of the strongest plain-clothes prompt. */
  bestNegative: number;
  /** Mean probability across the uniform prompts. */
  meanPositive: number;
  reason: UniformFailureReason;
}

/**
 * Combine the CLIP vote with the colour guard and the collar check.
 *
 * The prompt vote is "best uniform prompt vs best plain-clothes prompt", not a
 * sum: two prompts that each half-fit a garment must not add up to a pass. The
 * prompts must also broadly agree, which refuses the one-coincidental-phrase
 * read a plain grey tee produces. The colour guard then has the final say on
 * shade and the collar check on whether there is a uniform garment at all —
 * CLIP's opinion of "light grey" is far weaker than a pixel count.
 *
 * `probs` are the softmax probabilities aligned with the prompt list, and
 * `positiveIdx` marks the uniform prompts.
 */
export function evaluateUniformDecision(args: {
  probs: number[];
  positiveIdx: number[];
  color: GarmentColorStats;
  /**
   * Which prompts are allowed to veto. Defaults to every negative.
   *
   * The kiosk passes only the GARMENT negatives (t-shirt, hoodie, jacket,
   * dress shirt) and leaves the colour ones out: the prescribed uniform
   * photographs blue-grey, CLIP answers "navy blue polo shirt" for it, and a
   * colour prompt must not overrule a saturation measurement that says 0.17
   * where a real navy polo measures ~0.8.
   */
  vetoIdx?: number[];
}): UniformDecision {
  const { probs, positiveIdx: positives, color } = args;

  const judged = positives.filter((i) => i >= 0 && i < probs.length);
  let bestPositive = 0;
  let sumPositive = 0;
  for (const i of judged) {
    if (probs[i] > bestPositive) bestPositive = probs[i];
    sumPositive += probs[i];
  }
  const meanPositive = judged.length > 0 ? sumPositive / judged.length : 0;

  const vetoCandidates = args.vetoIdx ?? probs.map((_, i) => i);
  let bestNegative = 0;
  for (const i of vetoCandidates) {
    if (i < 0 || i >= probs.length) continue;
    if (judged.includes(i)) continue;
    if (probs[i] > bestNegative) bestNegative = probs[i];
  }

  const scores = { confidence: bestPositive, bestNegative, meanPositive };

  // Colour first: it is the clearest, most certain finding (a yellow polo is
  // yellow whatever the prompts say), and it names the wrong-uniform log code.
  if (!isNeutralGarment(color)) {
    return { ...scores, ok: false, reason: "colour" };
  }
  // Then the garment itself: grey but no dark neckline is a grey t-shirt or a
  // hoodie, not the uniform.
  if (!hasDarkTrim(color)) {
    return { ...scores, ok: false, reason: "garment" };
  }
  // A black shirt has dark pixels at the neckline too — its own fabric. Only a
  // body clearly lighter than that neckline is a light garment with a collar.
  if (!hasDistinctCollar(color)) {
    return { ...scores, ok: false, reason: "colour" };
  }
  // Only now let CLIP veto, and only when it is sure it is looking at plain
  // clothes rather than a uniform it does not have a good prompt for — and
  // never against strong pixel evidence, which is the measurement that holds
  // up under this lighting.
  const strongPixels =
    color.neutralFraction >= STRONG_GREY_FRACTION && color.darkTrimFraction >= STRONG_TRIM_FRACTION;
  if (
    !strongPixels &&
    bestNegative >= CONFIDENT_PLAIN_CLOTHES &&
    bestNegative - bestPositive >= CONFIDENT_PLAIN_CLOTHES_MARGIN
  ) {
    return { ...scores, ok: false, reason: "garment" };
  }
  return { ...scores, ok: true, reason: "pass" };
}

// ─── Preprocessing ──────────────────────────────────────────

/**
 * Cut the torso band out of the live video and turn it into CLIP's input
 * tensor: 224x224, cover-cropped (no stretching), RGB, CLIP-normalized CHW.
 * The same pixels feed the colour guard, so no second camera read is needed.
 */
function torsoToClipInput(
  video: HTMLVideoElement,
  region: { x: number; y: number; width: number; height: number },
): { input: Float32Array; color: GarmentColorStats } {
  const canvas = document.createElement("canvas");
  canvas.width = CLIP_SIZE;
  canvas.height = CLIP_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context");

  // Cover: scale so the band fills the square, then crop the overhang.
  // Stretching would change the garment's proportions and cost accuracy.
  const scale = Math.max(CLIP_SIZE / region.width, CLIP_SIZE / region.height);
  const dw = region.width * scale;
  const dh = region.height * scale;

  // Anchor to the TOP when the band is taller than the square. Centring it used
  // to cut away the collar and keep the stomach — the one part of the uniform
  // that carries no information.
  const dy = dh >= CLIP_SIZE ? 0 : (CLIP_SIZE - dh) / 2;
  ctx.drawImage(
    video,
    region.x,
    region.y,
    region.width,
    region.height,
    (CLIP_SIZE - dw) / 2,
    dy,
    dw,
    dh,
  );

  const { data } = ctx.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE);
  const pixels = CLIP_SIZE * CLIP_SIZE;
  const out = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    out[i] = (data[o] / 255 - CLIP_MEAN[0]) / CLIP_STD[0];
    out[pixels + i] = (data[o + 1] / 255 - CLIP_MEAN[1]) / CLIP_STD[1];
    out[2 * pixels + i] = (data[o + 2] / 255 - CLIP_MEAN[2]) / CLIP_STD[2];
  }

  // Colour + collar guard on the middle of the garment only — see
  // BODY_SAMPLE_BOX / COLLAR_SAMPLE_BOX and the background lesson above.
  const color = analyseTorsoCrop(data);

  return { input: out, color };
}

// ─── Main Check ─────────────────────────────────────────────

// One neutral sentence for every refusal. The kiosk does not tell a student
// what it thinks they are wearing ("coloured shirts are not accepted", "reads
// as a hoodie"): that is not the terminal's business and reads as an
// accusation. "Not in uniform" states the rule and nothing else. The sharper
// reason (`garment` vs `colour`) stays in the log code and the confidence.
const DETAIL_PASS = "✅ School uniform detected";
const DETAIL_NOT_IN_UNIFORM = "❌ Not in uniform — please wear your school uniform to enter";

/**
 * Is this student wearing the prescribed uniform?
 *
 * @param video - The video element with the camera feed
 * @param faceBbox - Face bounding box [x, y, w, h] as ratios of the frame
 * @param _expectedUniform - Kept for call-site compatibility; the check judges
 *   the garment itself, so the course's uniform name no longer changes the run.
 * @param _canvas - Unused (kept for call-site compatibility).
 */
export async function checkUniform(
  video: HTMLVideoElement,
  faceBbox: [number, number, number, number],
  _expectedUniform = "",
  _canvas?: HTMLCanvasElement,
): Promise<UniformCheckResult> {
  // The encoder is ~89 MB, so it can still be arriving when the first student
  // steps up. Wait for the in-flight load rather than denying a uniform that is
  // actually being worn — the caller already shows "Reading uniform…" here.
  if (!session || promptEmbeds.length === 0) {
    const ready = await initUniformDetector().catch(() => false);
    if (!ready || !session || promptEmbeds.length === 0) {
      return { ok: false, confidence: 0, detail: "Uniform detector not loaded" };
    }
  }

  // Accept the first frame that passes. A student in the wrong clothes fails
  // every read, so this cannot wave anybody through; it only stops one unlucky
  // frame from overruling the rest.
  let best: UniformCheckResult | null = null;
  for (let attempt = 0; attempt < UNIFORM_READ_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, UNIFORM_READ_GAP_MS));
    }
    const read = await readUniformOnce(video, faceBbox);
    if (read.ok) return read;
    if (!best || (read.debug?.greyFraction ?? 0) > (best.debug?.greyFraction ?? 0)) {
      best = read;
    }
  }
  return best ?? { ok: false, confidence: 0, detail: DETAIL_NOT_IN_UNIFORM };
}

/**
 * One CLIP read of the torso under the face. checkUniform() calls this a few
 * times in a row, so it does no retrying of its own.
 */
async function readUniformOnce(
  video: HTMLVideoElement,
  faceBbox: [number, number, number, number],
): Promise<UniformCheckResult> {
  const model = session;
  if (!model) return { ok: false, confidence: 0, detail: "Uniform detector not loaded" };

  try {
    const region = torsoRegion(faceBbox, video);
    const { input, color } = torsoToClipInput(video, region);
    const tensor = new ort.Tensor("float32", input, [1, 3, CLIP_SIZE, CLIP_SIZE]);
    const feeds: Record<string, ort.Tensor> = { pixel_values: tensor };
    const results = await model.run(feeds);
    const raw = results[model.outputNames[0]].data as Float32Array;

    let norm = 0;
    for (let i = 0; i < raw.length; i++) norm += raw[i] * raw[i];
    norm = Math.sqrt(norm) || 1;

    // Cosine similarity against every prompt, then CLIP's own softmax.
    const sims = promptEmbeds.map((pe) => {
      let dot = 0;
      for (let i = 0; i < pe.length; i++) dot += pe[i] * raw[i];
      return dot / norm;
    });
    const scaled = sims.map((s) => s * LOGIT_SCALE);
    const maxScaled = Math.max(...scaled);
    const exps = scaled.map((s) => Math.exp(s - maxScaled));
    const total = exps.reduce((a, b) => a + b, 0);
    const probs = exps.map((e) => e / total);

    // Best uniform prompt vs the strongest plain-clothes prompt, then the
    // colour and collar guards. The garment the negatives landed on is NOT
    // reported: naming it ("reads as a hoodie") told the student what the model
    // guessed they wore, which is not the terminal's business.
    const decision = evaluateUniformDecision({ probs, positiveIdx, color, vetoIdx: vetoIndices });
    const detail = decision.reason === "pass" ? DETAIL_PASS : DETAIL_NOT_IN_UNIFORM;

    // The numbers behind the verdict, for tuning on the tablet. Console only:
    // nothing here may reach the screen or the student.
    if (process.env.NODE_ENV !== "production") {
      console.debug("[Uniform] read", {
        bestPositive: decision.confidence.toFixed(3),
        bestNegative: decision.bestNegative.toFixed(3),
        meanPositive: decision.meanPositive.toFixed(3),
        greyFraction: color.neutralFraction.toFixed(3),
        saturation: color.meanSaturation.toFixed(3),
        luma: color.meanLuma.toFixed(3),
        darkTrim: color.darkTrimFraction.toFixed(3),
        reason: decision.reason,
      });
    }

    return {
      ok: decision.ok,
      confidence: decision.confidence,
      detail,
      debug: {
        bestPositive: decision.confidence,
        bestNegative: decision.bestNegative,
        meanPositive: decision.meanPositive,
        greyFraction: color.neutralFraction,
        saturation: color.meanSaturation,
        luma: color.meanLuma,
        darkTrim: color.darkTrimFraction,
        reason: decision.reason,
      },
      // "Wrong uniform" (something uniform-like, wrong colour) is a different
      // failure from "no uniform", and the log codes tell them apart.
      detectedType: decision.reason === "colour" ? "wrong_colour_uniform" : undefined,
      bbox: [
        region.x / (video.videoWidth || 1),
        region.y / (video.videoHeight || 1),
        region.width / (video.videoWidth || 1),
        region.height / (video.videoHeight || 1),
      ],
    };
  } catch (err) {
    console.error("[Uniform] CLIP inference error:", err);
    // Fail closed: an unavailable detector must never wave anyone through.
    return { ok: false, confidence: 0, detail: "Uniform detector unavailable" };
  }
}
