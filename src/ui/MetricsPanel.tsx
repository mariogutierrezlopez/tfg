import { metricsToCsv } from "../core/analysis/batch";
import { CONFLICT_TTC } from "../core/simulation/monitor";
import { CAUSE_LABEL, type InterventionCause } from "../core/simulation/supervisor";
import { download, slug } from "../data/download";
import { mapRef } from "../map/mapRef";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { geh } from "../core/calibration/geh";
import { CalibrationPanel } from "./CalibrationPanel";
import { Button, IconButton } from "./controls";
import { decimal } from "./format";
import { useCalibration } from "./useCalibration";
import { LuCrosshair, LuDownload, LuX } from "./icons";

const value = (v: number | null, unit = "", digits = 0) => (v === null ? "–" : `${decimal(v, digits)}${unit && ` ${unit}`}`);

export function MetricsPanel() {
  const { scenario, network, tool, setTool, update } = useApp();
  useApp((s) => s.tick);
  const calibration = useCalibration(scenario);
  const { world } = engine;
  if (!world || !scenario || !network) return null;
  const m = world.monitor.metrics();
  const causes = Object.entries(m.interventionCauses).sort((a, b) => b[1] - a[1]) as [InterventionCause, number][];
  const adding = tool.kind === "add-detector";
  const file = `metricas-${slug(scenario.name)}`;

  return (
    <>
      <section>
        <header>
          <h2>Tráfico en conjunto</h2>
          <span className="row tight">
            <Button tone="quiet" icon={<LuDownload aria-hidden />} onClick={() => download(`${file}.csv`, metricsToCsv(m), "text/csv")}>CSV</Button>
            <Button
              tone="quiet" icon={<LuDownload aria-hidden />}
              onClick={() => download(`${file}.json`, JSON.stringify({ scenario: scenario.name, seed: scenario.seed, traffic: scenario.traffic, weather: scenario.weather, metrics: m }, null, 2), "application/json")}
            >
              JSON
            </Button>
          </span>
        </header>
        {m.duration === 0 && <p className="hint">Pulsa reproducir para empezar a medir.</p>}
        <div className="figures">
          <div><strong>{value(m.meanSpeedKmh)}</strong><span>km/h de media</span></div>
          <div><strong>{value(m.travelTime)}</strong><span>s por viaje</span></div>
          <div><strong>{value(m.delay)}</strong><span>s de retraso</span></div>
        </div>
        <dl className="stats">
          <div><dt>Viajes completados</dt><dd>{m.trips}</dd></div>
          <div><dt>Retraso por km</dt><dd>{value(m.delayPerKm, "s")}</dd></div>
          <div><dt>Paradas por vehículo</dt><dd>{value(m.stopsPerVehicle, "", 1)}</dd></div>
          <div><dt>Espera media en semáforo</dt><dd>{value(m.signalWait, "s")}</dd></div>
          <div><dt>Peatones que han cruzado</dt><dd>{m.pedestrians}</dd></div>
          <div><dt>Espera media de un peatón</dt><dd>{value(m.pedestrianWait, "s")}</dd></div>
        </dl>
        <p className="hint">El retraso es el tiempo perdido frente a hacer el mismo viaje sin nadie delante ni señales.</p>
      </section>

      <section>
        <h2>Bloqueos</h2>
        <dl className="stats">
          <div><dt>Bloqueados ahora</dt><dd className={m.blockedNow ? "bad" : ""}>{m.blockedNow}</dd></div>
          <div><dt>Máximo a la vez</dt><dd>{m.blockedPeak}</dd></div>
          <div><dt>Retirados para deshacerlo</dt><dd className={m.gridlocks ? "bad" : ""}>{m.gridlocks}</dd></div>
          <div><dt>Esperan para entrar</dt><dd className={m.waiting > 5 ? "bad" : ""}>{m.waiting}</dd></div>
        </dl>
        <p className="hint">Si estos números no dejan de crecer, la zona no absorbe la intensidad pedida y el resto de medidas pierde validez.</p>
      </section>

      <section>
        <h2>Seguridad</h2>
        <dl className="stats">
          <div><dt>Choques</dt><dd className={m.collisions ? "bad" : ""}>{m.collisions}</dd></div>
          <div><dt>Conflictos</dt><dd>{m.conflicts}</dd></div>
          <div><dt>Infracciones</dt><dd>{m.infractions}</dd></div>
          <div><dt>Conflictos con peatones</dt><dd>{m.pedestrianConflicts}</dd></div>
          <div><dt>Conflictos con ciclistas</dt><dd>{m.cyclistConflicts}</dd></div>
          <div><dt>Atropellos</dt><dd className={m.vulnerableHits ? "bad" : ""}>{m.vulnerableHits}</dd></div>
          <div><dt>Ayudas del supervisor</dt><dd>{m.interventions}</dd></div>
          {causes.slice(0, 6).map(([cause, n]) => <div key={cause} className="sub"><dt>{CAUSE_LABEL[cause]}</dt><dd>{n}</dd></div>)}
        </dl>
        <p className="hint">Hay conflicto cuando dos vehículos chocarían en menos de {decimal(CONFLICT_TTC)} s si nadie reaccionara.</p>
      </section>

      {calibration && <CalibrationPanel key={scenario.id} data={calibration} />}

      <section>
        <header>
          <h2>Aforos</h2>
          <Button aria-pressed={adding} icon={<LuCrosshair aria-hidden />} onClick={() => setTool({ kind: adding ? "select" : "add-detector" })}>
            {adding ? "Cancelar" : "Añadir"}
          </Button>
        </header>
        {!m.detectors.length && <p className="hint">Marca un punto de una calle para contar los vehículos por hora que pasan en ese sentido.</p>}
        <ul className="vehicles">
          {m.detectors.map((d) => {
            const real = calibration?.stations.find((s) => s.id === d.id)?.observed;
            return (
            <li key={d.id} className="with-action">
              <button
                type="button"
                onClick={() => {
                  const spec = scenario.detectors!.find((x) => x.id === d.id)!;
                  const path = network.edges.get(spec.edgeId)?.lanes[0].path;
                  if (path) mapRef.current?.easeTo({ center: network.projection.toLngLat(path.at(spec.s)), zoom: 18 });
                }}
              >
                <span>{d.name}<small>{d.count} {d.count === 1 ? "vehículo" : "vehículos"} · {value(d.meanSpeedKmh, "km/h")}
                  {real !== undefined && <><br />Medidos {real} veh/h · GEH {decimal(geh(d.flow, real))}</>}</small></span>
                <em>{Math.round(d.flow)} veh/h</em>
              </button>
              <IconButton label={`Quitar el aforo de ${d.name}`} onClick={() => update({ detectors: scenario.detectors!.filter((x) => x.id !== d.id) })}><LuX /></IconButton>
            </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
