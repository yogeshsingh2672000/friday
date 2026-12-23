import { useEffect, useState } from 'react';
import { useMode } from '../lib/state-store';
import { MODE_LABELS } from '../lib/format';

export function TopBar() {
  const mode = useMode();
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
        {MODE_LABELS[mode]}
      </p>
      <time dateTime={now.toISOString()}>
        <span>{now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
        <b>{now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b>
      </time>
    </header>
  );
}
