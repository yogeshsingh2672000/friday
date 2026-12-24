import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { CanvasBlock } from '@friday/shared';

type ChartBlock = Extract<CanvasBlock, { type: 'chart' }>;

/** Checked for colour-blind separation and contrast on the canvas background; keep the order. */
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];
const REST = '#6b7888';
const PAD = { top: 14, right: 16, bottom: 26, left: 54 };
const HEIGHT = 250;

export function format(value: number, unit = ''): string {
  const big = Math.abs(value) >= 1e5;
  const text = value.toLocaleString('en-IN', big ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 });
  if (!unit) return text;
  return /^[₹$€£]$/.test(unit) ? unit + text : unit === '%' ? `${text}%` : `${text} ${unit}`;
}

function scale(values: number[], fromZero: boolean): { min: number; max: number; ticks: number[] } {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (fromZero) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  if (min === max) max = min + (Math.abs(min) || 1);
  const rough = (max - min) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough)!;
  const first = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let t = first; ; t += step) {
    ticks.push(+t.toPrecision(12));
    if (t >= max - step * 1e-9) break;
  }
  return { min: first, max: ticks.at(-1)!, ticks };
}

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function Chart({ block }: { block: ChartBlock }) {
  const [ref, width] = useWidth();
  const [asTable, setAsTable] = useState(false);
  const { series } = block;
  return (
    <div ref={ref} className="chart">
      {asTable ? (
        <div className="scroll table-wrap">
          <table>
            <thead><tr><th />{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead>
            <tbody>
              {block.labels.map((l, i) => (
                <tr key={i}><td>{l}</td>{series.map((s) => <td key={s.name}>{s.values[i] === undefined ? '' : format(s.values[i], block.unit)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : block.kind === 'pie' ? <Pie block={block} /> : <Plot block={block} width={width} />}
      <footer>
        {block.kind !== 'pie' && series.length > 1 && (
          <ul className="legend">{series.map((s, i) => <li key={s.name}><i style={{ background: SERIES[i] }} />{s.name}</li>)}</ul>
        )}
        <button type="button" className="text-btn" onClick={() => setAsTable(!asTable)}>{asTable ? 'Show chart' : 'Show numbers'}</button>
      </footer>
    </div>
  );
}

function Plot({ block, width }: { block: ChartBlock; width: number }) {
  const [at, setAt] = useState<number | null>(null);
  const { labels, series, unit, kind } = block;
  const n = labels.length;
  const { min, max, ticks } = scale(series.flatMap((s) => s.values.slice(0, n)), kind === 'bar');
  const w = width - PAD.left - PAD.right;
  const h = HEIGHT - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + h - ((v - min) / (max - min)) * h;
  const band = w / n;
  const x = (i: number) => (kind === 'bar' ? PAD.left + band * (i + 0.5) : PAD.left + (n === 1 ? w / 2 : (w * i) / (n - 1)));
  const longest = Math.max(...labels.map((l) => l.length)) * 7 + 14;
  const every = Math.max(1, Math.ceil(longest / (w / Math.max(1, n))));
  const zero = y(Math.max(min, Math.min(0, max)));

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left;
    const i = kind === 'bar' ? Math.floor(px / band) : Math.round((px / w) * (n - 1));
    setAt(Math.max(0, Math.min(n - 1, i)));
  };
  const barW = Math.max(1, Math.min(44, (band * 0.72) / series.length - 2));

  return (
    <div className="plot">
      <svg width={width} height={HEIGHT} role="img" aria-label={`${block.title ?? 'Chart'}: ${series.map((s) => s.name).join(', ')}`} onPointerMove={onMove} onPointerLeave={() => setAt(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">{format(t, unit?.length === 1 ? unit : '')}</text>
          </g>
        ))}
        {labels.map((l, i) => i % every === 0 && (
          <text key={i} x={x(i)} y={HEIGHT - 7} textAnchor={kind === 'line' && i === 0 ? 'start' : kind === 'line' && i > n - 1 - every / 2 && n > 1 ? 'end' : 'middle'}>{l}</text>
        ))}
        {kind === 'bar'
          ? series.map((s, k) => s.values.slice(0, n).map((v, i) => {
              const top = Math.min(y(v), zero);
              const height = Math.max(1, Math.abs(y(v) - zero));
              const left = x(i) + (k - series.length / 2) * (barW + 2) + 1;
              const r = Math.min(4, barW / 2, height);
              const d = v >= 0
                ? `M${left} ${top + height}V${top + r}q0 ${-r} ${r} ${-r}h${barW - 2 * r}q${r} 0 ${r} ${r}V${top + height}Z`
                : `M${left} ${top}V${top + height - r}q0 ${r} ${r} ${r}h${barW - 2 * r}q${r} 0 ${r} ${-r}V${top}Z`;
              return <path key={`${k}-${i}`} d={d} fill={SERIES[k]} opacity={at === null || at === i ? 1 : 0.55} />;
            }))
          : series.map((s, k) => (
              <path key={k} d={s.values.slice(0, n).map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('')} fill="none" stroke={SERIES[k]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            ))}
        {kind === 'line' && (at !== null || n === 1) && (
          <g>
            <line x1={x(at ?? 0)} x2={x(at ?? 0)} y1={PAD.top} y2={PAD.top + h} className="cross" />
            {series.map((s, k) => s.values[at ?? 0] !== undefined && <circle key={k} cx={x(at ?? 0)} cy={y(s.values[at ?? 0])} r="5" fill={SERIES[k]} className="dot" />)}
          </g>
        )}
      </svg>
      {at !== null && (
        <div className="tip" style={{ left: Math.max(4, Math.min(width - 170, x(at) + 12)) }}>
          <b>{labels[at]}</b>
          {series.map((s, k) => s.values[at] !== undefined && (
            <span key={k}><i style={{ background: SERIES[k] }} />{series.length > 1 && s.name} <em>{format(s.values[at], unit)}</em></span>
          ))}
        </div>
      )}
    </div>
  );
}

function Pie({ block }: { block: ChartBlock }) {
  const all = block.labels.map((label, i) => ({ label, value: Math.max(0, block.series[0].values[i] ?? 0) })).filter((s) => s.value > 0).sort((a, b) => b.value - a.value);
  const total = all.reduce((n, s) => n + s.value, 0);
  if (total === 0) return <p className="empty">There is nothing to show.</p>;
  const slices = all.length > 6 ? [...all.slice(0, 5), { label: 'Other', value: all.slice(5).reduce((n, s) => n + s.value, 0) }] : all;
  const color = (i: number) => (slices[i].label === 'Other' ? REST : SERIES[i]);
  let from = 0;
  const arc = (value: number) => {
    const a = from * 2 * Math.PI;
    from += value / total;
    const b = Math.min(from, 0.99999 + (slices.length > 1 ? 1 : 0)) * 2 * Math.PI;
    const p = (r: number, t: number) => `${(100 + r * Math.sin(t)).toFixed(2)} ${(100 - r * Math.cos(t)).toFixed(2)}`;
    const large = b - a > Math.PI ? 1 : 0;
    return `M${p(94, a)}A94 94 0 ${large} 1 ${p(94, b)}L${p(56, b)}A56 56 0 ${large} 0 ${p(56, a)}Z`;
  };
  return (
    <div className="pie">
      <svg viewBox="0 0 200 200" width="190" role="img" aria-label={block.title ?? 'Shares of a whole'}>
        {slices.map((s, i) => <path key={s.label} d={arc(s.value)} fill={color(i)} className="slice"><title>{`${s.label}: ${format(s.value, block.unit)}`}</title></path>)}
      </svg>
      <ul className="legend">
        {slices.map((s, i) => <li key={s.label}><i style={{ background: color(i) }} />{s.label}<b>{Math.round((s.value / total) * 100)}%</b><em>{format(s.value, block.unit)}</em></li>)}
      </ul>
    </div>
  );
}
