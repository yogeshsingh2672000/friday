import { useFridayStore, type UICard } from '../lib/state-store';
import { describeToolInput, describeToolOutput, millis, toolLabel } from '../lib/format';
import { Icon } from './icons';
import { Panel } from './Panel';
import { CopyButton, cardText } from './Reader';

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
              {t.outputPreview ? (
                <p>{describeToolOutput(t.name, t.outputPreview)}</p>
              ) : (
                t.inputPreview && <p>{describeToolInput(t.name, t.inputPreview)}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function Card({ card }: { card: UICard }) {
  const clear = useFridayStore((s) => s.clearCards);
  const patch = useFridayStore((s) => s.patch);
  const long = card.kind === 'draft' || card.kind === 'report';
  return (
    <li data-tone={card.tone} data-kind={card.kind}>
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
      {card.subject && <p className="meta">{card.subject}</p>}
      {card.body && <p>{card.body}</p>}
      {long && (
        <footer>
          <button type="button" className="btn" onClick={() => patch({ openCard: card.id })}>
            Open
          </button>
          <CopyButton text={cardText(card)} />
        </footer>
      )}
    </li>
  );
}

export function DisplayPanel() {
  const cards = useFridayStore((s) => s.cards);
  const research = useFridayStore((s) => s.research);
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
      {research && (
        <p className="progress" role="status">
          <i aria-hidden />
          {research}
        </p>
      )}
      {cards.length === 0 && !research ? (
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
