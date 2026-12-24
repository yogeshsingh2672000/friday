import { useEffect, useRef } from 'react';
import { useFridayStore, useMode } from '../lib/state-store';

/** Live words under the hologram: yours while you talk, then Friday's. */
export function Caption() {
  const mode = useMode();
  const partial = useFridayStore((s) => s.partial);
  const messages = useFridayStore((s) => s.messages);
  const listeningSince = useFridayStore((s) => s.listeningSince);
  const hint = useFridayStore((s) => s.hint);
  const tour = useFridayStore((s) => (s.tour?.state === 'playing' ? s.tour.stops[s.tour.at].say : null));
  const box = useRef<HTMLParagraphElement>(null);

  const last = messages.at(-1);
  let role = last?.role ?? 'hint';
  let text = last?.text ?? '';
  if (mode === 'listening') {
    role = 'user';
    const said = last?.role === 'user' && last.at >= listeningSince ? last.text : '';
    text = [said, partial].filter(Boolean).join(' ') || 'Go ahead, I’m listening.';
  } else if (tour) {
    role = 'friday';
    text = tour;
  } else if (hint) {
    role = 'hint';
    text = hint;
  } else if (!last) {
    text = mode === 'offline' ? 'Waiting for Friday to come online.' : 'Press Space to talk, or type below.';
  }

  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);

  return (
    <p ref={box} className="caption" data-role={role} aria-live="polite">
      {text}
    </p>
  );
}
