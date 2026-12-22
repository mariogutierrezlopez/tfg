import type { BatchJob, BatchRun, BatchSettings } from "../core/analysis/batch";
import type { OsmExtract } from "../core/network/osm";
import type { Scenario } from "../core/scenario/types";
import type { BatchReply, BatchRequest } from "./batch.worker";

/** Deja núcleos libres para que el equipo siga respondiendo. */
const poolSize = (jobs: number) => Math.min(jobs, 6, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 2)));

/** Reparte las tandas entre varios workers. El resultado no depende del reparto. */
export function runBatch(extract: OsmExtract, scenario: Scenario, jobs: BatchJob[], settings: BatchSettings, o: {
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}): Promise<BatchRun[]> {
  return new Promise((resolve, reject) => {
    const results = new Array<BatchRun>(jobs.length);
    const partial = new Array<number>(jobs.length).fill(0);
    let next = 0;
    let done = 0;
    const workers = Array.from({ length: poolSize(jobs.length) }, () =>
      new Worker(new URL("./batch.worker.ts", import.meta.url), { type: "module" }));
    const stop = () => {
      workers.forEach((w) => w.terminate());
      o.signal.removeEventListener("abort", cancel);
    };
    const fail = (e: unknown) => {
      stop();
      reject(e);
    };
    const cancel = () => fail(o.signal.reason);
    if (o.signal.aborted) return cancel();
    o.signal.addEventListener("abort", cancel);

    for (const worker of workers) {
      let current = -1;
      const send = (r: BatchRequest) => worker.postMessage(r);
      const take = () => {
        if (next >= jobs.length) return;
        current = next++;
        send({ kind: "job", job: jobs[current] });
      };
      worker.onerror = (e) => fail(new Error(e.message || "No se pudo iniciar la comparación."));
      worker.onmessage = ({ data }: MessageEvent<BatchReply>) => {
        if (data.kind === "error") return fail(new Error(data.message));
        partial[current] = data.kind === "done" ? 1 : data.fraction;
        if (data.kind === "done") {
          results[current] = data.run;
          done++;
        }
        o.onProgress(partial.reduce((a, b) => a + b, 0) / jobs.length);
        if (done === jobs.length) {
          stop();
          resolve(results);
        } else if (data.kind === "done") take();
      };
      send({ kind: "setup", extract, scenario, settings });
      take();
    }
  });
}
