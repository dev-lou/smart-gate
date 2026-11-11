import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  evaluateUniformDecision,
  garmentColorStats,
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

const GREY: GarmentColorStats = { neutralFraction: 1, meanSaturation: 0, meanLuma: 0.5 };

// The prescribed uniform is a light grey polo and the grey varies between
// uniforms, so the guard must key on "no colour", never on one shade.
describe("garmentColorStats", () => {
  it("accepts the light grey polo", () => {
    const stats = garmentColorStats(solid(200, 202, 205, 64));
    expect(stats.neutralFraction).toBeCloseTo(1, 5);
    expect(isNeutralGarment(stats)).toBe(true);
  });

  it("accepts a darker grey polo just as readily", () => {
    const stats = garmentColorStats(solid(112, 112, 115, 64));
    expect(stats.neutralFraction).toBeCloseTo(1, 5);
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

  it("skips pixels too dark to judge instead of counting them as fabric", () => {
    const stats = garmentColorStats(solid(0, 0, 0, 16));
    expect(stats.neutralFraction).toBe(0);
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

  it("does not let two mediocre positives add up to a pass", () => {
    // The old rule summed both: 0.32 + 0.32 = 0.64 cleared 0.60 even though no
    // single prompt was confident. The best-single rule refuses it.
    const decision = evaluateUniformDecision({
      probs: [0.32, 0.32, 0.09, 0.09, 0.09, 0.09],
      positiveIdx: POSITIVE_IDX,
      color: GREY,
    });
    expect(decision.confidence).toBeCloseTo(0.32, 5);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("refuses a thin lead even when the winning prompt clears the threshold", () => {
    // Defence in depth: with a peaked softmax these two numbers cannot both be
    // that high, so this exercises the margin guard directly rather than a
    // distribution worth seeing in the field. It must still refuse.
    const decision = evaluateUniformDecision({
      probs: [0.61, 0.01, 0.55, 0.01, 0.01],
      positiveIdx: POSITIVE_IDX,
      color: GREY,
    });
    expect(decision.confidence).toBeCloseTo(0.61, 5);
    expect(decision.ok).toBe(false);
    expect(decision.reason).toBe("garment");
  });

  it("refuses when the uniform prompts split the vote between them", () => {
    // Three uniform prompts at 0.2 each sum to 0.6 — the old rule counted that
    // as a pass. Split mass is not confidence.
    const decision = evaluateUniformDecision({
      probs: [0.2, 0.2, 0.2, 0.3, 0.05, 0.05],
      positiveIdx: [0, 1, 2],
      color: GREY,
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

  it("reports a garment failure before a colour failure", () => {
    const decision = evaluateUniformDecision({
      probs: [0.35, 0.05, 0.5, 0.05, 0.05],
      positiveIdx: POSITIVE_IDX,
      color: { neutralFraction: 0, meanSaturation: 1, meanLuma: 0.6 },
    });
    expect(decision.reason).toBe("garment");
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
  });
});
