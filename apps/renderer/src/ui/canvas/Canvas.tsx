import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { CALCS, calcValues, rankOptions, type CanvasBlock } from '@friday/shared';
import type { Controller } from '../../lib/controller';
import { useFridayStore } from '../../lib/state-store';
import { saveUrl } from '../../lib/download';
import { trackLight } from '../Panel';
import { Icon } from '../icons';
import { Chart, format } from './Chart';
import { Diagram } from './Diagram';
import { MapBlock } from './MapBlock';

type Of<T extends CanvasBlock['type']> = Extract<CanvasBlock, { type: T }>;

/** The large area in the middle that Friday draws on while talking. */
export function CanvasView({ controller }: { controller: Controller | null }) {
  const canvas = useFridayStore((s) => s.canvas);
  const wide = useFridayStore((s) => s.canvasWide);
  const patch = useFridayStore((s) => s.patch);
  const body = useRef<HTMLDivElement>(null);
  const blocks = canvas?.blocks;
  const before = useRef<CanvasBlock[]>([]);

  // After a change, bring the part that changed into view.
  useEffect(() => {
    const old = before.current;
    before.current = blocks ?? [];
    if (!blocks || old.length === 0) return;
    const text = new Map(old.map((b) => [b.id, JSON.stringify(b)]));
    const changed = blocks.find((b) => text.get(b.id) !== JSON.stringify(b));
    if (changed) body.current?.querySelector(`[data-block="${CSS.escape(changed.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [blocks]);

  if (!canvas) return null;
  return (
    <section className="glass canvas" aria-label={canvas.title} onPointerMove={trackLight}>
      <header>
        <h2>{canvas.title}</h2>
        <button type="button" className="icon-btn small" aria-pressed={wide} aria-label={wide ? 'Smaller' : 'Larger'} title={wide ? 'Smaller' : 'Larger'} onClick={() => patch({ canvasWide: !wide })}>
          <Icon name={wide ? 'shrink' : 'expand'} size={16} />
        </button>
        <button type="button" className="icon-btn small" aria-label="Close" title="Close (it stays in Display)" onClick={() => controller?.closeCanvas()}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <div ref={body} className="scroll blocks" key={canvas.id}>
        {canvas.blocks.map((b) => (
          <div key={b.id} className="block" data-block={b.id} data-type={b.type}>
            {b.title && <h3>{b.title}</h3>}
            <Guard>
              <Block block={b} />
            </Guard>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The model writes the blocks, so one that cannot be drawn must not take the page with it. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p className="empty">This part could not be drawn. Ask Friday to try again.</p> : this.props.children;
  }
}

function Block({ block }: { block: CanvasBlock }) {
  switch (block.type) {
    case 'text': return <p className="prose">{block.text}</p>;
    case 'table': return <Table block={block} />;
    case 'chart': return <Chart block={block} />;
    case 'timeline':
      return <ol className="timeline">{block.items.map((t, i) => <li key={i}><time>{t.when}</time><div><b>{t.title}</b>{t.detail && <p>{t.detail}</p>}</div></li>)}</ol>;
    case 'steps': return <Steps block={block} />;
    case 'map': return <MapBlock key={block.places.map((p) => p.name).join()} block={block} />;
    case 'diagram': return <Diagram block={block} />;
    case 'drawing': return <Drawing block={block} />;
    case 'picture':
      return (
        <figure>
          <img src={block.dataUrl} alt={block.caption ?? ''} />
          <button type="button" className="btn" onClick={() => saveUrl(block.dataUrl, `${block.caption ?? 'Picture'}.png`)}><Icon name="download" size={16} />Download</button>
        </figure>
      );
    case 'scores': return <Scores key={JSON.stringify(block)} block={block} />;
    case 'calculator': return <Calculator key={JSON.stringify(block)} block={block} />;
    case 'breathing': return <Breathing key={JSON.stringify(block)} block={block} />;
  }
}

function Table({ block }: { block: Of<'table'> }) {
  const best = block.best?.trim().toLowerCase();
  const numeric = block.columns.map((_, c) => c > 0 && block.rows.length > 0 && block.rows.every((r) => !r[c] || /^[₹$€£]?\s?-?[\d.,]+\s?(%|[a-zA-Z]{1,3})?$/.test(r[c])));
  return (
    <div className="scroll table-wrap">
      <table>
        <thead><tr>{block.columns.map((c, i) => <th key={i} data-num={numeric[i]}>{c}</th>)}</tr></thead>
        <tbody>
          {block.rows.map((r, y) => {
            const pick = best !== undefined && r[0]?.trim().toLowerCase() === best;
            return <tr key={`${r[0]}-${y}`} data-best={pick}>{r.map((v, i) => <td key={i} data-num={numeric[i]}>{v}{pick && i === 0 && <em>Best pick</em>}</td>)}</tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}

function Steps({ block }: { block: Of<'steps'> }) {
  const now = useRef<HTMLLIElement>(null);
  useEffect(() => {
    now.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [block.current]);
  return (
    <ol className="steps">
      {block.items.map((text, i) => {
        const state = !block.current ? 'plain' : i + 1 < block.current ? 'done' : i + 1 === block.current ? 'now' : 'next';
        return <li key={i} ref={state === 'now' ? now : undefined} data-state={state} aria-current={state === 'now' ? 'step' : undefined}><i>{state === 'done' ? <Icon name="check" size={14} /> : i + 1}</i><span>{text}</span></li>;
      })}
    </ol>
  );
}

function Drawing({ block }: { block: Of<'drawing'> }) {
  // Shown as a picture, never as part of the page, so nothing inside it can run or load.
  const [url, setUrl] = useState('');
  useEffect(() => {
    const svg = /xmlns=/.test(block.svg) ? block.svg : block.svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    const made = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    setUrl(made);
    setBroken(false);
    return () => URL.revokeObjectURL(made);
  }, [block.svg]);
  const [broken, setBroken] = useState(false);
  const picture = useRef<HTMLImageElement>(null);
  const save = () => {
    const img = picture.current;
    if (!img) return;
    const ratio = img.naturalHeight / img.naturalWidth || 1;
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = Math.round(1600 * ratio);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    saveUrl(canvas.toDataURL('image/png'), `${block.title ?? block.caption ?? 'Drawing'}.png`);
  };
  if (broken) return <p className="empty">This drawing has a mistake in it. Ask Friday to draw it again.</p>;
  return (
    <figure>
      {url && <img ref={picture} src={url} alt={block.caption ?? block.title ?? 'Drawing'} onError={(e) => e.currentTarget.src === url && setBroken(true)} />}
      {block.caption && <figcaption>{block.caption}</figcaption>}
      <button type="button" className="btn" onClick={save}><Icon name="download" size={16} />Download</button>
    </figure>
  );
}

function Scores({ block }: { block: Of<'scores'> }) {
  const [weights, setWeights] = useState(block.criteria.map((c) => c.weight));
  const criteria = block.criteria.map((c, i) => ({ ...c, weight: weights[i] }));
  const ranked = rankOptions({ ...block, criteria });
  return (
    <div className="scores">
      <ul className="ranking">
        {ranked.map((o, i) => <li key={o.name} data-best={i === 0}><span>{o.name}</span><div><i style={{ transform: `scaleX(${o.score / 10})` }} /></div><b>{o.score.toFixed(1)}</b></li>)}
      </ul>
      <div className="scroll table-wrap">
        <table>
          <thead><tr><th>What matters</th><th>How much</th>{block.options.map((o) => <th key={o.name} data-num>{o.name}</th>)}</tr></thead>
          <tbody>
            {block.criteria.map((c, i) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td><input type="range" min={0} max={10} step={1} value={weights[i]} aria-label={`How much ${c.name} matters`} onChange={(e) => setWeights(weights.map((w, k) => (k === i ? Number(e.target.value) : w)))} /></td>
                {block.options.map((o) => <td key={o.name} data-num>{o.scores[i] ?? 0}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function money(value: number, unit: string): string {
  const text = value.toLocaleString('en-IN', { maximumFractionDigits: unit === '₹' && Math.abs(value) >= 100 ? 0 : 2 });
  return unit === '₹' ? `₹${text}` : unit === '%' ? `${text}%` : unit ? `${text} ${unit}` : text;
}

function Calculator({ block }: { block: Of<'calculator'> }) {
  const calc = CALCS[block.calc];
  const [values, setValues] = useState(() => calcValues(block.calc, block.values));
  const results = calc.run(values);
  return (
    <div className="calc">
      <div className="calc-inputs">
        {calc.inputs.map((i) => {
          const max = Math.max(i.max, block.values[i.key] ?? 0);
          return (
            <label key={i.key}>
              <span>{i.label}<b>{money(values[i.key], i.unit)}</b></span>
              <input type="range" min={i.min} max={max} step={i.step} value={values[i.key]} onChange={(e) => setValues({ ...values, [i.key]: Number(e.target.value) })} />
            </label>
          );
        })}
      </div>
      <dl>{results.map((r) => <div key={r.label} data-main={r.main ?? false}><dt>{r.label}</dt><dd>{money(r.value, r.unit)}</dd></div>)}</dl>
      {calc.note && <p className="empty">{calc.note}</p>}
    </div>
  );
}

const BREATH = ['Breathe in', 'Hold', 'Breathe out', 'Hold'];

function Breathing({ block }: { block: Of<'breathing'> }) {
  const pattern = block.pattern.length === 2 ? [block.pattern[0], 0, block.pattern[1], 0] : [...block.pattern, 0].slice(0, 4);
  const cycle = pattern.reduce((a, b) => a + b, 0) || 1;
  const [t, setT] = useState(0);
  const total = block.minutes * 60;
  const over = t >= total;
  useEffect(() => {
    if (over) return;
    const started = performance.now() - t * 1000;
    const timer = setInterval(() => setT((performance.now() - started) / 1000), 100);
    return () => clearInterval(timer);
  }, [over]);
  let within = t % cycle;
  let phase = 0;
  while (phase < 3 && within >= pattern[phase]) within -= pattern[phase++];
  const share = pattern[phase] ? within / pattern[phase] : 1;
  const ease = (1 - Math.cos(Math.PI * share)) / 2;
  const size = phase === 0 ? ease : phase === 1 ? 1 : phase === 2 ? 1 - ease : 0;
  const left = Math.max(0, Math.ceil(total - t));
  return (
    <div className="breathing">
      <div><i style={{ transform: `scale(${0.45 + size * 0.55})` }} /><b>{over ? 'Well done' : BREATH[phase]}</b>{!over && <span>{Math.ceil(pattern[phase] - within)}</span>}</div>
      <p className="empty">{over ? 'Take a moment before you go on.' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`}</p>
    </div>
  );
}
