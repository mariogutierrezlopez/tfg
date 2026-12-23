import type { Map as MapLibre } from "maplibre-gl";
import { dist, type LngLat, type Vec } from "../core/geometry/vector";
import { routeBetween } from "../core/network/routing";
import type { SignalState } from "../core/network/signals";
import type { RoadNetwork } from "../core/network/types";
import { blinker, braking, regulated, signalState, stopLine } from "../core/scene/controls";
import { isParkingSign, SIGNS, type SignCode } from "../core/scene/signs";
import type { VehicleSpec } from "../core/scenario/types";
import type { Detector } from "../core/simulation/monitor";
import type { SimVehicle } from "../core/simulation/vehicle";
import { engine } from "../state/engine";
import { useApp } from "../state/store";

export const SIGNAL_COLOR: Record<SignalState, string> = { green: "#1a9a55", yellow: "#e0a100", red: "#d1342f" };
const ACCENT = "#1457a8";
/** El mismo en los carriles bici y en la calzada. */
const BICYCLE_COLOR = "#0f766e";
const SIGN_ZOOM = 15.6;
/** Las demás señales son muchas: solo de cerca, y las de aparcar aún más cerca. */
const ROAD_SIGN_ZOOM = 17;
const PARKING_SIGN_ZOOM = 18.2;

const images = new Map<string, { canvas: HTMLCanvasElement; side: number }>();
/** Cada señal se dibuja una vez por tamaño y luego se copia. */
function signImage(code: SignCode, scale: number) {
  const px = Math.round(scale);
  const key = `${code}|${px}|${devicePixelRatio}`;
  let image = images.get(key);
  if (!image) {
    if (images.size > 400) images.clear();
    const canvas = document.createElement("canvas");
    const side = Math.ceil(px * 1.05);
    canvas.width = canvas.height = side * devicePixelRatio;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(px * devicePixelRatio, 0, 0, -px * devicePixelRatio, canvas.width / 2, canvas.height / 2);
    SIGNS[code].layers.forEach(({ points, color }, i) => {
      ctx.beginPath();
      points.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (i) return;
      ctx.lineWidth = 1 / px;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    });
    images.set(key, (image = { canvas, side }));
  }
  return image;
}

/** Transformación de metros locales a píxeles de pantalla (el mapa no se inclina). */
interface View {
  a: number; b: number; c: number; d: number; e: number; f: number;
  /** Píxeles por metro. */
  scale: number;
  zoom: number;
}

function viewOf(map: MapLibre, net: RoadNetwork): View {
  const center = net.projection.toLocal(map.getCenter().toArray() as LngLat);
  const at = (dx: number, dy: number) => map.project(net.projection.toLngLat({ x: center.x + dx, y: center.y + dy }));
  const [o, x, y] = [at(0, 0), at(100, 0), at(0, 100)];
  const [a, b] = [(x.x - o.x) / 100, (x.y - o.y) / 100];
  const [c, d] = [(y.x - o.x) / 100, (y.y - o.y) / 100];
  return {
    a, b, c, d, e: o.x - a * center.x - c * center.y, f: o.y - b * center.x - d * center.y,
    scale: Math.hypot(a, b), zoom: map.getZoom(),
  };
}
const toScreen = (v: View, p: Vec): Vec => ({ x: v.a * p.x + v.c * p.y + v.e, y: v.b * p.x + v.d * p.y + v.f });

/** Vehículos, señales y rutas, dibujados en metros sobre el mapa. */
export class Overlay {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx = this.canvas.getContext("2d")!;
  private readonly observer: ResizeObserver;
  private routes = new Map<string, { spec: VehicleSpec; net: RoadNetwork; line: Vec[] }>();
  hover: Vec | null = null;

  set visible(on: boolean) {
    this.canvas.style.display = on ? "" : "none";
  }

  constructor(private readonly map: MapLibre) {
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    map.getCanvasContainer().append(this.canvas);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(map.getContainer());
    this.resize();
  }

  destroy() {
    this.observer.disconnect();
    this.canvas.remove();
  }

  private resize() {
    const { clientWidth, clientHeight } = this.map.getContainer();
    this.canvas.width = clientWidth * devicePixelRatio;
    this.canvas.height = clientHeight * devicePixelRatio;
  }

  draw() {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const { network, selection, scenario, tool } = useApp.getState();
    const { world } = engine;
    if (!network || !world || !scenario) return;
    const v = viewOf(this.map, network);

    if (selection?.kind === "vehicle") this.drawRoute(v, network, selection.id);
    if (v.zoom > SIGN_ZOOM - 1.2) this.drawControls(v, network, selection?.kind === "approach" ? selection.edgeId : null);
    if (v.zoom > SIGN_ZOOM - 0.6) this.drawCrosswalks(v, network);
    if (v.zoom > ROAD_SIGN_ZOOM) this.drawSigns(v, network);
    this.drawDetectors(v, network, scenario.detectors ?? []);
    for (const vehicle of world.vehicles) {
      this.drawVehicle(v, vehicle, selection?.kind === "vehicle" && selection.id === vehicle.id);
    }
    this.drawVulnerable(v);
    if (tool.kind === "add-vehicle") {
      if (tool.origin) this.pin(toScreen(v, network.projection.toLocal(tool.origin)), "A");
      if (this.hover) this.pin(this.hover, tool.origin ? "B" : "A", 0.55);
    }
  }

  private local(v: View) {
    const r = devicePixelRatio;
    this.ctx.setTransform(v.a * r, v.b * r, v.c * r, v.d * r, v.e * r, v.f * r);
  }
  private screen() {
    this.ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  }

  private drawRoute(v: View, net: RoadNetwork, id: string) {
    const live = engine.world!.vehicles.find((x) => x.id === id);
    const spec = useApp.getState().scenario!.vehicles.find((x) => x.id === id);
    let line: Vec[] = [];
    if (live) {
      const passed = live.ahead.line.slice(live.ahead.s, Infinity).points;
      const lastIndex = live.ahead.items[live.ahead.items.length - 1].routeIndex;
      line = [...passed, ...live.route.slice(lastIndex + 1).flatMap((e) => e.lanes[0].path.points)];
    } else if (spec && !engine.world!.finished.some((x) => x.id === id)) {
      line = this.planned(net, spec);
    }
    if (line.length > 1) {
      const { ctx } = this;
      this.local(v);
      ctx.beginPath();
      line.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.lineWidth = Math.max(1.3, 3.5 / v.scale);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20,87,168,.38)";
      ctx.stroke();
    }
    if (spec) {
      if (!live) this.pin(toScreen(v, net.projection.toLocal(spec.origin)), "A");
      this.pin(toScreen(v, net.projection.toLocal(spec.destination)), "B");
    }
  }

  /** Franjas de los pasos de peatones y trazado de las vías ciclistas. */
  private drawCrosswalks(v: View, net: RoadNetwork) {
    const { ctx } = this;
    this.local(v);
    for (const p of net.vulnerable) {
      if (!p.usable || (p.kind === "pedestrian" && p.id.endsWith("b"))) continue;
      const { points } = p.line;
      ctx.beginPath();
      points.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      if (p.kind === "pedestrian") {
        ctx.setLineDash([0.5, 0.5]);
        ctx.lineDashOffset = -0.8;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,.95)";
      } else {
        ctx.setLineDash([]);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = "rgba(15,118,110,.28)";
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  private drawVulnerable(v: View) {
    const { ctx } = this;
    this.local(v);
    for (const { user, pose } of engine.vulnerable()) {
      ctx.fillStyle = user.kind === "pedestrian" ? "#b4236b" : BICYCLE_COLOR;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 / v.scale;
      ctx.beginPath();
      if (user.kind === "pedestrian") ctx.arc(pose.x, pose.y, Math.max(0.35, 5 / v.scale), 0, 2 * Math.PI);
      else ctx.ellipse(pose.x, pose.y, Math.max(0.9, 7 / v.scale), Math.max(0.35, 3 / v.scale), pose.heading, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
  }

  /** Los aforos: una línea a trazos que cruza la calzada. */
  private drawDetectors(v: View, net: RoadNetwork, detectors: readonly Detector[]) {
    const { ctx } = this;
    this.local(v);
    ctx.strokeStyle = "#7c3aed";
    ctx.lineWidth = Math.max(0.5, 3 / v.scale);
    ctx.setLineDash([Math.max(0.8, 4 / v.scale), Math.max(0.4, 2 / v.scale)]);
    ctx.beginPath();
    for (const d of detectors) {
      const lanes = net.edges.get(d.edgeId)?.lanes;
      if (!lanes) continue;
      const [right, left] = [lanes[0], lanes[lanes.length - 1]].map((l) => ({ ...l.path.at(d.s), half: l.width / 2 }));
      ctx.moveTo(right.x + Math.sin(right.heading) * right.half, right.y - Math.cos(right.heading) * right.half);
      ctx.lineTo(left.x - Math.sin(left.heading) * left.half, left.y + Math.cos(left.heading) * left.half);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Ruta de un vehículo que aún no ha salido. */
  private planned(net: RoadNetwork, spec: VehicleSpec): Vec[] {
    const cached = this.routes.get(spec.id);
    if (cached?.spec === spec && cached.net === net) return cached.line;
    const line = routeBetween(net, spec.origin, spec.destination)?.route.flatMap((e) => e.lanes[0].path.points) ?? [];
    this.routes.set(spec.id, { spec, net, line });
    return line;
  }

  private drawControls(v: View, net: RoadNetwork, selected: string | null) {
    const { ctx } = this;
    const time = engine.world!.time;
    const { clientWidth, clientHeight } = this.map.getContainer();
    for (const e of regulated(net)) {
      const { centre, half, nx, ny, sign } = stopLine(e);
      const at = toScreen(v, centre);
      if (at.x < -60 || at.y < -60 || at.x > clientWidth + 60 || at.y > clientHeight + 60) continue;
      const { control } = e;
      const state = signalState(net, control, time);
      this.local(v);
      ctx.lineCap = "butt";
      ctx.strokeStyle = state ? SIGNAL_COLOR[state] : "#ffffff";
      ctx.lineWidth = Math.max(state ? 0.9 : 0.5, 2 / v.scale);
      ctx.setLineDash(control.kind === "yield" ? [0.8, 0.5] : []);
      ctx.beginPath();
      ctx.moveTo(centre.x - nx * half, centre.y - ny * half);
      ctx.lineTo(centre.x + nx * half, centre.y + ny * half);
      ctx.stroke();
      ctx.setLineDash([]);
      if (v.zoom < SIGN_ZOOM && e.id !== selected) continue;
      this.screen();
      const p = toScreen(v, sign);
      const size = Math.min(11, Math.max(6, v.scale * 1.5));
      if (e.id === selected) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, size + 5, 0, 2 * Math.PI);
        ctx.fillStyle = "rgba(20,87,168,.22)";
        ctx.fill();
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (state) this.signalIcon(p, size, state);
      else this.signIcon(p, size, control.kind as "yield" | "stop");
    }
  }

  /** Señales verticales, siempre derechas aunque se gire el mapa. */
  private drawSigns(v: View, net: RoadNetwork) {
    const { ctx } = this;
    const { clientWidth, clientHeight } = this.map.getContainer();
    this.screen();
    // En metros hasta un tamaño en el que se lea el dibujo.
    const size = Math.min(34, Math.max(20, v.scale * 3)) / 0.6;
    for (const sign of net.signs) {
      if (v.zoom < PARKING_SIGN_ZOOM && isParkingSign(sign.code)) continue;
      const p = toScreen(v, sign);
      if (p.x < -20 || p.y < -20 || p.x > clientWidth + 20 || p.y > clientHeight + 20) continue;
      const image = signImage(sign.code, size * 0.9);
      ctx.drawImage(image.canvas, p.x - image.side / 2, p.y - image.side / 2, image.side, image.side);
    }
  }

  private signalIcon(p: Vec, r: number, state: SignalState) {
    const { ctx } = this;
    ctx.fillStyle = "#1c2530";
    ctx.beginPath();
    ctx.roundRect(p.x - r * 0.55, p.y - r * 1.25, r * 1.1, r * 2.5, r * 0.4);
    ctx.fill();
    (["red", "yellow", "green"] as const).forEach((s, i) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y + (i - 1) * r * 0.76, r * 0.31, 0, 2 * Math.PI);
      ctx.fillStyle = s === state ? { red: "#ff5a52", yellow: "#ffc62e", green: "#3fdc85" }[s] : "#46515e";
      ctx.fill();
    });
  }

  private signIcon(p: Vec, r: number, kind: "yield" | "stop") {
    const { ctx } = this;
    ctx.beginPath();
    if (kind === "stop") {
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        ctx.lineTo(p.x + r * Math.cos(a), p.y + r * Math.sin(a));
      }
    } else {
      ctx.moveTo(p.x - r, p.y - r * 0.8);
      ctx.lineTo(p.x + r, p.y - r * 0.8);
      ctx.lineTo(p.x, p.y + r);
    }
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.fillStyle = kind === "stop" ? "#d1342f" : "#ffffff";
    ctx.strokeStyle = kind === "stop" ? "#ffffff" : "#d1342f";
    ctx.lineWidth = kind === "stop" ? 1.5 : r * 0.34;
    ctx.fill();
    ctx.stroke();
    if (kind === "stop" && r > 8) {
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${r * 0.62}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("STOP", p.x, p.y + 0.5);
    }
  }

  private drawVehicle(v: View, vehicle: SimVehicle, selected: boolean) {
    const { ctx } = this;
    const pose = engine.pose(vehicle);
    const { model } = vehicle;
    const own = !vehicle.isTraffic;
    if (selected || (own && v.zoom < 17.5)) {
      this.screen();
      const p = toScreen(v, pose);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(own ? 9 : 7, (model.length / 2 + 1.4) * v.scale), 0, 2 * Math.PI);
      ctx.fillStyle = selected ? "rgba(20,87,168,.16)" : "rgba(255,255,255,.75)";
      ctx.fill();
      ctx.strokeStyle = selected ? ACCENT : vehicle.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    this.local(v);
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.heading);
    const bicycle = model.id === "bicycle" && !own;
    // De lejos se agranda un poco para que se siga viendo; una bici, más, porque es mucho menor que un coche.
    const zoom = bicycle ? Math.max(1, 14 / (model.length * v.scale)) : Math.max(1, (own ? 11 : 7) / (4.5 * v.scale));
    ctx.scale(zoom, zoom);
    const [l, w] = [model.length / 2, model.width / 2];
    ctx.beginPath();
    ctx.roundRect(-l, -w, 2 * l, 2 * w, Math.min(0.55, w * 0.7));
    ctx.fillStyle = vehicle.crashedAt >= 0 ? "#d1342f" : bicycle ? BICYCLE_COLOR : vehicle.color;
    ctx.fill();
    if (v.scale < 3) return;
    ctx.lineWidth = 0.08;
    ctx.strokeStyle = "rgba(20,30,40,.55)";
    ctx.stroke();
    if (model.length > 3) {
      ctx.fillStyle = "rgba(18,26,36,.6)";
      const long = model.length > 7;
      ctx.beginPath();
      ctx.roundRect(long ? l - 1.1 : l * 0.22, -w * 0.8, long ? 0.6 : l * 0.26, w * 1.6, 0.15);
      if (!long) ctx.roundRect(-l * 0.72, -w * 0.76, l * 0.2, w * 1.52, 0.15);
      ctx.fill();
    } else {
      ctx.fillStyle = "#1c2530";
      ctx.beginPath();
      ctx.arc(-0.1, 0, 0.27, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (braking(vehicle)) {
      ctx.fillStyle = "#ff3b30";
      ctx.fillRect(-l, -w * 0.9, 0.25, w * 0.5);
      ctx.fillRect(-l, w * 0.4, 0.25, w * 0.5);
    }
    const side = blinker(vehicle);
    if (side && Math.floor(engine.world!.time / 0.4) % 2 === 0) {
      ctx.fillStyle = "#ff9d0a";
      for (const x of [-l, l - 0.35]) ctx.fillRect(x, side > 0 ? w * 0.6 : -w, 0.35, w * 0.4);
    }
  }

  private pin(p: Vec, label: string, alpha = 1) {
    const { ctx } = this;
    this.screen();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x - 6, p.y - 11);
    ctx.lineTo(p.x + 6, p.y - 11);
    ctx.closePath();
    ctx.arc(p.x, p.y - 19, 11, 0, 2 * Math.PI);
    ctx.fillStyle = ACCENT;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, p.x, p.y - 18.5);
    ctx.globalAlpha = 1;
  }

  /** Qué hay bajo el cursor: primero vehículos, después señales y accesos sin señalizar. */
  pick(point: Vec): { kind: "vehicle"; id: string } | { kind: "approach"; edgeId: string } | null {
    const { network } = useApp.getState();
    const { world } = engine;
    if (!network || !world) return null;
    const v = viewOf(this.map, network);
    let best: { distance: number; id: string } | null = null;
    for (const vehicle of world.vehicles) {
      const d = dist(toScreen(v, engine.pose(vehicle)), point) - (vehicle.model.length / 2) * v.scale;
      if (d < 8 && (!best || d < best.distance)) best = { distance: d, id: vehicle.id };
    }
    if (best) return { kind: "vehicle", id: best.id };
    if (v.zoom < SIGN_ZOOM) return null;
    for (const e of network.edges.values()) {
      if (e.internal || (network.junctions.get(e.to)?.outgoing.length ?? 0) === 0) continue;
      const line = stopLine(e);
      const isSigned = e.control.kind !== "none";
      const d = Math.min(
        isSigned ? dist(toScreen(v, line.sign), point) : Infinity,
        Math.max(0, dist(toScreen(v, line.centre), point) - line.half * v.scale * 0.6),
      );
      if (d < 14 && (!best || d < best.distance)) best = { distance: d, id: e.id };
    }
    return best && { kind: "approach", edgeId: best.id };
  }
}
