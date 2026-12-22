import type { World } from "../simulation/world";

export interface TelemetryRow {
  time: number;
  id: string;
  name: string;
  driver: string;
  lat: number;
  lng: number;
  speedKmh: number;
  limitKmh: number;
  accel: number;
  headingDeg: number;
  lane: number;
  leaderGap: number | null;
  hold: string;
  supervised: boolean;
  intervention: boolean;
  distance: number;
}

const COLUMNS: (keyof TelemetryRow)[] = [
  "time", "id", "name", "driver", "lat", "lng", "speedKmh", "limitKmh", "accel", "headingDeg", "lane", "leaderGap",
  "hold", "supervised", "intervention", "distance",
];

/** Guarda la evolución de los vehículos del escenario a 10 Hz. */
export class TelemetryRecorder {
  private readonly rows = new Map<string, TelemetryRow[]>();
  /** 30 minutos por vehículo. */
  private static readonly LIMIT = 18_000;

  record(world: World) {
    for (const v of world.vehicles) {
      if (v.isTraffic || !v.observation) continue;
      const [lng, lat] = world.network.projection.toLngLat(v.body);
      let list = this.rows.get(v.id);
      if (!list) this.rows.set(v.id, (list = []));
      if (list.length >= TelemetryRecorder.LIMIT) continue;
      list.push({
        time: world.time, id: v.id, name: v.name, driver: v.driverId, lat, lng,
        speedKmh: v.speed * 3.6, limitKmh: v.observation.speedLimit * 3.6, accel: v.body.accel,
        headingDeg: (((90 - (v.body.heading * 180) / Math.PI) % 360) + 360) % 360,
        lane: v.observation.laneIndex, leaderGap: v.observation.leader?.gap ?? null,
        hold: v.hold?.reason ?? "", supervised: v.supervised, intervention: v.intervention, distance: v.stats.distance,
      });
    }
  }

  get(id: string): readonly TelemetryRow[] {
    return this.rows.get(id) ?? [];
  }

  get size() {
    let n = 0;
    for (const r of this.rows.values()) n += r.length;
    return n;
  }

  /** CSV con una fila cada `interval` segundos por vehículo. */
  toCsv(interval = 0.1): string {
    const step = Math.max(1, Math.round(interval / 0.1));
    const all = [...this.rows.values()].flatMap((rows) => rows.filter((_, i) => i % step === 0));
    all.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    const cell = (v: TelemetryRow[keyof TelemetryRow]) => {
      if (v === null) return "";
      if (typeof v === "number") return String(Math.round(v * 1e7) / 1e7);
      const s = String(v);
      // Un nombre que empieza por = + - @ se ejecutaría como fórmula en Excel.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [COLUMNS.join(","), ...all.map((r) => COLUMNS.map((c) => cell(r[c])).join(","))].join("\n");
  }
}
