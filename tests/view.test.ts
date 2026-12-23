import { Frustum, Vector3 } from "three";
import { build, type Rollup } from "vite";
import { describe, expect, it } from "vitest";
import { DriverRegistry } from "../src/core/drivers/registry";
import { buildScene } from "../src/core/scene/scene";
import type { Surroundings } from "../src/core/scene/surroundings";
import { SensorSuite } from "../src/core/sensors/capture";
import { defaultSensors } from "../src/core/sensors/config";
import { Overlay } from "../src/map/overlay";
import { engine } from "../src/state/engine";
import { Stage } from "../src/view3d/stage";
import { gallery, readJson } from "./helpers";
import { TelemetryRecorder } from "../src/core/analysis/telemetry";

const SECONDS = 25;

/** Reproduce Goya a 60 FPS haciendo en cada fotograma lo que hace una vista. */
async function play(view: () => void) {
  const { network, scenario } = gallery("goya", { seed: 11 });
  engine.load(network, scenario, new DriverRegistry());
  engine.playing = true;
  engine.maxTime = SECONDS;
  for (let now = 0; engine.world!.time < SECONDS - 1e-6; ) {
    engine.frame((now += 1000 / 60));
    view();
    await Promise.resolve();
  }
  return engine.telemetry.toCsv();
}

function headless() {
  const w = gallery("goya", { seed: 11 });
  const telemetry = new TelemetryRecorder();
  telemetry.record(w);
  while (w.time < SECONDS - 1e-6) {
    void w.tick();
    telemetry.record(w);
  }
  return telemetry.toCsv();
}

/** Lienzo que acepta cualquier orden de dibujo y no pinta nada. */
function fakeMap() {
  const context: unknown = new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 1 }) : () => context), set: () => true });
  const canvas = { style: {}, getContext: () => context, remove() {}, clientWidth: 800, clientHeight: 600 };
  const box = { appendChild() {}, append() {}, insertBefore() {}, clientWidth: 800, clientHeight: 600, ownerDocument: { createElement: () => canvas } };
  return { canvas, box };
}

describe("la vista no cambia la simulación", () => {
  const reference = headless();

  it("en 2D sale lo mismo que sin interfaz", async () => {
    const { canvas, box } = fakeMap();
    const globals = globalThis as Record<string, unknown>;
    const fakes = {
      document: { createElement: () => canvas }, devicePixelRatio: 1,
      ResizeObserver: class { observe() {} disconnect() {} },
    };
    Object.assign(globals, fakes);
    try {
      const map = {
        getContainer: () => box, getCanvasContainer: () => box, getCanvas: () => canvas, getZoom: () => 17, getBearing: () => 0,
        getCenter: () => ({ lng: -3.677, lat: 40.424 }), project: () => ({ x: 400, y: 300 }), on() {}, off() {},
      };
      const overlay = new Overlay(map as never);
      expect(await play(() => overlay.draw())).toBe(reference);
    } finally {
      for (const k of Object.keys(fakes)) delete globals[k];
    }
  });

  it("en 3D, con cámara, lidar y cajas encendidos, también", async () => {
    const { network } = gallery("goya");
    const fixed = buildScene(network, readJson("public/surroundings/goya.json") as Surroundings);
    const [stage, suite] = [new Stage(network, fixed), new SensorSuite(fixed)];
    const detail = { near: 70, far: 2000, facade: true, shadows: true };
    let frame = 0;
    let points = 0;
    expect(await play(() => {
      const world = engine.world!;
      const v = world.vehicles[0];
      stage.sync({ eye: new Vector3(0, 0, 50), frustum: new Frustum(), detail });
      stage.syncHelpers(v?.id ?? null, true, () => []);
      if (!v || frame++ % 30) return;
      points += suite.lidar(world, v, defaultSensors(v.model.id)).count;
      suite.boxes(world, v, defaultSensors(v.model.id));
    })).toBe(reference);
    expect(points).toBeGreaterThan(10_000);
  });
});

it("el modo 2D no carga el código del 3D", async () => {
  const { output } = (await build({ logLevel: "silent", build: { write: false } })) as Rollup.RollupOutput;
  const chunks = output.filter((o) => o.type === "chunk");
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  // Todo lo que llega con la primera carga: la entrada y lo que importa sin esperar.
  const initial = new Set<string>();
  const visit = (name: string) => {
    if (initial.has(name)) return;
    initial.add(name);
    byName.get(name)?.imports.forEach(visit);
  };
  chunks.filter((c) => c.isEntry).forEach((c) => visit(c.fileName));
  const modules = (names: Iterable<string>) => [...names].flatMap((n) => byName.get(n)?.moduleIds ?? []);
  const is3d = (id: string) => id.includes("/node_modules/three/") || id.includes("/src/view3d/");
  expect(modules(initial).filter(is3d)).toEqual([]);
  expect(modules(byName.keys()).some(is3d)).toBe(true);
});
