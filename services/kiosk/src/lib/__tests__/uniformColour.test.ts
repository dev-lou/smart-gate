import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  analyseTorsoCrop,
  evaluateUniformDecision,
  garmentColorStats,
  hasDarkTrim,
  isNeutralGarment,
  NEUTRAL_MIN_FRACTION,
  type GarmentColorStats,
} from "../uniform";

/** Build an RGBA buffer from a single colour, repeated `count` times. */
function solid(r: number, g: number, b: number, count: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** The prescribed uniform: grey body plus the black collar/placket. */
const GREY: GarmentColorStats = {
  neutralFraction: 1,
  meanSaturation: 0,
  meanLuma: 0.5,
  darkTrimFraction: 0.05,
};

/** A plain grey t-shirt: right colour, right lightness, no black collar. */
const GREY_TEE: GarmentColorStats = { ...GREY, darkTrimFraction: 0 };

/**
 * Grey and trimmed, but not glowing evidence: just over the pass lines. Used for
 * the tests that exercise CLIP's veto, which strong pixels are allowed to
 * overrule.
 */
const WEAK_PIXELS: GarmentColorStats = {
  neutralFraction: 0.7,
  meanSaturation: 0.2,
  meanLuma: 0.55,
  darkTrimFraction: 0.02,
};

// The prescribed uniform is a light grey polo and the grey varies between
// uniforms, so the guard must key on "grey", never on one shade.
describe("garmentColorStats", () => {
  it("accepts the light grey polo", () => {
    const stats = garmentColorStats(solid(200, 202, 205, 64));
    expect(stats.neutralFraction).toBeCloseTo(1, 5);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  // Measured at the gate: a real uniform read luma 0.20 under that hallway's
  // light and was refused as "too dark to be grey". Dark grey is still grey.
  it("accepts the dark grey the uniform measures in a dim hallway", () => {
    const stats = garmentColorStats(solid(58, 62, 76, 64));
    expect(stats.meanLuma).toBeLessThan(0.3);
    expect(stats.meanLuma).toBeGreaterThan(0.12);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("accepts a darker grey polo just as readily", () => {
    const stats = garmentColorStats(solid(112, 112, 115, 64));
    expect(stats.neutralFraction).toBeCloseTo(1, 5);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("accepts the blue cast indoor lighting puts on grey fabric", () => {
    // The prescribed uniform photographs blue-grey under the gate's cool white
    // balance: saturation ~0.26, past the old 0.25 ceiling and nowhere near the
    // ~0.8 of a real navy polo.
    const stats = garmentColorStats(solid(140, 155, 190, 64));
    expect(stats.meanSaturation).toBeGreaterThan(0.25);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("tolerates the warm cast indoor lighting puts on grey fabric", () => {
    // A neutral grey under tungsten light picks up a little saturation.
    const stats = garmentColorStats(solid(205, 200, 190, 64));
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("rejects a yellow polo — the false accept this guard exists for", () => {
    const stats = garmentColorStats(solid(240, 200, 0, 64));
    expect(stats.neutralFraction).toBe(0);
    expect(isNeutralGarment(stats)).toBe(false);
  });

  it("rejects navy, red and green as well, whatever the prompt list says", () => {
    for (const colour of [
      [20, 40, 110],
      [180, 30, 40],
      [30, 120, 60],
    ]) {
      expect(isNeutralGarment(garmentColorStats(solid(colour[0], colour[1], colour[2], 32)))).toBe(
        false,
      );
    }
  });

  it("rejects a white or cream polo — the other reported false accept", () => {
    // Low saturation, but far too bright to be the grey polo.
    for (const colour of [
      [252, 252, 250],
      [245, 240, 226],
      [235, 232, 220],
    ]) {
      const stats = garmentColorStats(solid(colour[0], colour[1], colour[2], 32));
      expect(stats.neutralFraction).toBe(0);
      expect(isNeutralGarment(stats)).toBe(false);
    }
  });

  it("rejects a black tee — dark is not grey either", () => {
    const stats = garmentColorStats(solid(18, 18, 20, 32));
    expect(stats.neutralFraction).toBe(0);
    expect(isNeutralGarment(stats)).toBe(false);
  });

  // Reported from the gate: a plain BLACK shirt was granted as the uniform. A
  // black garment under room light measures ~0.13–0.20 luma — above the old
  // 0.12 floor, so it counted as grey.
  it("rejects a black shirt lit by the room, not just a crushed black", () => {
    for (const colour of [
      [34, 34, 38],
      [40, 42, 46],
      [50, 52, 56],
    ]) {
      const stats = garmentColorStats(solid(colour[0], colour[1], colour[2], 64));
      expect(stats.meanLuma).toBeLessThan(0.22);
      expect(isNeutralGarment(stats)).toBe(false);
    }
  });

  it("skips pixels too dark to judge instead of counting them as fabric", () => {
    const stats = garmentColorStats(solid(0, 0, 0, 16));
    expect(stats.neutralFraction).toBe(0);
  });

  it("passes a torso with a lanyard or an arm in the sample box", () => {
    // 40% of the box is something other than the grey garment — a lanyard, a
    // forearm, a bit of background. Measured real grey clothing lands here once
    // framing is imperfect; the garment is still obviously the grey uniform.
    const mixed = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) {
      const [r, g, b] = i < 60 ? [198, 200, 203] : [205, 140, 110];
      mixed.set([r, g, b, 255], i * 4);
    }
    const stats = garmentColorStats(mixed);
    expect(stats.neutralFraction).toBeCloseTo(0.6, 5);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("fails a torso that is half grey and half coloured shirt", () => {
    const mixed = new Uint8ClampedArray(64 * 4);
    for (let i = 0; i < 64; i++) {
      const [r, g, b] = i < 32 ? [200, 200, 200] : [240, 200, 0];
      mixed.set([r, g, b, 255], i * 4);
    }
    const stats = garmentColorStats(mixed);
    expect(stats.neutralFraction).toBeCloseTo(0.5, 5);
    expect(stats.neutralFraction).toBeLessThan(NEUTRAL_MIN_FRACTION);
    expect(isNeutralGarment(stats)).toBe(false);
  });

  it("honours a start index so only the garment rows are judged", () => {
    // First two pixels are skin-toned (top of the crop), the rest is grey.
    const pixels = new Uint8ClampedArray([
      230,
      170,
      140,
      255,
      230,
      170,
      140,
      255,
      ...solid(200, 200, 200, 6),
    ]);
    const stats = garmentColorStats(pixels, 2 * 4);
    expect(stats.neutralFraction).toBeCloseTo(1, 5);
  });

  it("ignores a grey wall outside the sampled middle of the crop", () => {
    // 8x8 crop: a navy polo in the centre, a grey wall all around it.
    const size = 8;
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const centre = x >= 2 && x <= 5 && y >= 2 && y <= 5;
        const [r, g, b] = centre ? [20, 40, 110] : [200, 200, 200];
        pixels.set([r, g, b, 255], (y * size + x) * 4);
      }
    }

    const guarded = garmentColorStats(pixels, 0, {
      width: size,
      height: size,
      box: { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 },
    });
    expect(guarded.neutralFraction).toBe(0);
    expect(isNeutralGarment(guarded)).toBe(false);

    // Without the centre box the same frame is mostly wall — which is how a
    // navy polo (and every other colour) used to be granted.
    const unguarded = garmentColorStats(pixels);
    expect(unguarded.neutralFraction).toBeGreaterThanOrEqual(NEUTRAL_MIN_FRACTION);
    expect(isNeutralGarment(unguarded)).toBe(true);
  });
});

// A 32x32 stand-in for the CLIP crop: grey body, optionally a collar in a
// given trim colour.
function torsoCrop(
  withCollar: boolean,
  size = 32,
  trim: [number, number, number] = [12, 12, 12],
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const black = withCollar && y >= 2 && y <= 5 && x >= 9 && x <= 22;
      const [r, g, b] = black ? trim : [198, 200, 203];
      pixels.set([r, g, b, 255], (y * size + x) * 4);
    }
  }
  return pixels;
}

describe("analyseTorsoCrop", () => {
  it("finds the black collar on the uniform", () => {
    const stats = analyseTorsoCrop(torsoCrop(true));
    expect(isNeutralGarment(stats)).toBe(true);
    expect(hasDarkTrim(stats)).toBe(true);
  });

  it("finds no collar on a plain grey t-shirt", () => {
    const stats = analyseTorsoCrop(torsoCrop(false));
    expect(isNeutralGarment(stats)).toBe(true);
    expect(hasDarkTrim(stats)).toBe(false);
  });

  // The prescribed trim comes in black AND in a dark brown that looks black in
  // person but measures around 0.31 luma. The old 0.32 ceiling called the
  // brown one "no trim", so a correctly dressed student was refused.
  it("finds the collar when the trim is dark brown", () => {
    const stats = analyseTorsoCrop(torsoCrop(true, 32, [94, 74, 66]));
    expect(isNeutralGarment(stats)).toBe(true);
    expect(hasDarkTrim(stats)).toBe(true);
  });

  // The false accept the gate reported: a plain white tee passed because white
  // sat inside the grey band and the chin shadow at the top of the crop counted
  // as a collar.
  it("refuses a white tee even with the chin shadow at the top of the crop", () => {
    const size = 32;
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // rows 0-1 are the shadowed strip under the chin; the rest is white cotton
        const [r, g, b] = y <= 1 ? [30, 28, 26] : [243, 243, 240];
        pixels.set([r, g, b, 255], (y * size + x) * 4);
      }
    }
    const stats = analyseTorsoCrop(pixels);
    expect(isNeutralGarment(stats)).toBe(false);
  });

  // A plain grey tee must not inherit a collar from the shadow under the chin,
  // which sits in the first rows of the crop on every student.
  it("does not read the shadow under the chin as a collar", () => {
    const size = 32;
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const [r, g, b] = y <= 1 ? [28, 26, 24] : [198, 200, 203];
        pixels.set([r, g, b, 255], (y * size + x) * 4);
      }
    }
    const stats = analyseTorsoCrop(pixels);
    expect(isNeutralGarment(stats)).toBe(true);
    expect(hasDarkTrim(stats)).toBe(false);
  });

  it("still finds no collar on grey fabric with no trim", () => {
    // Same crop, trim colour equal to the body: nothing dark at the neckline.
    const stats = analyseTorsoCrop(torsoCrop(true, 32, [198, 200, 203]));
    expect(hasDarkTrim(stats)).toBe(false);
  });
});

// prob layout used below: [grey polo, grey polo w/ black collar, ...negatives]
const POSITIVE_IDX = [0, 1];
const probs = (positiveTop: number, secondPositive: number, negative: number, count = 4) => {
  const negatives = Array.from({ length: count }, () => (1 - positiveTop - secondPositive) / count);
  negatives[0] = negative;
  return [positiveTop, secondPositive, ...negatives];
};

describe("evaluateUniformDecision", () => {
  it("passes the grey polo when one uniform prompt wins clearly", () => {
    const decision = evaluateUniformDecision({
      probs: probs(0.92, 0.02, 0.005),
      positiveIdx: POSITIVE_IDX,
      color: GREY,
    });
    expect(decision.reason).toBe("pass");
    expect(decision.ok).toBe(true);
    expect(decision.confidence).toBeCloseTo(0.92, 5);
  });

  // Measured on the shipped encoder with the shipped prompts, real grey
  // garments score 0.29–0.54 on the best grey-polo prompt. The old 0.70 floor
  // refused all of them; this is what a correct read actually looks like.
  it("accepts the confidence a real uniform scores", () => {
    const decision = evaluateUniformDecision({
      probs: [0.32, 0.12, 0.09, 0.08, 0.08, 0.07],
      positiveIdx: [0, 1, 2],
      color: GREY,
    });
    expect(decision.confidence).toBeCloseTo(0.32, 5);
    expect(decision.ok).toBe(true);
    expect(decision.reason).toBe("pass");
  });

  it("passes a grey uniform blouse the prompts under-rate", () => {
    // The reported bug: a light grey collared blouse, worn correctly, whose
    // best uniform prompt is 0.19 while "white polo" leads at 0.31. The pixels
    // say grey garment with a dark neckline, and CLIP is not confident enough
    // to overrule that.
    const decision = evaluateUniformDecision({
      probs: [0.19, 0.12, 0.09, 0.31, 0.1, 0.08, 0.11],
      positiveIdx: [0, 1, 2],
      color: GREY,
    });
    expect(decision.ok).toBe(true);
    expect(decision.reason).toBe("pass");
  });

  it("passes the uniform when the pixels are unambiguous, even if CLIP says navy", () => {
    // Reported from the gate: the prescribed uniform photographs blue-grey and
    // CLIP answers "navy blue polo shirt" (0.62) over every grey prompt (0.21).
    // Saturation is what separates them — navy measures ~0.8, this uniform 0.17
    // — so strong pixel evidence wins outright.
    const decision = evaluateUniformDecision({
      probs: [0.21, 0.1, 0.07, 0.62],
      positiveIdx: [0, 1, 2],
      color: {
        neutralFraction: 0.95,
        meanSaturation: 0.17,
        meanLuma: 0.55,
        darkTrimFraction: 0.12,
      },
    });
    expect(decision.ok).toBe(true);
    expect(decision.reason).toBe("pass");
  });

  it("refuses when the model is sure it is looking at plain clothes", () => {
    const decision = evaluateUniformDecision({
      probs: [0.04, 0.02, 0.02, 0.88, 0.02, 0.01, 0.01],
      positiveIdx: [0, 1, 2],
      color: WEAK_PIXELS,
    });
    expect(decision.bestNegative).toBeGreaterThan(0.75);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("refuses when a plain-clothes prompt wins decisively", () => {
    const decision = evaluateUniformDecision({
      probs: [0.12, 0.02, 0.8, 0.03, 0.02, 0.01],
      positiveIdx: POSITIVE_IDX,
      color: WEAK_PIXELS,
    });
    expect(decision.confidence).toBeCloseTo(0.12, 5);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("does not let a colour prompt veto the uniform", () => {
    // CLIP calls the blue-grey uniform "navy blue polo shirt" at 0.62 while the
    // grey prompts sit at 0.24 and under. Colour is measured in pixels, so that
    // prompt is not allowed to veto; the garment prompts (hoodie here) still
    // can.
    const decision = evaluateUniformDecision({
      probs: [0.24, 0.1, 0.06, 0.62, 0.12],
      positiveIdx: [0, 1, 2],
      color: WEAK_PIXELS,
      vetoIdx: [4],
    });
    expect(decision.bestNegative).toBeCloseTo(0.12, 5);
    expect(decision.ok).toBe(true);
  });

  it("refuses a grey jersey when the model reads it as a hoodie", () => {
    const decision = evaluateUniformDecision({
      probs: [0.05, 0.04, 0.03, 0.86],
      positiveIdx: [0, 1, 2],
      color: WEAK_PIXELS,
    });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("refuses a confident polo that is the wrong colour", () => {
    // This is the reported bug: CLIP is sure it is a uniform polo, but it is
    // yellow, so the colour guard is the only thing standing in the way.
    const decision = evaluateUniformDecision({
      probs: probs(0.95, 0.01, 0.005),
      positiveIdx: POSITIVE_IDX,
      color: garmentColorStats(solid(240, 200, 0, 64)),
    });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("colour");
    expect(decision.confidence).toBeGreaterThan(0.6);
  });

  it("refuses a confident white polo in the same way", () => {
    const decision = evaluateUniformDecision({
      probs: probs(0.9, 0.02, 0.005),
      positiveIdx: POSITIVE_IDX,
      color: garmentColorStats(solid(250, 250, 248, 64)),
    });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("colour");
  });

  // A black shirt has dark pixels at the neckline too — its own cloth. The
  // uniform's collar is dark against a much lighter body, so the two are told
  // apart by contrast, whatever CLIP says.
  it("refuses a black shirt even when the model is sure it is a uniform", () => {
    const decision = evaluateUniformDecision({
      probs: probs(0.9, 0.02, 0.005),
      positiveIdx: POSITIVE_IDX,
      color: {
        neutralFraction: 1,
        meanSaturation: 0.05,
        meanLuma: 0.17,
        darkTrimFraction: 0.3,
        trimLuma: 0.15,
      },
    });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("colour");
  });

  it("keeps the uniform when the collar is much darker than the body", () => {
    const decision = evaluateUniformDecision({
      probs: probs(0.3, 0.1, 0.05),
      positiveIdx: POSITIVE_IDX,
      color: { ...GREY, meanLuma: 0.26, trimLuma: 0.06, darkTrimFraction: 0.05 },
    });
    expect(decision.ok).toBe(true);
    expect(decision.reason).toBe("pass");
  });

  it("refuses a grey t-shirt: right colour, but no black collar", () => {
    // The gap the earlier version left open. CLIP scores a plain grey tee high
    // on "a grey school uniform polo shirt", so the collar has the final say.
    const decision = evaluateUniformDecision({
      probs: probs(0.88, 0.05, 0.005),
      positiveIdx: POSITIVE_IDX,
      color: GREY_TEE,
    });
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("still passes when the prompt vote is spread but the pixels agree", () => {
    // Spread mass is not a refusal: real reads split across paraphrases, and
    // the grey garment with its dark collar is what the rule is looking for.
    const decision = evaluateUniformDecision({
      probs: [0.22, 0.18, 0.15, 0.3, 0.05, 0.05, 0.05],
      positiveIdx: [0, 1, 2],
      color: GREY,
    });
    expect(decision.bestNegative).toBeLessThan(0.45);
    expect(decision.ok).toBe(true);
  });

  it("passes when the prompts agree and the collar is there", () => {
    const decision = evaluateUniformDecision({
      probs: [0.8, 0.1, 0.05, 0.0167, 0.0167, 0.0166],
      positiveIdx: [0, 1, 2],
      color: GREY,
    });
    expect(decision.meanPositive).toBeGreaterThan(0.3);
    expect(decision.reason).toBe("pass");
  });

  it("reports the colour failure first: the pixels are the reliable finding", () => {
    const decision = evaluateUniformDecision({
      probs: [0.35, 0.05, 0.5, 0.05, 0.05],
      positiveIdx: POSITIVE_IDX,
      color: { neutralFraction: 0, meanSaturation: 1, meanLuma: 0.6, darkTrimFraction: 0 },
    });
    expect(decision.reason).toBe("colour");
  });
});

// The embeddings are precomputed for these exact strings, so a prompt edit
// without regenerating them silently changes what the gate accepts.
describe("uniform_prompts.json", () => {
  const file = JSON.parse(
    readFileSync(join(process.cwd(), "public/models/uniform_prompts.json"), "utf8"),
  ) as { prompts: string[]; positive: number[]; embeddings: number[][] };

  it("has one embedding per prompt", () => {
    expect(file.embeddings).toHaveLength(file.prompts.length);
    for (const embedding of file.embeddings) expect(embedding).toHaveLength(512);
  });

  it("points every positive index at a real prompt", () => {
    expect(file.positive.length).toBeGreaterThan(0);
    for (const index of file.positive) {
      expect(file.prompts[index]).toBeTypeOf("string");
    }
  });

  it("describes the grey polo and asks for no logo", () => {
    const positives = file.positive.map((i) => file.prompts[i].toLowerCase());
    expect(positives.some((p) => p.includes("grey"))).toBe(true);
    expect(positives.some((p) => p.includes("logo"))).toBe(false);
  });

  it("keeps coloured polos as explicit negatives", () => {
    const negatives = file.prompts
      .filter((_, i) => !file.positive.includes(i))
      .map((p) => p.toLowerCase());
    expect(negatives.some((p) => p.includes("yellow"))).toBe(true);
    expect(negatives.some((p) => p.includes("white polo"))).toBe(true);
    expect(negatives.some((p) => p.includes("t-shirt"))).toBe(true);
  });
});
