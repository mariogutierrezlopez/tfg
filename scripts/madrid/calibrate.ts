/**
 * Calibra la hora punta de Goya con los aforos de Madrid.
 *
 *   npm run madrid:calibrate            proceso completo (~40 min con 6 núcleos)
 *   npm run madrid:calibrate -- corto   comprobación del circuito, sin escribir resultados
 *
 * 1. Demanda por rutas a partir de los sensores de calibración.
 * 2. Parámetros del IDM: los que dan menor GEH medio en esos sensores.
 * 3. Ajuste de la demanda: donde la simulación se queda corta se pide más tráfico, y al revés.
 * 4. Evaluación con otras semillas, también en los sensores y los días reservados.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { demandTotal } from "../../src/core/calibration/demand";
import { fit, type Fit } from "../../src/core/calibration/geh";
import { STYLES, type DrivingStyle } from "../../src/core/drivers/normative";
import { buildNetwork } from "../../src/core/network/build";
import { averageFlow, candidateRoutes, demandFor, peakScenario, plan, points, readStations, readZone, ZONE, type Outcome, type Station, type Trial } from "./peak";
import { simulateAll } from "./pool";
import { HOUR } from "./sensors";
import { ATTRIBUTION, LOCATIONS, MONTH } from "./source";

const short = process.argv.includes("corto");
const JOBS = 6;
const SEARCH = short ? { seeds: [1], warmUp: 30, seconds: 30 } : { seeds: [1, 2], warmUp: 400, seconds: 300 };
const ADJUST = short ? SEARCH : { seeds: [1, 2, 3], warmUp: 400, seconds: 600 };
/** Las tres semillas suman una hora, el mismo tiempo que miden los sensores. */
const FINAL = short ? SEARCH : { seeds: [11, 12, 13], warmUp: 400, seconds: 1200 };
const GRID = {
  headway: short ? [1, 1.4] : [0.8, 1, 1.2, 1.4], minGap: short ? [1.5] : [1.5, 2],
  // Por encima de 1 iría más rápido que el límite: el conductor calibrado también respeta las normas.
  speed: short ? [1] : [0.85, 0.92, 1],
};

const osm = readZone();
const net = buildNetwork(osm);
const { stations, days } = await readStations(osm, net);
const routes = candidateRoutes(net);
const measured = stations.filter((s) => s.role === "calibration");
const base = plan(net, demandFor(routes, measured, (s) => s.observed));

const text = (f: Fit | null) => f && `${(f.good * 100).toFixed(0)} % GEH<5 · GEH ${f.meanGeh.toFixed(2)} · error ${f.mape.toFixed(1)} % · sesgo ${f.bias.toFixed(1)} %`;
const log = (...a: unknown[]) => console.log(`[${(performance.now() / 60000).toFixed(1)} min]`, ...a);
const evaluate = async (variants: Pick<Trial, "style" | "demand">[], o: typeof SEARCH): Promise<Outcome[][]> => {
  const trials = variants.flatMap((v) => o.seeds.map((seed): Trial => ({ ...v, timings: base.timings, seed, warmUp: o.warmUp, seconds: o.seconds })));
  const runs = await simulateAll(trials, stations, JOBS);
  return variants.map((_, i) => runs.slice(i * o.seeds.length, (i + 1) * o.seeds.length));
};
const score = (runs: Outcome[]) => fit(points(stations, runs, "calibration"))!;
const best = <T>(items: T[], value: (x: T) => number) => items.reduce((a, b) => (value(b) < value(a) ? b : a));

log(`${stations.length} sensores (${measured.length} para calibrar), ${days.calibration.length}+${days.validation.length} días, ${base.demand.routes.length} rutas, ${Math.round(demandTotal(base.demand))} veh/h`);

const search: { style: DrivingStyle; fit: Fit }[] = [];
const tryStyles = async (styles: DrivingStyle[]) => {
  const runs = await evaluate(styles.map((style) => ({ style, demand: base.demand })), SEARCH);
  styles.forEach((style, i) => {
    search.push({ style, fit: score(runs[i]) });
    log("IDM", JSON.stringify(style), text(search[search.length - 1].fit));
  });
};
await tryStyles(GRID.headway.flatMap((headway) => GRID.minGap.map((minGap) => ({ headway, minGap, vigour: 1, speed: 1 }))));
const first = best(search, (x) => x.fit.meanGeh).style;
await tryStyles(GRID.speed.filter((speed) => speed !== 1).map((speed) => ({ ...first, speed })));
const { style } = best(search, (x) => x.fit.meanGeh);
log("Elegido", JSON.stringify(style));

let target = new Map(measured.map((s) => [s.id, s.observed]));
const rounds: { demand: Trial["demand"]; fit: Fit }[] = [];
let demand = base.demand;
for (let round = 0; round < (short ? 2 : 4); round++) {
  const [runs] = await evaluate([{ style, demand }], ADJUST);
  rounds.push({ demand, fit: score(runs) });
  log("Demanda", round, Math.round(demandTotal(demand)), "veh/h", text(rounds[round].fit));
  target = new Map(measured.map((s) => {
    const ratio = Math.min(1.5, Math.max(0.67, s.observed / Math.max(1, averageFlow(runs, s.id))));
    // Nunca se pide más del 40 % por encima de lo medido: lo demás no sería demanda, sino cola.
    return [s.id, Math.min(1.4 * s.observed, Math.max(0.6 * s.observed, target.get(s.id)! * ratio ** 0.6))];
  }));
  demand = plan(net, demandFor(routes, measured, (s) => target.get(s.id)!)).demand;
}
const adjusted = best(rounds, (r) => r.fit.meanGeh).demand;

const variants = [
  { id: "before", style: STYLES.normal as DrivingStyle, demand: base.demand },
  { id: "idm", style, demand: base.demand },
  { id: "after", style, demand: adjusted },
];
const runs = await evaluate(variants, FINAL);
const mean = (rs: Outcome[], f: (r: Outcome) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;
const results = variants.map((v, i) => ({
  id: v.id, style: v.style, demand: Math.round(demandTotal(v.demand)),
  calibration: fit(points(stations, runs[i], "calibration")), validation: fit(points(stations, runs[i], "validation")),
  otherDays: fit([...points(stations, runs[i], "calibration", "reserved"), ...points(stations, runs[i], "validation", "reserved")]),
  meanSpeedKmh: mean(runs[i], (r) => r.speed), waiting: mean(runs[i], (r) => r.waiting),
  gridlocks: mean(runs[i], (r) => r.gridlocks), collisions: mean(runs[i], (r) => r.collisions), infractions: mean(runs[i], (r) => r.infractions),
}));
for (const r of results) log(r.id, "\n   calibración:", text(r.calibration), "\n   validación: ", text(r.validation), "\n   otros días:  ", text(r.otherDays), "\n   v", r.meanSpeedKmh.toFixed(1), "fuera", r.waiting, "bloqueos", r.gridlocks, "choques", r.collisions, "infracciones", r.infractions);
stations.forEach((s) => log(s.id, s.role, s.name, s.observed.toFixed(0), ...runs.map((r) => averageFlow(r, s.id).toFixed(0))));
if (short) process.exit(0);

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const write = (path: string, data: unknown) => writeFileSync(path, `${JSON.stringify(data, null, 1)}\n`);
mkdirSync("public/calibration", { recursive: true });
write(`public/calibration/${ZONE}.json`, {
  format: "tfg-sim/calibration@1", zone: ZONE, source: { ...ATTRIBUTION, files: [MONTH.file, LOCATIONS.file] },
  hour: HOUR, days, seeds: FINAL.seeds, warmUp: FINAL.warmUp, seconds: FINAL.seconds,
  search: search.map((s) => ({ ...s.style, meanGeh: round(s.fit.meanGeh, 2), good: round(s.fit.good, 3) })),
  results: JSON.parse(JSON.stringify(results, (_, v) => (typeof v === "number" ? round(v, 3) : v))),
  stations: stations.map((s: Station) => ({
    id: s.id, name: s.name, role: s.role, observed: Math.round(s.observed), reserved: Math.round(s.reserved),
    ...Object.fromEntries(variants.map((v, k) => [v.id, Math.round(averageFlow(runs[k], s.id))])),
  })),
});
write("src/core/drivers/calibrated.json", { headway: style.headway, minGap: style.minGap, vigour: style.vigour, speed: style.speed ?? 1 });
const scenario = peakScenario(osm, stations, { demand: adjusted, timings: base.timings, seed: 1 }, "calibrated");
write(`public/scenarios/${ZONE}-hora-punta.json`, {
  ...scenario, network: { url: `networks/${ZONE}.json` },
  description: "Un laborable de noviembre de 2026, de 8 a 9 h, con la demanda ajustada a los aforos del Ayuntamiento de Madrid.",
  view: { center: [-3.6787, 40.4247], zoom: 15.2 },
});
log("Escrito.");
