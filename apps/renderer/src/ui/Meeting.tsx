import { useEffect, useState } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { Icon } from './icons';
import { Popover } from './Popover';

export function MeetingButton({ controller }: { controller: Controller | null }) {
  const stt = useFridayStore((s) => s.voice?.stt);
  const active = useFridayStore((s) => s.meeting.startedAt !== null);
  const connected = useFridayStore((s) => s.connected);
  const disabled = !connected || active;
  return (
    <Popover name="meeting" title="Meeting notes" className="up" button={<Icon name="people" />}>
      <p>Friday writes down what is said, then gives you a summary and the action points.</p>
      <ul className="rows">
        <li>
          <button type="button" disabled={disabled} onClick={() => controller?.startMeeting('room')}>
            <Icon name="mic" />
            <span>
              <b>People in this room</b>
              <small>Uses your microphone</small>
            </span>
          </button>
        </li>
        <li>
          <button type="button" disabled={disabled} onClick={() => controller?.startMeeting('call')}>
            <Icon name="computer" />
            <span>
              <b>An online call</b>
              <small>Pick the call's tab or your screen, and turn on its sound</small>
            </span>
          </button>
        </li>
      </ul>
      <p>
        The sound goes to {stt ?? 'your speech service'} to be written down and is not kept. Tell the others that notes
        are being taken.
      </p>
    </Popover>
  );
}

/** Always visible while a meeting is being written down. */
export function MeetingBar({ controller }: { controller: Controller | null }) {
  const { startedAt, text } = useFridayStore((s) => s.meeting);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === null) return null;
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <div className="glass meeting-bar" role="status">
      <i aria-hidden />
      <b>Taking notes</b>
      <time>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</time>
      <span>{text.replace(/^\[[\d:]+\] /, '') || 'Listening to the meeting'}</span>
      <button type="button" className="btn strong" onClick={() => controller?.stopMeeting()}>
        Finish
      </button>
    </div>
  );
}
