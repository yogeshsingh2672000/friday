import { useState } from 'react';
import type { UpcomingItem } from '@friday/shared';
import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { Icon, type IconName } from './icons';
import { Popover } from './Popover';

const ICONS: Record<UpcomingItem['kind'], IconName> = { reminder: 'clock', watch: 'eye', briefing: 'sun' };

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return `${date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

export function Upcoming({ controller }: { controller: Controller | null }) {
  const items = useFridayStore((s) => s.upcoming);
  const [notify, setNotify] = useState(() => ('Notification' in window ? Notification.permission : 'denied'));
  return (
    <Popover
      name="upcoming"
      title="Coming up"
      button={
        <>
          <Icon name="bell" />
          {items.length > 0 && <i className="badge">{items.length}</i>}
        </>
      }
    >
      {items.length === 0 ? (
        <p>
          Nothing yet. Try “Remind me to call home at 5”, “Set a timer for 10 minutes” or “Tell me when this price
          drops”.
        </p>
      ) : (
        <ul className="scroll rows">
          {items.map((u) => (
            <li key={u.id}>
              <Icon name={ICONS[u.kind]} />
              <span>
                <b>{u.title}</b>
                <small>
                  {u.kind === 'watch' ? `Next check: ${when(u.at)}` : when(u.at)}
                  {u.detail && `. ${u.detail}`}
                </small>
              </span>
              <button
                type="button"
                className="icon-btn small"
                aria-label={`Remove ${u.title}`}
                title="Remove"
                onClick={() => controller?.cancelUpcoming(u.id)}
              >
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p>Friday only alerts you, and only while this page is open. Anything missed is shown when you open it.</p>
      {notify === 'default' && (
        <button
          type="button"
          className="btn wide"
          onClick={() => void Notification.requestPermission().then(setNotify)}
        >
          Also show alerts outside the browser
        </button>
      )}
    </Popover>
  );
}
