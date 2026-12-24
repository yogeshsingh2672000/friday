import { useFridayStore } from '../lib/state-store';
import { PROVIDER_LABELS, duration, gigabytes, millis } from '../lib/format';
import { Panel } from './Panel';

const W = 240;
const H = 44;

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <svg className="spark" viewBox={`0 0 ${W} ${H}`} aria-hidden />;
  const step = W / 39;
  const start = W - (values.length - 1) * step;
  const line = values
    .map((v, i) => `${i ? 'L' : 'M'}${(start + i * step).toFixed(1)} ${(H - 2 - v * (H - 4)).toFixed(1)}`)
    .join('');
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <path className="fill" d={`${line}L${W} ${H}L${start.toFixed(1)} ${H}Z`} />
      <path className="line" d={line} />
    </svg>
  );
}

export function SystemPanel() {
  const system = useFridayStore((s) => s.system);
  const history = useFridayStore((s) => s.cpuHistory);
  const memory = system ? system.memUsed / system.memTotal : 0;
  return (
    <Panel title="This computer">
      <div className="stat">
        <span>Processor</span>
        <b>{system ? `${Math.round(system.cpu * 100)}%` : '–'}</b>
      </div>
      <Sparkline values={history} />
      <div className="stat">
        <span>Memory</span>
        <b>{system ? `${gigabytes(system.memUsed)} of ${gigabytes(system.memTotal)} GB` : '–'}</b>
      </div>
      <div className="meter">
        <i style={{ transform: `scaleX(${memory})` }} />
      </div>
      <div className="stat">
        <span>Running for</span>
        <b>{system ? duration(system.uptimeSec) : '–'}</b>
      </div>
    </Panel>
  );
}

export function LinkPanel() {
  const llm = useFridayStore((s) => s.llm);
  const voice = useFridayStore((s) => s.voice);
  const problem = useFridayStore((s) => s.voiceProblem);
  const connected = useFridayStore((s) => s.connected);
  const firstWord = useFridayStore((s) => s.firstWordMs);
  const roundTrip = useFridayStore((s) => s.roundTripMs);
  return (
    <Panel title="Connection">
      <dl>
        <dt>Provider</dt>
        <dd>{llm ? (PROVIDER_LABELS[llm.provider] ?? llm.provider) : '–'}</dd>
        <dt>Model</dt>
        <dd>{llm?.model ?? '–'}</dd>
        <dt>Hears with</dt>
        <dd>{voice?.stt ?? '–'}</dd>
        <dt>Speaks with</dt>
        <dd title={problem ?? undefined}>{!voice ? '–' : problem ? `Browser (${voice.tts} failed)` : (voice.tts ?? 'Browser')}</dd>
        <dt>First word</dt>
        <dd>{millis(firstWord)}</dd>
        <dt>Link</dt>
        <dd>{connected ? millis(roundTrip) : 'Reconnecting'}</dd>
      </dl>
    </Panel>
  );
}
