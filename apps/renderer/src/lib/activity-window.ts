import { useFridayStore } from './state-store';

/** Document Picture-in-Picture; Chrome and Edge only, not yet in TypeScript's DOM types. */
interface DocumentPictureInPicture {
  readonly window: Window | null;
  requestWindow(opts: { width: number; height: number }): Promise<Window>;
}
const api = (globalThis as { documentPictureInPicture?: DocumentPictureInPicture })
  .documentPictureInPicture;

export const SIZES = {
  Small: { width: 320, height: 240 },
  Medium: { width: 440, height: 380 },
  Large: { width: 620, height: 620 },
} as const;

const SIZE_KEY = 'friday.activityWindow';

function lastSize(): { width: number; height: number } {
  try {
    const { width, height } = JSON.parse(localStorage.getItem(SIZE_KEY) ?? '');
    if (width > 0 && height > 0) return { width, height };
  } catch {}
  return SIZES.Medium;
}

let opening = false;

/**
 * Show the live activity: in an always-on-top window if possible, otherwise in
 * a pop-up inside the page. Browsers only open the window straight from a click
 * or key press, so call this from the action that starts a turn.
 */
export async function openActivity(): Promise<void> {
  if (opening || api?.window || !useFridayStore.getState().settings.activity) return;
  if (!api) {
    useFridayStore.setState({ activityPopup: true });
    return;
  }
  opening = true;
  try {
    const win = await api.requestWindow(lastSize());
    win.document.title = 'Friday is working';
    const base = win.document.createElement('base');
    base.href = location.href;
    win.document.head.append(base);
    for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
      win.document.head.append(win.document.importNode(node, true));
    }
    win.addEventListener('pagehide', () => {
      try {
        const size = { width: win.innerWidth, height: win.innerHeight };
        if (size.width > 0) localStorage.setItem(SIZE_KEY, JSON.stringify(size));
      } catch {}
      useFridayStore.setState({ activityWindow: null });
    });
    useFridayStore.setState({ activityWindow: win, activityPopup: false });
    window.focus();
  } catch (err) {
    // Expected when a turn starts without a click, such as from the wake word.
    console.info('[activity] using the in-page pop-up:', (err as Error).message);
    useFridayStore.setState({ activityPopup: true });
  } finally {
    opening = false;
  }
}

export function closeActivity(): void {
  useFridayStore.setState({ activityPopup: false });
  api?.window?.close();
}
