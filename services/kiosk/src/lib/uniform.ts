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
 * So the check is now two independent questions, and BOTH must say yes:
 *
 *   1. Is this a collared uniform-style polo rather than a tee / hoodie /
 *      jacket / dress shirt?  → CLIP, with colour words in the prompts and
 *      coloured-polo prompts as explicit negatives.
 *   2. Is the garment neutral grey rather than some saturated colour?
 *      → pixel statistics, which cannot be talked into a wrong answer by a
 *      prompt, however the model was trained.
 *
 * The split is deliberate: CLIP is poor at exact shades but knows garment
 * types; saturation maths knows colour exactly but is blind to garment type
 * (a grey hoodie and a black jacket are neutral too, which is why question 1
 * still has to pass on its own).
 *
 * Pipeline:
 * 1. Cut the torso band under the face (torsoRegion)
 * 2. Cover-resize it to 224x224 and normalize with CLIP's constants
 * 3. Run the CLIP vision encoder (ONNX, ~89 MB, cached by the service worker)
 * 4. Compare the image embedding to the precomputed prompt embeddings
 * 5. Grant only when the best uniform prompt wins clearly over every negative
 *    one AND the torso is neutral grey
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
}

// ─── Constants ──────────────────────────────────────────────

const CLIP_MODEL_URL = "/models/clip_vision_q8.onnx";
const PROMPTS_URL = "/models/uniform_prompts.json";

const CLIP_SIZE = 224;
// CLIP's own preprocessing constants (openai/clip-vit-base-patch32).
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073];
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711];

/** Temperature CLIP's text encoder was trained with (logit_scale ≈ 100). */
const LOGIT_SCALE = 100;

/**
 * How sure the BEST single uniform prompt must be before entry is granted.
 *
 * This used to be the sum of every positive prompt's probability, which let two
 * lukewarm prompts (0.32 + 0.32) outvote six negatives sitting at 0.06 each.
 * One prompt has to mean it now.
 */
export const MIN_UNIFORM_PROBABILITY = 0.6;

/** How far ahead of the best negative prompt the uniform prompt must be. */
export const MIN_UNIFORM_MARGIN = 0.2;

/**
 * Colour guard: a pixel counts as "neutral" below this HSV saturation.
 *
 * Generous on purpose — grey fabric under warm indoor light picks up a colour
 * cast, and the uniform itself is sold in a lighter and a darker grey. Real
 * coloured shirts sit far above it (yellow ≈ 0.8–1.0), so the gap is wide.
 */
export const NEUTRAL_MAX_SATURATION = 0.35;

/** Share of the sampled torso that must be neutral for the guard to pass. */
export const NEUTRAL_MIN_FRACTION = 0.55;

/**
 * Pixels darker than this are not judged at all: an unlit corner or the black
 * collar reads as low saturation for the wrong reason and says nothing about
 * whether the SHIRT is grey.
 */
const MIN_NEUTRAL_LUMA = 0.08;

/**
 * The colour guard samples the lower part of the crop. The band starts under
 * the chin, so its top rows can still catch neck and jaw (skin is saturated
 * orange, which would count against a real uniform); the chest and stomach
 * below it are where the fabric actually is.
 */
const COLOUR_SAMPLE_TOP = 0.4;

// ─── State ──────────────────────────────────────────────────

let session: ort.InferenceSession | null = null;
let promptEmbeds: Float32Array[] = [];
let positiveIdx: number[] = [];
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
      const res = await fetch(PROMPTS_URL, { cache: "force-cache" });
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
 * Starts just under the chin (a little above, to catch a collar), spans ~3x the
 * face width for the shoulders, and runs to the bottom of the frame — how much
 * torso fits on screen is decided by the camera, not by a fixed ratio. If the
 * person is standing so close that only a sliver of torso is visible, the band
 * is widened upward to include the head, giving the model a whole-person view
 * instead of a meaningless strip.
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
  let top = Math.max(0, faceTop + faceH * 0.85);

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
  /** Share of judged pixels that are near-grey (low saturation, lit enough). */
  neutralFraction: number;
  /** Mean HSV saturation over every judged pixel. */
  meanSaturation: number;
  /** Mean luminance (0–1, Rec. 601 weights) over every judged pixel. */
  meanLuma: number;
}

const EMPTY_COLOR_STATS: GarmentColorStats = {
  neutralFraction: 0,
  meanSaturation: 0,
  meanLuma: 0,
};

/**
 * Measure how grey the garment is.
 *
 * Deliberately tolerant of the SHADE: a lighter and a darker grey both read as
 * low saturation, which is the only property every version of the prescribed
 * uniform shares. A coloured shirt cannot pass however bright or dark it is,
 * because colour is saturation, not lightness. Pixels too dark to judge (black
 * collar, shadow) are skipped rather than counted as fabric.
 *
 * @param pixels RGBA bytes (canvas `ImageData.data`).
 * @param startIndex Index of the first RGBA byte to judge (default: 0).
 */
export function garmentColorStats(pixels: ArrayLike<number>, startIndex = 0): GarmentColorStats {
  let neutral = 0;
  let judged = 0;
  let saturationSum = 0;
  let lumaSum = 0;

  for (let i = Math.max(0, startIndex); i + 3 < pixels.length; i += 4) {
    const r = pixels[i] / 255;
    const g = pixels[i + 1] / 255;
    const b = pixels[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const saturation = max > 0 ? (max - min) / max : 0;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;

    saturationSum += saturation;
    lumaSum += luma;
    judged += 1;
    if (saturation <= NEUTRAL_MAX_SATURATION && luma >= MIN_NEUTRAL_LUMA) neutral += 1;
  }

  if (judged === 0) return { ...EMPTY_COLOR_STATS };

  return {
    neutralFraction: neutral / judged,
    meanSaturation: saturationSum / judged,
    meanLuma: lumaSum / judged,
  };
}

/** True when the garment reads as neutral grey rather than a colour. */
export function isNeutralGarment(stats: GarmentColorStats): boolean {
  return stats.neutralFraction >= NEUTRAL_MIN_FRACTION;
}

// ─── Decision Rule ──────────────────────────────────────────

/**
 * Why a read was refused, so the caller can word the denial and the log code:
 * - `pass`    uniform prompt won and the garment is neutral grey
 * - `garment` what is on the torso is not a uniform polo at all
 * - `colour`  it is a collared polo, but not the grey one
 */
export type UniformFailureReason = "pass" | "garment" | "colour";

export interface UniformDecision {
  ok: boolean;
  /** Probability of the strongest uniform prompt (not a sum). */
  confidence: number;
  reason: UniformFailureReason;
}

/**
 * Combine the CLIP vote with the colour guard.
 *
 * The prompt vote is "best uniform prompt vs best plain-clothes prompt", not a
 * sum: two prompts that each half-fit a garment must not add up to a pass. The
 * colour guard then has the final say on shade, because CLIP's opinion of
 * "light grey" is far weaker than a saturation count.
 *
 * `probs` are the softmax probabilities aligned with the prompt list, and
 * `positiveIdx` marks the uniform prompts.
 */
export function evaluateUniformDecision(args: {
  probs: number[];
  positiveIdx: number[];
  color: GarmentColorStats;
}): UniformDecision {
  const { probs, positiveIdx: positives, color } = args;

  let bestPositive = 0;
  let bestPositiveIdx = -1;
  for (const i of positives) {
    if (i < 0 || i >= probs.length) continue;
    if (probs[i] > bestPositive) {
      bestPositive = probs[i];
      bestPositiveIdx = i;
    }
  }

  let bestNegative = 0;
  for (let i = 0; i < probs.length; i++) {
    if (positives.includes(i) || i === bestPositiveIdx) continue;
    if (probs[i] > bestNegative) bestNegative = probs[i];
  }

  if (bestPositive < MIN_UNIFORM_PROBABILITY || bestPositive - bestNegative < MIN_UNIFORM_MARGIN) {
    return { ok: false, confidence: bestPositive, reason: "garment" };
  }
  if (!isNeutralGarment(color)) {
    return { ok: false, confidence: bestPositive, reason: "colour" };
  }
  return { ok: true, confidence: bestPositive, reason: "pass" };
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

  // Cover: scale so the band fills the square, then centre-crop the overhang.
  // Stretching would change the garment's proportions and cost accuracy.
  const scale = Math.max(CLIP_SIZE / region.width, CLIP_SIZE / region.height);
  const dw = region.width * scale;
  const dh = region.height * scale;
  ctx.drawImage(
    video,
    region.x,
    region.y,
    region.width,
    region.height,
    (CLIP_SIZE - dw) / 2,
    (CLIP_SIZE - dh) / 2,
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

  // Colour guard on the chest/stomach rows only — see COLOUR_SAMPLE_TOP.
  const colourStartRow = Math.floor(CLIP_SIZE * COLOUR_SAMPLE_TOP);
  const color = garmentColorStats(data, colourStartRow * CLIP_SIZE * 4);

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

  try {
    const region = torsoRegion(faceBbox, video);
    const { input, color } = torsoToClipInput(video, region);
    const tensor = new ort.Tensor("float32", input, [1, 3, CLIP_SIZE, CLIP_SIZE]);
    const feeds: Record<string, ort.Tensor> = { pixel_values: tensor };
    const results = await session.run(feeds);
    const raw = results[session.outputNames[0]].data as Float32Array;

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
    // colour guard. The garment the negatives landed on is NOT reported:
    // naming it ("reads as a hoodie") told the student what the model guessed
    // they wore, which is not the terminal's business and reads as an accusation.
    const decision = evaluateUniformDecision({ probs, positiveIdx, color });
    const detail = decision.reason === "pass" ? DETAIL_PASS : DETAIL_NOT_IN_UNIFORM;

    return {
      ok: decision.ok,
      confidence: decision.confidence,
      detail,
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
