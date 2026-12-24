import { useEffect, useRef, useState } from 'react';
import type { Step } from '../lib/activity';
import { millis } from '../lib/format';
import { useFridayStore, useMode } from '../lib/state-store';
import { Icon } from './icons';

/** How long the finished bubble stays, so the end can be read. */
const LINGER_MS = 3000;

/** Friday's current step, beside the ball. A click opens every step of the turn. */
export function ThoughtBubble() {
  const enabled = useFridayStore((s) => s.settings.activity);
  const activity = useFridayStore((s) => s.activity);
  const mode = useMode();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [gone, setGone] = useState(true);
  const [now, setNow] = useState(() => performance.now());
  const list = useRef<HTMLOListElement>(null);

  const startedAt = activity?.startedAt;
  const ended = activity ? activity.endedAt !== null : true;
  // Judged by the last step: the error itself may already have been dismissed.
  const failed = mode === 'offline' || activity?.steps.at(-1)?.status === 'failed';

  useEffect(() => {
    if (startedAt !== undefined) setGone(false);
  }, [startedAt]);

  useEffect(() => {
    if (ended) return;
    const timer = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, [ended]);

  useEffect(() => {
    // Only an open list with the mouse on it is still being read.
    if (!ended || (open && hovered)) return;
    const timer = setTimeout(() => {
      setGone(true);
      setOpen(false);
      setHovered(false);
    }, LINGER_MS);
    return () => clearTimeout(timer);
  }, [ended, open, hovered, startedAt]);

  useEffect(() => {
    if (!open || !ended) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, ended]);

  const steps = activity?.steps ?? [];
  useEffect(() => {
    if (open && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [open, steps]);

  if (!enabled || !activity || steps.length === 0) return null;
  const current = steps.filter((s) => s.status === 'running').at(-1) ?? steps[steps.length - 1];
  const total = `${(((activity.endedAt ?? now) - activity.startedAt) / 1000).toFixed(1)} s`;
  const count = `${steps.length} step${steps.length === 1 ? '' : 's'}`;

  let title = current.label;
  let left = stepTime(current, now);
  let right = `step ${steps.length}`;
  if (ended) {
    title = failed ? 'Stopped by a problem' : 'Done';
    left = total;
    right = count;
  } else if (current.id === 'ask' && current.status === 'running') {
    title = 'Listening';
    if (current.detail) {
      left = `“${current.detail}”`;
      right = '';
    }
  }

  return (
    <div
      className="bubble"
      data-open={open}
      data-gone={gone}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-expanded={open}
        title={open ? 'Hide the steps' : 'See every step'}
        onClick={() => setOpen(!open)}
      >
        <b>{title}</b>
        <span>
          <span>{left}</span>
          {right && <span>{right}</span>}
        </span>
      </button>
      {open && (
        <ol ref={list} className="scroll">
          {steps.map((s) => (
            <li key={s.id} data-status={s.status}>
              <i aria-hidden>
                {s.status !== 'running' && <Icon name={s.status === 'done' ? 'check' : 'close'} size={12} />}
              </i>
              <div>
                <b>{s.label}</b>
                {s.detail && <p>{s.detail}</p>}
                {s.result && <p className="result">{s.result}</p>}
              </div>
              <span>{stepTime(s, now)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function stepTime(step: Step, now: number): string {
  if (step.status === 'running') return `${(Math.max(0, now - step.startedAt) / 1000).toFixed(1)} s`;
  return step.ms === undefined ? '' : millis(step.ms);
}
