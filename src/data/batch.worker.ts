import { runJob, type BatchJob, type BatchRun, type BatchSettings } from "../core/analysis/batch";
import { BUILTIN_DRIVERS, DriverRegistry } from "../core/drivers/registry";
import { buildNetwork } from "../core/network/build";
import type { OsmExtract } from "../core/network/osm";
import type { RoadNetwork } from "../core/network/types";
import type { Scenario } from "../core/scenario/types";
import { agentDefinition } from "./agent";
import { restoreModels } from "./models";

export type BatchRequest =
  | { kind: "setup"; extract: OsmExtract; scenario: Scenario; settings: BatchSettings }
  | { kind: "job"; job: BatchJob };
export type BatchReply = { kind: "progress"; fraction: number } | { kind: "done"; run: BatchRun } | { kind: "error"; message: string };

let ready: Promise<{ network: RoadNetwork; scenario: Scenario; settings: BatchSettings; registry: DriverRegistry }>;
const reply = (r: BatchReply) => postMessage(r);

onmessage = async ({ data }: MessageEvent<BatchRequest>) => {
  if (data.kind === "setup") {
    const { extract, scenario, settings } = data;
    ready = (async () => {
      const registry = new DriverRegistry([...BUILTIN_DRIVERS, agentDefinition]);
      // Los modelos importados están en el almacén local, que el worker también puede leer.
      (await restoreModels()).forEach((d) => registry.add(d));
      return { network: buildNetwork(extract, scenario.overrides), scenario, settings, registry };
    })();
    return;
  }
  try {
    const { network, scenario, settings, registry } = await ready;
    // Medir otro modelo sin avisar sería peor que fallar.
    if (!registry.has(data.job.driver)) throw new Error(`El modelo «${data.job.driver}» ya no está disponible.`);
    const run = await runJob(network, scenario, registry, data.job, settings, (fraction) => reply({ kind: "progress", fraction }));
    reply({ kind: "done", run });
  } catch (e) {
    reply({ kind: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
