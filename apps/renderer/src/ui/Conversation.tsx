import { useEffect, useRef, useState } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore, type Message } from '../lib/state-store';
import { Icon } from './icons';
import { Panel } from './Panel';

const STARTERS = [
  'What time is it in Tokyo?',
  'Show my system info on a card',
  'Give me three ideas for dinner as a list',
];

export function conversationText(messages: Message[]): string {
  return messages.map((m) => `${m.role === 'user' ? 'You' : 'Friday'}: ${m.text}`).join('\n\n');
}

export function Conversation({ controller }: { controller: Controller | null }) {
  const messages = useFridayStore((s) => s.messages);
  const partial = useFridayStore((s) => s.partial);
  const toggle = useFridayStore((s) => s.toggle);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, partial]);

  const started = messages.length > 0 || partial !== '';
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [started]);

  const copy = async () => {
    await navigator.clipboard.writeText(conversationText(messages));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Panel
      title="Conversation"
      className="conversation"
      actions={
        <div className="actions">
          <button
            type="button"
            className="icon-btn small"
            aria-label={copied ? 'Copied' : 'Copy conversation'}
            title="Copy conversation"
            disabled={messages.length === 0}
            onClick={() => void copy()}
          >
            <Icon name={copied ? 'check' : 'copy'} size={16} />
          </button>
          <button
            type="button"
            className="icon-btn small"
            aria-label="Hide conversation"
            title="Hide conversation"
            onClick={() => toggle('conversation')}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      }
    >
      {!started ? (
        <div className="starters">
          <p className="empty">Nothing said yet. Try one of these:</p>
          {STARTERS.map((text) => (
            <button key={text} type="button" className="chip" onClick={() => controller?.sendText(text)}>
              {text}
            </button>
          ))}
        </div>
      ) : (
        <ol
          ref={list}
          className="scroll"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {messages.map((m) => (
            <li key={m.id} data-role={m.role}>
              <span>
                {m.role === 'user' ? 'You' : 'Friday'}
                <time>{new Date(m.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
              </span>
              <p>{m.text}</p>
            </li>
          ))}
          {partial && (
            <li data-role="user" className="partial">
              <span>You</span>
              <p>{partial}</p>
            </li>
          )}
        </ol>
      )}
    </Panel>
  );
}
