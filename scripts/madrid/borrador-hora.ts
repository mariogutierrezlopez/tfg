/* eslint-disable @typescript-eslint/no-explicit-any */
// BORRADOR de la fase 3: simula la hora punta de Goya y la compara con los sensores.
// npx tsx scripts/madrid/borrador-hora.ts <semilla> <webster 0|1> <segundos> <calentamiento> <peatones/h> [detalle]
import { readFileSync } from "node:fs";
import { buildNetwork } from "../../src/core/network/build";
import { readSensors, readHours, place, partial } from "./sensors";
import { candidateRoutes, estimateDemand, edgeFlows, packDemand, demandTotal } from "../../src/core/calibration/demand";
import { geh, fit } from "../../src/core/calibration/geh";
import { websterTimings } from "../../src/core/calibration/webster";
import { DriverRegistry } from "../../src/core/drivers/registry";
import { World } from "../../src/core/simulation/world";
const [seed, webster, secs, warm, ped] = process.argv.slice(2).map(Number);
const osm = JSON.parse(readFileSync("public/networks/goya.json", "utf8")); let net = buildNetwork(osm);
const h = await readHours("goya", []);
const placed = readSensors(osm.bbox).filter((x) => !partial(x)).map((x) => place(net, x)).filter((p: any) => typeof p !== "string" && !net.edges.get(p.edgeId)!.name.startsWith("Túnel")) as any[];
const mean = (id: string) => { const d = Object.values(h[id]); return d.reduce((a, b) => a + b) / d.length; };
const w = (e: any) => e.lanes.length * e.rank ** 2;
const f = estimateDemand(candidateRoutes(net), placed.map((p) => ({ edgeId: p.edgeId, flow: mean(p.id) })), (r) => w(r[0]) * w(r.at(-1)), { capacity: (e) => e.lanes.length * (e.control.kind === "none" ? 900 : 500) });
const demand = packDemand(f, 2); const timings = webster ? websterTimings(net, edgeFlows(f)) : {};
net = buildNetwork(osm, { timings });
const world = new World(net, { format: "tfg-sim/scenario@1", id: "x", name: "", description: "", network: { extract: osm }, overrides: { timings }, vehicles: [], weather: "dry", seed,
  traffic: { flow: demandTotal(demand), demand, driver: "normative", maxVehicles: 600, pedestrians: ped, cyclists: ped ? 120 : 0 }, detectors: placed.map((p) => ({ id: p.id, name: p.name, edgeId: p.edgeId, s: p.s })) } as any, new DriverRegistry());
const t = Date.now(); let max = 0;
while (world.time < warm + secs) { world.tick(); max = Math.max(max, world.vehicles.length); if (Math.abs(world.time - warm) < 0.01) world.monitor.restart(world.time); }
const m = world.monitor.metrics(); const pts = m.detectors.map((d) => ({ simulated: d.flow, observed: mean(d.id) }));
console.log(`semilla ${seed} webster ${webster} peat ${ped}`, ((Date.now() - t) / 1000).toFixed(0) + "s", JSON.stringify(fit(pts)), "v", m.meanSpeedKmh?.toFixed(1), "max", max, "fuera", m.waiting, "bloq", m.gridlocks, m.blockedPeak, "choques", m.collisions, "inf", m.infractions, "atr", m.vulnerableHits);
if (process.argv[7]) placed.forEach((p, i) => console.log(p.id, p.name.slice(0, 50), pts[i].observed.toFixed(0), pts[i].simulated.toFixed(0), geh(pts[i].simulated, pts[i].observed).toFixed(1)));
if (process.argv[7]) { const q = new Map(); for (const x of (world as any).queue) q.set(x.route[0].name, (q.get(x.route[0].name) ?? 0) + 1); console.log([...q]); const g = new Map(); for (const e of world.events) g.set(e.kind, (g.get(e.kind) ?? 0) + 1); console.log([...g]); }
