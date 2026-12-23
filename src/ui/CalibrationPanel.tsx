import { useState } from "react";
import { geh, GEH_GOOD, GEH_TARGET } from "../core/calibration/geh";
import type { Calibration, CalibrationStation, Variant } from "../data/calibration";
import { Segmented } from "./controls";
import { decimal } from "./format";

const VARIANTS: { value: Variant; label: string }[] = [
  { value: "before", label: "Sin calibrar" }, { value: "idm", label: "IDM" }, { value: "after", label: "IDM y demanda" },
];
const percent = (x: number) => `${Math.round(x * 100)} %`;

export function CalibrationPanel({ data }: { data: Calibration }) {
  const [variant, setVariant] = useState<Variant>("after");
  const [focus, setFocus] = useState<CalibrationStation | null>(null);
  const r = data.results.find((x) => x.id === variant)!;
  const rows = [
    { label: `Calibración (${r.calibration.sensors} sensores)`, fit: r.calibration },
    { label: `Sensores reservados (${r.validation.sensors})`, fit: r.validation },
    { label: `Días reservados (${data.days.validation.length})`, fit: r.otherDays },
  ];
  const { source } = data;

  return (
    <section>
      <h2>Contra los aforos de Madrid</h2>
      <Segmented label="Qué simulación se compara" value={variant} options={VARIANTS} onChange={setVariant} />
      <div className="figures three">
        <div><strong>{percent(r.calibration.good)}</strong><span>sensores con GEH &lt; {GEH_GOOD}</span></div>
        <div><strong>{decimal(r.calibration.meanGeh)}</strong><span>GEH medio</span></div>
        <div><strong>{decimal(r.calibration.mape, 0)} %</strong><span>error medio</span></div>
      </div>
      <Scatter stations={data.stations} variant={variant} focus={focus} onFocus={setFocus} />
      <p className="hint" aria-live="polite">
        {focus
          ? `${focus.name}: ${focus.observed} medidos, ${focus[variant]} simulados, GEH ${decimal(geh(focus[variant], focus.observed))}.`
          : `El objetivo es que el ${percent(GEH_TARGET)} de los sensores tenga GEH < ${GEH_GOOD}. Pasa por un punto para ver su sensor.`}
      </p>
      <table>
        <thead><tr><th scope="col">Datos</th><th scope="col">GEH &lt; {GEH_GOOD}</th><th scope="col">GEH</th><th scope="col">Error</th></tr></thead>
        <tbody>
          {rows.map(({ label, fit }) => (
            <tr key={label}><th scope="row">{label}</th><td>{percent(fit.good)}</td><td>{decimal(fit.meanGeh)}</td><td>{decimal(fit.mape, 0)} %</td></tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        IDM con {decimal(r.style.headway)} s de separación, {decimal(r.style.minGap)} m parado y {percent(r.style.speed ?? 1)} de la velocidad permitida;{" "}
        {r.demand} veh/h. Media de {data.seeds.length} simulaciones de {data.seconds / 60} minutos.
      </p>
      <details>
        <summary>Todos los sensores</summary>
        <div className="table-scroll" tabIndex={0} role="group" aria-label="Todos los sensores">
          <table>
            <thead><tr><th scope="col">Sensor</th><th scope="col">Medido</th><th scope="col">Simulado</th><th scope="col">GEH</th></tr></thead>
            <tbody>
              {data.stations.map((s) => (
                <tr key={s.id}>
                  <th scope="row">{s.name}{s.role === "validation" && " (reservado)"}</th>
                  <td>{s.observed}</td><td>{s[variant]}</td><td>{decimal(geh(s[variant], s.observed))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="hint">
        Laborables de noviembre de 2026, de {data.hour} a {data.hour + 1} h. <a href={source.url} target="_blank" rel="noreferrer">{source.text}</a>,{" "}
        licencia <a href={source.licenseUrl} target="_blank" rel="noreferrer">{source.license}</a>.
      </p>
    </section>
  );
}

const W = 296;
const H = 226;
const LEFT = 34;
const BOTTOM = 26;

/** Medido frente a simulado; dentro de la banda, GEH < 5. */
function Scatter({ stations, variant, focus, onFocus }: {
  stations: CalibrationStation[]; variant: Variant; focus: CalibrationStation | null; onFocus: (s: CalibrationStation | null) => void;
}) {
  // La escala es la misma en las tres variantes, para que se vea moverse los puntos.
  const max = Math.ceil(Math.max(...stations.flatMap((s) => [s.observed, s.before, s.idm, s.after])) / 500) * 500;
  const x = (v: number) => LEFT + (v / max) * (W - LEFT - 8);
  const y = (v: number) => H - BOTTOM - (Math.min(v, max) / max) * (H - BOTTOM - 8);
  const steps = Array.from({ length: 41 }, (_, i) => (i / 40) * max);
  const edge = (sign: 1 | -1) => steps.map((o) => ({ o, s: gehLimit(o, sign) }));
  const band = [...edge(1), ...edge(-1).reverse()].map(({ o, s }, i) => `${i ? "L" : "M"}${x(o).toFixed(1)},${y(s).toFixed(1)}`).join("");
  const ticks = Array.from({ length: Math.floor(max / 1000) + 1 }, (_, i) => i * 1000);
  return (
    <figure className="chart">
      <figcaption>Simulado frente a medido<span>veh/h</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Intensidad simulada frente a medida en cada sensor" onPointerLeave={() => onFocus(null)}>
        <path className="band" d={`${band}Z`} />
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={LEFT} x2={W - 8} y1={y(t)} y2={y(t)} />
            <text x={LEFT - 5} y={y(t)} textAnchor="end" dominantBaseline="central">{t}</text>
            <text x={x(t)} y={H - BOTTOM + 13} textAnchor="middle">{t}</text>
          </g>
        ))}
        <path className="reference" d={`M${x(0)},${y(0)}L${x(max)},${y(max)}`} />
        <text x={W - 8} y={H - 2} textAnchor="end">Medido</text>
        {stations.map((s) => (
          <g
            key={s.id} tabIndex={0} role="img" onPointerEnter={() => onFocus(s)} onFocus={() => onFocus(s)} onBlur={() => onFocus(null)}
            aria-label={`${s.name}: ${s.observed} medidos, ${s[variant]} simulados`}
          >
            <circle cx={x(s.observed)} cy={y(s[variant])} r={11} fill="transparent" />
            <circle className={s.role === "validation" ? "dot held" : "dot"} cx={x(s.observed)} cy={y(s[variant])} r={focus === s ? 6 : 4.5} />
          </g>
        ))}
      </svg>
      <ul className="legend">
        <li><i className="dot-key" aria-hidden />Para calibrar</li>
        <li><i className="dot-key held" aria-hidden />Reservado</li>
        <li><i className="band-key" aria-hidden />GEH &lt; {GEH_GOOD}</li>
      </ul>
    </figure>
  );
}

/** Intensidad simulada con GEH justo en el límite: 2(s − o)² = 25(s + o). */
function gehLimit(o: number, sign: 1 | -1): number {
  const g = GEH_GOOD ** 2;
  const b = 4 * o + g;
  return Math.max(0, (b + sign * Math.sqrt(Math.max(0, b * b - 8 * (2 * o * o - g * o)))) / 4);
}
