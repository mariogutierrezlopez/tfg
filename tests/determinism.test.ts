import { describe, expect, it } from "vitest";
import { TelemetryRecorder } from "../src/core/analysis/telemetry";
import { DriverRegistry } from "../src/core/drivers/registry";
import { normalizeSeed } from "../src/core/random";
import { Engine } from "../src/state/engine";
import { gallery, run } from "./helpers";

const SECONDS = 30;

function batch(seed: number) {
  const w = gallery("goya", { seed });
  const telemetry = new TelemetryRecorder();
  telemetry.record(w);
  run(w, SECONDS, () => telemetry.record(w));
  return telemetry.toCsv();
}

/** Reproduce como el navegador, a los FPS y la velocidad indicados. */
async function playback(seed: number, fps: (frame: number) => number, speed: number) {
  const { network, scenario } = gallery("goya", { seed });
  const engine = new Engine();
  engine.load(network, scenario, new DriverRegistry());
  engine.speed = speed;
  engine.playing = true;
  engine.maxTime = SECONDS;
  for (let i = 0, now = 0; engine.world!.time < SECONDS - 1e-6; i++) {
    now += 1000 / fps(i);
    engine.frame(now);
    await Promise.resolve();
  }
  return engine.telemetry.toCsv();
}

describe("determinismo", () => {
  const reference = batch(7);

  it("la misma semilla da la misma telemetría, byte a byte", () => {
    expect(batch(7)).toBe(reference);
  });

  it("otra semilla da otro tráfico", () => {
    expect(batch(8)).not.toBe(reference);
  });

  it.each([
    ["60 FPS a 1x", () => 60, 1], ["144 FPS a 8x", () => 144, 8], ["FPS irregulares a 4x", (i: number) => [17, 60, 9, 120][i % 4], 4],
  ] as const)("%s da lo mismo que sin renderizar", async (_, fps, speed) => {
    expect(await playback(7, fps, speed)).toBe(reference);
  });

  it("normaliza semillas imposibles", () => {
    expect([normalizeSeed("12"), normalizeSeed(-4), normalizeSeed("x"), normalizeSeed(1e12), normalizeSeed(3.9)]).toEqual([12, 1, 1, 4_294_967_295, 3]);
  });
});
