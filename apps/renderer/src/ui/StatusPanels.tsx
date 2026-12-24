import { useFridayStore } from '../lib/state-store';
import { PROVIDER_LABELS, duration, gigabytes, millis } from '../lib/format';
import { Panel } from './Panel';

export function SystemPanel() {
  const system = useFridayStore((s) => s.system);
  return (
    <Panel title="This computer" className="compact">
      <p title={system ? `Running for ${duration(system.uptimeSec)}` : undefined}>
        <span>Processor</span> {system ? `${Math.round(system.cpu * 100)}%` : '–'}
        <span>Memory</span> {system ? `${gigabytes(system.memUsed)} of ${gigabytes(system.memTotal)} GB` : '–'}
      </p>
    </Panel>
  );
}

export function LinkPanel() {
  const llm = useFridayStore((s) => s.llm);
  const voice = useFridayStore((s) => s.voice);
  const problem = useFridayStore((s) => s.voiceProblem);
  const listening = useFridayStore((s) => s.listeningProblem);
  const connected = useFridayStore((s) => s.connected);
  const firstWord = useFridayStore((s) => s.firstWordMs);
  const roundTrip = useFridayStore((s) => s.roundTripMs);
  const speaks = !voice ? '–' : problem ? `Browser (${voice.tts} failed)` : (voice.tts ?? 'Browser');
  return (
    <Panel title="Connection" className="compact">
      <p>{llm ? `${PROVIDER_LABELS[llm.provider] ?? llm.provider}, ${llm.model}` : '–'}</p>
      <p title={[listening, problem].filter(Boolean).join('\n') || undefined}>
        <span>Hears</span> {voice?.stt ?? '–'}
        <span>Speaks</span> {speaks}
      </p>
      <p>
        <span>First word</span> {millis(firstWord)}
        <span>Link</span> {connected ? millis(roundTrip) : 'Reconnecting'}
      </p>
    </Panel>
  );
}
