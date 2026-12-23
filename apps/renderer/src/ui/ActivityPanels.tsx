import { useFridayStore, type UICard } from '../lib/state-store';
import { millis, toolLabel } from '../lib/format';
import { Icon } from './icons';
import { Panel } from './Panel';

const STATUS: Record<string, string> = {
  pending: 'Starting',
  running: 'Running',
  success: 'Done',
  error: 'Failed',
};

export function ToolsPanel() {
  const tools = useFridayStore((s) => s.tools);
  return (
    <Panel title="Tool activity" className="tools">
      {tools.length === 0 ? (
        <p className="empty">Tools Friday uses will show here as they run.</p>
      ) : (
        <ol className="scroll">
          {[...tools].reverse().map((t) => (
            <li key={t.id} data-status={t.status}>
              <div>
                <b>{toolLabel(t.name)}</b>
                <span>
                  {STATUS[t.status] ?? t.status}
                  {typeof t.durationMs === 'number' && `, ${millis(t.durationMs)}`}
                </span>
              </div>
              {(t.outputPreview ?? t.inputPreview) && <code>{t.outputPreview ?? t.inputPreview}</code>}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function Card({ card }: { card: UICard }) {
  const clear = useFridayStore((s) => s.clearCards);
  return (
    <li data-tone={card.tone}>
      <button type="button" className="icon-btn small" aria-label="Dismiss" onClick={() => clear(card.id)}>
        <Icon name="close" size={14} />
      </button>
      {card.title && <h3>{card.title}</h3>}
      {card.items ? (
        <ul>
          {card.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      ) : null}
      {card.url && <img src={card.url} alt={card.body ?? ''} />}
      {card.body && <p>{card.body}</p>}
    </li>
  );
}

export function DisplayPanel() {
  const cards = useFridayStore((s) => s.cards);
  const clear = useFridayStore((s) => s.clearCards);
  return (
    <Panel
      title="Display"
      className="display"
      actions={
        cards.length > 1 && (
          <button type="button" className="text-btn" onClick={() => clear()}>
            Clear all
          </button>
        )
      }
    >
      {cards.length === 0 ? (
        <p className="empty">Ask Friday to show you something and it will appear here.</p>
      ) : (
        <ol className="scroll cards">
          {[...cards].reverse().map((c) => (
            <Card key={c.id} card={c} />
          ))}
        </ol>
      )}
    </Panel>
  );
}
