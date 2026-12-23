import type { World } from "../core/simulation/world";
import { useEffect, useMemo, useState } from "react";
import { bicycleRoutes } from "../core/network/routing";
import { WEATHER, type Weather } from "../core/vehicle/types";
import type { TrafficSpec } from "../core/scenario/types";
import { download, slug } from "../data/download";
import { mapRef } from "../map/mapRef";
import { MAX_SEED, normalizeSeed } from "../core/random";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { Assumption, Button, Field, FileButton, IconButton, Segmented, Slider } from "./controls";
import { kmh } from "./format";
import { LuDices, LuDownload, LuFolderOpen, LuPlus, LuSave } from "./icons";

export function ScenarioPanel() {
  const { scenario, network, gallery, drivers, selection, tool, update, select, setTool, openScenario, openFile } = useApp();
  useApp((s) => s.tick);
  const available = useMemo(() => ({
    pedestrians: !!network?.vulnerable.some((p) => p.usable && p.kind === "pedestrian"),
    cyclists: !!network && (network.vulnerable.some((p) => p.usable && p.kind === "cyclist") || bicycleRoutes(network).length > 0),
  }), [network]);
  if (!scenario) return null;
  const { world } = engine;
  const known = gallery.some((g) => g.id === scenario.id);

  return (
    <>
      <section>
        <Field label="Escenario" hint={scenario.description || "Zona descargada de OpenStreetMap."}>
          {(id) => (
            <select id={id} value={scenario.id} onChange={(e) => void openScenario(e.target.value)}>
              {!known && <option value={scenario.id}>{scenario.name}</option>}
              {gallery.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          )}
        </Field>
      </section>

      <section>
        <header>
          <h2>Vehículos de prueba</h2>
          <Button
            icon={<LuPlus aria-hidden />} aria-pressed={tool.kind === "add-vehicle"}
            onClick={() => setTool(tool.kind === "add-vehicle" ? { kind: "select" } : { kind: "add-vehicle", origin: null })}
          >
            Añadir
          </Button>
        </header>
        {!scenario.vehicles.length && (
          <p className="hint">Todavía no hay ninguno. Pulsa «Añadir» y marca en el mapa la salida y la llegada.</p>
        )}
        <ul className="vehicles">
          {scenario.vehicles.map((v) => {
            const live = world?.vehicles.find((x) => x.id === v.id);
            const finished = world?.finished.find((x) => x.id === v.id);
            const state = live ? (live.crashedAt >= 0 ? "Accidentado" : kmh(live.speed))
              : finished ? (finished.arrived ? "Ha llegado" : "Retirado")
              : world?.unroutable.includes(v.id) ? "Sin ruta" : `Sale a los ${v.departAt} s`;
            return (
              <li key={v.id}>
                <button
                  type="button" aria-pressed={selection?.kind === "vehicle" && selection.id === v.id}
                  onClick={() => {
                    select({ kind: "vehicle", id: v.id });
                    const at = live ? world!.network.projection.toLngLat(live.body) : v.origin;
                    mapRef.current?.jumpTo({ center: at, zoom: Math.max(17, mapRef.current.getZoom()) });
                  }}
                >
                  <i style={{ background: v.color }} aria-hidden />
                  <span>{v.name}<small>{drivers.find((d) => d.id === v.driver)?.name ?? "Modelo no disponible"}</small></span>
                  <em>{state}</em>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h2>Tráfico</h2>
        <TrafficControls key={scenario.id} traffic={scenario.traffic} available={available} onChange={(traffic) => update({ traffic })} />
        {(available.pedestrians || available.cyclists) && world && <OnTheStreet world={world} />}
      </section>

      <section>
        <h2>Calzada</h2>
        <Segmented<Weather>
          label="Estado de la calzada" value={scenario.weather} onChange={(weather) => update({ weather })}
          options={(Object.keys(WEATHER) as Weather[]).map((w) => ({ value: w, label: WEATHER[w].label }))}
        />
        <p className="hint">Cambia el agarre de los neumáticos y la prudencia de los conductores.</p>
      </section>

      <section>
        <SeedField key={scenario.seed} seed={scenario.seed} onChange={(seed) => update({ seed })} />
      </section>

      <section className="row">
        <FileButton accept=".json,.csv" icon={<LuFolderOpen aria-hidden />} onFiles={([f]) => void openFile(f)}>Abrir</FileButton>
        <Button
          icon={<LuSave aria-hidden />}
          onClick={() => download(`${slug(scenario.name)}.json`, JSON.stringify(scenario, null, 1), "application/json")}
        >
          Guardar
        </Button>
        <Button
          icon={<LuDownload aria-hidden />} disabled={!engine.telemetry.size}
          title="Posición, velocidad y decisiones de los vehículos de prueba, 10 veces por segundo"
          onClick={() => download(`${slug(scenario.name)}-telemetria.csv`, engine.telemetry.toCsv(), "text/csv")}
        >
          Telemetría
        </Button>
      </section>
    </>
  );
}

/** Semilla del azar: fija el tráfico que aparece, sus rutas y sus tipos de vehículo. */
function SeedField({ seed, onChange }: { seed: number; onChange: (seed: number) => void }) {
  return (
    <Field label="Semilla" hint="Con la misma semilla y el mismo escenario, todo ocurre exactamente igual.">
      {(id) => (
        <div className="inline">
          <input
            id={id} type="number" min={1} max={MAX_SEED} step={1} defaultValue={seed}
            onBlur={(e) => {
              const next = normalizeSeed(e.target.value);
              e.target.value = String(next);
              if (next !== seed) onChange(next);
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <IconButton label="Otra semilla al azar" onClick={() => onChange(1 + Math.floor(Math.random() * 99_999))}><LuDices /></IconButton>
        </div>
      )}
    </Field>
  );
}

/** El valor se aplica al soltar: cada cambio reinicia la simulación. */
function TrafficControls({ traffic, available, onChange }: { traffic: TrafficSpec; available: { pedestrians: boolean; cyclists: boolean }; onChange: (t: TrafficSpec) => void }) {
  const drivers = useApp((s) => s.drivers);
  const [flow, setFlow] = useState(traffic.flow);
  const [pedestrians, setPedestrians] = useState(traffic.pedestrians ?? 0);
  const [cyclists, setCyclists] = useState(traffic.cyclists ?? 0);
  useEffect(() => {
    if (flow === traffic.flow && pedestrians === (traffic.pedestrians ?? 0) && cyclists === (traffic.cyclists ?? 0)) return;
    const timer = setTimeout(() => onChange({ ...traffic, flow, pedestrians, cyclists }), 250);
    return () => clearTimeout(timer);
  }, [flow, pedestrians, cyclists, traffic, onChange]);
  const perHour = (v: number) => (v ? `${v} por hora` : "Ninguno");
  return (
    <>
      <Slider
        label="Intensidad" min={0} max={traffic.demand ? 12000 : 3000} step={100} value={flow} onChange={setFlow}
        format={(v) => (v ? `${v} veh/h` : "Sin tráfico")}
      />
      {traffic.demand && (
        <>
          <p className="hint">Las rutas salen de los aforos del Ayuntamiento de Madrid. Su ajuste está en Métricas.</p>
          <Assumption>Los tiempos de los semáforos no se publican: se han calculado para esta demanda con el método de Webster.</Assumption>
        </>
      )}
      <Field label="Conducen con">
        {(id) => (
          <select id={id} value={traffic.driver} onChange={(e) => onChange({ ...traffic, flow, pedestrians, cyclists, driver: e.target.value })}>
            {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </Field>
      {available.pedestrians && <Slider label="Peatones que cruzan" min={0} max={6000} step={100} value={pedestrians} onChange={setPedestrians} format={perHour} />}
      {available.cyclists && <Slider label="Ciclistas" min={0} max={600} step={20} value={cyclists} onChange={setCyclists} format={perHour} />}
      {available.pedestrians || available.cyclists
        ? <Assumption>No hay recuentos abiertos por cruce: las cantidades son tuyas, para toda la zona, y se reparten al azar entre los pasos y vías ciclistas de OpenStreetMap.</Assumption>
        : <p className="hint">Esta zona no tiene pasos de peatones ni vías ciclistas en OpenStreetMap, o se guardó antes de que se leyeran.</p>}
    </>
  );
}

/** Leyenda de los colores del mapa. Con pocos por hora en toda la zona, casi nunca hay uno a la vista. */
function OnTheStreet({ world }: { world: World }) {
  const walking = world.vulnerable.users.filter((u) => u.kind === "pedestrian").length;
  const cycling = world.vulnerable.users.length - walking + world.vehicles.filter((v) => v.model.id === "bicycle").length;
  return (
    <ul className="legend" aria-label="Ahora mismo en toda la zona">
      <li><i className="dot-key pedestrian" aria-hidden />{walking} {walking === 1 ? "peatón" : "peatones"} ahora</li>
      <li><i className="dot-key cyclist" aria-hidden />{cycling} {cycling === 1 ? "ciclista" : "ciclistas"} ahora</li>
    </ul>
  );
}
