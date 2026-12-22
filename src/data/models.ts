import { OnnxModel, parseManifest, type OnnxManifest } from "../core/drivers/onnx";
import { onnxDefinition, treeDefinition } from "../core/drivers/registry";
import { parseTree, type TreeModel } from "../core/drivers/tree";
import type { DriverDefinition } from "../core/drivers/types";
import { storage } from "./storage";

type StoredModel =
  | { id: string; kind: "tree"; tree: TreeModel }
  | { id: string; kind: "onnx"; bytes: Uint8Array; manifest?: OnnxManifest; name: string };

async function toDefinition(m: StoredModel): Promise<DriverDefinition> {
  if (m.kind === "tree") return treeDefinition(m.id, m.tree);
  // El motor de ONNX pesa varios megas: solo se descarga si hace falta.
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.numThreads = 1;
  return onnxDefinition(m.id, await OnnxModel.load(ort, m.bytes, m.manifest, m.name));
}

const baseName = (file: string) => file.replace(/\.\w+$/, "");
/** El identificador sale del nombre: reimportar un fichero lo actualiza y los escenarios lo reconocen. */
const idFor = (name: string) => `user-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

/** Importa árboles .json y redes .onnx; una ficha .json con el mismo nombre acompaña a su red. */
export async function importModels(files: File[]): Promise<DriverDefinition[]> {
  const manifests = new Map<string, OnnxManifest>();
  const trees: { name: string; json: unknown }[] = [];
  for (const file of files.filter((f) => /\.json$/i.test(f.name))) {
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      throw new Error(`«${file.name}» no es un JSON válido.`);
    }
    if ((json as { format?: string } | null)?.format === "tfg-sim/onnx@1") manifests.set(baseName(file.name), parseManifest(json));
    else trees.push({ name: baseName(file.name), json });
  }
  const networks = files.filter((f) => /\.onnx$/i.test(f.name));
  if (!networks.length && !trees.length) {
    throw new Error(manifests.size ? "Selecciona la ficha junto con su fichero .onnx." : "Elige un árbol .json o una red .onnx.");
  }

  const stored: StoredModel[] = trees.map(({ name, json }) => {
    const tree = parseTree(json, name);
    return { id: idFor(tree.name), kind: "tree", tree };
  });
  for (const file of networks) {
    const name = baseName(file.name);
    const manifest = manifests.get(name) ?? (networks.length === 1 ? [...manifests.values()][0] : undefined);
    stored.push({
      id: idFor(manifest?.name ?? name), kind: "onnx", name, manifest, bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  const definitions = await Promise.all(stored.map(toDefinition));
  await Promise.all(stored.map((m) => storage.set("models", m.id, m)));
  return definitions;
}

export async function restoreModels(): Promise<DriverDefinition[]> {
  const results = await Promise.allSettled((await storage.all<StoredModel>("models")).map(toDefinition));
  return results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
}

export const forgetModel = (id: string) => storage.remove("models", id);

/** Modelos de ejemplo que se sirven con la aplicación. */
export async function importExample(paths: string[]): Promise<DriverDefinition[]> {
  const files = await Promise.all(paths.map(async (path) => {
    const response = await fetch(`${import.meta.env.BASE_URL}models/${path}`);
    if (!response.ok) throw new Error(`No se pudo descargar ${path}.`);
    return new File([await response.blob()], path);
  }));
  return importModels(files);
}
