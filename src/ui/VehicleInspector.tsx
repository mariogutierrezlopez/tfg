import type { HoldReason } from "../core/drivers/types";
import { VEHICLES, type VehicleTypeId } from "../core/vehicle/types";
import { score } from "../core/simulation/metrics";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { Button, Field, IconButton, Switch } from "./controls";
import { decimal, kmh, metres } from "./format";
import { LuCrosshair, LuTrash2, LuX } from "./icons";
import { SensorPanel } from "./SensorPanel";
import { LineChart } from "./LineChart";

const HOLD: Record<HoldReason, string> = {
  red: "Semáforo en rojo", yellow: "Semáforo en ámbar", stop: "Stop: detención obligatoria", yield: "Cede el paso",
  pedestrian: "Cede el paso a un peatón", cyclist: "Cede el paso a un ciclista",
  occupied: "Cruce ocupado", "blocked-exit": "No invade el cruce: salida llena", "lane-end": "Busca hueco para cambiar de carril",
};

export function VehicleInspector({ id }: { id: string }) {
  const { scenario, drivers, follow, setFollow, select, updateVehicle, removeVehicle } = useApp();
  useApp((s) => s.tick);
  const spec = scenario?.vehicles.find((v) => v.id === id);
  const live = engine.world?.find(id);
  const close = <IconButton label="Cerrar" onClick={() => select(null)}><LuX /></IconButton>;
  if (!spec && !live) {
    return (
      <>
        <header className="title"><h2>Vehículo</h2>{close}</header>
        <section><p className="hint">Este vehículo ya ha salido de la zona.</p></section>
      </>
    );
  }
  const model = VEHICLES[(spec?.type ?? live!.model.id) as VehicleTypeId];
  const o = live?.observation;
  const driving = live && engine.world!.vehicles.includes(live);
  const rows = engine.telemetry.get(id);
  const top = Math.max(60, Math.ceil(rows.reduce((m, r) => Math.max(m, r.limitKmh, r.speedKmh), 0) / 20) * 20);
  const status = !live ? (engine.world?.unroutable.includes(id) ? "No tiene ninguna ruta posible" : `Saldrá a los ${spec!.departAt} s`)
    : live.crashedAt >= 0 ? "Accidentado"
    : live.arrived ? "Ha llegado a su destino"
    : !driving ? "Retirado de la vía"
    : live.hold && live.hold.distance < 40 ? HOLD[live.hold.reason] : live.action.reason ?? "Circulando";

  return (
    <>
      <header className="title">
        <i style={{ background: spec?.color ?? live!.color }} aria-hidden />
        {spec ? (
          <input
            key={id} className="name" defaultValue={spec.name} aria-label="Nombre del vehículo" maxLength={40}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== spec.name) updateVehicle(id, { name });
              else e.target.value = spec.name;
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        ) : <h2>{live!.name}</h2>}
        {close}
      </header>

      <section>
        <p className="status">{status}</p>
        <div className="figures">
          <div><strong>{live && driving ? Math.round(live.speed * 3.6) : "–"}</strong><span>km/h</span></div>
          <div><strong>{o ? Math.round(o.speedLimit * 3.6) : "–"}</strong><span>límite</span></div>
          <div><strong>{o?.leader ? Math.round(o.leader.gap) : "–"}</strong><span>m al de delante</span></div>
          <div><strong>{o ? `${o.laneCount - o.laneIndex}/${o.laneCount}` : "–"}</strong><span>carril</span></div>
        </div>
        {driving && (
          <Button icon={<LuCrosshair aria-hidden />} aria-pressed={follow} onClick={() => setFollow(!follow)}>
            {follow ? "Dejar de seguir" : "Seguir en el mapa"}
          </Button>
        )}
      </section>

      {driving && <SensorPanel vehicle={live} />}

      {rows.length > 1 && (
        <section>
          <LineChart
            title="Velocidad" unit="km/h" rows={rows} value={(r) => r.speedKmh} range={[0, top]}
            reference={{ value: (r) => r.limitKmh, label: "límite" }}
          />
          <LineChart title="Aceleración" unit="m/s²" rows={rows} value={(r) => r.accel} range={[-6, 4]} digits={1} />
        </section>
      )}

      {spec && (
        <section>
          <Field label="Modelo de conducción" hint={drivers.find((d) => d.id === spec.driver)?.description}>
            {(f) => (
              <select id={f} value={spec.driver} onChange={(e) => updateVehicle(id, { driver: e.target.value })}>
                {!drivers.some((d) => d.id === spec.driver) && <option value={spec.driver}>No disponible: usa Normativo</option>}
                {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}
          </Field>
          <Switch
            label="Supervisor de seguridad" checked={spec.supervised} onChange={(supervised) => updateVehicle(id, { supervised })}
            hint="Frena si el modelo va a chocar o a saltarse una señal. Quítalo para verlo sin ayuda."
          />
          <div className="columns">
            <Field label="Tipo">
              {(f) => (
                <select id={f} value={spec.type} onChange={(e) => updateVehicle(id, { type: e.target.value as VehicleTypeId })}>
                  {Object.values(VEHICLES).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              )}
            </Field>
            <NumberField key={`d${id}`} label="Sale a los (s)" value={spec.departAt} onCommit={(n) => updateVehicle(id, { departAt: n ?? 0 })} />
            <NumberField
              key={`c${id}`} label="Tope (km/h)" value={spec.cruiseSpeed ?? null} placeholder="Límite"
              onCommit={(n) => updateVehicle(id, { cruiseSpeed: n || undefined })}
            />
          </div>
        </section>
      )}

      {live && (
        <section>
          <h2>Balance</h2>
          <dl className="stats">
            <div><dt>Nota</dt><dd>{score(live.stats)}/100</dd></div>
            <div><dt>Recorrido</dt><dd>{metres(live.stats.distance)}</dd></div>
            <div><dt>Velocidad media</dt><dd>{kmh(live.stats.meanSpeed)}</dd></div>
            <div><dt>Parado</dt><dd>{Math.round(live.stats.stoppedTime)} s</dd></div>
            <div><dt>Infracciones</dt><dd>{live.stats.infractions}</dd></div>
            <div><dt>Frenazos</dt><dd>{live.stats.hardBrakes}</dd></div>
            <div><dt>TTC mínimo</dt><dd>{Number.isFinite(live.stats.minTtc) ? `${decimal(live.stats.minTtc)} s` : "–"}</dd></div>
            <div><dt>Ayudas del supervisor</dt><dd>{live.stats.interventions}</dd></div>
            <div><dt>Energía</dt><dd>{decimal(live.body.energy / 3.6e6, 3)} kWh</dd></div>
            <div><dt>Vehículo</dt><dd>{model.label}, {decimal(model.mass / 1000)} t</dd></div>
          </dl>
        </section>
      )}
      {spec && (
        <section>
          <Button tone="danger" icon={<LuTrash2 aria-hidden />} onClick={() => removeVehicle(id)}>Quitar vehículo</Button>
        </section>
      )}
    </>
  );
}

function NumberField({ label, value, placeholder, onCommit }: {
  label: string; value: number | null; placeholder?: string; onCommit: (n: number | null) => void;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <input
          id={id} type="number" min={0} max={999} defaultValue={value ?? ""} placeholder={placeholder}
          onBlur={(e) => {
            const n = e.target.value === "" ? null : Math.max(0, Math.min(999, Number(e.target.value)));
            if (n !== value) onCommit(n);
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
    </Field>
  );
}
