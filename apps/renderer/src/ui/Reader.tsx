import { useEffect, useRef, useState } from 'react';
import { useFridayStore, type UICard } from '../lib/state-store';
import { Icon } from './icons';

export function cardText(card: UICard): string {
  const sources = card.sources?.length
    ? `\n\nSources\n${card.sources.map((s, i) => `[${i + 1}] ${s.title}\n${s.url}`).join('\n')}`
    : '';
  if (card.kind !== 'draft') return `${card.title ?? ''}\n\n${card.body ?? ''}${sources}`.trim();
  return [card.subject && `Subject: ${card.subject}\n`, card.body].filter(Boolean).join('\n');
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn strong"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} size={16} />
      {copied ? 'Copied' : label}
    </button>
  );
}

/** A report or draft at a comfortable reading size. */
export function Reader() {
  const card = useFridayStore((s) => s.cards.find((c) => c.id === s.openCard));
  return card ? <ReaderDialog key={card.id} card={card} /> : null;
}

function ReaderDialog({ card }: { card: UICard }) {
  const patch = useFridayStore((s) => s.patch);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="palette reader"
      aria-label={card.title}
      onClose={() => patch({ openCard: null })}
      onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
    >
      <article>
        <header>
          <h2>{card.title}</h2>
          <CopyButton text={cardText(card)} />
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        <div className="scroll">
          {card.to && <p className="meta">To: {card.to}</p>}
          {card.subject && <p className="meta">Subject: {card.subject}</p>}
          <p>{card.body}</p>
          {card.sources && card.sources.length > 0 && (
            <>
              <h3>Sources</h3>
              <ol>
                {card.sources.map((s) => (
                  <li key={s.url}>
                    <a href={s.url} target="_blank" rel="noreferrer noopener">
                      {s.title || s.url}
                    </a>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
        {card.kind === 'draft' && <p className="meta">Friday has not sent this. Copy it and send it yourself.</p>}
      </article>
    </dialog>
  );
}
