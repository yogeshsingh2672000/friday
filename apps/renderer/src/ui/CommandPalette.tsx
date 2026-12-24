import { useEffect, useMemo, useRef, useState } from 'react';
import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { conversationText } from './Conversation';
import { Icon, isIcon, type IconName } from './icons';

interface Command {
  label: string;
  icon: IconName;
  keys?: string;
  run: () => void;
}

export function CommandPalette({ controller }: { controller: Controller | null }) {
  const open = useFridayStore((s) => s.paletteOpen);
  return open ? <Palette controller={controller} /> : null;
}

function Palette({ controller }: { controller: Controller | null }) {
  const { settings, messages, cards, patch, toggle, clearCards, skills, device } = useFridayStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  const matches = useMemo(() => {
    const all: Array<Command | false> = [
      { label: 'Talk to Friday', icon: 'mic', keys: 'Space', run: () => controller?.talk() },
      { label: 'Stop Friday', icon: 'stop', keys: 'Esc', run: () => controller?.interrupt() },
      { label: 'Type a message', icon: 'chat', keys: '/', run: () => document.getElementById('ask')?.focus() },
      { label: settings.voice ? "Mute Friday's voice" : "Unmute Friday's voice", icon: settings.voice ? 'voiceOff' : 'voice', run: () => controller?.toggleVoice() },
      { label: settings.sounds ? 'Turn sound effects off' : 'Turn sound effects on', icon: 'sounds', run: () => toggle('sounds') },
      { label: settings.conversation ? 'Hide conversation' : 'Show conversation', icon: 'chat', run: () => toggle('conversation') },
      { label: settings.activity ? 'Hide the thought bubble' : 'Show the thought bubble', icon: 'activity', run: () => toggle('activity') },
      { label: 'See what Friday can do', icon: 'sparkle', keys: '?', run: () => patch({ popup: 'help' }) },
      { label: settings.handsFree ? 'Turn hands-free off' : 'Turn hands-free on', icon: 'ear', run: () => controller?.toggleHandsFree() },
      { label: 'See and change what Friday may read', icon: 'shield', run: () => patch({ popup: 'data' }) },
      { label: 'See reminders and watched pages', icon: 'bell', run: () => patch({ popup: 'upcoming' }) },
      { label: 'Take meeting notes', icon: 'people', run: () => patch({ popup: 'meeting' }) },
      { label: 'Give me my briefing', icon: 'sun', run: () => controller?.sendText('Give me my morning briefing') },
      device === 'computer' && { label: 'Use Friday on your phone', icon: 'phone', run: () => patch({ popup: 'phone' }) },
      messages.length > 0 && { label: 'Copy conversation', icon: 'copy', run: () => void navigator.clipboard.writeText(conversationText(messages)) },
      cards.length > 0 && { label: 'Clear the display', icon: 'close', run: () => clearCards() },
      ...skills.map((s) => ({ label: s.example ?? s.title, icon: isIcon(s.icon) ? s.icon : ('sparkle' as const), run: () => controller?.sendText(s.example ?? s.title) })),
      { label: 'Start a new conversation', icon: 'reset', run: () => controller?.reset() },
    ];
    const text = query.trim();
    const found = all.filter(
      (c): c is Command => c !== false && c.label.toLowerCase().includes(text.toLowerCase()),
    );
    if (text) found.push({ label: `Ask Friday: ${text}`, icon: 'send', run: () => controller?.sendText(text) });
    return found;
  }, [query, settings, messages, cards, controller, toggle, clearCards, patch, skills, device]);

  const close = () => patch({ paletteOpen: false });
  const choose = (command?: Command) => {
    if (!command) return;
    dialog.current?.close();
    command.run();
  };

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Commands"
      onClose={close}
      onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
    >
      <div>
        <input
          autoFocus
          value={query}
          placeholder="Search commands or ask Friday"
          aria-label="Search commands or ask Friday"
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={`cmd-${selected}`}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (step) {
              e.preventDefault();
              setSelected((s) => (s + step + matches.length) % matches.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(matches[selected]);
            }
          }}
        />
        <ul id="palette-list" role="listbox">
          {matches.map((c, i) => (
            <li
              key={c.label}
              id={`cmd-${i}`}
              role="option"
              aria-selected={i === selected}
              onPointerMove={() => setSelected(i)}
              onClick={() => choose(c)}
            >
              <Icon name={c.icon} />
              <span>{c.label}</span>
              {c.keys && <kbd>{c.keys}</kbd>}
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
