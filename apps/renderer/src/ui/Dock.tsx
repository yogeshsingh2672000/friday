import { useEffect, useRef, useState } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore, useMode } from '../lib/state-store';
import { signals } from '../lib/signals';
import { Icon, type IconName } from './icons';
import { trackLight } from './Panel';
import { MeetingButton } from './Meeting';

function PrimaryButton({ controller }: { controller: Controller | null }) {
  const mode = useMode();
  const ref = useRef<HTMLButtonElement>(null);
  const listening = mode === 'listening';

  // The halo tracks the microphone directly, so it is clear Friday hears you.
  useEffect(() => {
    if (!listening) return;
    let raf = requestAnimationFrame(function loop() {
      ref.current?.style.setProperty('--level', Math.min(1, signals.micLevel * 7).toFixed(3));
      raf = requestAnimationFrame(loop);
    });
    return () => {
      cancelAnimationFrame(raf);
      ref.current?.style.setProperty('--level', '0');
    };
  }, [listening]);

  const busy = mode === 'thinking' || mode === 'working' || mode === 'speaking';
  const icon: IconName = listening ? 'send' : busy ? 'stop' : 'mic';
  const label = listening ? 'Send' : busy ? 'Stop' : 'Talk';
  const key = listening ? 'Space' : busy ? 'Esc' : 'Space';
  return (
    <button
      ref={ref}
      type="button"
      className="primary"
      data-kind={label.toLowerCase()}
      disabled={!controller || mode === 'offline'}
      title={`${label} (${key})`}
      onClick={() => controller?.primaryAction()}
    >
      <Icon name={icon} size={20} />
      <span>{label}</span>
    </button>
  );
}

interface ToggleProps {
  on: boolean;
  icon: IconName;
  offIcon?: IconName;
  label: string;
  onClick: () => void;
}

function Toggle({ on, icon, offIcon, label, onClick }: ToggleProps) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-pressed={on}
      aria-label={label}
      title={`${label}: ${on ? 'on' : 'off'}`}
      onClick={onClick}
    >
      <Icon name={on ? icon : (offIcon ?? icon)} />
    </button>
  );
}

export function Dock({ controller }: { controller: Controller | null }) {
  const [text, setText] = useState('');
  const connected = useFridayStore((s) => s.connected);
  const settings = useFridayStore((s) => s.settings);
  const toggle = useFridayStore((s) => s.toggle);
  const device = useFridayStore((s) => s.device);
  const patch = useFridayStore((s) => s.patch);

  return (
    <div className="glass dock" onPointerMove={trackLight}>
      <PrimaryButton controller={controller} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (controller?.sendText(text)) setText('');
        }}
      >
        <input
          id="ask"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={connected ? 'Ask Friday anything' : 'Reconnecting to Friday'}
          aria-label="Message to Friday"
          autoComplete="off"
        />
        <button
          type="submit"
          className="icon-btn send"
          aria-label="Send message"
          title="Send (Enter)"
          disabled={!connected || !text.trim()}
        >
          <Icon name="send" />
        </button>
      </form>
      <div className="toggles">
        <Toggle on={settings.handsFree} icon="ear" label='Hands-free: say "Friday"' onClick={() => controller?.toggleHandsFree()} />
        <Toggle on={settings.voice} icon="voice" offIcon="voiceOff" label="Friday's voice" onClick={() => controller?.toggleVoice()} />
        <Toggle on={settings.sounds} icon="sounds" label="Sound effects" onClick={() => toggle('sounds')} />
        <Toggle on={settings.activity} icon="activity" label="Thought bubble" onClick={() => toggle('activity')} />
        <Toggle on={settings.conversation} icon="chat" label="Conversation" onClick={() => toggle('conversation')} />
        {device === 'computer' && <MeetingButton controller={controller} />}
        <button
          type="button"
          className="icon-btn"
          aria-label="Open command palette"
          title="Commands (Ctrl+K)"
          onClick={() => patch({ paletteOpen: true })}
        >
          <Icon name="command" />
        </button>
      </div>
    </div>
  );
}
