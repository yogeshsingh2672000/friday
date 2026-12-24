import { useEffect, useState } from 'react';
import type { Controller } from '../lib/controller';
import { AMBIENCE_LABELS, playAmbience } from '../lib/ambience';
import { saveBase64 } from '../lib/download';
import { useFridayStore } from '../lib/state-store';
import { Icon } from './icons';

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
}

/** What is going on right now: the skill in use, timers, sound, and the last file. */
export function Chips({ controller }: { controller: Controller | null }) {
  const skill = useFridayStore((s) => s.skill);
  const openMic = useFridayStore((s) => s.openMic);
  const upcoming = useFridayStore((s) => s.upcoming);
  const ambience = useFridayStore((s) => s.ambience);
  const file = useFridayStore((s) => s.file);
  const patch = useFridayStore((s) => s.patch);
  const [now, setNow] = useState(() => Date.now());
  const timers = upcoming.filter((u) => u.timer);
  const counting = timers.length > 0;

  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [counting]);

  if (!skill && !openMic && !counting && ambience === 'off' && !file) return null;
  const close = (label: string, run: () => void) => (
    <button type="button" className="x" aria-label={label} title={label} onClick={run}><Icon name="close" size={14} /></button>
  );
  return (
    <ul className="chips" aria-label="Running now">
      {skill && (
        <li>
          <b>{skill.title}</b>
          {close(`Stop ${skill.title}`, () => controller?.stopSkill())}
        </li>
      )}
      {(skill?.talks || openMic) && (
        <li data-live={openMic}>
          <button type="button" aria-pressed={openMic} onClick={() => controller?.keepListening(!openMic)}>
            <Icon name="mic" size={15} />
            {openMic ? 'Listening all the time. Stop' : 'Keep listening'}
          </button>
        </li>
      )}
      {timers.map((t) => (
        <li key={t.id} data-soon={t.at - now < 30_000}>
          <span>{t.title}</span>
          <b className="time" role="timer">{clock(t.at - now)}</b>
          {close(`Cancel the ${t.title} timer`, () => controller?.cancelUpcoming(t.id))}
        </li>
      ))}
      {ambience !== 'off' && (
        <li>
          <Icon name="sounds" size={15} />
          <span>{AMBIENCE_LABELS[ambience]}</span>
          {close('Stop the sound', () => playAmbience('off'))}
        </li>
      )}
      {file && (
        <li>
          <button type="button" onClick={() => saveBase64(file.base64, file.mime, file.name)}>
            <Icon name="download" size={15} />
            {file.name}
          </button>
          {close('Hide the file', () => patch({ file: null }))}
        </li>
      )}
    </ul>
  );
}
