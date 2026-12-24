import { useEffect, useState } from 'react';
import { SCOPES, type Scope } from '@friday/shared';
import type { Controller } from '../lib/controller';
import { PROVIDER_LABELS, duration } from '../lib/format';
import { useFridayStore } from '../lib/state-store';
import { Icon, type IconName } from './icons';
import { Popover } from './Popover';

const ICONS: Record<Scope, IconName> = {
  memory: 'bookmark', email: 'mail', calendar: 'calendar', files: 'file', code: 'code', screen: 'computer', meetings: 'people',
};

const SETUP: Partial<Record<Scope, string>> = {
  email: 'Not set up. Fill in EMAIL_… in .env',
  calendar: 'Not set up. Fill in CALENDAR_ICS_URLS in .env',
  files: 'Not set up. Fill in FRIDAY_FOLDERS in .env',
  code: 'Not set up. Fill in FRIDAY_PROJECTS in .env',
};

/** Every kind of personal data, whether Friday may read it, and for how long. */
export function YourData({ controller }: { controller: Controller | null }) {
  const permissions = useFridayStore((s) => s.permissions);
  const open = useFridayStore((s) => s.popup === 'data');
  const connected = useFridayStore((s) => s.connected);
  const phone = useFridayStore((s) => s.device === 'phone');
  const llm = useFridayStore((s) => s.llm);
  const [now, setNow] = useState(() => Date.now());
  const allowed = permissions.filter((p) => p.expiresAt !== null).length;

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [open]);

  return (
    <Popover
      name="data"
      title="Your data"
      buttonTitle={allowed ? `Your data: ${allowed} allowed` : 'Your data: nothing allowed'}
      button={
        <>
          <Icon name="shield" />
          {allowed > 0 && <i className="badge">{allowed}</i>}
        </>
      }
    >
      <ul className="scroll rows">
        {permissions.map(({ scope, ready, expiresAt }) => (
          <li key={scope} data-on={expiresAt !== null}>
            <Icon name={ICONS[scope]} />
            <span>
              <b>{SCOPES[scope]}</b>
              <small>
                {!ready
                  ? SETUP[scope]
                  : expiresAt
                    ? `Allowed, ends in ${duration(Math.max(60, (expiresAt - now) / 1000))}`
                    : 'Locked. Friday will ask first'}
              </small>
            </span>
            {ready && (!phone || expiresAt !== null) && (
              <button
                type="button"
                className="btn"
                disabled={!connected}
                onClick={() => controller?.setPermission(scope, expiresAt === null)}
              >
                {expiresAt ? 'Lock now' : 'Allow 24 h'}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p>
        {phone && 'Permissions are given on the computer. '}
        Friday can only read, never change, send or delete. What it reads goes to{' '}
        {PROVIDER_LABELS[llm?.provider ?? ''] ?? 'your AI provider'} to answer you.
      </p>
    </Popover>
  );
}
