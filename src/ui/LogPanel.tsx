import { useState } from "react";
import { EVENT_LABEL, isInfraction } from "../core/simulation/metrics";
import { mapRef } from "../map/mapRef";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { Segmented } from "./controls";
import { clock } from "./format";

const LIMIT = 150;

export function LogPanel() {
  const [filter, setFilter] = useState<"all" | "infractions">("all");
  const { select, network } = useApp();
  useApp((s) => s.tick);
  const { world } = engine;
  const events = (world?.events ?? []).filter((e) => filter === "all" || isInfraction(e.kind));
  return (
    <section>
      <h2>Registro</h2>
      <Segmented
        label="Filtrar" value={filter} onChange={setFilter}
        options={[{ value: "all", label: "Todo" }, { value: "infractions", label: "Infracciones y choques" }]}
      />
      {!events.length && <p className="hint">Nada que contar por ahora. Aquí aparecerán llegadas, infracciones, choques y bloqueos.</p>}
      <ul className="events">
        {events.slice(-LIMIT).reverse().map((e, i) => (
          <li key={events.length - i}>
            <button
              type="button"
              onClick={() => {
                if (world!.find(e.vehicleId)) select({ kind: "vehicle", id: e.vehicleId });
                mapRef.current?.jumpTo({ center: network!.projection.toLngLat(e.position), zoom: 18.5 });
              }}
            >
              <time>{clock(e.time)}</time>
              <span className={isInfraction(e.kind) ? "bad" : ""}>{EVENT_LABEL[e.kind]}<small>{e.vehicleName}{e.detail && ` · ${e.detail}`}</small></span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
