/**
 * Calibra una hora valle y la hora punta de Goya con los aforos de Madrid.
 *
 *   npm run madrid:calibrate            proceso completo (alrededor de una hora con 8 núcleos)
 *   npm run madrid:calibrate -- corto   comprobación del circuito, sin escribir resultados
 *   npm run madrid:calibrate -- evaluar mide otra vez lo ya calibrado, sin buscar nada: tras cambiar la conducción
 *
 * 1. Demanda por rutas y semáforos a partir de los sensores de calibración de cada hora.
 * 2. Parámetros del IDM: un solo conductor, el de menor GEH medio en las dos horas.
 * 3. Ajuste de la demanda: donde la simulación se queda corta se pide más tráfico, y al revés.
 * 4. Evaluación con otras semillas, también en los sensores y los días reservados.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { demandTotal } from "../../src/core/calibration/demand";
import { fit, type Fit } from "../../src/core/calibration/geh";
import { STYLES, type DrivingStyle } from "../../src/core/drivers/normative";
import { buildNetwork } from "../../src/core/network/build";
import { averageFlow, candidateRoutes, hourScenario, plan, points, readStations, readZone, ZONE, type Outcome, type Station, type Trial } from "./peak";
import { simulateAll } from "./pool";
import { HOURS } from "./sensors";
import { ATTRIBUTION, LOCATIONS, MONTH } from "./source";

const short = process.argv.includes("corto");
const evaluateOnly = process.argv.includes("evaluar");
const JOBS = 8;
const SEARCH = short ? { seeds: [1], warmUp: 30, seconds: 30 } : { seeds: [1, 2], warmUp: 400, seconds: 300 };
const ADJUST = short ? SEARCH : { seeds: [1, 2, 3], warmUp: 400, seconds: 600 };
/** Las tres semillas suman una hora, el mismo tiempo que miden los sensores. */
const FINAL = short ? SEARCH : { seeds: [11, 12, 13], warmUp: 400, seconds: 1200 };
/** `vigour` es cuánto acelera y frena respecto al conductor normal. */
const HEADWAYS = short ? [1, 1.4] : [0.8, 1, 1.2, 1.4];
const VIGOURS = short ? [1] : [1, 1.3];

const osm = readZone();
const net = buildNetwork(osm);
const routes = candidateRoutes(net);
type Plan = Pick<Trial, "demand" | "timings">;

const text = (f: Fit | null) => f && `${(f.good * 100).toFixed(0)} % GEH<5 · GEH ${f.meanGeh.toFixed(2)} · error ${f.mape.toFixed(1)} % · sesgo ${f.bias.toFixed(1)} %`;
const log = (...a: unknown[]) => console.log(`[${(performance.now() / 60000).toFixed(1)} min]`, ...a);
const best = <T>(items: T[], value: (x: T) => number) => items.reduce((a, b) => (value(b) < value(a) ? b : a));
const mean = <T>(items: T[], f: (x: T) => number) => items.reduce((a, x) => a + f(x), 0) / items.length;

const prepare = async (id: string, name: string, hour: number) => {
  const { stations, days } = await readStations(osm, net, hour);
  const measured = stations.filter((s) => s.role === "calibration");
  const base: Plan = plan(net, routes, measured, (s) => s.observed);
  log(`${name}: ${stations.length} sensores (${measured.length} para calibrar), ${days.calibration.length}+${days.validation.length} días, ${base.demand.routes.length} rutas, ${Math.round(demandTotal(base.demand))} veh/h`);
  const evaluate = async (variants: (Plan & { style: DrivingStyle })[], o: typeof SEARCH): Promise<Outcome[][]> => {
    const trials = variants.flatMap(({ style, demand, timings }) => o.seeds.map((seed): Trial => ({ style, demand, timings, seed, warmUp: o.warmUp, seconds: o.seconds })));
    const runs = await simulateAll(trials, stations, JOBS);
    return variants.map((_, i) => runs.slice(i * o.seeds.length, (i + 1) * o.seeds.length));
  };
  return { id, name, hour, stations, days, measured, base, evaluate, score: (runs: Outcome[]) => fit(points(stations, runs, "calibration"))! };
};
const hours = [await prepare("goya-hora-valle", "Goya, hora valle", HOURS.offPeak), await prepare("goya-hora-punta", "Goya, hora punta", HOURS.peak)];

const search: { style: DrivingStyle; fits: Fit[] }[] = [];
const total = (x: { fits: Fit[] }) => mean(x.fits, (f) => f.meanGeh);
const tryStyles = async (styles: DrivingStyle[]) => {
  const found = styles.map((style) => ({ style, fits: [] as Fit[] }));
  for (const h of hours) {
    const runs = await h.evaluate(styles.map((style) => ({ ...h.base, style })), SEARCH);
    found.forEach((x, i) => {
      x.fits.push(h.score(runs[i]));
      log("IDM", h.name, JSON.stringify(x.style), text(x.fits[x.fits.length - 1]));
    });
  }
  search.push(...found);
};
if (!evaluateOnly) await tryStyles(HEADWAYS.flatMap((headway) => VIGOURS.map((vigour) => ({ headway, minGap: 2, vigour, speed: 1 }))));
const saved = JSON.parse(readFileSync("src/core/drivers/calibrated.json", "utf8")) as DrivingStyle;
const first = evaluateOnly ? saved : best(search, total).style;
// Por encima de 1 iría más rápido que el límite: el conductor calibrado también respeta las normas.
if (!short && !evaluateOnly) await tryStyles([{ ...first, minGap: 1.5 }, { ...first, speed: 0.92 }]);
const style = evaluateOnly ? saved : best(search, total).style;
log("Elegido", JSON.stringify(style));

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const write = (path: string, data: unknown) => writeFileSync(path, `${JSON.stringify(data, null, 1)}\n`);
if (!short && !evaluateOnly) write("src/core/drivers/calibrated.json", { headway: style.headway, minGap: style.minGap, vigour: style.vigour, speed: style.speed ?? 1 });

for (const [index, h] of hours.entries()) {
  const { stations, measured, base, evaluate, days } = h;
  let target = new Map(measured.map((s) => [s.id, s.observed]));
  const rounds: { plan: Plan; fit: Fit }[] = [];
  let current = base;
  for (let n = 0; n < (evaluateOnly ? 0 : short ? 2 : 4); n++) {
    const [runs] = await evaluate([{ ...current, style }], ADJUST);
    rounds.push({ plan: current, fit: h.score(runs) });
    log("Demanda", h.name, n, Math.round(demandTotal(current.demand)), "veh/h", text(rounds[n].fit));
    target = new Map(measured.map((s) => {
      const ratio = Math.min(1.5, Math.max(0.67, s.observed / Math.max(1, averageFlow(runs, s.id))));
      // Nunca se pide más del 40 % por encima de lo medido: lo demás no sería demanda, sino cola.
      return [s.id, Math.min(1.4 * s.observed, Math.max(0.6 * s.observed, target.get(s.id)! * ratio ** 0.6))];
    }));
    current = plan(net, routes, measured, (s) => target.get(s.id)!);
  }
  const stored = () => {
    const { traffic, overrides } = JSON.parse(readFileSync(`public/scenarios/${h.id}.json`, "utf8"));
    return { demand: traffic.demand, timings: overrides.timings } as Plan;
  };
  const adjusted = evaluateOnly ? stored() : best(rounds, (r) => r.fit.meanGeh).plan;

  const variants = [
    { id: "before", style: STYLES.normal as DrivingStyle, ...base },
    { id: "idm", style, ...base },
    { id: "after", style, ...adjusted },
  ];
  const runs = await evaluate(variants, FINAL);
  const results = variants.map((v, i) => ({
    id: v.id, style: v.style, demand: Math.round(demandTotal(v.demand)),
    calibration: fit(points(stations, runs[i], "calibration")), validation: fit(points(stations, runs[i], "validation")),
    otherDays: fit([...points(stations, runs[i], "calibration", "reserved"), ...points(stations, runs[i], "validation", "reserved")]),
    meanSpeedKmh: mean(runs[i], (r) => r.speed), waiting: mean(runs[i], (r) => r.waiting),
    gridlocks: mean(runs[i], (r) => r.gridlocks), collisions: mean(runs[i], (r) => r.collisions), infractions: mean(runs[i], (r) => r.infractions),
  }));
  for (const r of results) log(h.name, r.id, "\n   calibración:", text(r.calibration), "\n   validación: ", text(r.validation), "\n   otros días:  ", text(r.otherDays), "\n   v", r.meanSpeedKmh.toFixed(1), "fuera", r.waiting, "bloqueos", r.gridlocks, "choques", r.collisions, "infracciones", r.infractions);
  stations.forEach((s) => log(s.id, s.role, s.name, s.observed.toFixed(0), ...runs.map((r) => averageFlow(r, s.id).toFixed(0))));
  if (short) continue;

  mkdirSync("public/calibration", { recursive: true });
  write(`public/calibration/${h.id}.json`, {
    format: "tfg-sim/calibration@1", zone: ZONE, source: { ...ATTRIBUTION, files: [MONTH.file, LOCATIONS.file] },
    hour: h.hour, days, seeds: FINAL.seeds, warmUp: FINAL.warmUp, seconds: FINAL.seconds,
    search: evaluateOnly ? JSON.parse(readFileSync(`public/calibration/${h.id}.json`, "utf8")).search : search.map((s) => ({ ...s.style, meanGeh: round(s.fits[index].meanGeh, 2), good: round(s.fits[index].good, 3) })),
    results: JSON.parse(JSON.stringify(results, (_, v) => (typeof v === "number" ? round(v, 3) : v))),
    stations: stations.map((s: Station) => ({
      id: s.id, name: s.name, role: s.role, observed: Math.round(s.observed), reserved: Math.round(s.reserved),
      ...Object.fromEntries(variants.map((v, k) => [v.id, Math.round(averageFlow(runs[k], s.id))])),
    })),
  });
  if (evaluateOnly) continue;
  write(`public/scenarios/${h.id}.json`, {
    ...hourScenario(osm, stations, { ...adjusted, seed: 1 }, "calibrated"), id: h.id, name: h.name, network: { url: `networks/${ZONE}.json` },
    description: `Un laborable de noviembre de 2026, de ${h.hour} a ${h.hour + 1} h, con la demanda ajustada a los aforos del Ayuntamiento de Madrid.`,
    view: { center: [-3.6787, 40.4247], zoom: 15.2 },
  });
  log("Escrito", h.id);
}
