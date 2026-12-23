import { useState } from "react";
import { cycleLength, signalAt, type SignalState } from "../core/network/signals";
import type { ControlKind, SignalControllerSpec } from "../core/network/types";
import { SIGNAL_COLOR } from "../map/overlay";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { Assumption, Button, IconButton, Segmented, Slider } from "./controls";
import { LuX } from "./icons";

const SOURCE = {
  osm: "Dato de OpenStreetMap.",
  inferred: "OpenStreetMap no lo indica: se deduce de la importancia de las calles.",
  user: "Cambiado por ti.",
};
const STATE: Record<SignalState, string> = { green: "Verde", yellow: "Ámbar", red: "Rojo" };

export function ApproachInspector({ edgeId }: { edgeId: string }) {
  const { network, scenario, select, setControl } = useApp();
  useApp((s) => s.tick);
  const edge = network?.edges.get(edgeId);
  if (!edge || !network || !scenario) return null;
  const { control } = edge;
  const controller = control.controllerId ? network.controllers.get(control.controllerId) : undefined;
  const siblings = network.junctions.get(edge.to)!.incoming.filter((e) => !e.internal);
  const live = controller && signalAt(controller.timing, control.phase!, engine.world?.time ?? 0);

  return (
    <>
      <header className="title">
        <h2>{edge.name || "Acceso sin nombre"}</h2>
        <IconButton label="Cerrar" onClick={() => select(null)}><LuX /></IconButton>
      </header>
      <section>
        <p className="hint">{edge.lanes.length} {edge.lanes.length === 1 ? "carril" : "carriles"}, límite {Math.round(edge.speedLimit * 3.6)} km/h</p>
        <Segmented<ControlKind>
          label="Señal de este acceso" value={control.kind} onChange={(kind) => setControl([edgeId], kind)}
          options={[{ value: "none", label: "Ninguna" }, { value: "yield", label: "Ceda" }, { value: "stop", label: "Stop" }, { value: "signal", label: "Semáforo" }]}
        />
        <p className="hint">{SOURCE[control.source]}</p>
        <div className="row">
          {siblings.length > 1 && control.kind === "signal" && siblings.some((e) => e.control.kind !== "signal") && (
            <Button onClick={() => setControl(siblings.map((e) => e.id), "signal")}>Semáforo en todo el cruce</Button>
          )}
          {control.source === "user" && <Button onClick={() => setControl(siblings.map((e) => e.id), null)}>Volver a lo original</Button>}
        </div>
      </section>
      {controller && live && (
        <section>
          <h2>Semáforo</h2>
          <p className="status"><i style={{ background: SIGNAL_COLOR[live.state] }} aria-hidden />{STATE[live.state]}, cambia en {Math.ceil(live.remaining)} s</p>
          {!scenario.overrides.timings?.[controller.id] && <Assumption>OpenStreetMap no publica los tiempos de los semáforos. Estos son valores típicos.</Assumption>}
          <Timings key={`${controller.id} ${control.phase} ${controller.timing.green}`} controller={controller} own={control.phase!} />
        </section>
      )}
    </>
  );
}

function Timings({ controller, own }: { controller: SignalControllerSpec; own: number }) {
  const setTiming = useApp((s) => s.setTiming);
  const [green, setGreen] = useState(controller.timing.green);
  const [offset, setOffset] = useState(controller.timing.offset);
  const cycle = cycleLength({ ...controller.timing, green });
  const changed = offset !== controller.timing.offset || green.some((g, i) => g !== controller.timing.green[i]);
  return (
    <>
      {green.map((g, i) => (
        <Slider
          key={i} min={5} max={90} value={g} format={(v) => `${v} s`}
          label={!controller.phases[i].length ? "Paso de peatones" : i === own ? `Verde de este acceso (fase ${i + 1})` : `Verde de la fase ${i + 1}`}
          onChange={(v) => setGreen(green.map((x, k) => (k === i ? v : x)))}
        />
      ))}
      <Slider label="Desfase con otros cruces" min={0} max={Math.round(cycle)} value={Math.min(offset, Math.round(cycle))} format={(v) => `${v} s`} onChange={setOffset} />
      <p className="hint">Ciclo completo: {Math.round(cycle)} s, con {controller.timing.yellow} s de ámbar y {controller.timing.allRed} s de despeje.</p>
      {changed && <Button tone="primary" onClick={() => setTiming(controller.id, { green, offset })}>Aplicar tiempos</Button>}
    </>
  );
}
