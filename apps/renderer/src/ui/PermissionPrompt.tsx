import { useEffect, useState } from 'react';
import { SCOPES } from '@friday/shared';
import type { Controller } from '../lib/controller';
import { PROVIDER_LABELS } from '../lib/format';
import { useFridayStore } from '../lib/state-store';
import { Icon } from './icons';

/**
 * The only way to give a permission: a click here or in "Your data". Nothing
 * said, typed or written by the model can press these buttons.
 */
export function PermissionPrompt({ controller, win = window }: { controller: Controller | null; win?: Window }) {
  const ask = useFridayStore((s) => s.asks[0]);
  const screen = useFridayStore((s) => s.screenAsk);
  const llm = useFridayStore((s) => s.llm);
  const [now, setNow] = useState(() => Date.now());
  const until = ask?.expiresAt ?? screen?.expiresAt;

  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const timer = win.setInterval(() => setNow(Date.now()), 500);
    return () => win.clearInterval(timer);
  }, [until, win]);

  if (!until) return null;
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  const provider = PROVIDER_LABELS[llm?.provider ?? ''] ?? 'your AI provider';

  if (!ask) {
    return (
      <section className="ask" role="alertdialog" aria-label="Show Friday your screen">
        <h2>
          <Icon name="computer" />
          What should Friday look at?
        </h2>
        <p>Choose a window or screen. Friday takes one picture and stops.</p>
        <footer>
          <time>{left} s</time>
          <button type="button" className="btn" onClick={() => controller?.shareScreen(false)}>
            Cancel
          </button>
          <button type="button" className="btn strong" onClick={() => controller?.shareScreen(true)}>
            Choose
          </button>
        </footer>
      </section>
    );
  }

  const names = ask.scopes.map((s) => SCOPES[s]);
  return (
    <section className="ask" role="alertdialog" aria-label="Friday needs your permission">
      <h2>
        <Icon name="shield" />
        {ask.kind === 'scope' ? 'May Friday read this?' : 'May Friday send this to the web?'}
      </h2>
      {ask.kind === 'scope' ? (
        <>
          <ul>
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p>What it reads goes to {provider} to answer you. A yes ends by itself after 24 hours.</p>
        </>
      ) : (
        <>
          <blockquote>{ask.detail}</blockquote>
          <p>
            This answer uses private data ({names.join(', ').toLowerCase()}). Check that nothing private is in the text
            above.
          </p>
        </>
      )}
      <footer>
        <time title="No answer counts as a no">{left} s</time>
        <button type="button" className="btn" onClick={() => controller?.answerAsk(ask.id, false)}>
          No
        </button>
        <button type="button" className="btn strong" onClick={() => controller?.answerAsk(ask.id, true)}>
          {ask.kind === 'scope' ? 'Allow for 24 hours' : 'Send this once'}
        </button>
      </footer>
    </section>
  );
}
