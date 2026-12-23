/**
 * Graba lidar, cajas y poses de un vehículo sin abrir el navegador. Es el mismo
 * formato que exporta la web, pero sin imágenes: esas necesitan tarjeta gráfica.
 *
 *   npm run sensors -- goya --vehicle v1 --start 5 --seconds 10 --rate 5
 */
import { closeSync, existsSync, openSync, readFileSync, writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { DriverRegistry } from "../src/core/drivers/registry";
import { buildNetwork } from "../src/core/network/build";
import { parseScenario } from "../src/core/scenario/io";
import { buildScene } from "../src/core/scene/scene";
import { SensorSuite } from "../src/core/sensors/capture";
import { defaultSensors, RATES, type SensorConfig } from "../src/core/sensors/config";
import { record } from "../src/core/sensors/record";
import { AGENT, registryWithAgent } from "./agent";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vehicle: { type: "string" }, start: { type: "string", default: "5" }, seconds: { type: "string", default: "10" },
    rate: { type: "string", default: "5" }, seed: { type: "string" }, out: { type: "string" },
  },
});
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const id = positionals[0] ?? "goya";
const file = id.endsWith(".json") ? id : `public/scenarios/${id}.json`;
const parsed = parseScenario(json(file));
const scenario = values.seed ? { ...parsed, seed: Number(values.seed) } : parsed;
const vehicleId = values.vehicle ?? scenario.vehicles[0]?.id;
if (!vehicleId) throw new Error("Indica el vehículo con --vehicle: este escenario no trae ninguno propio (los del tráfico son t1, t2…).");
const rate = Number(values.rate) as SensorConfig["rate"];
if (!RATES.includes(rate)) throw new Error(`--rate debe ser ${RATES.join(", ")}.`);

const { network: source } = scenario;
const network = buildNetwork("url" in source ? json(`public/${source.url}`) : source.extract, scenario.overrides);
const surroundings = "url" in source ? `public/${source.url.replace("networks/", "surroundings/")}` : "";
const agent = [scenario.traffic.driver, ...scenario.vehicles.map((v) => v.driver)].includes(AGENT);
const type = scenario.vehicles.find((v) => v.id === vehicleId)?.type ?? "car";
const out = values.out ?? `sensores-${scenario.id}-${vehicleId}.zip`;
const fd = openSync(out, "w");
const frames = await record({
  network, scenario, vehicleId, registry: agent ? await registryWithAgent() : new DriverRegistry(),
  suite: new SensorSuite(buildScene(network, existsSync(surroundings) ? json(surroundings) : null)),
  config: { ...defaultSensors(type), rate }, start: Number(values.start), frames: Number(values.seconds) * rate,
  sink: (chunk) => writeSync(fd, chunk),
});
closeSync(fd);
console.log(`${out}: ${frames} fotogramas`);
