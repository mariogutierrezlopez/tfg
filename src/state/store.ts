import { create } from "zustand";
import { runBenchmark, type BenchmarkResult } from "../core/analysis/benchmark";
import { BUILTIN_DRIVERS, DriverRegistry } from "../core/drivers/registry";
import type { DriverDefinition } from "../core/drivers/types";
import type { LngLat } from "../core/geometry/vector";
import { buildNetwork } from "../core/network/build";
import type { OsmExtract } from "../core/network/osm";
import { routeBetween } from "../core/network/routing";
import type { ControlKind, RoadNetwork, SignalTiming } from "../core/network/types";
import { VEHICLE_COLORS } from "../core/scenario/io";
import type { Scenario, VehicleSpec } from "../core/scenario/types";
import { agentDefinition } from "../data/agent";
import { forgetModel, importModels, restoreModels } from "../data/models";
import { runBatch as runBatchJobs } from "../data/batch";
import type { BatchRun, BatchSettings } from "../core/analysis/batch";
import { detectorAt } from "../core/simulation/monitor";
import type { Bbox } from "../data/overpass";
import { loadGallery, loadScenario, resolveNetwork, scenarioFromArea, scenarioFromFile, type GalleryItem } from "../data/scenarios";
import { storage } from "../data/storage";
import { download, slug } from "../data/download";
import { viewRef } from "../map/viewRef";
import { engine } from "./engine";
import type { SensorConfig } from "../core/sensors/config";
import { configOf, DEFAULT_SENSORS, type SensorsState } from "./sensors";
import { DEFAULT_VIEW, type CameraMode, type ViewState } from "./view";

export type Tab = "scenario" | "models" | "metrics" | "compare" | "log";
export type Selection = { kind: "vehicle"; id: string } | { kind: "approach"; edgeId: string } | null;
export type Tool = { kind: "select" } | { kind: "add-vehicle"; origin: LngLat | null } | { kind: "add-detector" };

export interface Benchmark {
  running: boolean;
  progress: number;
  results: BenchmarkResult[];
  vehicleId: string | null;
  vehicleName: string;
  runs: number;
}

/** Comparación de modelos sobre todo el tráfico. */
export interface Batch {
  running: boolean;
  progress: number;
  runs: BatchRun[];
  settings: BatchSettings | null;
  /** Con qué se midió, por si el escenario cambia después. */
  scenario: { name: string; flow: number; weather: string; seed: number } | null;
  names: Record<string, string>;
}

export interface AppState {
  scenario: Scenario | null;
  network: RoadNetwork | null;
  gallery: GalleryItem[];
  drivers: DriverDefinition[];
  /** Texto de la operación en curso, o null. */
  busy: string | null;
  notice: { text: string; tone: "info" | "error"; id: number } | null;
  tab: Tab;
  selection: Selection;
  tool: Tool;
  follow: boolean;
  playing: boolean;
  speed: number;
  /** Cambia unas pocas veces por segundo para refrescar los datos en vivo. */
  tick: number;
  benchmark: Benchmark;
  batch: Batch;
  view: ViewState;
  sensors: SensorsState;
  /** Grabación de sensores en marcha, o null. */
  recording: { progress: number; text: string } | null;

  init(): Promise<void>;
  openScenario(id: string): Promise<void>;
  openFile(file: File): Promise<void>;
  openArea(bbox: Bbox): Promise<void>;
  /** Cambia el escenario y reinicia la simulación para que el cambio valga desde el principio. */
  update(patch: Partial<Scenario>): void;
  setControl(edgeIds: string[], kind: ControlKind | null): void;
  setTiming(controllerId: string, patch: Partial<SignalTiming>): void;
  addVehicle(origin: LngLat, destination: LngLat): void;
  addDetector(position: LngLat): void;
  updateVehicle(id: string, patch: Partial<VehicleSpec>): void;
  removeVehicle(id: string): void;
  select(selection: Selection): void;
  setTool(tool: Tool): void;
  setTab(tab: Tab): void;
  setFollow(follow: boolean): void;
  setPlaying(playing: boolean): void;
  setSensors(patch: Partial<SensorsState>): void;
  setSensorConfig(vehicleId: string, config: SensorConfig): void;
  /** Graba desde un segundo de la simulación y descarga el ZIP. */
  recordSensors(vehicleId: string, start: number, frames: number): Promise<void>;
  cancelRecording(): void;
  setView(patch: Partial<ViewState>): void;
  /** Las cámaras de coche necesitan uno: si no hay ninguno elegido, elige el primero. */
  setCamera(camera: CameraMode): void;
  setSpeed(speed: number): void;
  reset(): void;
  addModels(load: () => Promise<DriverDefinition[]>): Promise<void>;
  importModelFiles(files: File[]): Promise<void>;
  removeModel(id: string): void;
  compare(vehicleId: string, drivers: string[], runs: number): Promise<void>;
  runBatch(drivers: string[], runs: number, settings: BatchSettings): Promise<void>;
  cancelCompare(): void;
  notify(text: string, tone?: "info" | "error"): void;
}

export const registry = new DriverRegistry([...BUILTIN_DRIVERS, agentDefinition]);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_BENCHMARK: Benchmark = { running: false, progress: 0, results: [], vehicleId: null, vehicleName: "", runs: 0 };
const NO_BATCH: Batch = { running: false, progress: 0, runs: [], settings: null, scenario: null, names: {} };
const DEFAULT_SCENARIO = "goya";

export const useApp = create<AppState>((set, get) => {
  let extract: OsmExtract | null = null;
  let noticeId = 0;
  let abort: AbortController | null = null;
  let stopRecording: AbortController | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void storage.set("session", "scenario", get().scenario), 400);
  };

  const restart = () => {
    const { scenario, network } = get();
    if (!scenario || !network) return;
    engine.load(network, scenario, registry);
    set((s) => ({ tick: s.tick + 1 }));
  };

  /** Un cambio en el escenario invalida una comparación en marcha. */
  const apply = (scenario: Scenario, rebuild = false) => {
    abort?.abort();
    const network = rebuild ? buildNetwork(extract!, scenario.overrides) : get().network;
    set({ scenario, network });
    restart();
    save();
  };

  const open = async (label: string, load: () => Promise<Scenario>) => {
    set({ busy: label });
    try {
      const scenario = await load();
      const data = await resolveNetwork(scenario);
      const network = buildNetwork(data, scenario.overrides);
      if (!network.lanes.length) throw new Error("No hay calles para coches en esa zona.");
      extract = data;
      engine.playing = false;
      abort?.abort();
      set({
        scenario, network, selection: null, tool: { kind: "select" }, playing: false, follow: false,
        benchmark: NO_BENCHMARK, batch: NO_BATCH, tab: "scenario",
        // Los identificadores del tráfico se repiten de un escenario a otro.
        sensors: { ...get().sensors, configs: {} },
      });
      restart();
      save();
      const missing = engine.world!.unroutable.length;
      if (missing) get().notify(`${missing} vehículo(s) no tienen ruta posible en esta zona.`, "error");
    } catch (e) {
      get().notify(message(e), "error");
    } finally {
      set({ busy: null });
    }
  };

  const register = (definitions: DriverDefinition[]) => {
    definitions.forEach((d) => registry.add(d));
    set({ drivers: registry.list() });
  };

  return {
    scenario: null, network: null, gallery: [], drivers: registry.list(), busy: "Abriendo el simulador", notice: null,
    tab: "scenario", selection: null, tool: { kind: "select" }, follow: false, playing: false, speed: 1, tick: 0,
    benchmark: NO_BENCHMARK, batch: NO_BATCH, view: DEFAULT_VIEW,
    sensors: DEFAULT_SENSORS, recording: null,

    async init() {
      let last = 0;
      engine.onTick = () => {
        const now = performance.now();
        if (now - last < 120 && engine.playing) return;
        last = now;
        set((s) => ({ tick: s.tick + 1 }));
      };
      engine.onError = (e) => {
        set({ playing: false });
        get().notify(`La simulación se ha detenido: ${message(e)}`, "error");
      };
      register(await restoreModels());
      loadGallery().then((gallery) => set({ gallery })).catch((e) => get().notify(message(e), "error"));
      const saved = await storage.get<Scenario>("session", "scenario");
      if (saved) await open("Recuperando tu último escenario", async () => saved);
      if (!get().scenario) await open("Abriendo el escenario", () => loadScenario(DEFAULT_SCENARIO));
    },

    openScenario: (id) => open("Abriendo el escenario", () => loadScenario(id)),
    openFile: (file) => open(`Abriendo ${file.name}`, () => scenarioFromFile(file)),
    openArea: (bbox) => open("Descargando las calles de OpenStreetMap", () => scenarioFromArea(bbox)),

    update(patch) {
      const { scenario } = get();
      if (scenario) apply({ ...scenario, ...patch });
    },

    setControl(edgeIds, kind) {
      const { scenario } = get();
      if (!scenario) return;
      const controls = { ...scenario.overrides.controls };
      for (const id of edgeIds) {
        if (kind) controls[id] = kind;
        else delete controls[id];
      }
      apply({ ...scenario, overrides: { ...scenario.overrides, controls } }, true);
    },

    setTiming(controllerId, patch) {
      const { scenario } = get();
      if (!scenario) return;
      const { timings } = scenario.overrides;
      apply({
        ...scenario,
        overrides: { ...scenario.overrides, timings: { ...timings, [controllerId]: { ...timings?.[controllerId], ...patch } } },
      }, true);
    },

    addVehicle(origin, destination) {
      const { scenario, network } = get();
      if (!scenario || !network) return;
      if (!routeBetween(network, origin, destination)) {
        get().notify("No hay ninguna ruta legal entre esos dos puntos. Prueba con otro destino.", "error");
        return;
      }
      let n = scenario.vehicles.length + 1;
      while (scenario.vehicles.some((v) => v.id === `v${n}`)) n++;
      const vehicle: VehicleSpec = {
        id: `v${n}`, name: `Vehículo ${n}`, type: "car", driver: "normative", origin, destination, departAt: 0,
        supervised: true, color: VEHICLE_COLORS[(n - 1) % VEHICLE_COLORS.length],
      };
      apply({ ...scenario, vehicles: [...scenario.vehicles, vehicle] });
      set({ tool: { kind: "select" }, selection: { kind: "vehicle", id: vehicle.id } });
    },

    addDetector(position) {
      const { scenario, network } = get();
      if (!scenario || !network) return;
      const detectors = scenario.detectors ?? [];
      let n = detectors.length + 1;
      while (detectors.some((d) => d.id === `a${n}`)) n++;
      const detector = detectorAt(network, position, `a${n}`);
      if (!detector) return;
      apply({ ...scenario, detectors: [...detectors, detector] });
      set({ tool: { kind: "select" }, tab: "metrics" });
    },

    updateVehicle(id, patch) {
      const { scenario } = get();
      if (scenario) apply({ ...scenario, vehicles: scenario.vehicles.map((v) => (v.id === id ? { ...v, ...patch } : v)) });
    },

    removeVehicle(id) {
      const { scenario } = get();
      if (!scenario) return;
      apply({ ...scenario, vehicles: scenario.vehicles.filter((v) => v.id !== id) });
      set({ selection: null });
    },

    select: (selection) => set({ selection, follow: selection?.kind === "vehicle" ? get().follow : false }),
    setTool: (tool) => set({ tool }),
    setTab: (tab) => set({ tab }),
    setFollow: (follow) => set({ follow }),
    setSensors: (patch) => set((s) => ({ sensors: { ...s.sensors, ...patch } })),
    setSensorConfig: (id, config) => set((s) => ({ sensors: { ...s.sensors, configs: { ...s.sensors.configs, [id]: config } } })),
    async recordSensors(vehicleId, start, frames) {
      const { scenario, sensors, recording, setPlaying, setView, notify } = get();
      const vehicle = engine.world?.find(vehicleId);
      if (!scenario || !vehicle || recording) return;
      setPlaying(false);
      setView({ mode: "3d" });
      const controller = (stopRecording = new AbortController());
      const text = (n: number) => (n ? `Grabando ${n} de ${frames}` : "Avanzando hasta el inicio");
      set({ recording: { progress: 0, text: text(0) } });
      try {
        const parts: Uint8Array<ArrayBuffer>[] = [];
        // Si venía del 2D, la vista puede estar aún descargándose.
        for (let i = 0; i < 100 && !viewRef.current && !controller.signal.aborted; i++) await new Promise((r) => setTimeout(r, 100));
        if (!viewRef.current) throw new Error("La vista 3D no se ha podido abrir.");
        const count = await viewRef.current.record({
          scenario, registry, vehicleId, start, frames, config: configOf(sensors, vehicle),
          sink: (chunk) => parts.push(chunk as Uint8Array<ArrayBuffer>),
          pause: async (progress, n) => {
            set({ recording: { progress, text: text(n) } });
            await new Promise((r) => setTimeout(r));
            if (controller.signal.aborted) return Promise.reject(new Error("Grabación cancelada."));
            if (get().scenario !== scenario || get().view.mode !== "3d") throw new Error("Grabación cancelada: ha cambiado el escenario o la vista.");
          },
        });
        download(`sensores-${slug(scenario.name)}-${vehicleId}.zip`, parts, "application/zip");
        const megabytes = parts.reduce((s, p) => s + p.length, 0) / 1e6;
        notify(`Grabados ${count} fotogramas (${megabytes.toFixed(1).replace(".", ",")} MB).${count < frames ? " El vehículo ha salido de la zona antes de terminar." : ""}`);
      } catch (e) {
        notify(message(e), controller.signal.aborted ? "info" : "error");
      } finally {
        set({ recording: null });
      }
    },
    cancelRecording: () => stopRecording?.abort(),
    setView: (patch) => set((s) => ({ view: { ...s.view, ...patch } })),
    setCamera(camera) {
      const { selection, view } = get();
      const vehicles = engine.world?.vehicles ?? [];
      if (camera !== "free" && !(selection?.kind === "vehicle" && vehicles.some((v) => v.id === selection.id))) {
        const first = vehicles.find((v) => !v.isTraffic) ?? vehicles[0];
        if (!first) return get().notify("Todavía no hay ningún vehículo al que seguir.");
        set({ selection: { kind: "vehicle", id: first.id } });
      }
      set({ view: { ...view, camera } });
    },
    setPlaying(playing) {
      engine.playing = playing;
      set({ playing });
    },
    setSpeed(speed) {
      engine.speed = speed;
      set({ speed });
    },
    reset() {
      get().setPlaying(false);
      restart();
    },

    async addModels(load) {
      set({ busy: "Comprobando el modelo" });
      try {
        const definitions = await load();
        register(definitions);
        get().notify(`Listo: ${definitions.map((d) => d.name).join(", ")}. Asígnalo a un vehículo o compáralo.`);
      } catch (e) {
        get().notify(message(e), "error");
      } finally {
        set({ busy: null });
      }
    },
    importModelFiles: (files) => get().addModels(() => importModels(files)),

    removeModel(id) {
      registry.remove(id);
      void forgetModel(id);
      set({ drivers: registry.list() });
      const { scenario } = get();
      if (!scenario) return;
      const swap = (driver: string) => (driver === id ? "normative" : driver);
      if (scenario.traffic.driver !== id && scenario.vehicles.every((v) => v.driver !== id)) return;
      apply({
        ...scenario, traffic: { ...scenario.traffic, driver: swap(scenario.traffic.driver) },
        vehicles: scenario.vehicles.map((v) => ({ ...v, driver: swap(v.driver) })),
      });
    },

    async compare(vehicleId, drivers, runs) {
      const { scenario, network } = get();
      const vehicle = scenario?.vehicles.find((v) => v.id === vehicleId);
      if (!scenario || !network || !vehicle) return;
      get().setPlaying(false);
      abort?.abort();
      const controller = (abort = new AbortController());
      const base = { results: [], vehicleId, vehicleName: vehicle.name, runs };
      set({ benchmark: { ...base, running: true, progress: 0 } });
      try {
        const results = await runBenchmark(network, scenario, registry, {
          vehicleId, drivers, maxTime: vehicle.departAt + 600,
          seeds: Array.from({ length: runs }, (_, i) => scenario.seed + i),
          signal: controller.signal,
          pause: () => new Promise((r) => setTimeout(r)),
          onProgress: (progress) => {
            if (!controller.signal.aborted) set((s) => ({ benchmark: { ...s.benchmark, progress } }));
          },
        });
        set({ benchmark: { ...base, running: false, progress: 1, results } });
      } catch (e) {
        if (abort === controller) set({ benchmark: NO_BENCHMARK });
        if (!controller.signal.aborted) get().notify(message(e), "error");
      }
    },

    async runBatch(drivers, runs, settings) {
      const { scenario } = get();
      if (!scenario || !extract) return;
      get().setPlaying(false);
      abort?.abort();
      const controller = (abort = new AbortController());
      const base: Batch = {
        ...NO_BATCH, settings, names: Object.fromEntries(get().drivers.map((d) => [d.id, d.name])),
        scenario: { name: scenario.name, flow: scenario.traffic.flow, weather: scenario.weather, seed: scenario.seed },
      };
      set({ batch: { ...base, running: true } });
      try {
        const jobs = drivers.flatMap((driver) => Array.from({ length: runs }, (_, i) => ({ driver, seed: scenario.seed + i })));
        const results = await runBatchJobs(extract, scenario, jobs, settings, {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!controller.signal.aborted) set((s) => ({ batch: { ...s.batch, progress } }));
          },
        });
        set({ batch: { ...base, progress: 1, runs: results } });
      } catch (e) {
        if (abort === controller) set({ batch: NO_BATCH });
        if (!controller.signal.aborted) get().notify(message(e), "error");
      }
    },
    cancelCompare: () => abort?.abort(),

    notify(text, tone = "info") {
      set({ notice: { text, tone, id: ++noticeId } });
    },
  };
});
