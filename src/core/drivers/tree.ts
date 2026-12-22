import { NormativeDriver } from "./normative";
import { OBSERVATION_V1 } from "./observation";
import type { Action, Driver, DriverContext, Observation } from "./types";

export type Operator = ">" | "<" | ">=" | "<=" | "==" | "=" | "!=";

export interface ConditionNode {
  condition: { feature: string; operator: Operator; value: number };
  true: TreeNode;
  false: TreeNode;
}
export interface ActionNode {
  action: string | { acceleration: number; laneChange?: -1 | 0 | 1 };
}
export type TreeNode = ConditionNode | ActionNode;

export interface TreeModel {
  format: "tfg-sim/tree@1";
  name: string;
  description?: string;
  /** Dónde decide el árbol; fuera de ahí conduce el modelo normativo. */
  scope: "always" | "junction" | "roundabout";
  root: TreeNode;
}

const OPERATORS: Operator[] = [">", "<", ">=", "<=", "==", "=", "!="];
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const flag = (b: boolean) => (b ? 1 : 0);

/** Variables de los árboles originales del TFG, en km/h y metros. */
const LEGACY: Record<string, (o: Observation) => number> = {
  speedvrnd: (o) => o.speed * 3.6,
  speedl: (o) => o.speedLimit * 3.6,
  disty: (o) => Math.min(Math.max(0, o.junction.distance), 300),
  distyl: (o) => flag(o.junction.distance <= 5),
  distyn: (o) => flag(o.junction.distance <= 15),
  lz: (o) => flag(o.roundabout.left),
  cz: (o) => flag(o.roundabout.center),
  rz: (o) => flag(o.roundabout.right),
  ll: (o) => flag(o.roundabout.innerLane),
  rl: (o) => flag(o.roundabout.outerLane),
};

const FEATURES = new Map<string, (o: Observation) => number>([
  ...OBSERVATION_V1.map((f) => [key(f.name), f.value] as const),
  ...Object.entries(LEGACY),
]);

type ActionRule = (ctx: DriverContext, normative: Action) => number;
const chase = (ctx: DriverContext, speed: number) => {
  const gain = (Math.min(speed, ctx.observation.recommendedSpeed) - ctx.observation.speed) * 0.8;
  return Math.max(-3, Math.min(ctx.vehicle.comfortAccel, gain));
};
const stopAtLine: ActionRule = ({ observation: o }) => {
  if (o.junction.distance > 60) return 0;
  return o.junction.distance < 0.8 ? -4 : -Math.min(8, o.speed ** 2 / (2 * Math.max(o.junction.distance - 0.5, 0.3)));
};

export const TREE_ACTIONS: Record<string, { description: string; run: ActionRule }> = {
  STOP: { description: "Detenerse en la línea", run: stopAtLine },
  GO_AHEAD: { description: "Seguir a la velocidad aconsejada", run: (c) => chase(c, c.desiredSpeed) },
  "T-ON": { description: "Acelerar", run: (c) => Math.min(1.5, chase(c, c.desiredSpeed) + 0.5) },
  "T-HOLD": { description: "Mantener velocidad", run: () => 0 },
  "T-OFF": { description: "Soltar el acelerador", run: () => -0.7 },
  GD: { description: "Reducir gradualmente", run: () => -1.5 },
  "LB-ON": { description: "Frenar suave", run: () => -1 },
  "B-ON": { description: "Frenar", run: () => -3 },
  "RND-IN": { description: "Entrar en la glorieta", run: (c) => chase(c, 25 / 3.6) },
  "RND-MD": { description: "Circular por la glorieta", run: (c) => chase(c, 30 / 3.6) },
};

/** Acepta el formato nuevo o un árbol suelto de los antiguos; lanza un error que explica qué falla. */
export function parseTree(json: unknown, fallbackName = "Árbol de decisión"): TreeModel {
  const doc = json as Partial<TreeModel> | null;
  if (typeof doc !== "object" || doc === null) throw new Error("El fichero no contiene un objeto JSON.");
  if (doc.format === "tfg-sim/tree@1") {
    if (!doc.root) throw new Error("Falta el campo «root» con el nodo raíz.");
    if (doc.scope && !["always", "junction", "roundabout"].includes(doc.scope)) {
      throw new Error(`Ámbito desconocido: «${doc.scope}». Usa always, junction o roundabout.`);
    }
    validate(doc.root, "root");
    return { format: doc.format, name: doc.name ?? fallbackName, description: doc.description, scope: doc.scope ?? "junction", root: doc.root };
  }
  if (doc.format) throw new Error(`Formato no reconocido: «${doc.format}».`);
  const root = completeLegacy(json);
  validate(root, "raíz");
  return { format: "tfg-sim/tree@1", name: fallbackName, scope: "roundabout", root };
}

/** Los árboles originales dejan ramas sin definir, que la primera versión trataba como STOP. */
function completeLegacy(node: unknown): unknown {
  const n = node as Partial<ConditionNode> | undefined;
  if (!n?.condition) return node;
  const branch = (b: unknown) => (b === undefined ? { action: "STOP" } : completeLegacy(b));
  return { condition: n.condition, true: branch(n.true), false: branch(n.false) };
}

function validate(node: unknown, path: string): asserts node is TreeNode {
  if (typeof node !== "object" || node === null) throw new Error(`Falta un nodo en ${path}.`);
  const n = node as Partial<ConditionNode & ActionNode>;
  if (n.action !== undefined) {
    if (typeof n.action === "string") {
      if (!TREE_ACTIONS[n.action]) {
        throw new Error(`Acción desconocida «${n.action}» en ${path}. Válidas: ${Object.keys(TREE_ACTIONS).join(", ")}.`);
      }
    } else if (typeof n.action?.acceleration !== "number" || !Number.isFinite(n.action.acceleration)) {
      throw new Error(`La acción de ${path} necesita «acceleration» numérica.`);
    }
    return;
  }
  const c = n.condition;
  if (!c) throw new Error(`El nodo ${path} no tiene ni «condition» ni «action».`);
  if (typeof c.feature !== "string" || !FEATURES.has(key(c.feature))) {
    throw new Error(`Variable desconocida «${c.feature}» en ${path}.`);
  }
  if (!OPERATORS.includes(c.operator)) throw new Error(`Operador desconocido «${c.operator}» en ${path}.`);
  if (typeof c.value !== "number") throw new Error(`El valor de la condición de ${path} debe ser un número.`);
  validate(n.true, `${path}.true`);
  validate(n.false, `${path}.false`);
}

export function evaluateTree(node: TreeNode, o: Observation): { action: ActionNode["action"]; path: string } {
  let current = node;
  let path = "";
  while ("condition" in current) {
    const { feature, operator, value } = current.condition;
    const x = FEATURES.get(key(feature))!(o);
    const pass =
      operator === ">" ? x > value :
      operator === "<" ? x < value :
      operator === ">=" ? x >= value :
      operator === "<=" ? x <= value :
      operator === "!=" ? x !== value : x === value;
    path = `${feature} ${pass ? "" : "no "}${operator} ${value}`;
    current = pass ? current.true : current.false;
  }
  return { action: current.action, path };
}

/** Por debajo de esta velocidad se considera que ya se ha detenido, m/s. */
const START_SPEED = 2.2;

export class TreeDriver implements Driver {
  private readonly base = new NormativeDriver();

  constructor(private readonly model: TreeModel) {}

  decide(ctx: DriverContext): Action {
    const o = ctx.observation;
    const normative = this.base.decide(ctx);
    const near = o.junction.distance < 80;
    const applies =
      this.model.scope === "always" ||
      (this.model.scope === "junction" && near) ||
      (this.model.scope === "roundabout" && near && o.junction.entersRoundabout);
    if (!applies) return normative;

    // Un STOP no puede ser eterno: casi parado y con el paso libre, arranca.
    if (o.speed < START_SPEED && !o.hold) return { ...normative, reason: "Árbol: arranca con el paso libre" };

    const { action, path } = evaluateTree(this.model.root, o);
    if (typeof action === "object") {
      return { acceleration: action.acceleration, laneChange: action.laneChange ?? normative.laneChange, reason: `Árbol: ${path}` };
    }
    return {
      acceleration: TREE_ACTIONS[action].run(ctx, normative),
      laneChange: normative.laneChange,
      reason: `Árbol: ${action} (${path})`,
    };
  }
}
