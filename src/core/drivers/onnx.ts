import type * as Ort from "onnxruntime-web";
import { clamp } from "../geometry/vector";
import { OBSERVATION_V1, toHighwayKinematics, toVector } from "./observation";
import type { Action, Driver, DriverContext } from "./types";

/** Ficha que acompaña a una red. Si no se aporta, se deduce de las dimensiones. */
export interface OnnxManifest {
  format: "tfg-sim/onnx@1";
  name: string;
  description?: string;
  observation: "tfg-sim/obs@1" | "highway-env/kinematics";
  /**
   * continuous: [aceleración, cambio de carril opcional], ambos en [-1, 1].
   * highway-env/discrete-meta: 5 valores Q (LANE_LEFT, IDLE, LANE_RIGHT, FASTER, SLOWER).
   */
  action: "continuous" | "highway-env/discrete-meta";
  /** Aceleración que corresponde a ±1, m/s². */
  accelerationRange?: [number, number];
  /** Velocidades objetivo de FASTER/SLOWER, m/s. */
  targetSpeeds?: number[];
}

export function parseManifest(json: unknown): OnnxManifest {
  const m = json as Partial<OnnxManifest> | null;
  if (m?.format !== "tfg-sim/onnx@1") throw new Error("La ficha debe tener format: «tfg-sim/onnx@1».");
  if (m.observation !== "tfg-sim/obs@1" && m.observation !== "highway-env/kinematics") {
    throw new Error(`Observación desconocida: «${m.observation}».`);
  }
  if (m.action !== "continuous" && m.action !== "highway-env/discrete-meta") {
    throw new Error(`Acción desconocida: «${m.action}».`);
  }
  return { ...m, name: m.name ?? "Red neuronal" } as OnnxManifest;
}

const HIGHWAY_ROWS = 5;

/** Sesión compartida: agrupa en un solo lote las consultas de todos los vehículos. */
export class OnnxModel {
  private queue: { input: Float32Array; resolve: (v: Float32Array) => void; reject: (e: unknown) => void }[] = [];
  private running: Promise<void> = Promise.resolve();
  private batchable = true;

  private constructor(
    private readonly ort: typeof Ort,
    private readonly session: Ort.InferenceSession,
    readonly manifest: OnnxManifest,
    readonly outputs: number,
    private readonly shape: number[],
  ) {}

  static async load(ort: typeof Ort, bytes: Uint8Array, manifest?: OnnxManifest, name = "Red neuronal"): Promise<OnnxModel> {
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    const candidates: OnnxManifest["observation"][] = manifest
      ? [manifest.observation]
      : ["tfg-sim/obs@1", "highway-env/kinematics"];
    const failures: string[] = [];
    for (const observation of candidates) {
      const shapes = observation === "tfg-sim/obs@1"
        ? [[OBSERVATION_V1.length]]
        : [[HIGHWAY_ROWS, 5], [HIGHWAY_ROWS * 5]];
      for (const shape of shapes) {
        const size = shape.reduce((a, b) => a * b, 1);
        try {
          const out = await session.run({
            [session.inputNames[0]]: new ort.Tensor("float32", new Float32Array(size), [1, ...shape]),
          });
          const outputs = (out[session.outputNames[0]].data as Float32Array).length;
          const resolved: OnnxManifest = manifest ?? {
            format: "tfg-sim/onnx@1", name, observation,
            action: outputs === 5 ? "highway-env/discrete-meta" : "continuous",
          };
          const expected = resolved.action === "continuous" ? outputs === 1 || outputs === 2 : outputs === 5;
          if (!expected) throw new Error(`la salida tiene ${outputs} valores y no encaja con «${resolved.action}»`);
          return new OnnxModel(ort, session, resolved, outputs, shape);
        } catch (e) {
          failures.push(`entrada [1, ${shape.join(", ")}]: ${e instanceof Error ? e.message.slice(0, 160) : e}`);
        }
      }
    }
    throw new Error(`La red no acepta ninguna observación conocida.\n${failures.join("\n")}`);
  }

  infer(input: Float32Array): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      this.queue.push({ input, resolve, reject });
      if (this.queue.length === 1) {
        queueMicrotask(() => {
          const batch = this.queue;
          this.queue = [];
          this.running = this.running.then(() => this.flush(batch));
        });
      }
    });
  }

  private async flush(batch: typeof this.queue) {
    const size = batch[0].input.length;
    const run = async (items: typeof batch) => {
      const data = new Float32Array(items.length * size);
      items.forEach((item, i) => data.set(item.input, i * size));
      const out = await this.session.run({
        [this.session.inputNames[0]]: new this.ort.Tensor("float32", data, [items.length, ...this.shape]),
      });
      const values = out[this.session.outputNames[0]].data as Float32Array;
      items.forEach((item, i) => item.resolve(values.slice(i * this.outputs, (i + 1) * this.outputs)));
    };
    try {
      if (this.batchable && batch.length > 1) {
        try {
          return await run(batch);
        } catch {
          this.batchable = false; // Exportada con lote fijo de 1.
        }
      }
      for (const item of batch) await run([item]);
    } catch (e) {
      batch.forEach((item) => item.reject(e));
    }
  }
}

const META = ["LANE_LEFT", "IDLE", "LANE_RIGHT", "FASTER", "SLOWER"] as const;
const DEFAULT_TARGETS = [0, 2.5, 5, 7.5, 10, 12.5, 15, 20, 25, 30];

export class OnnxDriver implements Driver {
  private target = -1;
  private sinceMeta = Infinity;
  private pending: -1 | 0 | 1 = 0;
  private label = "";

  constructor(private readonly model: OnnxModel) {}

  async decide(ctx: DriverContext): Promise<Action> {
    const { manifest } = this.model;
    const o = ctx.observation;
    const encode = () => (manifest.observation === "tfg-sim/obs@1" ? toVector(o) : toHighwayKinematics(o, HIGHWAY_ROWS));
    if (manifest.action === "continuous") {
      const out = await this.model.infer(encode());
      const a = decodeAcceleration(out[0], manifest.accelerationRange);
      const lane = out.length > 1 ? ((out[1] > 0.5 ? 1 : out[1] < -0.5 ? -1 : 0) as -1 | 0 | 1) : undefined;
      return { acceleration: a, laneChange: lane, reason: `Red: ${a.toFixed(1).replace(".", ",")} m/s²` };
    }

    // highway-env decide una vez por segundo y sigue la velocidad objetivo entre medias.
    const speeds = manifest.targetSpeeds ?? DEFAULT_TARGETS;
    if (this.target < 0) this.target = nearestIndex(speeds, o.speed);
    this.sinceMeta += ctx.dt;
    this.pending = 0;
    if (this.sinceMeta >= 1) {
      this.sinceMeta = 0;
      const q = await this.model.infer(encode());
      const meta = META[q.indexOf(Math.max(...q))];
      if (meta === "FASTER") this.target = Math.min(speeds.length - 1, this.target + 1);
      if (meta === "SLOWER") this.target = Math.max(0, this.target - 1);
      this.pending = meta === "LANE_LEFT" ? 1 : meta === "LANE_RIGHT" ? -1 : 0;
      this.label = meta;
    }
    const goal = Math.min(speeds[this.target], o.recommendedSpeed);
    return {
      acceleration: clamp((goal - o.speed) / 0.6, -5, 3),
      laneChange: this.pending,
      reason: `Red: ${this.label} → ${Math.round(goal * 3.6)} km/h`,
    };
  }
}

export function decodeAcceleration(x: number, [lo, hi]: [number, number] = [-5, 3]): number {
  if (!Number.isFinite(x)) return 0;
  return x >= 0 ? Math.min(x, 1) * hi : Math.min(-x, 1) * lo;
}

const nearestIndex = (values: number[], x: number) =>
  values.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(values[best] - x) ? i : best), 0);
