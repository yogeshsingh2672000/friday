import type { Alert } from '@friday/shared';
import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { Icon, type IconName } from './icons';

const LOOK: Record<Alert['kind'], { icon: IconName; action: string }> = {
  reminder: { icon: 'clock', action: '' },
  watch: { icon: 'eye', action: "See what's new" },
  briefing: { icon: 'sun', action: 'Start' },
  research: { icon: 'globe', action: 'Sum it up' },
  meeting: { icon: 'people', action: '' },
};

export function Alerts({ controller }: { controller: Controller | null }) {
  const alerts = useFridayStore((s) => s.alerts);
  if (alerts.length === 0) return null;
  return (
    <ol className="alerts" aria-live="assertive">
      {alerts.slice(-4).map((a) => (
        <li key={a.id} className="glass">
          <Icon name={LOOK[a.kind].icon} size={22} />
          <span>
            <b>{a.title}</b>
            <p>{a.body}</p>
          </span>
          {a.ask && (
            <button
              type="button"
              className="btn strong"
              onClick={() => {
                controller?.dismissAlert(a.id);
                controller?.sendText(a.ask!);
              }}
            >
              {LOOK[a.kind].action}
            </button>
          )}
          <button type="button" className="btn" onClick={() => controller?.dismissAlert(a.id)}>
            {a.ask ? 'Later' : 'OK'}
          </button>
        </li>
      ))}
    </ol>
  );
}
