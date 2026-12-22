import type { Statistic } from "../core/analysis/batch";
import { decimal } from "./format";

const W = 296;
const ROW = 24;
const LABEL = 104;
const VALUE = 66;

/** Media de cada modelo con una barra y su desviación típica con un bigote. */
export function DeviationChart({ title, unit, digits, rows }: {
  title: string; unit: string; digits: number;
  rows: { name: string; value: Statistic | null }[];
}) {
  const max = Math.max(...rows.map(({ value: v }) => (v ? v.mean + (v.sd ?? 0) : 0)), 1e-9);
  const x = (v: number) => LABEL + (Math.max(0, v) / max) * (W - LABEL - VALUE);
  const text = (v: Statistic) => `${decimal(v.mean, digits)}${v.sd === null ? "" : ` ± ${decimal(v.sd, digits)}`}`;
  const height = rows.length * ROW + 2;
  return (
    <figure className="chart">
      <figcaption>{title}{unit && <span>{unit}</span>}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`${title}: ${rows.map((r) => `${r.name}, ${r.value ? text(r.value) : "sin datos"}`).join("; ")}`}>
        <line x1={LABEL} x2={LABEL} y1={0} y2={height} className="grid" />
        {rows.map(({ name, value }, i) => {
          const y = i * ROW + ROW / 2 + 1;
          const end = value ? x(value.mean) : LABEL;
          return (
            <g key={name}>
              <title>{value ? `${name}: ${text(value)} ${unit} (${value.n} ${value.n === 1 ? "tanda" : "tandas"})` : `${name}: sin datos`}</title>
              <rect x={0} y={y - ROW / 2} width={W} height={ROW} fill="transparent" />
              <text x={LABEL - 7} y={y} textAnchor="end" dominantBaseline="central" className="label">{name.length > 17 ? `${name.slice(0, 16)}…` : name}</text>
              {end - LABEL > 0.5 && <path className="bar" d={barPath(LABEL, end, y, 12)} />}
              {value?.sd ? (
                <path className="whisker" d={`M${x(value.mean - value.sd)},${y}H${x(value.mean + value.sd)}M${x(value.mean - value.sd)},${y - 4}v8M${x(value.mean + value.sd)},${y - 4}v8`} />
              ) : null}
              <text x={W} y={y} textAnchor="end" dominantBaseline="central" className="value">{value ? text(value) : "–"}</text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** Rectángulo con el extremo derecho redondeado y la base recta. */
function barPath(x0: number, x1: number, y: number, h: number) {
  const r = Math.min(4, x1 - x0);
  return `M${x0},${y - h / 2}H${x1 - r}a${r},${r} 0 0 1 ${r},${r}V${y + h / 2 - r}a${r},${r} 0 0 1 ${-r},${r}H${x0}Z`;
}
