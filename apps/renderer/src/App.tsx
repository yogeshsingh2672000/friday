import { useEffect, useState } from 'react';
import '@fontsource-variable/saira/wdth.css';
import { Hologram } from './scene/Hologram';
import { TopBar } from './ui/TopBar';
import { LinkPanel, SystemPanel } from './ui/StatusPanels';
import { DisplayPanel, ToolsPanel } from './ui/ActivityPanels';
import { Conversation } from './ui/Conversation';
import { Caption } from './ui/Caption';
import { Dock } from './ui/Dock';
import { CommandPalette } from './ui/CommandPalette';
import { ThoughtBubble } from './ui/ThoughtBubble';
import { CanvasView } from './ui/canvas/Canvas';
import { Chips } from './ui/Chips';
import { Alerts } from './ui/Alerts';
import { MeetingBar } from './ui/Meeting';
import { PermissionPrompt } from './ui/PermissionPrompt';
import { Reader } from './ui/Reader';
import { Icon } from './ui/icons';
import { Controller } from './lib/controller';
import { useFridayStore, useMode } from './lib/state-store';
import './ui/styles.css';

/**
 * The orchestrator URL. Reads VITE_ORCHESTRATOR_URL if set, otherwise defaults
 * to the local loopback the orchestrator listens on. In a deployment scenario,
 * set VITE_ORCHESTRATOR_URL=wss://your-domain at build time.
 * A page opened on a phone came from the orchestrator itself, so it connects back there.
 */
const onThisComputer = ['localhost', '127.0.0.1'].includes(location.hostname);
const DEFAULT_WS_URL =
  location.protocol === 'https:' && !onThisComputer
    ? `wss://${location.host}`
    : ((import.meta.env.VITE_ORCHESTRATOR_URL as string | undefined) ?? 'ws://127.0.0.1:8787');

export function App() {
  const [controller, setController] = useState<Controller | null>(null);
  const [booting, setBooting] = useState(true);
  const mode = useMode();
  const mood = useFridayStore((s) => s.scenePreset);
  const error = useFridayStore((s) => s.lastError);
  const patch = useFridayStore((s) => s.patch);
  const showConversation = useFridayStore((s) => s.settings.conversation);
  const hasCanvas = useFridayStore((s) => s.canvas !== null);
  const wide = useFridayStore((s) => s.canvasWide && s.canvas !== null);

  // Bootstrap the WS + audio pipeline. This effect is StrictMode-safe — the
  // cleanup disposes the in-flight Controller so React's intentional double-
  // invoke in dev doesn't leave an orphan WebSocket. Each effect run creates
  // its own Controller; only the survivor reaches setController.
  useEffect(() => {
    let cancelled = false;
    let current: Controller | null = null;

    (async () => {
      const orchestratorUrl = DEFAULT_WS_URL;
      const accessKey =
        (import.meta.env.VITE_PICOVOICE_ACCESS_KEY as string | undefined) ?? '';
      const keyword =
        (import.meta.env.VITE_PORCUPINE_KEYWORD as string | undefined) ?? 'jarvis';
      const ttsMode = ((import.meta.env.VITE_TTS_MODE as string | undefined) || undefined) as
        | 'browser'
        | 'server'
        | undefined;
      const ttsVoiceURI = (import.meta.env.VITE_TTS_VOICE as string | undefined) ?? undefined;

      console.log(
        '[bootstrap] orchestrator URL =', orchestratorUrl,
        '| wake key set:', !!accessKey,
        '| tts mode:', ttsMode ?? 'follow the server',
      );
      const ctrl = new Controller({ orchestratorUrl, accessKey, keyword, ttsMode, ttsVoiceURI });
      current = ctrl;
      try {
        await ctrl.start();
      } catch (err) {
        if (!cancelled) patch({ lastError: (err as Error).message });
        await ctrl.stop().catch(() => {});
        return;
      }
      if (cancelled) {
        await ctrl.stop().catch(() => {});
        return;
      }
      setController(ctrl);
    })();

    return () => {
      cancelled = true;
      void current?.stop().catch(() => {});
    };
  }, []);

  // Panels arrive after the hologram assembles; any input skips the wait.
  useEffect(() => {
    const finish = () => setBooting(false);
    const timer = setTimeout(finish, 1700);
    window.addEventListener('pointerdown', finish, { once: true });
    window.addEventListener('keydown', finish, { once: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', finish);
      window.removeEventListener('keydown', finish);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    document.documentElement.dataset.mood = mood;
  }, [mode, mood]);

  useEffect(() => {
    if (!controller) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        patch({ paletteOpen: !useFridayStore.getState().paletteOpen });
        return;
      }
      const open = useFridayStore.getState();
      if (open.paletteOpen || open.openCard) return;
      if (e.key === 'Escape' && open.popup) {
        patch({ popup: null });
        return;
      }
      if (e.key === 'Escape') {
        if (open.canvasWide) patch({ canvasWide: false });
        controller.interrupt();
        return;
      }
      const target = e.target as HTMLElement;
      const typing = target.matches('input, textarea');
      if (typing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') {
        // A focused control keeps its own Space behaviour for keyboard users.
        if (target.matches('button:focus-visible')) return;
        e.preventDefault();
        if (useFridayStore.getState().phase === 'transcribing') controller.finishTalking();
        else controller.talk();
      } else if (e.key === '?') {
        patch({ popup: open.popup === 'help' ? null : 'help' });
      } else if (e.key === '/') {
        e.preventDefault();
        document.getElementById('ask')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controller, patch]);

  return (
    <div className="hud" data-booting={booting} data-conversation={showConversation} data-canvas={hasCanvas} data-wide={wide}>
      <TopBar controller={controller} />
      <aside className="left">
        <SystemPanel />
        <LinkPanel />
        <DisplayPanel controller={controller} />
      </aside>
      <main>
        {/* One element throughout, so the hologram moves without starting again. */}
        <div className="focus">
          <CanvasView controller={controller} />
          <div className="stage">
            <Hologram controller={controller} />
            <ThoughtBubble />
          </div>
          <Caption />
        </div>
        <Chips controller={controller} />
      </main>
      <aside className="right">
        {showConversation && <Conversation controller={controller} />}
        <ToolsPanel />
      </aside>
      <Dock controller={controller} />
      {error && (
        <div className="glass toast" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="icon-btn small"
            aria-label="Dismiss"
            onClick={() => patch({ lastError: null })}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      <MeetingBar controller={controller} />
      <Alerts controller={controller} />
      <PermissionPrompt controller={controller} />
      <Reader />
      <CommandPalette controller={controller} />
    </div>
  );
}
