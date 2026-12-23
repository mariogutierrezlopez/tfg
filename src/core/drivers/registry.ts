import calibrated from "./calibrated.json";
import { HighwayEnvDriver } from "./highwayEnv";
import { NormativeDriver, STYLES } from "./normative";
import { OnnxDriver, type OnnxModel } from "./onnx";
import { TreeDriver, type TreeModel } from "./tree";
import type { Driver, DriverDefinition } from "./types";

export const DEFAULT_DRIVER = "normative";

export const BUILTIN_DRIVERS: DriverDefinition[] = [
  {
    id: DEFAULT_DRIVER, name: "Normativo", kind: "builtin",
    description: "IDM + MOBIL. Respeta semáforos, stops, cedas y glorietas. Es la referencia.",
    create: () => new NormativeDriver(),
  },
  {
    id: "cautious", name: "Prudente", kind: "builtin",
    description: "Como el normativo, con más distancia y aceleraciones suaves.",
    create: () => new NormativeDriver(STYLES.cautious),
  },
  {
    id: "assertive", name: "Decidido", kind: "builtin",
    description: "Como el normativo, con menos distancia y más aceleración.",
    create: () => new NormativeDriver(STYLES.assertive),
  },
  {
    id: "calibrated", name: "Calibrado", kind: "builtin",
    description: "El normativo con los parámetros que mejor reproducen los aforos de Madrid.",
    create: () => new NormativeDriver(calibrated),
  },
  {
    id: "highway-env", name: "highway-env IDM", kind: "builtin",
    description: "El IDMVehicle de highway-env con sus parámetros. No conoce señales: depende del supervisor.",
    create: () => new HighwayEnvDriver(),
  },
];

export const treeDefinition = (id: string, model: TreeModel): DriverDefinition => ({
  id, name: model.name, kind: "tree",
  description: model.description ?? "Árbol de decisión importado.",
  create: () => new TreeDriver(model),
});

export const onnxDefinition = (id: string, model: OnnxModel): DriverDefinition => ({
  id, name: model.manifest.name, kind: "onnx",
  description: model.manifest.description ?? "Red neuronal ONNX importada.",
  create: () => new OnnxDriver(model),
});

export class DriverRegistry {
  private readonly items = new Map<string, DriverDefinition>();

  constructor(definitions: DriverDefinition[] = BUILTIN_DRIVERS) {
    definitions.forEach((d) => this.items.set(d.id, d));
  }

  add(d: DriverDefinition) {
    this.items.set(d.id, d);
  }

  remove(id: string) {
    this.items.delete(id);
  }

  has(id: string) {
    return this.items.has(id);
  }

  list(): DriverDefinition[] {
    return [...this.items.values()];
  }

  /** Un modelo que ya no existe se sustituye por el normativo. */
  create(id: string): { driver: Driver; id: string } {
    const d = this.items.get(id) ?? this.items.get(DEFAULT_DRIVER)!;
    return { driver: d.create(), id: d.id };
  }
}
