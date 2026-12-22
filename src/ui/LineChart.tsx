import { useState } from "react";
import type { TelemetryRow } from "../core/analysis/telemetry";
import { decimal } from "./format";

const W = 288;
const H = 84;
const PAD = { left: 28, right: 6, top: 6, bottom: 16 };
/** Segundos que abarca la gráfica. */
const SPAN = 60;

/** Evolución de una variable en el último minuto, con lectura al pasar el cursor. */
export function LineChart({ rows, value, reference, title, unit, range, digits = 0 }: {
  rows: readonly TelemetryRow[];
  value: (r: TelemetryRow) => number;
  /** Línea gris de comparación, por ejemplo el límite de velocidad. */
  reference?: { value: (r: TelemetryRow) => number; label: string };
  title: string;
  unit: string;
  range: [number, number];
  digits?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const recent = rows.slice(-SPAN * 10);
  const end = Math.max(recent.at(-1)?.time ?? 0, (recent[0]?.time ?? 0) + 10);
  const start = Math.max(recent[0]?.time ?? 0, end - SPAN);
  const x = (t: number) => PAD.left + ((t - start) / (end - start)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (Math.min(range[1], Math.max(range[0], v)) - range[0]) / (range[1] - range[0])) * (H - PAD.top - PAD.bottom);
  const path = (f: (r: TelemetryRow) => number) => recent.map((r, i) => `${i ? "L" : "M"}${x(r.time).toFixed(1)},${y(f(r)).toFixed(1)}`).join("");
  const time = hover === null ? null : start + ((hover - PAD.left) / (W - PAD.left - PAD.right)) * (end - start);
  const shown = time === null ? recent.at(-1)
    : recent.reduce<TelemetryRow | undefined>((a, r) => (!a || Math.abs(r.time - time) < Math.abs(a.time - time) ? r : a), undefined);
  const ticks = range[0] < 0 ? [range[0], 0, range[1]] : [range[0], (range[0] + range[1]) / 2, range[1]];

  return (
    <figure className="chart">
      <figcaption>
        {title}
        {shown && (
          <span>
            <strong>{decimal(value(shown), digits)} {unit}</strong>
            {reference && ` · ${reference.label} ${decimal(reference.value(shown), digits)}`}
            {hover !== null && ` · ${Math.round(shown.time)} s`}
          </span>
        )}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title} en el último minuto. Los datos completos están en la telemetría CSV.`}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(W - PAD.right, Math.max(PAD.left, ((e.clientX - box.left) / box.width) * W)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 5} y={y(t)} textAnchor="end" dominantBaseline="middle">{t}</text>
          </g>
        ))}
        <text x={PAD.left} y={H - 3}>{Math.round(start)} s</text>
        <text x={W - PAD.right} y={H - 3} textAnchor="end">{Math.round(end)} s</text>
        {reference && <path d={path(reference.value)} className="reference" />}
        <path d={path(value)} className="series" />
        {hover !== null && shown && (
          <>
            <line x1={x(shown.time)} x2={x(shown.time)} y1={PAD.top} y2={H - PAD.bottom} className="cursor" />
            <circle cx={x(shown.time)} cy={y(value(shown))} r={4} className="dot" />
          </>
        )}
      </svg>
    </figure>
  );
}
