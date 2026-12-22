import { useState } from "react";
import type { BenchmarkResult } from "../core/analysis/benchmark";
import { download } from "../data/download";
import { useApp } from "../state/store";
import { BatchPanel } from "./BatchPanel";
import { Button, Field, Segmented, Slider } from "./controls";
import { decimal } from "./format";
import { LuDownload } from "./icons";

const COLUMNS: (keyof BenchmarkResult)[] = [
  "driver", "score", "completed", "runs", "travelTime", "meanSpeedKmh", "infractions", "collisions", "interventions", "minTtc", "rmsJerk", "energyKwh",
];

export function ComparePanel() {
  const [mode, setMode] = useState<"traffic" | "vehicle">("traffic");
  return (
    <>
      <section>
        <h2>Comparar modelos</h2>
        <Segmented
          label="Qué se compara" value={mode} onChange={setMode}
          options={[{ value: "traffic", label: "Todo el tráfico" }, { value: "vehicle", label: "Un vehículo" }]}
        />
      </section>
      {mode === "traffic" ? <BatchPanel /> : <VehicleCompare />}
    </>
  );
}

function VehicleCompare() {
  const { scenario, drivers, benchmark, selection, compare, cancelCompare, setTab } = useApp();
  const [chosen, setChosen] = useState<string[]>(["normative", "highway-env"]);
  const [runs, setRuns] = useState(3);
  const [picked, setPicked] = useState<string | null>(selection?.kind === "vehicle" ? selection.id : null);
  const vehicles = scenario?.vehicles ?? [];
  const vehicle = vehicles.find((v) => v.id === picked) ?? vehicles[0];
  const active = chosen.filter((id) => drivers.some((d) => d.id === id));

  if (!vehicle) {
    return (
      <section>
        <p className="hint">La comparación repite el mismo viaje con distintos modelos. Añade antes un vehículo de prueba.</p>
        <Button onClick={() => setTab("scenario")}>Ir a Escenario</Button>
      </section>
    );
  }
  const name = (id: string) => drivers.find((d) => d.id === id)?.name ?? id;

  return (
    <>
      <section>
        <p className="hint">Repite el viaje de un vehículo con cada modelo, en las mismas condiciones de tráfico.</p>
        <Field label="Vehículo" hint={vehicle.supervised ? "Con supervisor de seguridad." : "Sin supervisor: el modelo puede cometer infracciones."}>
          {(id) => (
            <select id={id} value={vehicle.id} onChange={(e) => setPicked(e.target.value)}>
              {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          )}
        </Field>
        <fieldset>
          <legend>Modelos</legend>
          {drivers.map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox" checked={chosen.includes(d.id)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, d.id] : chosen.filter((x) => x !== d.id))}
              />
              {d.name}
            </label>
          ))}
        </fieldset>
        <Slider label="Repeticiones, con tráfico distinto" min={1} max={10} value={runs} onChange={setRuns} format={String} />
        {benchmark.running ? (
          <div className="progress">
            <progress value={benchmark.progress} aria-label="Progreso de la comparación" />
            <Button onClick={cancelCompare}>Cancelar</Button>
          </div>
        ) : (
          <Button tone="primary" disabled={!active.length} onClick={() => void compare(vehicle.id, active, runs)}>Comparar</Button>
        )}
      </section>

      {benchmark.results.length > 0 && (
        <section aria-live="polite">
          <header>
            <h2>Resultados de {benchmark.vehicleName}</h2>
            <Button
              tone="quiet" icon={<LuDownload aria-hidden />}
              onClick={() => download("comparacion.csv", [COLUMNS.join(","),
                ...benchmark.results.map((r) => COLUMNS.map((c) => r[c] ?? "").join(","))].join("\n"), "text/csv")}
            >
              CSV
            </Button>
          </header>
          <ol className="ranking">
            {benchmark.results.map((r) => (
              <li key={r.driver}>
                <div className="score">
                  <strong>{name(r.driver)}</strong>
                  <span>{r.score}<small>/100</small></span>
                  <i aria-hidden><b style={{ width: `${r.score}%` }} /></i>
                </div>
                <dl>
                  <div><dt>Llega</dt><dd>{r.completed} de {r.runs}</dd></div>
                  <div><dt>Tiempo medio</dt><dd>{r.travelTime === null ? "–" : `${Math.round(r.travelTime)} s`}</dd></div>
                  <div><dt>Choques</dt><dd>{r.collisions}</dd></div>
                  <div><dt>Infracciones</dt><dd>{r.infractions - r.collisions}</dd></div>
                  <div><dt>Supervisor</dt><dd>{Math.round(r.interventions)} veces</dd></div>
                  <div><dt>Energía</dt><dd>{decimal(r.energyKwh, 2)} kWh</dd></div>
                </dl>
              </li>
            ))}
          </ol>
          <p className="hint">La nota es una escala propia: resta por choques, infracciones, brusquedad y ayudas del supervisor. Si no llega, vale la mitad.</p>
        </section>
      )}
    </>
  );
}
