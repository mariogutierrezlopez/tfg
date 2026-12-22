import { OBSERVATION_V1 } from "../core/drivers/observation";
import { TREE_ACTIONS } from "../core/drivers/tree";
import type { DriverKind } from "../core/drivers/types";
import { importExample } from "../data/models";
import { useApp } from "../state/store";
import { Button, FileButton, IconButton } from "./controls";
import { LuFileUp, LuTrash2 } from "./icons";

const KIND: Record<DriverKind, string> = { builtin: "Incluido", tree: "Árbol JSON", onnx: "Red ONNX", external: "Externo" };

export function ModelsPanel() {
  const { drivers, importModelFiles, addModels, removeModel } = useApp();
  return (
    <>
      <section>
        <h2>Tus modelos</h2>
        <p className="hint">Importa un árbol de decisión (.json) o una red neuronal (.onnx, con su ficha .json si la tiene). Se guardan en este navegador.</p>
        <div className="row">
          <FileButton accept=".json,.onnx" multiple icon={<LuFileUp aria-hidden />} onFiles={(f) => void importModelFiles(f)}>
            Importar modelo
          </FileButton>
        </div>
        <p className="hint">¿Sin ninguno a mano? Prueba los de ejemplo:</p>
        <div className="row">
          <Button tone="quiet" onClick={() => void addModels(() => importExample(["arbol-ejemplo.json"]))}>Árbol de ejemplo</Button>
          <Button tone="quiet" onClick={() => void addModels(() => importExample(["red-ejemplo.onnx", "red-ejemplo.json"]))}>Red de ejemplo</Button>
        </div>
      </section>
      <section>
        <h2>Disponibles</h2>
        <ul className="models">
          {drivers.map((d) => (
            <li key={d.id}>
              <div>
                <strong>{d.name}</strong> <span className="tag">{KIND[d.kind]}</span>
                <p>{d.description}</p>
              </div>
              {d.kind !== "builtin" && (
                <IconButton label={`Eliminar ${d.name}`} onClick={() => removeModel(d.id)}><LuTrash2 /></IconButton>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <details>
          <summary>Qué recibe un modelo ({OBSERVATION_V1.length} variables)</summary>
          <p className="hint">Los árboles usan estos nombres y unidades. Las redes reciben el vector en este orden, dividido por la escala y acotado a [-1, 1].</p>
          <table>
            <thead><tr><th>Variable</th><th>Unidad</th><th>Escala</th></tr></thead>
            <tbody>
              {OBSERVATION_V1.map((f) => (
                <tr key={f.name}><td><code>{f.name}</code><small>{f.description}</small></td><td>{f.unit}</td><td>{f.scale}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
        <details>
          <summary>Qué puede ordenar un árbol</summary>
          <table>
            <tbody>
              {Object.entries(TREE_ACTIONS).map(([name, a]) => <tr key={name}><td><code>{name}</code></td><td>{a.description}</td></tr>)}
              <tr><td><code>{"{ acceleration }"}</code></td><td>Aceleración exacta, en m/s²</td></tr>
            </tbody>
          </table>
        </details>
      </section>
    </>
  );
}
