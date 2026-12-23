import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import { OnnxModel, parseManifest } from "../src/core/drivers/onnx";
import { DriverRegistry, onnxDefinition } from "../src/core/drivers/registry";

export const AGENT = "agente-rl";
const bytes = (path: string) => new Uint8Array(readFileSync(path));

/** Modelos incluidos más el agente entrenado, fuera del navegador. */
export async function registryWithAgent(): Promise<DriverRegistry> {
  const registry = new DriverRegistry();
  ort.env.wasm.wasmBinary = bytes("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm").buffer as ArrayBuffer;
  ort.env.wasm.numThreads = 1;
  const manifest = parseManifest(JSON.parse(readFileSync(`public/models/${AGENT}.json`, "utf8")));
  registry.add(onnxDefinition(AGENT, await OnnxModel.load(ort, bytes(`public/models/${AGENT}.onnx`), manifest)));
  return registry;
}
