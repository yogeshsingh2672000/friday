import { useEffect, useState } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { Icon } from './icons';
import { Popover } from './Popover';

/** Turning the phone link on, and the code that lets a phone in. */
export function Phone({ controller }: { controller: Controller | null }) {
  const phone = useFridayStore((s) => s.phone);
  const device = useFridayStore((s) => s.device);
  const open = useFridayStore((s) => s.popup === 'phone');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);
  if (device === 'phone' || !phone) return null;
  const left = phone.codeUntil ? Math.ceil((phone.codeUntil - now) / 1000) : 0;
  return (
    <Popover name="phone" title="Friday on your phone" button={<><Icon name="phone" />{phone.on && <i className="badge dot" />}</>}>
      <div className="phone scroll">
        {phone.problem && <p className="problem" role="alert">{phone.problem}</p>}
        {!phone.on ? (
          <>
            <p>Use Friday from a phone on the same Wi-Fi. It is off until you turn it on, and a phone gets in only with a code from this screen.</p>
            <button type="button" className="btn strong wide" disabled={phone.busy !== null} onClick={() => controller?.phoneLink('on')}>{phone.busy ?? 'Turn on'}</button>
          </>
        ) : (
          <>
            {left > 0 && phone.qr ? (
              <>
                <img src={phone.qr} alt="Code to scan with the phone's camera" />
                <p>Scan this with the phone's camera, or open <b>{phone.url}</b> and type</p>
                <p className="code">{phone.code!.slice(0, 4)} {phone.code!.slice(4)}</p>
                <p>Valid for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}, for one phone.</p>
              </>
            ) : (
              <button type="button" className="btn strong wide" onClick={() => controller?.phoneLink('code')}>Connect a phone</button>
            )}
            <p>The phone will warn that the connection is not known, because this computer made its own certificate. Choose “Advanced”, then continue. If the page does not open, allow Node.js on private networks when Windows asks.</p>
            {phone.devices.length > 0 && <p>Connected before: {phone.devices.map((d) => d.name).join(', ')}. Each is forgotten after 30 days.</p>}
            <div className="row">
              {phone.devices.length > 0 && <button type="button" className="btn" onClick={() => controller?.phoneLink('forget')}>Forget all phones</button>}
              <button type="button" className="btn" onClick={() => controller?.phoneLink('off')}>Turn off</button>
            </div>
          </>
        )}
        <p>Permission to read private data can only be given on this computer.</p>
      </div>
    </Popover>
  );
}
