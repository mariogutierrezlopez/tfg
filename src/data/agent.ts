import { OnnxDriver, OnnxModel, parseManifest } from "../core/drivers/onnx";
import type { Driver, DriverContext, DriverDefinition } from "../core/drivers/types";

export const AGENT_ID = "agente-rl";
let model: Promise<OnnxModel> | null = null;

async function download(extension: "json" | "onnx"): Promise<Response> {
  const response = await fetch(`${import.meta.env.BASE_URL}models/${AGENT_ID}.${extension}`);
  if (!response.ok) throw new Error("No se pudo descargar el agente RL.");
  return response;
}

async function load(): Promise<OnnxModel> {
  const [ort, manifest, bytes] = await Promise.all([
    import("onnxruntime-web/wasm"), download("json").then((r) => r.json()), download("onnx").then((r) => r.arrayBuffer()),
  ]);
  ort.env.wasm.numThreads = 1;
  return OnnxModel.load(ort, new Uint8Array(bytes), parseManifest(manifest));
}

/** Descarga la red y su motor la primera vez que el agente tiene que decidir, no al abrir la aplicación. */
class LazyAgent implements Driver {
  private driver: OnnxDriver | null = null;

  async decide(ctx: DriverContext) {
    if (!this.driver) {
      model ??= load().catch((e: unknown) => {
        model = null; // Sin conexión un momento: se vuelve a intentar.
        throw e;
      });
      this.driver = new OnnxDriver(await model);
    }
    return this.driver.decide(ctx);
  }
}

export const agentDefinition: DriverDefinition = {
  id: AGENT_ID, name: "Agente RL", kind: "builtin",
  description: "Red entrenada con aprendizaje por refuerzo (PPO). Ver ml/README.md.",
  create: () => new LazyAgent(),
};
