import { TelemetryRecorder } from "../core/analysis/telemetry";
import type { DriverRegistry } from "../core/drivers/registry";
import { lerp, wrapAngle } from "../core/geometry/vector";
import type { RoadNetwork } from "../core/network/types";
import type { Scenario } from "../core/scenario/types";
import type { SimVehicle } from "../core/simulation/vehicle";
import { VulnerableTraffic, type VulnerableUser } from "../core/simulation/vulnerable";
import { DECISION_DT, World } from "../core/simulation/world";

export interface Pose {
  x: number;
  y: number;
  heading: number;
}

/** Tiempo de cálculo permitido por fotograma, ms. */
const FRAME_BUDGET = 12;

/**
 * Hace avanzar el mundo al ritmo del reloj real y suaviza el dibujo entre dos
 * decisiones. Vive fuera de React: la interfaz solo lee instantáneas.
 */
export class Engine {
  world: World | null = null;
  telemetry = new TelemetryRecorder();
  playing = false;
  speed = 1;
  /** Instante en el que se detiene sola, s. */
  maxTime = Infinity;
  onTick: () => void = () => {};
  onError: (e: unknown) => void = () => {};

  private previous = new Map<string, Pose>();
  private accumulator = 0;
  private lastFrame = 0;
  private busy = false;
  generation = 0;

  load(network: RoadNetwork, scenario: Scenario, registry: DriverRegistry) {
    this.generation++;
    this.busy = false;
    this.world = new World(network, scenario, registry);
    this.telemetry = new TelemetryRecorder();
    this.telemetry.record(this.world);
    this.previous.clear();
    this.accumulator = 0;
    this.onTick();
  }

  /** Se llama en cada fotograma del navegador. */
  frame(now: number) {
    const elapsed = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (!this.playing || !this.world || this.busy) return;
    this.accumulator += elapsed * this.speed;
    void this.pump(now);
  }

  private async pump(start: number) {
    const generation = this.generation;
    this.busy = true;
    try {
      while (this.accumulator >= DECISION_DT && this.playing) {
        if (this.world!.time >= this.maxTime - 1e-6) break;
        const pending = this.tick();
        if (pending) await pending;
        if (generation !== this.generation) return;
        this.accumulator -= DECISION_DT;
        if (performance.now() - start > FRAME_BUDGET) {
          this.accumulator = Math.min(this.accumulator, DECISION_DT);
          break;
        }
      }
    } catch (e) {
      if (generation === this.generation) {
        this.playing = false;
        this.onError(e);
      }
    }
    if (generation === this.generation) this.busy = false;
  }

  private tick(): Promise<void> | void {
    const world = this.world!;
    const before = new Map(world.vehicles.map((v) => [v.id, { x: v.body.x, y: v.body.y, heading: v.body.heading }]));
    const finish = () => {
      this.previous = before;
      if (world !== this.world) return;
      this.telemetry.record(world);
      this.onTick();
    };
    const r = world.tick();
    if (r instanceof Promise) return r.then(finish);
    finish();
  }

  /** Avanza una sola decisión con la simulación en pausa. */
  async step() {
    if (!this.world || this.busy || this.playing) return;
    const generation = this.generation;
    this.busy = true;
    try {
      await this.tick();
    } catch (e) {
      this.onError(e);
    }
    if (generation === this.generation) {
      this.accumulator = DECISION_DT;
      this.busy = false;
    }
  }

  /** Peatones y ciclistas, con la posición suavizada. */
  vulnerable() {
    const t = Math.min(1, this.accumulator / DECISION_DT);
    return (this.world?.vulnerable.users ?? []).map((user) => ({ user, pose: VulnerableTraffic.pose(user, t) }));
  }

  vulnerablePose(user: VulnerableUser): Pose {
    return VulnerableTraffic.pose(user, Math.min(1, this.accumulator / DECISION_DT));
  }

  /** Posición suavizada para dibujar. */
  pose(v: SimVehicle): Pose {
    const p = this.previous.get(v.id);
    if (!p) return v.body;
    const t = Math.min(1, this.accumulator / DECISION_DT);
    return {
      x: lerp(p.x, v.body.x, t), y: lerp(p.y, v.body.y, t),
      heading: p.heading + wrapAngle(v.body.heading - p.heading) * t,
    };
  }
}

export const engine = new Engine();
