import { useState } from "react";
import { METRICS, runsToCsv, summarize, type BatchSettings, type Statistic } from "../core/analysis/batch";
import { download, slug } from "../data/download";
import { useApp } from "../state/store";
import { Button, Field, Slider, Switch } from "./controls";
import { DeviationChart } from "./DeviationChart";
import { decimal } from "./format";
import { LuDownload } from "./icons";

/** Las que resumen la comparación; el resto está en la tabla. */
const CHARTED = ["meanSpeedKmh", "delayPerKm", "conflicts", "pedestrianConflicts", "cyclistConflicts", "interventions", "gridlocks"];

export function BatchPanel() {
  const { drivers, batch, runBatch, cancelCompare } = useApp();
  const [chosen, setChosen] = useState<string[]>(["normative", "cautious", "highway-env"]);
  const [runs, setRuns] = useState(5);
  const [settings, setSettings] = useState<BatchSettings>({ warmup: 60, duration: 300, supervised: true });
  const active = drivers.filter((d) => chosen.includes(d.id));
  const name = (id: string) => batch.names[id] ?? id;
  const summary = summarize(batch.runs);
  const cell = (v: Statistic | null | undefined, digits: number) =>
    v ? <>{decimal(v.mean, digits)}{v.sd !== null && <small>± {decimal(v.sd, digits)}</small>}</> : "–";
  const file = `comparacion-${slug(batch.scenario?.name ?? "")}`;
  const total = active.length * runs;

  return (
    <>
      <section>
        <p className="hint">Repite el escenario con todos los vehículos usando el mismo modelo, sin dibujarlo. Cada semilla da el mismo tráfico a todos los modelos.</p>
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
        <Slider label="Semillas por modelo" min={1} max={20} value={runs} onChange={setRuns} format={String} />
        <Field label="Tiempo medido" hint="Antes se simula un minuto que no cuenta, para que el tráfico se estabilice.">
          {(id) => (
            <select id={id} value={settings.duration} onChange={(e) => setSettings({ ...settings, duration: Number(e.target.value) })}>
              {[120, 300, 600, 1800, 3600].map((s) => <option key={s} value={s}>{s / 60} minutos</option>)}
            </select>
          )}
        </Field>
        <Switch
          label="Con supervisor de seguridad" hint="Sin él se ve qué hace cada modelo por sí solo."
          checked={settings.supervised} onChange={(supervised) => setSettings({ ...settings, supervised })}
        />
        {batch.running ? (
          <div className="progress">
            <progress value={batch.progress} aria-label="Progreso de la comparación" />
            <Button onClick={cancelCompare}>Cancelar</Button>
          </div>
        ) : (
          <Button tone="primary" disabled={!total} onClick={() => void runBatch(active.map((d) => d.id), runs, settings)}>
            {total ? `Comparar (${total} ${total === 1 ? "simulación" : "simulaciones"})` : "Elige algún modelo"}
          </Button>
        )}
      </section>

      {batch.runs.length > 0 && batch.settings && (
        <section aria-live="polite">
          <header>
            <h2>Resultados</h2>
            <span className="row tight">
              <Button tone="quiet" icon={<LuDownload aria-hidden />} onClick={() => download(`${file}.csv`, runsToCsv(batch.runs, name), "text/csv")}>CSV</Button>
              <Button
                tone="quiet" icon={<LuDownload aria-hidden />}
                onClick={() => download(`${file}.json`, JSON.stringify({
                  scenario: batch.scenario, settings: batch.settings, models: batch.names, summary, runs: batch.runs,
                }, null, 2), "application/json")}
              >
                JSON
              </Button>
            </span>
          </header>
          <p className="hint">
            {batch.scenario!.name}, {batch.scenario!.flow} veh/h, {batch.settings.supervised ? "con" : "sin"} supervisor. Media de {summary[0].runs}{" "}
            {summary[0].runs === 1 ? "simulación" : "simulaciones"} de {batch.settings.duration / 60} minutos{summary[0].runs > 1 && " y desviación típica"}.
          </p>
          {METRICS.filter((m) => CHARTED.includes(m.key)).map((m) => (
            <DeviationChart
              key={m.key} title={m.label} unit={m.unit} digits={m.digits}
              rows={summary.map((s) => ({ name: name(s.driver), value: s.metrics[m.key] ?? null }))}
            />
          ))}
          <div className="table-scroll" tabIndex={0} role="group" aria-label="Todas las métricas">
            <table>
              <thead><tr><th scope="col">Métrica</th>{summary.map((s) => <th key={s.driver} scope="col">{name(s.driver)}</th>)}</tr></thead>
              <tbody>
                {METRICS.map((m) => (
                  <tr key={m.key}>
                    <th scope="row">{m.label}{m.unit && `, ${m.unit}`}</th>
                    {summary.map((s) => <td key={s.driver}>{cell(s.metrics[m.key], m.digits)}</td>)}
                  </tr>
                ))}
                {summary[0].detectors.map((d, i) => (
                  <tr key={d.id}>
                    <th scope="row">Aforo {d.name}, veh/h</th>
                    {summary.map((s) => <td key={s.driver}>{cell(s.detectors[i].flow, 0)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
