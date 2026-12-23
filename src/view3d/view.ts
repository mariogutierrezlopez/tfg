import type { CustomLayerInterface, Map as MapLibre } from "maplibre-gl";
import { Camera, Matrix4, PerspectiveCamera, Vector3, Vector4, WebGLRenderer } from "three";
import { wrapAngle, type Vec } from "../core/geometry/vector";
import { routeBetween } from "../core/network/routing";
import type { RoadNetwork } from "../core/network/types";
import { buildScene, movingObjects, type StaticScene } from "../core/scene/scene";
import { record, type RecordOptions } from "../core/sensors/record";
import type { SensorConfig } from "../core/sensors/config";
import { SensorSuite } from "../core/sensors/capture";
import type { SimVehicle } from "../core/simulation/vehicle";
import { loadSurroundings } from "../data/surroundings";
import { engine } from "../state/engine";
import { configOf, sensorCanvas, type SensorWindow } from "../state/sensors";
import { useApp, type Selection } from "../state/store";
import type { Quality } from "../state/view";
import { SensorRig } from "./rig";
import { matrixFrustum, Stage, type Detail } from "./stage";
import { Precipitation } from "./weather";

const LAYER = "simulation-3d";
/** Con más inclinación asomaría el horizonte, y ahí el mapa ya no tiene nada. */
const MAX_PITCH = 70;
const EARTH = 2 * Math.PI * 6_378_137;

const QUALITY: Record<Quality, Detail & { pixels: number }> = {
  low: { near: 25, far: 300, facade: false, shadows: false, pixels: 1 },
  medium: { near: 70, far: 700, facade: true, shadows: true, pixels: 1.5 },
  high: { near: 160, far: 2000, facade: true, shadows: true, pixels: 3 },
};

/** Pasa de metros locales a las coordenadas de Mercator (0 a 1) del mapa. */
function mercator({ projection }: RoadNetwork): Matrix4 {
  const [lng, lat] = projection.origin;
  const phi = (lat * Math.PI) / 180;
  const scale = 1 / (EARTH * Math.cos(phi));
  const [x, y] = [(180 + lng) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2];
  return new Matrix4().set(scale, 0, 0, x, 0, -scale, 0, y, 0, 0, scale, 0, 0, 0, 0, 1);
}

/** El punto que la matriz lleva a (0, 0, ·, 0): donde está el ojo. */
function eyeOf(m: Matrix4, out: Vector3): Vector3 {
  const e = m.elements;
  const rows = [0, 1, 3].map((r) => new Vector3(e[r], e[r + 4], e[r + 8]));
  const d = [0, 1, 3].map((r) => -e[r + 12]);
  const [a, b, c] = rows;
  const bc = new Vector3().crossVectors(b, c);
  return out.set(0, 0, 0).addScaledVector(bc, d[0]).addScaledVector(new Vector3().crossVectors(c, a), d[1])
    .addScaledVector(new Vector3().crossVectors(a, b), d[2]).divideScalar(a.dot(bc));
}

/** Vista 3D: una capa del mapa que dibuja con three.js en su mismo lienzo. */
export class View3D {
  stage: Stage | null = null;
  suite: SensorSuite | null = null;
  readonly renderer: WebGLRenderer;
  private readonly mapCamera = new Camera();
  private readonly camera = new PerspectiveCamera(58, 1, 0.12, 2500);
  private readonly eye = new Vector3();
  private readonly rain = new Precipitation();
  readonly rig: SensorRig;
  private shown: unknown[] = [];
  private queue: Parameters<SensorRig["capture"]>[5][] = [];
  private toClip = new Matrix4();
  private active = false;
  /** Giro del mapa en 2D e inclinación en 3D, para dejar cada vista como estaba. */
  private flatBearing = 0;
  private pitch = 58;
  private network: RoadNetwork | null = null;
  private fixed: StaticScene | null = null;
  private weather = "";
  private onTop = false;
  private readonly firstLabel: string | undefined;
  /** Giro con el ratón en las cámaras que siguen a un coche, y distancia. */
  private orbit = { yaw: 0, pitch: 0, zoom: 1 };
  private heading = 0;
  private lastTime = 0;
  private centredAt = 0;
  private drag: { x: number; y: number } | null = null;
  /** Trabajo que necesita el contexto gráfico: sensores y grabación. */
  private readonly tasks = new Set<() => void>();

  constructor(private readonly map: MapLibre) {
    const canvas = map.getCanvas();
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("Este navegador no permite la vista 3D (necesita WebGL 2).");
    this.renderer = new WebGLRenderer({ canvas, context: gl, antialias: false });
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.rig = new SensorRig(this.renderer);
    this.firstLabel = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;
    const layer: CustomLayerInterface = {
      id: LAYER, type: "custom", renderingMode: "3d",
      render: (_gl, args) => this.render(args.defaultProjectionData.mainMatrix as unknown as number[]),
    };
    map.addLayer(layer, this.firstLabel);
    const box = map.getCanvasContainer();
    box.addEventListener("pointerdown", this.onDown);
    addEventListener("pointermove", this.onMove);
    addEventListener("pointerup", this.onUp);
    box.addEventListener("wheel", this.onWheel, { passive: true });
  }

  /** Vehículo al que sigue la cámara, si la cámara elegida sigue a alguno. */
  private subject(): SimVehicle | null {
    const { view, selection } = useApp.getState();
    if (view.camera === "free" || selection?.kind !== "vehicle") return null;
    return engine.world?.vehicles.find((v) => v.id === selection.id) ?? null;
  }

  private readonly onDown = (e: PointerEvent) => {
    if (this.active && this.subject()) this.drag = { x: e.clientX, y: e.clientY };
  };
  private readonly onMove = (e: PointerEvent) => {
    if (!this.drag) return;
    this.orbit.yaw -= (e.clientX - this.drag.x) * 0.005;
    this.orbit.pitch = Math.max(-0.5, Math.min(1.1, this.orbit.pitch + (e.clientY - this.drag.y) * 0.004));
    this.drag = { x: e.clientX, y: e.clientY };
  };
  private readonly onUp = () => { this.drag = null; };
  private readonly onWheel = (e: WheelEvent) => {
    if (this.active && this.subject()) this.orbit.zoom = Math.max(0.5, Math.min(5, this.orbit.zoom * Math.exp(e.deltaY * 0.0012)));
  };

  async setActive(on: boolean) {
    if (on === this.active) return;
    this.active = on;
    const { map } = this;
    if (on) {
      if (this.incomplete && this.network) this.ready = this.loadNetwork(this.network);
      this.flatBearing = map.getBearing();
      map.setMaxPitch(MAX_PITCH);
      // De golpe: seguir a un coche recoloca el mapa en cada fotograma y cortaría cualquier animación.
      map.jumpTo({ pitch: this.pitch });
    } else {
      this.lockMap(false);
      this.drag = null;
      this.pitch = map.getPitch();
      map.jumpTo({ pitch: 0, bearing: this.flatBearing });
      map.setMaxPitch(0);
      map.setPixelRatio(devicePixelRatio);
    }
    map.triggerRepaint();
  }

  /** Prepara la zona. Mientras llegan los edificios ya se ve todo lo demás. */
  setNetwork(network: RoadNetwork) {
    if (network !== this.network) this.ready = this.loadNetwork(network);
  }
  /** Se cumple cuando la zona tiene sus edificios, o cuando se sabe que no los tendrá. */
  private ready: Promise<void> = Promise.resolve();

  /** Faltan los edificios porque falló la descarga. */
  private incomplete = false;

  private async loadNetwork(network: RoadNetwork) {
    this.incomplete = false;
    const { scenario } = useApp.getState();
    const same = this.network && this.fixed && this.network.projection.origin.join() === network.projection.origin.join();
    this.network = network;
    this.toClip = mercator(network);
    if (!same) this.build(network, buildScene(network, null));
    try {
      const surroundings = await loadSurroundings(scenario!);
      if (this.network === network) this.build(network, buildScene(network, surroundings));
    } catch (e) {
      if (this.network !== network) return;
      if (same) this.build(network, buildScene(network, null));
      this.incomplete = true;
      useApp.getState().notify(`Vista 3D sin edificios. ${e instanceof Error ? e.message : e} Para volver a pedirlos, pasa a 2D y otra vez a 3D.`, "error");
    }
  }

  private build(network: RoadNetwork, fixed: StaticScene) {
    this.stage?.dispose();
    this.fixed = fixed;
    this.stage = new Stage(network, fixed);
    this.stage.helpers.add(this.rain.rain, this.rain.snow, this.rig.cloud);
    this.suite = new SensorSuite(fixed);
    this.shown = [];
    this.weather = "";
  }

  /** Con una cámara de coche, arrastrar gira la vista y no mueve el mapa. */
  private lockMap(on: boolean) {
    if (on === this.onTop) return;
    this.onTop = on;
    const { map } = this;
    for (const h of [map.dragPan, map.dragRotate, map.scrollZoom, map.touchZoomRotate, map.doubleClickZoom, map.keyboard]) {
      if (on) h.disable();
      else h.enable();
    }
    // Encima de los rótulos, que si no se pintarían sobre la escena.
    if (map.getLayer(LAYER)) map.moveLayer(LAYER, on ? undefined : this.firstLabel);
    this.orbit = { yaw: 0, pitch: 0, zoom: 1 };
    this.lastTime = 0;
  }

  /** Se llama en cada fotograma, antes de que dibuje el mapa. */
  frame(now: number) {
    if (!this.active) return;
    const { view } = useApp.getState();
    const ratio = Math.min(devicePixelRatio, QUALITY[view.quality].pixels);
    if (Math.abs(this.map.getPixelRatio() - ratio) > 0.01) this.map.setPixelRatio(ratio);
    const v = this.subject();
    this.lockMap(!!v);
    // El mapa acompaña despacio, para que al soltar la cámara siga donde está el coche.
    if (v && this.network && now - this.centredAt > 1000) {
      this.centredAt = now;
      this.map.jumpTo({ center: this.network.projection.toLngLat(v.body) });
    }
    this.map.triggerRepaint();
  }

  private placeCamera(v: SimVehicle, driver: boolean, aspect: number) {
    const p = engine.pose(v);
    const now = performance.now();
    const dt = this.lastTime ? Math.min(0.1, (now - this.lastTime) / 1000) : Infinity;
    this.lastTime = now;
    // La cámara de detrás gira con algo de retraso, como si tirase de ella un cable.
    this.heading += wrapAngle(p.heading - this.heading) * (1 - Math.exp(-dt * 3.2));
    const { yaw, pitch, zoom } = this.orbit;
    const { camera } = this;
    const forward = new Vector3();
    if (driver) {
      const angle = p.heading + yaw;
      const tall = v.model.length > 7;
      const [x, y, z] = tall ? [v.model.length / 2 - 0.4, 0.6, 2.3] : v.model.width < 1 ? [0.1, 0, 1.5] : [0.25, 0.36, 1.22];
      const [c, s] = [Math.cos(p.heading), Math.sin(p.heading)];
      this.eye.set(p.x + x * c - y * s, p.y + x * s + y * c, z);
      const tilt = -0.05 - pitch;
      forward.set(Math.cos(angle) * Math.cos(tilt), Math.sin(angle) * Math.cos(tilt), Math.sin(tilt));
    } else {
      const angle = this.heading + yaw;
      const distance = (v.model.length + 6.5) * zoom;
      const tilt = Math.min(1.45, Math.max(0.04, 0.3 + pitch));
      const target = new Vector3(p.x, p.y, 1.4);
      this.eye.set(
        p.x - Math.cos(angle) * Math.cos(tilt) * distance, p.y - Math.sin(angle) * Math.cos(tilt) * distance, 1.4 + Math.sin(tilt) * distance,
      );
      // Mira algo por delante del coche: importa más lo que viene que lo que se deja atrás.
      target.x += Math.cos(angle) * 5;
      target.y += Math.sin(angle) * 5;
      forward.copy(target).sub(this.eye).normalize();
    }
    camera.aspect = aspect;
    camera.fov = driver ? 62 : 52;
    camera.updateProjectionMatrix();
    aim(camera, this.eye, forward);
  }

  private render(matrix: number[]) {
    const { renderer, stage, network } = this;
    if (!this.active || !stage || !network || !engine.world || useApp.getState().network !== network) return;
    const { view, scenario, selection } = useApp.getState();
    renderer.resetState();
    renderer.info.reset();
    if (this.weather !== scenario!.weather) {
      this.weather = scenario!.weather;
      stage.setWeather(scenario!.weather);
    }
    for (const task of [...this.tasks]) task();
    this.updateSensors();

    const { width, height } = this.map.getCanvas();
    renderer.setRenderTarget(null);
    renderer.setViewport(new Vector4(0, 0, width, height));
    const v = this.subject();
    let camera: Camera;
    if (v) {
      this.placeCamera(v, view.camera === "driver", width / height);
      camera = this.camera;
    } else {
      this.mapCamera.projectionMatrix.fromArray(matrix).multiply(this.toClip);
      this.mapCamera.projectionMatrixInverse.copy(this.mapCamera.projectionMatrix).invert();
      camera = this.mapCamera;
      eyeOf(camera.projectionMatrix, this.eye);
    }
    const detail = QUALITY[view.quality];
    const clip = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // En la vista libre el mapa ya decide cuánto se ve: se amplía el alcance con la altura.
    stage.sync({
      eye: this.eye, frustum: matrixFrustum(clip), hide: v && view.camera === "driver" ? v.id : undefined,
      detail: v ? detail : { ...detail, far: detail.far + this.eye.z * 3 },
    });
    const selected = selection?.kind === "vehicle" ? selection.id : null;
    stage.syncHelpers(selected, !v, () => this.plannedRoute(network, selected!));
    this.rain.update(view.effects ? scenario!.weather : null, this.eye, height, performance.now());
    stage.setPass("rgb", { terrain: !!v, helpers: true, buildings: view.buildings, fog: !!v });
    if (v) {
      renderer.setClearColor(stage.sky, 1);
      renderer.clear(true, true, false);
    } else renderer.clearDepth();
    renderer.render(stage.scene, camera);
    renderer.resetState();
  }

  /** Los sensores miden a su ritmo, en tiempo de simulación: entre capturas no cuestan nada. */
  private updateSensors() {
    const { stage, suite, rig } = this;
    const { sensors, selection, recording } = useApp.getState();
    if (recording) return;
    const world = engine.world!;
    const v = sensors.on && selection?.kind === "vehicle" ? world.vehicles.find((x) => x.id === selection.id) : undefined;
    if (!v) {
      rig.cloud.visible = false;
      this.shown = [];
      return;
    }
    const config: SensorConfig = configOf(sensors, v);
    const now = [world, v.id, config, sensors, Math.floor(Math.round(world.time * 10) / (10 / config.rate))];
    if (now.some((x, i) => x !== this.shown[i])) {
      this.shown = now;
      const open = (w: SensorWindow) => sensorCanvas.has(w);
      // Un sensor por fotograma: todos juntos se notarían como un tirón.
      this.queue = [
        ...(open("rgb") ? [{ rgb: true, boxes: sensors.boxes }] : []), ...(open("segmentation") ? [{ segmentation: true }] : []),
        ...(open("depth") ? [{ depth: true }] : []), ...(open("lidar") || sensors.cloud ? [{ cloud: true }] : []),
      ];
      if (!sensors.cloud) rig.cloud.visible = false;
    }
    const next = this.queue.shift();
    if (next) rig.present(rig.capture(stage!, suite!, world, v, config, next), v, config, sensors.cloud);
  }

  private plannedRoute(net: RoadNetwork, id: string): Vec[] {
    const spec = useApp.getState().scenario!.vehicles.find((x) => x.id === id);
    return (spec && routeBetween(net, spec.origin, spec.destination)?.route.flatMap((e) => e.lanes[0].path.points)) ?? [];
  }

  /** Ejecuta algo con el contexto gráfico listo, sin esperar al siguiente fotograma. */
  private draw<T>(task: () => T): T {
    let result: { value: T } | null = null;
    const run = () => { result = { value: task() }; };
    this.tasks.add(run);
    try {
      this.map.redraw();
    } finally {
      this.tasks.delete(run);
    }
    if (!result) throw new Error("La vista 3D no está lista. Espera un momento y prueba otra vez.");
    return (result as { value: T }).value;
  }

  /** Graba los sensores de un vehículo; los edificios tienen que estar ya cargados. */
  async record(o: Omit<RecordOptions, "network" | "suite" | "draw">): Promise<number> {
    await this.ready;
    const { stage, suite, network, rig } = this;
    if (!stage || !suite || !network) throw new Error("La vista 3D no está lista. Espera un momento y prueba otra vez.");
    const { sensors } = useApp.getState();
    this.shown = [];
    return record({
      ...o, network, suite,
      draw: (world, v, boxes, cloud) => this.draw(() => {
        const { rgb, segmentation, depth } = rig.capture(stage, suite, world, v, o.config, { rgb: true, segmentation: true, depth: true });
        rig.present({ rgb, segmentation, depth, cloud, boxes: sensors.boxes ? boxes : undefined }, v, o.config, false);
        return { rgb: rgb!, segmentation: segmentation!, depth: depth! };
      }),
    });
  }

  /** Punto del suelo y objeto que hay bajo un píxel de la pantalla. */
  pick(point: Vec): Selection {
    const { suite, network } = this;
    if (!suite || !network || !engine.world) return null;
    const { clientWidth, clientHeight } = this.map.getContainer();
    const camera = this.subject() ? this.camera : this.mapCamera;
    const inverse = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    const [x, y] = [(point.x / clientWidth) * 2 - 1, 1 - (point.y / clientHeight) * 2];
    const d = new Vector3(x, y, 0.5).applyMatrix4(inverse).sub(this.eye).normalize();
    const { selection } = useApp.getState();
    const own = this.subject() && useApp.getState().view.camera === "driver" ? selection : null;
    const objects = movingObjects(engine.world).filter((o) => engine.world!.vehicles.some((v) => v.id === o.id) && !(own?.kind === "vehicle" && own.id === o.id));
    const hit = suite.pick(objects.map((o) => ({ ...o, ...engine.pose(engine.world!.find(o.id)!) })), this.eye, [d.x, d.y, d.z], 5000);
    if (!hit) return null;
    const post = this.fixed!.posts.find((p) => p.id === hit.id);
    return post ? { kind: "approach", edgeId: post.edgeId } : { kind: "vehicle", id: hit.id };
  }

  dispose() {
    const box = this.map.getCanvasContainer();
    box.removeEventListener("pointerdown", this.onDown);
    removeEventListener("pointermove", this.onMove);
    removeEventListener("pointerup", this.onUp);
    box.removeEventListener("wheel", this.onWheel);
    if (this.map.getLayer(LAYER)) this.map.removeLayer(LAYER);
    this.stage?.dispose();
    this.rain.dispose();
    this.rig.dispose();
  }
}

/** Orienta una cámara en un mundo con la z hacia arriba. */
export function aim(camera: PerspectiveCamera, eye: Vector3, forward: Vector3, up = new Vector3(0, 0, 1)) {
  const back = forward.clone().negate();
  const right = new Vector3().crossVectors(up, back).normalize();
  const top = new Vector3().crossVectors(back, right);
  camera.matrixWorld.makeBasis(right, top, back).setPosition(eye);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
}
