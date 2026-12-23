import {
  BufferAttribute, BufferGeometry, Color, Matrix4, PerspectiveCamera, Points, ShaderMaterial, Vector3, WebGLRenderTarget, type WebGLRenderer,
} from "three";
import { CLASSES, CLASS_ID } from "../core/scene/classes";
import type { Box2D } from "../core/sensors/boxes";
import { intrinsics, sensorPose, type SensorPose } from "../core/sensors/camera";
import type { SensorSuite } from "../core/sensors/capture";
import type { CameraConfig, SensorConfig } from "../core/sensors/config";
import type { PointCloud } from "../core/sensors/lidar";
import type { SimVehicle } from "../core/simulation/vehicle";
import type { World } from "../core/simulation/world";
import { sensorCanvas, type SensorWindow } from "../state/sensors";
import type { Pass } from "./material";
import { matrixFrustum, type Stage } from "./stage";

/** Colores del lidar en pantalla, elegidos para verse sobre la calle y sobre fondo oscuro. */
const CLOUD: Record<number, string> = {
  [CLASS_ID.unlabeled]: "#4f8fe0", [CLASS_ID.building]: "#a9bacb", [CLASS_ID.vehicle]: "#ffae1a", [CLASS_ID.pedestrian]: "#ff3d63",
  [CLASS_ID.cyclist]: "#ff6fd8", [CLASS_ID.traffic_light]: "#ffe94d", [CLASS_ID.traffic_sign]: "#ffe94d", [CLASS_ID.vegetation]: "#5fcf6a",
};
const CLOUD_RGB = CLASSES.map((c) => [1, 3, 5].map((i) => parseInt((CLOUD[c.id] ?? "#ffffff").slice(i, i + 2), 16) / 255));

/** Siempre igual, elija lo que elija el usuario para su vista: los datos no dependen de la calidad de pantalla. */
const DETAIL = { near: 160, far: 2500, facade: true, shadows: true };

/** Distancia en centímetros de cada píxel; 0 si no hay medida (cielo o fuera de alcance). */
export function depthOf(rgba: Uint8Array, range: number): Uint16Array {
  const out = new Uint16Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    const cm = rgba[i * 4] * 256 + rgba[i * 4 + 1];
    out[i] = cm <= range * 100 ? cm : 0;
  }
  return out;
}

export interface Capture {
  rgb?: Uint8Array;
  segmentation?: Uint8Array;
  depth?: Uint16Array;
  boxes?: Box2D[];
  cloud?: PointCloud;
}

/** Dibuja lo que ven los sensores de un vehículo. Trabaja dentro del contexto gráfico del mapa. */
export class SensorRig {
  readonly cloud: Points;
  private readonly smooth = new WebGLRenderTarget(1, 1, { samples: 4 });
  /** Sin suavizado de bordes: en las clases y las distancias no se pueden mezclar píxeles. */
  private readonly exact = new WebGLRenderTarget(1, 1, { samples: 0 });
  private readonly camera = new PerspectiveCamera();
  private readonly skies: Record<Pass, Color> = {
    rgb: new Color(), segmentation: new Color().setStyle(CLASSES[CLASS_ID.sky].color, ""), depth: new Color(0, 0, 0),
  };

  constructor(private readonly renderer: WebGLRenderer) {
    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;
    this.cloud = new Points(new BufferGeometry(), new ShaderMaterial({
      vertexColors: true,
      vertexShader: "varying vec3 vColor; void main() { vColor = color; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); gl_Position.z -= 0.0004 * gl_Position.w; gl_PointSize = clamp(60.0 / gl_Position.w, 2.0, 6.0); }",
      fragmentShader: "varying vec3 vColor; void main() { gl_FragColor = vec4(vColor, 1.0); }",
    }));
    this.cloud.frustumCulled = false;
    this.cloud.matrixAutoUpdate = false;
    this.cloud.visible = false;
    this.cloud.renderOrder = 5;
  }

  /** Coloca la escena y la cámara para una captura. Después se llama a `image` una vez por pasada. */
  aim(stage: Stage, world: World, vehicle: SimVehicle, config: CameraConfig) {
    const { camera } = this;
    const pose = sensorPose(vehicle.body, config.mount);
    const k = intrinsics(config);
    camera.near = 0.1;
    camera.far = 2500;
    camera.aspect = k.width / k.height;
    camera.fov = (2 * Math.atan(k.cy / k.fy) * 180) / Math.PI;
    camera.updateProjectionMatrix();
    const v = (a: readonly number[], sign: number) => new Vector3(a[0], a[1], a[2]).multiplyScalar(sign);
    const { x, y, z } = pose.position;
    camera.matrixWorld.makeBasis(v(pose.left, -1), v(pose.up, 1), v(pose.forward, -1)).setPosition(x, y, z);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const clip = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    stage.sync({ world, eye: new Vector3(x, y, z), frustum: matrixFrustum(clip), detail: DETAIL, exact: true, hide: vehicle.id });
  }

  /** Imagen RGBA, con la fila de arriba primero. */
  image(stage: Stage, pass: Pass, { width, height }: CameraConfig): Uint8Array {
    const { renderer } = this;
    const target = pass === "rgb" ? this.smooth : this.exact;
    if (target.width !== width || target.height !== height) target.setSize(width, height);
    stage.setPass(pass, { terrain: true, helpers: false, buildings: true, fog: pass === "rgb" });
    renderer.setRenderTarget(target);
    renderer.setClearColor(pass === "rgb" ? stage.sky : this.skies[pass], pass === "depth" ? 0 : 1);
    renderer.clear(true, true, false);
    renderer.render(stage.scene, this.camera);
    const flipped = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, width, height, flipped);
    renderer.setRenderTarget(null);
    const out = new Uint8Array(flipped.length);
    const row = width * 4;
    for (let y = 0; y < height; y++) out.set(flipped.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    return out;
  }

  /** Captura lo que haga falta. Sin decir qué, todo. */
  capture(stage: Stage, suite: SensorSuite, world: World, vehicle: SimVehicle, config: SensorConfig, wants?: Partial<Record<keyof Capture, boolean>>): Capture {
    const want = (k: keyof Capture) => !wants || !!wants[k];
    const { camera } = config;
    if (want("rgb") || want("segmentation") || want("depth")) this.aim(stage, world, vehicle, camera);
    return {
      rgb: want("rgb") ? this.image(stage, "rgb", camera) : undefined,
      segmentation: want("segmentation") ? this.image(stage, "segmentation", camera) : undefined,
      depth: want("depth") ? depthOf(this.image(stage, "depth", camera), camera.range) : undefined,
      boxes: want("boxes") ? suite.boxes(world, vehicle, config) : undefined,
      cloud: want("cloud") ? suite.lidar(world, vehicle, config) : undefined,
    };
  }

  /** Pinta una captura en las ventanas abiertas y, si se pide, los puntos en la calle. */
  present({ rgb, segmentation, depth, boxes, cloud }: Capture, vehicle: SimVehicle, { camera, lidar }: SensorConfig, inStreet: boolean) {
    const canvas = (k: SensorWindow) => sensorCanvas.get(k);
    const [a, b, c, d] = [canvas("rgb"), canvas("segmentation"), canvas("depth"), canvas("lidar")];
    if (a && rgb) {
      const g = paint(a, camera, rgb);
      if (boxes) drawBoxes(g, boxes, camera.width);
    }
    if (b && segmentation) paint(b, camera, segmentation);
    if (c && depth) paint(c, camera, greys(depth, camera.range));
    if (d && cloud) drawTop(d, cloud, lidar.range, vehicle.model.length, vehicle.model.width, lidar.mount);
    this.cloud.visible = inStreet && !!cloud;
    if (inStreet && cloud) this.setCloud(cloud, sensorPose(vehicle.body, lidar.mount));
  }

  private setCloud({ points, labels, count }: PointCloud, { position: p, forward, left, up }: SensorPose) {
    const { geometry, matrix } = this.cloud;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) colors.set(CLOUD_RGB[labels[i]], i * 3);
    // Una geometría nueva cada vez: el número de puntos cambia en cada barrido.
    geometry.dispose();
    this.cloud.geometry = new BufferGeometry();
    this.cloud.geometry.setAttribute("position", new BufferAttribute(points, 3));
    this.cloud.geometry.setAttribute("color", new BufferAttribute(colors, 3));
    matrix.makeBasis(new Vector3(...forward), new Vector3(...left), new Vector3(...up)).setPosition(p.x, p.y, p.z);
    this.cloud.matrixWorldNeedsUpdate = true;
  }

  dispose() {
    this.smooth.dispose();
    this.exact.dispose();
    this.cloud.geometry.dispose();
    (this.cloud.material as ShaderMaterial).dispose();
  }
}

function paint(canvas: HTMLCanvasElement, { width, height }: CameraConfig, rgba: Uint8Array): CanvasRenderingContext2D {
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  const g = canvas.getContext("2d")!;
  const image = new ImageData(width, height);
  image.data.set(rgba);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  g.putImageData(image, 0, 0);
  return g;
}

/** Cerca, claro; lejos, oscuro; negro si no hay medida. */
function greys(depth: Uint16Array, range: number): Uint8Array {
  const out = new Uint8Array(depth.length * 4);
  for (let i = 0; i < depth.length; i++) {
    const v = depth[i] ? 255 - 225 * Math.sqrt(depth[i] / 100 / range) : 0;
    out.fill(v, i * 4, i * 4 + 3);
  }
  return out;
}

const BOX_COLORS: Record<number, string> = {
  [CLASS_ID.vehicle]: "#4da3ff", [CLASS_ID.pedestrian]: "#ff4d6d", [CLASS_ID.cyclist]: "#ff7ad9",
  [CLASS_ID.traffic_light]: "#ffc34d", [CLASS_ID.traffic_sign]: "#ffe94d",
};

function drawBoxes(g: CanvasRenderingContext2D, boxes: Box2D[], width: number) {
  const unit = width / 480;
  g.lineWidth = 1.5 * unit;
  g.font = `600 ${11 * unit}px system-ui, sans-serif`;
  g.textBaseline = "bottom";
  // De lejos a cerca, para que las etiquetas próximas queden encima.
  for (const b of [...boxes].reverse()) {
    const [x, y, w, h] = b.bbox;
    g.strokeStyle = g.fillStyle = BOX_COLORS[b.cls];
    g.strokeRect(x, y, w, h);
    if (Math.max(w, h) < 18 * unit) continue;
    const text = `${CLASSES[b.cls].label} ${Math.round(b.distance)} m`;
    const top = Math.max(y, 14 * unit);
    g.fillRect(x - unit, top - 14 * unit, g.measureText(text).width + 6 * unit, 14 * unit);
    g.fillStyle = "#10161d";
    g.fillText(text, x + 2 * unit, top - unit);
  }
}

const TOP_SIZE = 480;

function drawTop(canvas: HTMLCanvasElement, cloud: PointCloud, range: number, length: number, width: number, mount: { x: number; y: number }) {
  if (canvas.width !== TOP_SIZE) canvas.width = canvas.height = TOP_SIZE;
  const g = canvas.getContext("2d")!;
  const [c, k] = [TOP_SIZE / 2, TOP_SIZE / 2 / range];
  g.fillStyle = "#10161d";
  g.fillRect(0, 0, TOP_SIZE, TOP_SIZE);
  g.strokeStyle = g.fillStyle = "#3a4757";
  g.lineWidth = 1;
  g.font = "15px system-ui, sans-serif";
  const step = range > 60 ? 20 : 10;
  for (let r = step; r <= range; r += step) {
    g.beginPath();
    g.arc(c, c, r * k, 0, 7);
    g.stroke();
    g.fillText(`${r}`, c + 4, c - r * k + 16);
  }
  // Delante, arriba.
  for (let i = 0; i < cloud.count; i++) {
    g.fillStyle = CLOUD[cloud.labels[i]] ?? "#fff";
    g.globalAlpha = cloud.labels[i] === CLASS_ID.unlabeled ? 0.45 : 1;
    g.fillRect(c - cloud.points[i * 3 + 1] * k - 1, c - cloud.points[i * 3] * k - 1, 2, 2);
  }
  g.globalAlpha = 1;
  g.fillStyle = "#fff";
  g.fillRect(c + (mount.y - width / 2) * k, c + (mount.x - length / 2) * k, width * k, length * k);
}
