import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runBenchmark } from "../src/core/analysis/benchmark";
import { TelemetryRecorder } from "../src/core/analysis/telemetry";
import { DriverRegistry } from "../src/core/drivers/registry";
import { parseLegacyCsv, parseScenario } from "../src/core/scenario/io";
import { gallery, readJson, run } from "./helpers";

describe("escenarios", () => {
  it("un escenario guardado se abre igual", () => {
    const s = parseScenario(readJson("public/scenarios/goya.json"));
    expect(parseScenario(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("rechaza ficheros incorrectos y redes externas", () => {
    const s = readJson("public/scenarios/goya.json");
    expect(() => parseScenario({})).toThrow(/format/);
    expect(() => parseScenario({ ...s, network: { url: "https://ejemplo.com/x.json" } })).toThrow(/no permitida/);
    expect(() => parseScenario({ ...s, vehicles: [{ ...s.vehicles[0], origin: [500, 0] }] })).toThrow(/origen/);
    expect(() => parseScenario({ ...s, vehicles: [s.vehicles[0], s.vehicles[0]] })).toThrow(/mismo/);
  });

  it("importa el CSV de la versión anterior", () => {
    const { vehicles, bbox } = parseLegacyCsv(readFileSync(new URL("../examples/escenario1.csv", import.meta.url), "utf8"));
    expect(vehicles).toHaveLength(3);
    expect(vehicles[0]).toMatchObject({ name: "Coche principal", origin: [-3.835383, 40.424581] });
    expect(bbox[0]).toBeLessThan(40.4228);
  });
});

it("la telemetría sale en CSV y neutraliza fórmulas", () => {
  const w = gallery("rotonda-upm");
  const telemetry = new TelemetryRecorder();
  const { vehicles } = w.scenario;
  Object.assign(w.vehicles.find((v) => v.id === vehicles[0].id)!, { name: '=1+"2"' });
  run(w, 5, () => telemetry.record(w));
  const lines = telemetry.toCsv(1).split("\n");
  expect(lines[0]).toMatch(/^time,id,name,driver,lat,lng,speedKmh/);
  expect(lines).toHaveLength(1 + 3 * 5);
  expect(telemetry.toCsv()).toContain(`"'=1+""2"""`);
});

it("la comparación usa las mismas condiciones para todos", async () => {
  const w = gallery("rotonda-upm");
  const results = await runBenchmark(w.network, w.scenario, new DriverRegistry(), {
    vehicleId: "v1", drivers: ["normative", "cautious", "normative"], seeds: [1, 2], maxTime: 200,
  });
  const [a, b] = results.filter((r) => r.driver === "normative");
  expect(a).toEqual(b);
  expect(a).toMatchObject({ completed: 2, runs: 2, collisions: 0, infractions: 0 });
});
