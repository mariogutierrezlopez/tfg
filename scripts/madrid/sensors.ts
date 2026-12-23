/** Lee los datos descargados y coloca cada sensor en su tramo de la red. */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { nearestLanes } from "../../src/core/network/routing";
import type { Edge, RoadNetwork } from "../../src/core/network/types";
import { DATA, LOCATIONS, MONTH } from "./source";

export interface Sensor {
  id: string;
  name: string;
  position: [number, number];
}

export interface PlacedSensor extends Sensor {
  edgeId: string;
  s: number;
  distance: number;
}

/** Hora completa de cada día laborable: { sensor: { "2026-11-03": veh/h } } */
export type Hours = Record<string, Record<string, number>>;

/** Hora punta y hora valle. En Goya el tráfico apenas baja de 8 a 21 h: la valle es de noche. */
export const HOURS = { peak: 8, offPeak: 22 };
/** Festivos en Madrid de noviembre de 2026: Todos los Santos (trasladado) y la Almudena. */
const HOLIDAYS = ["2026-11-02", "2026-11-09"];

const fields = (line: string) => line.split(";").map((x) => x.replace(/^"|"$/g, ""));

export function readSensors(bbox: [number, number, number, number]): Sensor[] {
  const raw = readFileSync(`${DATA}/${LOCATIONS.file}`);
  let text = new TextDecoder("utf-8").decode(raw);
  if (text.includes("\ufffd")) text = new TextDecoder("latin1").decode(raw);
  const [south, west, north, east] = bbox;
  return text.trim().split(/\r?\n/).slice(1).map(fields)
    .map((f) => ({ id: f[2], name: f[4].trim(), position: [Number(f[7]), Number(f[8])] as [number, number] }))
    .filter(({ position: [lng, lat] }) => lng > west && lng < east && lat > south && lat < north);
}

/** Media de los cuatro cuartos de hora; el día que falte alguno no se usa. */
export async function readHours(zone: string, ids: string[], hour: number): Promise<Hours> {
  const cache = `${DATA}/${zone}-${hour}h.json`;
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, "utf8"));
  const wanted = new Set(ids);
  const mark = ` ${String(hour).padStart(2, "0")}:`;
  const found: Record<string, Record<string, number[]>> = {};
  const unzip = spawn("unzip", ["-p", `${DATA}/${MONTH.file}`], { stdio: ["ignore", "pipe", "inherit"] });
  for await (const line of createInterface({ input: unzip.stdout })) {
    if (!line.includes(mark) || !wanted.has(line.slice(0, line.indexOf(";")))) continue;
    const [id, date, , flow, , , , error] = fields(line);
    const day = date.slice(0, 10);
    const weekday = new Date(`${day}T12:00Z`).getUTCDay();
    if (error !== "N" || weekday === 0 || weekday === 6 || HOLIDAYS.includes(day)) continue;
    ((found[id] ??= {})[day] ??= []).push(Number(flow));
  }
  const hours: Hours = Object.fromEntries(Object.entries(found).map(([id, days]) => [
    id, Object.fromEntries(Object.entries(days).filter(([, q]) => q.length === 4).map(([d, q]) => [d, q.reduce((a, b) => a + b) / 4])),
  ]));
  writeFileSync(cache, JSON.stringify(hours));
  return hours;
}

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[´'`’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const EMPTY = new Set(["calle", "avenida", "av", "paseo", "po", "plaza", "pl", "de", "del", "la", "el", "los", "las", "aforos", "lateral"]);
const words = (s: string) => plain(s).split(" ").filter((w) => w && !EMPTY.has(w) && !/^\d+$/.test(w));
const HEADING: Record<string, number> = { "O-E": 0, "S-N": Math.PI / 2, "E-O": Math.PI, "N-S": -Math.PI / 2 };

/** Los que no cuentan la calle entera (giros, detectores de cola) o van bajo tierra. */
export const partial = (s: Sensor) => /giro|tactic|micro|tunel/i.test(plain(s.name));

export function place(net: RoadNetwork, sensor: Sensor): PlacedSensor | string {
  const direction = /\b([OENS]-[OENS])\b/.exec(sensor.name)?.[1];
  if (!direction || !(direction in HEADING)) return "el nombre no dice el sentido";
  const street = words(sensor.name.slice(0, sensor.name.indexOf(direction)).replace(/ a 50 mts.*/, ""));
  const matches = (e: Edge) => {
    const w = words(e.name);
    return w.length > 0 && street.every((x) => w.includes(x));
  };
  const near = nearestLanes(net, net.projection.toLocal(sensor.position), 45);
  const hit = near.find(({ lane, s }) =>
    matches(lane.edge) && !lane.edge.internal && Math.cos(lane.path.at(s).heading - HEADING[direction]) > 0.25);
  if (!hit) return `ninguna calle encaja; cerca: ${[...new Set(near.map((n) => n.lane.edge.name))].slice(0, 4).join(", ")}`;
  const { length } = hit.lane.path;
  const s = Math.min(length - 1, Math.max(1, hit.s));
  return { ...sensor, edgeId: hit.lane.edge.id, s: Math.round(s * 10) / 10, distance: Math.round(hit.distance * 10) / 10 };
}
