/**
 * Compara los modelos de conducción con las mismas semillas y guarda la tabla del README.
 *
 *   npm run compare                       Goya, 10 semillas, 5 minutos medidos
 *   npm run compare -- cuzco 5            otro escenario y otro número de semillas
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import { METRICS, runJob, statistic, type BatchJob, type BatchRun, type BatchSettings } from "../src/core/analysis/batch";
import { OnnxModel, parseManifest } from "../src/core/drivers/onnx";
import { BUILTIN_DRIVERS, DriverRegistry, onnxDefinition } from "../src/core/drivers/registry";
import { buildNetwork } from "../src/core/network/build";
import { parseScenario } from "../src/core/scenario/io";

const JOBS = 4;
const AGENT = "agente-rl";
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bytes = (path: string) => new Uint8Array(readFileSync(path));

async function work(id: string, job: BatchJob, settings: BatchSettings): Promise<BatchRun> {
  const registry = new DriverRegistry();
  if (job.driver === AGENT) {
    ort.env.wasm.wasmBinary = bytes("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm").buffer as ArrayBuffer;
    ort.env.wasm.numThreads = 1;
    registry.add(onnxDefinition(AGENT, await OnnxModel.load(ort, bytes(`public/models/${AGENT}.onnx`), parseManifest(json(`public/models/${AGENT}.json`)))));
  }
  const scenario = parseScenario(json(`public/scenarios/${id}.json`));
  const network = buildNetwork(json(`public/${(scenario.network as { url: string }).url}`), scenario.overrides);
  return runJob(network, scenario, registry, job, settings);
}

function launch(id: string, job: BatchJob, settings: BatchSettings): Promise<BatchRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", process.argv[1], "--worker", JSON.stringify({ id, job, settings })], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => (code ? reject(new Error(`La simulación terminó con el código ${code}`)) : resolve(JSON.parse(out))));
  });
}

if (process.argv[2] === "--worker") {
  const { id, job, settings } = JSON.parse(process.argv[3]);
  process.stdout.write(JSON.stringify(await work(id, job, settings)));
} else {
  const id = process.argv[2] ?? "goya";
  const seeds = Array.from({ length: Number(process.argv[3] ?? 10) }, (_, i) => i + 1);
  const drivers = [...BUILTIN_DRIVERS.map((d) => d.id), AGENT];
  const cases = [true, false].flatMap((supervised) => drivers.map((driver) => ({ driver, supervised, settings: { warmup: 60, duration: 300, supervised } })));
  const queue = cases.flatMap((c) => seeds.map((seed) => ({ ...c, seed })));
  const runs = new Map<(typeof queue)[number], BatchRun>();
  const pending = [...queue];
  await Promise.all(Array.from({ length: JOBS }, async () => {
    for (let q = pending.shift(); q; q = pending.shift()) runs.set(q, await launch(id, { driver: q.driver, seed: q.seed }, q.settings));
  }));
  const results = cases.map(({ driver, supervised }) => {
    const own = queue.filter((q) => q.driver === driver && q.supervised === supervised).map((q) => runs.get(q)!.metrics);
    return { driver, supervised, metrics: Object.fromEntries(METRICS.map(({ key }) => [key, statistic(own.map((m) => m[key]))])) };
  });
  mkdirSync("docs/resultados", { recursive: true });
  writeFileSync(`docs/resultados/comparacion-${id}.json`, `${JSON.stringify({ scenario: id, seeds, warmup: 60, duration: 300, results }, null, 1)}\n`);
  const cell = (r: (typeof results)[number], key: string, digits = 1) => {
    const s = r.metrics[key];
    return s ? `${s.mean.toFixed(digits)} ± ${(s.sd ?? 0).toFixed(digits)}` : "–";
  };
  for (const r of results) console.log([r.driver, r.supervised ? "con" : "sin", ...["meanSpeedKmh", "delayPerKm", "conflicts", "collisions", "infractions", "interventions", "gridlocks"].map((k) => cell(r, k))].join(" | "));
}
