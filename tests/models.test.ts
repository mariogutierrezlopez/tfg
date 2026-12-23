import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as ort from "onnxruntime-web/wasm";
import { highwayEnvAcceleration } from "../src/core/drivers/highwayEnv";
import { toHighwayKinematics, toVector, OBSERVATION_V1 } from "../src/core/drivers/observation";
import { OnnxModel, parseManifest } from "../src/core/drivers/onnx";
import { DriverRegistry, onnxDefinition, treeDefinition } from "../src/core/drivers/registry";
import { evaluateTree, parseTree } from "../src/core/drivers/tree";
import { parseScenario } from "../src/core/scenario/io";
import { gallery, observation, readJson } from "./helpers";

/** Los vehículos de un escenario, todos con el mismo modelo. */
const drivenBy = (id: string, driver: string) => ({
  vehicles: parseScenario(readJson(`public/scenarios/${id}.json`)).vehicles.map((v) => ({ ...v, driver })),
});
const file = (path: string) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));

// En Node el motor no puede descargarse su WebAssembly: se le entrega ya leído.
ort.env.wasm.wasmBinary = file("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm").buffer;
ort.env.wasm.numThreads = 1;

describe("paridad con la librería highway-env", () => {
  const fixtures = readJson("tests/fixtures/highway-env.json");

  it("la aceleración IDM coincide", () => {
    for (const c of fixtures.acceleration) {
      const front = c.distance === undefined ? undefined : { distance: c.distance, speed: c.frontSpeed };
      const a = Math.max(-6, Math.min(6, highwayEnvAcceleration(c.speed, c.target, front)));
      expect(a).toBeCloseTo(Math.max(-6, Math.min(6, c.expected)), 5);
    }
  });

  it("la observación Kinematics coincide", () => {
    const W = 3.3;
    for (const c of fixtures.kinematics) {
      const out = toHighwayKinematics(observation({
        speed: c.speed, laneCount: c.lanes, laneIndex: c.lanes - 1 - c.lane, roadOffset: c.lane * W,
        nearby: c.others.map((o: { x: number; lane: number; speed: number }) => ({ x: o.x, y: (o.lane - c.lane) * W, vx: o.speed - c.speed, vy: 0 })),
      }));
      c.expected.flat().forEach((v: number, i: number) => expect(out[i]).toBeCloseTo(v, 4));
    }
  });
});

describe("árboles de decisión", () => {
  it.each([1, 2, 3, 4])("carga y ejecuta el árbol original %i", (n) => {
    const tree = parseTree(readJson(`examples/arboles/rules${n === 1 ? "" : n}.json`), "original");
    expect(tree.scope).toBe("roundabout");
    const registry = new DriverRegistry();
    registry.add(treeDefinition("arbol", tree));
    const w = gallery("rotonda-upm", drivenBy("rotonda-upm", "arbol"), registry);
    while (w.time < 150 && !w.done) void w.tick();
    expect(w.finished.filter((v) => v.arrived)).toHaveLength(3);
    expect(w.finished.every((v) => v.stats.infractions === 0)).toBe(true);
  });

  it("evalúa las condiciones", () => {
    const { root } = parseTree({ condition: { feature: "Speed-V RND", operator: ">", value: 30 }, true: { action: "GD" }, false: { action: "GO_AHEAD" } });
    expect(evaluateTree(root, observation({ speed: 10 })).action).toBe("GD");
    expect(evaluateTree(root, observation({ speed: 5 })).action).toBe("GO_AHEAD");
  });

  it("explica qué está mal", () => {
    expect(() => parseTree({ action: "VOLAR" })).toThrow(/VOLAR/);
    expect(() => parseTree({ condition: { feature: "altura", operator: ">", value: 1 } })).toThrow(/altura/);
    expect(() => parseTree({ condition: { feature: "speed", operator: ">", value: 1 }, true: { action: "GD" } })).not.toThrow();
    expect(() => parseTree({ format: "tfg-sim/tree@1", root: { condition: { feature: "speed", operator: ">", value: 1 }, true: { action: "GD" } } }))
      .toThrow(/root.false/);
  });
});

describe("redes ONNX", () => {
  it("la red de ejemplo conduce por Goya sin infracciones con supervisor", async () => {
    const model = await OnnxModel.load(ort, file("public/models/red-ejemplo.onnx"), parseManifest(readJson("public/models/red-ejemplo.json")));
    expect(model.outputs).toBe(2);
    const registry = new DriverRegistry();
    registry.add(onnxDefinition("red", model));
    const w = gallery("goya", drivenBy("goya", "red"), registry);
    while (w.time < 600 && !w.done) await w.tick();
    expect(w.finished.map((v) => v.arrived)).toEqual([true, true, true]);
    expect(w.finished.reduce((n, v) => n + v.stats.infractions, 0)).toBe(0);
  });

  it("el agente RL conduce entre el tráfico de Goya sin choques con supervisor", async () => {
    const model = await OnnxModel.load(ort, file("public/models/agente-rl.onnx"), parseManifest(readJson("public/models/agente-rl.json")));
    const registry = new DriverRegistry();
    registry.add(onnxDefinition("agente-rl", model));
    const w = gallery("goya", { ...drivenBy("goya", "agente-rl"), traffic: { flow: 900, driver: "agente-rl", maxVehicles: 60 } }, registry);
    while (w.time < 120) await w.tick();
    expect(w.events.filter((e) => e.kind === "collision")).toEqual([]);
    // No basta con no chocar: parado tampoco chocaría.
    expect(w.monitor.metrics().meanSpeedKmh).toBeGreaterThan(14);
  });

  it("rechaza fichas incorrectas", () => {
    expect(() => parseManifest({ format: "otro" })).toThrow(/format/);
    expect(() => parseManifest({ format: "tfg-sim/onnx@1", observation: "x" })).toThrow(/Observación/);
  });

  it("el vector de observación está acotado y tiene tamaño fijo", () => {
    const v = toVector(observation({ speed: 500 }));
    expect(v).toHaveLength(OBSERVATION_V1.length);
    expect(OBSERVATION_V1).toHaveLength(32);
    expect(Math.max(...v.map(Math.abs))).toBeLessThanOrEqual(1);
  });
});
