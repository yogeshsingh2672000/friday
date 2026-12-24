import { useEffect, useState } from 'react';
import { useFridayStore, useMode } from '../lib/state-store';
import type { Controller } from '../lib/controller';
import { Abilities } from './Abilities';
import { Phone } from './Phone';
import { Upcoming } from './Upcoming';
import { YourData } from './YourData';
import { MODE_LABELS } from '../lib/format';

export function TopBar({ controller }: { controller: Controller | null }) {
  const mode = useMode();
  const handsFree = useFridayStore((s) => s.handsFree);
  const waiting = {
    off: MODE_LABELS.idle,
    loading: 'Getting hands-free ready',
    on: 'Say “Friday”',
    'follow-up': "Go on, I'm listening",
  }[handsFree];
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <header className="topbar">
      <h1>Friday</h1>
      <p className="mode" role="status">
        <i aria-hidden />
        {mode === 'idle' ? waiting : MODE_LABELS[mode]}
      </p>
      <div className="corner">
        <time dateTime={now.toISOString()}>
          <span>
            {now.toLocaleDateString(undefined, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
            })}
          </span>
          <b>
            {now.toLocaleTimeString(undefined, {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </b>
        </time>
        <div className="popovers">
          <Upcoming controller={controller} />
          <YourData controller={controller} />
          <Phone controller={controller} />
          <Abilities controller={controller} />
        </div>
      </div>
    </header>
  );
}
