/** Reparte simulaciones entre procesos: cada una usa un núcleo entero. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Outcome, Station, Trial } from "./peak";

const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));

function run(trial: Trial, stations: Station[]): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", WORKER], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => (code ? reject(new Error(`La simulación terminó con el código ${code}`)) : resolve(JSON.parse(out))));
    child.stdin.end(JSON.stringify({ trial, stations }));
  });
}

export async function simulateAll(trials: Trial[], stations: Station[], jobs = 6): Promise<Outcome[]> {
  const out: Outcome[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, trials.length) }, async () => {
    while (next < trials.length) {
      const i = next++;
      out[i] = await run(trials[i], stations);
    }
  }));
  return out;
}
