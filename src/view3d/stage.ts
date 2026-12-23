import {
  BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  RingGeometry, Scene, ShaderMaterial, Sphere, Vector3,
} from "three";
import { Polyline } from "../core/geometry/polyline";
import type { Vec } from "../core/geometry/vector";
import type { RoadNetwork } from "../core/network/types";
import { CLASS_ID } from "../core/scene/classes";
import { signalState } from "../core/scene/controls";
import { isCyclist, vehicleLights, type StaticScene } from "../core/scene/scene";
import { BOUNDS, LIGHT, SHAPES, type ShapeId } from "../core/scene/shapes";
import { isSignCode } from "../core/scene/signs";
import type { Weather } from "../core/vehicle/types";
import type { World } from "../core/simulation/world";
import { VulnerableTraffic } from "../core/simulation/vulnerable";
import { engine } from "../state/engine";
import { driverColor } from "../state/view";
import { buildingGeometries, groundGeometry, planeGeometry, ribbonGeometry, shapeGeometry, signalLines } from "./geometry";
import { makeMaterial, PASS, rgb, shared, type Pass } from "./material";

const CLOTHES = ["#b4236b", "#2f6f9f", "#c9772b", "#4d7a4a", "#7b5aa6", "#b23b3b", "#3f4c5a", "#d0b13e"].map(rgb);
const GROUND: Record<Weather, { road: string; sidewalk: string; terrain: string; sky: string; fog: number; sun: number; snow: number }> = {
  dry: { road: "#737c86", sidewalk: "#d3d5d6", terrain: "#c9cdc2", sky: "#cfe0ee", fog: 0.0009, sun: 0.42, snow: 0 },
  rain: { road: "#4b535c", sidewalk: "#a9adb1", terrain: "#9fa59a", sky: "#aeb8c1", fog: 0.0032, sun: 0.12, snow: 0 },
  snow: { road: "#a4acb5", sidewalk: "#edf0f3", terrain: "#eceff2", sky: "#dbe1e7", fog: 0.0042, sun: 0.16, snow: 1 },
};

/** Una tanda de objetos iguales, dibujada en una sola llamada. */
class Batch {
  readonly mesh: InstancedMesh;
  private readonly lights: InstancedBufferAttribute;
  private count = 0;

  constructor(geometry: BufferGeometry, material: ShaderMaterial, private readonly capacity: number) {
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.setColorAt(0, new Color());
    this.lights = new InstancedBufferAttribute(new Float32Array(capacity), 1);
    geometry.setAttribute("iLights", this.lights);
    for (const a of [this.mesh.instanceMatrix, this.mesh.instanceColor!, this.lights]) a.setUsage(DynamicDrawUsage);
    // Ya se descarta lo que no se ve al rellenarla.
    this.mesh.frustumCulled = false;
  }

  begin() {
    this.count = 0;
  }

  add(x: number, y: number, heading: number, scale: number, color: readonly number[], lights: number) {
    if (this.count >= this.capacity) return;
    const i = this.count++;
    const [c, s] = [Math.cos(heading) * scale, Math.sin(heading) * scale];
    const m = this.mesh.instanceMatrix.array;
    m.set([c, s, 0, 0, -s, c, 0, 0, 0, 0, scale, 0, x, y, 0, 1], i * 16);
    this.mesh.instanceColor!.array.set(color, i * 3);
    this.lights.array[i] = lights;
  }

  end() {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    for (const a of [this.mesh.instanceMatrix, this.mesh.instanceColor!, this.lights]) a.needsUpdate = true;
  }
}

export interface Detail {
  /** Hasta dónde se dibuja el modelo completo y hasta dónde se dibuja algo, m. */
  near: number;
  far: number;
  facade: boolean;
  shadows: boolean;
}

export interface SyncOptions {
  /** Por defecto, la simulación que hay en pantalla. */
  world?: World;
  /** Desde dónde se mira y qué se ve. */
  eye: Vector3;
  frustum: Frustum;
  detail: Detail;
  /** Posición exacta de la última decisión, sin suavizar: la que usan los sensores. */
  exact?: boolean;
  hide?: string;
}

const SELECTION = "#1457a8";
/** Calcomanías sobre el suelo: ganan al plano del suelo, pero lo que hay encima las tapa. */
const DECAL = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -400 };

/** La escena 3D de una zona. Solo lee la simulación. */
export class Stage {
  readonly scene = new Scene();
  readonly sky = new Color();
  /** Ayudas para el usuario: los sensores no las ven. */
  readonly helpers = new Group();
  /** Terreno propio: solo hace falta cuando no hay mapa debajo. */
  private readonly terrain: Mesh;
  private readonly buildings = new Group();
  private readonly layers: Record<"sidewalk" | "road" | "cycleway" | "markings", Mesh>;
  private readonly batches = new Map<string, Batch>();
  private readonly shadows: InstancedMesh;
  private readonly lines: ReturnType<typeof signalLines> & { mesh: Mesh };
  private readonly ring: Mesh;
  private readonly route: Mesh;
  private routeKey = "";
  private readonly sphere = new Sphere();
  private readonly tones = new Map<string, readonly number[]>();

  constructor(private readonly net: RoadNetwork, private readonly fixed: StaticScene) {
    const { scene } = this;
    const flat = (geometry: BufferGeometry, cls: number, order: number) => {
      const mesh = new Mesh(geometry, makeMaterial({ cls, ground: true }));
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };
    const ground = groundGeometry(net);
    this.terrain = flat(planeGeometry(4000), CLASS_ID.unlabeled, -10);
    this.layers = {
      sidewalk: flat(ground.sidewalk, CLASS_ID.sidewalk, -9), road: flat(ground.road, CLASS_ID.road, -8),
      cycleway: flat(ground.cycleway, CLASS_ID.road, -7), markings: flat(ground.markings, CLASS_ID.road, -6),
    };
    this.tint(this.layers.cycleway, "#8fae9f");

    // El suelo se pinta por capas sin mirar la profundidad; este plano la deja escrita después.
    const depth = new Mesh(planeGeometry(4000), makeMaterial({ cls: 0, doubleSide: true }));
    depth.material.colorWrite = false;
    depth.renderOrder = -4;
    depth.frustumCulled = false;
    scene.add(depth);

    const facade = makeMaterial({ cls: CLASS_ID.building, facade: true });
    for (const g of buildingGeometries(fixed.buildings)) this.buildings.add(new Mesh(g, facade));
    scene.add(this.buildings);

    const classes: Partial<Record<ShapeId, number>> = {
      bicycle: CLASS_ID.cyclist, pedestrian: CLASS_ID.pedestrian, tree: CLASS_ID.vegetation, signal: CLASS_ID.traffic_light,
      stop: CLASS_ID.traffic_sign, yield: CLASS_ID.traffic_sign,
    };
    for (const shape of Object.keys(SHAPES) as ShapeId[]) {
      const sign = isSignCode(shape);
      const copies = sign ? fixed.signs.filter((x) => x.shape === shape).length : 0;
      if (sign && !copies) continue;
      const capacity = sign ? copies : shape === "tree" ? fixed.trees.length + 1 : 1200;
      const material = makeMaterial({ cls: sign ? CLASS_ID.traffic_sign : classes[shape] ?? CLASS_ID.vehicle });
      for (const near of [true, false]) {
        const batch = new Batch(shapeGeometry(shape, near), material, capacity);
        this.batches.set(`${shape}${near ? "" : "-far"}`, batch);
        scene.add(batch.mesh);
      }
    }

    this.shadows = new InstancedMesh(shadowGeometry(), new ShaderMaterial({
      ...DECAL,
      vertexShader: "varying vec2 vUv; void main() { vUv = position.xy; gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying vec2 vUv; void main() { vec2 d = smoothstep(vec2(1.0), vec2(0.72), abs(vUv)); gl_FragColor = vec4(0.05, 0.07, 0.1, 0.34 * d.x * d.y); }",
    }), 1400);
    this.shadows.renderOrder = -5;
    this.shadows.frustumCulled = false;
    this.shadows.instanceMatrix.setUsage(DynamicDrawUsage);

    const lines = signalLines(net);
    this.lines = { ...lines, mesh: new Mesh(lines.geometry, makeMaterial({ cls: CLASS_ID.road, ground: true })) };
    const helper = (geometry: BufferGeometry, opacity: number, order: number) => {
      const mesh = new Mesh(geometry, new MeshBasicMaterial({ ...DECAL, opacity, color: SELECTION }));
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      mesh.visible = false;
      return mesh;
    };
    this.ring = helper(new RingGeometry(0.93, 1, 64), 0.85, -3);
    this.route = helper(new BufferGeometry(), 0.4, -5);
    this.lines.mesh.renderOrder = -5;
    this.lines.mesh.frustumCulled = false;
    this.helpers.add(this.lines.mesh, this.ring, this.route);
    scene.add(this.helpers);
    // Las sombras se pintan tras el suelo y antes que lo demás, que las tapa.
    scene.add(this.shadows);
  }

  private tint(mesh: Mesh, color: string) {
    const attribute = mesh.geometry.getAttribute("color") as BufferAttribute;
    const c = rgb(color);
    for (let i = 0; i < attribute.count; i++) attribute.setXYZ(i, ...c);
    attribute.needsUpdate = true;
  }

  setWeather(weather: Weather) {
    const g = GROUND[weather];
    this.tint(this.layers.road, g.road);
    this.tint(this.layers.sidewalk, g.sidewalk);
    this.tint(this.terrain, g.terrain);
    this.sky.setStyle(g.sky, "");
    (shared.uFogColor.value as Color).copy(this.sky);
    shared.uSunlight.value = g.sun;
    shared.uSnow.value = g.snow;
    this.fog = g.fog;
  }
  fog = 0;

  /** Prepara lo que se ve en esta pasada. */
  setPass(pass: Pass, o: { terrain: boolean; helpers: boolean; buildings: boolean; fog: boolean }) {
    shared.uPass.value = PASS[pass];
    shared.uFog.value = o.fog ? this.fog : 0;
    this.terrain.visible = o.terrain;
    this.helpers.visible = o.helpers;
    this.buildings.visible = o.buildings;
    this.shadows.visible = pass === "rgb" && this.shadows.count > 0;
  }

  private tone(id: string, driver: string): readonly number[] {
    const k = `${driver}|${id}`;
    let c = this.tones.get(k);
    if (!c) {
      let hash = 7;
      for (const ch of id) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
      // Matices del mismo color, para distinguir un coche del de al lado.
      const f = 0.82 + (hash % 100) / 250;
      if (this.tones.size > 5000) this.tones.clear();
      this.tones.set(k, (c = rgb(driverColor(driver)).map((x) => Math.min(1, x * f))));
    }
    return c;
  }

  /** Coloca todo según el estado de la simulación. */
  sync({ world: other, eye, frustum, detail, exact, hide }: SyncOptions) {
    const world = other ?? engine.world;
    if (!world) return;
    shared.uFacade.value = detail.facade ? 1 : 0;
    for (const b of this.batches.values()) b.begin();
    let shadows = 0;
    const put = (shape: ShapeId, x: number, y: number, heading: number, scale: number, color: readonly number[], lights: number, shadow: boolean) => {
      const b = BOUNDS[shape];
      const height = b.z1 * scale;
      const radius = Math.max(b.x1 * scale, height / 2) + 0.5;
      const d = Math.hypot(x - eye.x, y - eye.y, eye.z);
      if (d > detail.far) return;
      this.sphere.center.set(x, y, height / 2);
      this.sphere.radius = radius;
      if (!frustum.intersectsSphere(this.sphere)) return;
      this.batches.get(d < detail.near ? shape : `${shape}-far`)!.add(x, y, heading, scale, color, lights);
      if (shadow && detail.shadows && shadows < 1400) {
        const [c, s] = [Math.cos(heading), Math.sin(heading)];
        const [l, w] = [b.x1 * 1.12 + 0.12, b.y1 * 1.2 + 0.12];
        this.shadows.instanceMatrix.array.set([c * l, s * l, 0, 0, -s * w, c * w, 0, 0, 0, 0, 1, 0, x, y, 0, 1], shadows++ * 16);
      }
    };
    for (const v of world.vehicles) {
      if (v.id === hide) continue;
      const p = exact ? v.body : engine.pose(v);
      const color = v.crashedAt >= 0 ? rgb("#d1342f") : isCyclist(v) && v.isTraffic ? rgb("#0f766e") : v.isTraffic ? this.tone(v.id, v.driverId) : rgb(v.color);
      put(v.model.id, p.x, p.y, p.heading, 1, color, vehicleLights(v, world.time), true);
    }
    for (const user of world.vulnerable.users) {
      const p = exact ? VulnerableTraffic.pose(user, 1) : engine.vulnerablePose(user);
      const n = Number(user.id.replace(/\D/g, "")) || 0;
      if (user.kind === "pedestrian") put("pedestrian", p.x, p.y, p.heading, 1, CLOTHES[n % CLOTHES.length], 0, true);
      else put("bicycle", p.x, p.y, p.heading, 1, rgb("#0f766e"), 0, true);
    }
    for (const p of this.fixed.posts) {
      const state = signalState(this.net, p, world.time);
      put(p.shape, p.x, p.y, p.heading, 1, [1, 1, 1], state ? LIGHT[state] : 0, false);
    }
    for (const x of this.fixed.signs) put(x.shape, x.x, x.y, x.heading, 1, [1, 1, 1], 0, false);
    for (const t of this.fixed.trees) put("tree", t.x, t.y, t.heading, t.scale, [1, 1, 1], 0, true);
    for (const b of this.batches.values()) b.end();
    this.shadows.count = shadows;
    this.shadows.instanceMatrix.needsUpdate = true;
  }

  /** Selección, ruta y líneas de los semáforos. */
  syncHelpers(selected: string | null, ring: boolean, planned: () => Vec[]) {
    const world = engine.world!;
    const color = this.lines.geometry.getAttribute("color") as BufferAttribute;
    this.lines.edges.forEach((e, i) => {
      const c = rgb({ red: "#d1342f", yellow: "#e0a100", green: "#1a9a55" }[signalState(this.net, e.control, world.time)!]);
      if (Math.abs(color.getX(i * 6) - c[0]) < 1e-3) return;
      for (let k = 0; k < 6; k++) color.setXYZ(i * 6 + k, ...c);
      color.needsUpdate = true;
    });
    const live = selected ? world.vehicles.find((v) => v.id === selected) : undefined;
    this.ring.visible = !!live && ring;
    if (live) {
      const p = engine.pose(live);
      this.ring.position.set(p.x, p.y, 0);
      this.ring.scale.setScalar(live.model.length / 2 + 1.1);
    }
    // La ruta cambia poco: se rehace al avanzar unos metros.
    const k = !selected ? "" : live ? `${selected}|${live.routeIndex}|${live.connector?.id}|${Math.round(live.s / 4)}|${live.lane?.id}` : `${selected}|plan|${engine.generation}`;
    if (k === this.routeKey) return;
    this.routeKey = k;
    let points: Vec[] = [];
    if (live) {
      const passed = live.ahead.line.slice(live.ahead.s, Infinity).points;
      const last = live.ahead.items[live.ahead.items.length - 1].routeIndex;
      points = [...passed, ...live.route.slice(last + 1).flatMap((e) => e.lanes[0].path.points)];
    } else if (selected && !world.finished.some((v) => v.id === selected)) points = planned();
    this.route.visible = points.length > 1;
    if (points.length < 2) return;
    this.route.geometry.dispose();
    this.route.geometry = ribbonGeometry(new Polyline(points), 0.45, SELECTION);
  }

  dispose() {
    this.scene.traverse((o) => {
      const mesh = o as Mesh;
      mesh.geometry?.dispose();
      if (mesh.material) (mesh.material as ShaderMaterial).dispose();
      if (o instanceof InstancedMesh) o.dispose();
    });
  }
}

/** Cuadrado de lado 2 que el sombreador difumina por los bordes. */
function shadowGeometry() {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  return g;
}

export const matrixFrustum = (m: Matrix4) => new Frustum().setFromProjectionMatrix(m);
