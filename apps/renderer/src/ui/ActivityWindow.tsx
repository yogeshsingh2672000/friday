import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Controller } from '../lib/controller';
import type { Step } from '../lib/activity';
import { SIZES, closeActivity } from '../lib/activity-window';
import { useFridayStore, useMode } from '../lib/state-store';
import { MODE_LABELS, millis } from '../lib/format';
import { Icon } from './icons';
import { PermissionPrompt } from './PermissionPrompt';

/** How long the finished steps stay up, so the end can be read. */
const LINGER_MS = 3500;
const LINGER_ERROR_MS = 8000;

type Size = { width: number; height: number };

/** Live steps of the current turn, in their own window or a pop-up in the page. */
export function ActivityWindow({ controller }: { controller: Controller | null }) {
  const win = useFridayStore((s) => s.activityWindow);
  const popup = useFridayStore((s) => s.activityPopup);
  const [size, setSize] = useState<Size>(SIZES.Medium);

  if (win) {
    const resize = ({ width, height }: Size) =>
      win.resizeTo(width + win.outerWidth - win.innerWidth, height + win.outerHeight - win.innerHeight);
    return createPortal(<Steps win={win} controller={controller} onResize={resize} />, win.document.body);
  }
  if (!popup) return null;
  return (
    <div className="activity-popup" role="dialog" aria-label="Live activity" style={size}>
      <Steps win={window} controller={controller} onResize={setSize} />
    </div>
  );
}

interface StepsProps {
  win: Window;
  controller: Controller | null;
  onResize: (size: Size) => void;
}

function Steps({ win, controller, onResize }: StepsProps) {
  const mode = useMode();
  const mood = useFridayStore((s) => s.scenePreset);
  const activity = useFridayStore((s) => s.activity);
  const error = useFridayStore((s) => s.lastError);
  const [hovered, setHovered] = useState(false);
  const [now, setNow] = useState(() => performance.now());
  const list = useRef<HTMLOListElement>(null);
  const resting = mode === 'idle' || mode === 'offline' || mode === 'error';

  useEffect(() => {
    win.document.documentElement.dataset.mode = mode;
    win.document.documentElement.dataset.mood = mood;
  }, [win, mode, mood]);

  // Timers belong to this window: the Friday tab's are slowed down while hidden.
  useEffect(() => {
    if (resting) return;
    const timer = win.setInterval(() => setNow(performance.now()), 100);
    return () => win.clearInterval(timer);
  }, [win, resting]);

  useEffect(() => {
    if (!resting || hovered) return;
    const timer = win.setTimeout(closeActivity, mode === 'idle' ? LINGER_MS : LINGER_ERROR_MS);
    return () => win.clearTimeout(timer);
  }, [win, resting, hovered, mode, activity?.startedAt]);

  useEffect(() => {
    // The page has its own shortcuts, which cover the pop-up.
    if (win === window) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') controller?.interrupt();
      else if (e.code === 'Space' && !e.repeat && !(e.target as Element).closest('button')) {
        e.preventDefault();
        controller?.primaryAction();
      }
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [win, controller]);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const toEnd = () => (el.scrollTop = el.scrollHeight);
    toEnd();
    win.addEventListener('resize', toEnd);
    return () => win.removeEventListener('resize', toEnd);
  }, [win, activity]);

  const end = activity?.endedAt ?? now;
  return (
    <div
      className="activity"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <header>
        <p className="mode" role="status">
          <i aria-hidden />
          {mode === 'idle' ? 'Finished' : MODE_LABELS[mode]}
        </p>
        {activity && <time>{(Math.max(0, end - activity.startedAt) / 1000).toFixed(1)} s</time>}
        <div className="sizes" role="group" aria-label="Window size">
          {Object.entries(SIZES).map(([name, size]) => (
            <button
              key={name}
              type="button"
              className="icon-btn small"
              title={`${name} window`}
              aria-label={`${name} window`}
              onClick={() => onResize(size)}
            >
              {name[0]}
            </button>
          ))}
        </div>
        {!resting && (
          <button
            type="button"
            className="icon-btn small stop"
            title="Stop (Esc)"
            aria-label="Stop Friday"
            onClick={() => controller?.interrupt()}
          >
            <Icon name="stop" />
          </button>
        )}
      </header>
      {win !== window && <PermissionPrompt controller={controller} win={win} />}
      <ol ref={list} className="scroll">
        {activity?.steps.map((s) => (
          <StepRow key={s.id} step={s} now={now} />
        ))}
        {mode === 'error' && error && (
          <li data-status="failed">
            <i aria-hidden />
            <div>
              <b>Something went wrong</b>
              <p>{error}</p>
            </div>
          </li>
        )}
      </ol>
    </div>
  );
}

function StepRow({ step, now }: { step: Step; now: number }) {
  const ms = step.ms ?? (step.status === 'running' ? Math.max(0, Math.round(now - step.startedAt)) : null);
  return (
    <li data-status={step.status}>
      <i aria-hidden>
        {step.status !== 'running' && <Icon name={step.status === 'done' ? 'check' : 'close'} size={13} />}
      </i>
      <div>
        <b>{step.label}</b>
        {step.detail && <p>{step.detail}</p>}
        {step.result && <p className="result">{step.result}</p>}
      </div>
      {ms !== null && <span>{millis(ms)}</span>}
    </li>
  );
}
