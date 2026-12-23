import { expect, it } from "vitest";
import { OBSERVATION_V1 } from "../src/core/drivers/observation";
import { clamp } from "../src/core/geometry/vector";
import { readJson } from "./helpers";

// El fichero lo escribe ml/tests/make_fixture.py: Python y el navegador deben ver lo mismo.
it("la observación coincide con la del entrenamiento en Python", () => {
  const { features, samples } = readJson("tests/fixtures/observation-v1.json") as {
    features: [string, number][]; samples: { physical: Record<string, number>; vector: number[] }[];
  };
  expect(OBSERVATION_V1.map((f) => [f.name, f.scale])).toEqual(features);
  for (const { physical, vector } of samples) {
    const ours = OBSERVATION_V1.map((f) => Math.fround(clamp(physical[f.name] / f.scale, -1, 1)));
    ours.forEach((x, i) => expect(x).toBeCloseTo(vector[i], 6));
  }
});
