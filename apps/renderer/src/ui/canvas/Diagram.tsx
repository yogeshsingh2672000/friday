import type { CanvasBlock } from '@friday/shared';

type Block = Extract<CanvasBlock, { type: 'diagram' }>;
const W = 150;
const LINE = 17;
const GAP_X = 34;
const GAP_Y = 58;

function wrap(label: string): string[] {
  const lines = [''];
  for (const word of label.split(/\s+/)) {
    const last = lines.length - 1;
    if (`${lines[last]} ${word}`.trim().length <= 19 || !lines[last]) lines[last] = `${lines[last]} ${word}`.trim();
    else lines.push(word);
  }
  return lines.slice(0, 4);
}

/** Rows by distance from the start; a link that closes a loop does not push anything down. */
function layers(block: Block): string[][] {
  const ids = block.nodes.map((n) => n.id);
  const depth = new Map(ids.map((id) => [id, 0]));
  const visiting = new Set<string>();
  const visit = (id: string, d: number) => {
    if (visiting.has(id) || !depth.has(id)) return;
    if (d < depth.get(id)! || (d === depth.get(id) && d > 0 && done.has(id))) return;
    depth.set(id, d);
    done.add(id);
    visiting.add(id);
    for (const l of block.links) if (l.from === id && l.to !== id) visit(l.to, d + 1);
    visiting.delete(id);
  };
  const done = new Set<string>();
  const targets = new Set(block.links.map((l) => l.to));
  const roots = ids.filter((id) => !targets.has(id));
  for (const id of roots.length ? roots : ids.slice(0, 1)) visit(id, 0);
  for (const id of ids) if (!done.has(id)) visit(id, 0);
  const rows: string[][] = [];
  for (const id of ids) (rows[depth.get(id)!] ??= []).push(id);
  return rows.filter(Boolean);
}

export function Diagram({ block }: { block: Block }) {
  const label = new Map(block.nodes.map((n) => [n.id, wrap(n.label)]));
  const rows = layers(block);
  // Order each row by where its parents are, which removes most crossings.
  rows.forEach((row, r) => {
    if (r === 0) return;
    const above = rows[r - 1];
    const place = (id: string) => {
      const from = block.links.filter((l) => l.to === id).map((l) => above.indexOf(l.from)).filter((i) => i >= 0);
      return from.length ? from.reduce((a, b) => a + b, 0) / from.length : row.indexOf(id);
    };
    row.sort((a, b) => place(a) - place(b));
  });
  const width = Math.max(...rows.map((r) => r.length * (W + GAP_X) - GAP_X)) + 60;
  const at = new Map<string, { x: number; y: number; h: number }>();
  let y = 8;
  for (const row of rows) {
    const h = Math.max(...row.map((id) => label.get(id)!.length)) * LINE + 20;
    const from = (width - (row.length * (W + GAP_X) - GAP_X)) / 2;
    row.forEach((id, i) => at.set(id, { x: from + i * (W + GAP_X), y, h }));
    y += h + GAP_Y;
  }
  return (
    <div className="scroll diagram">
      <svg viewBox={`0 0 ${width} ${y - GAP_Y + 10}`} style={{ width: Math.min(width * 1.15, 900), maxWidth: '100%' }} role="img" aria-label={block.title ?? 'Diagram'}>
        <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 8 4 0 8Z" /></marker></defs>
        {block.links.map((l, i) => {
          const [a, b] = [at.get(l.from), at.get(l.to)];
          if (!a || !b || a === b) return null;
          const down = b.y > a.y;
          const same = b.y === a.y;
          const right = b.x > a.x;
          const [x1, y1] = same ? [a.x + (right ? W : 0), a.y + a.h / 2] : down ? [a.x + W / 2, a.y + a.h] : [a.x + W, a.y + a.h / 2];
          const [x2, y2] = same ? [b.x + (right ? 0 : W), b.y + b.h / 2] : down ? [b.x + W / 2, b.y - 2] : [b.x + W + 2, b.y + b.h / 2];
          const d = same ? `M${x1} ${y1}L${x2} ${y2}` : down ? `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}` : `M${x1} ${y1}C${x1 + 44} ${y1} ${x2 + 44} ${y2} ${x2} ${y2}`;
          return (
            <g key={i} className="link">
              <path d={d} markerEnd="url(#arrow)" />
              {l.label && <text x={(x1 + x2) / 2 + (down || same ? 0 : 38)} y={(y1 + y2) / 2 + (same ? -6 : 4)}>{l.label}</text>}
            </g>
          );
        })}
        {[...at].map(([id, p]) => (
          <g key={id} className="node">
            <rect x={p.x} y={p.y} width={W} height={p.h} rx="9" />
            {label.get(id)!.map((line, i, all) => <text key={i} x={p.x + W / 2} y={p.y + p.h / 2 + (i - (all.length - 1) / 2) * LINE + 5}>{line}</text>)}
          </g>
        ))}
      </svg>
    </div>
  );
}
