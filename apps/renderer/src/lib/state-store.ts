import { create } from 'zustand';
import type {
  Alert,
  Canvas,
  FridayPhase,
  PermissionAsk,
  PermissionStatus,
  PlaceInfo,
  TourStop,
  PhoneStatus,
  SkillInfo,
  ToolCallSummary,
  UpcomingItem,
} from '@friday/shared';
import type { Activity } from './activity';
import type { Ambience } from './ambience';

export interface MadeFile {
  name: string;
  mime: string;
  base64: string;
  bytes: number;
}

export interface UICard {
  id: string;
  kind: 'card' | 'list' | 'image' | 'draft' | 'report' | 'canvas' | 'file';
  file?: MadeFile;
  to?: string;
  subject?: string;
  sources?: Array<{ title: string; url: string }>;
  title?: string;
  body?: string;
  items?: string[];
  url?: string;
  tone?: 'info' | 'warn' | 'success' | 'error';
  createdAt: number;
}

export interface Message {
  id: string;
  turnId: string;
  role: 'user' | 'friday';
  text: string;
  at: number;
}

export interface SystemSample {
  cpu: number;
  memUsed: number;
  memTotal: number;
  uptimeSec: number;
}

export interface Settings {
  voice: boolean;
  sounds: boolean;
  conversation: boolean;
  /** Show the thought bubble while Friday works. */
  activity: boolean;
  /** Listen for "Friday" without a click. Off until the user turns it on. */
  handsFree: boolean;
}

export type PopupName = 'help' | 'data' | 'upcoming' | 'meeting' | 'phone';

/** What the interface shows; derived from the phase, the link and the voice. */
export type Mode = 'offline' | 'idle' | 'listening' | 'thinking' | 'working' | 'speaking' | 'error';

const SETTINGS_KEY = 'friday.settings';
const MAX_MESSAGES = 200;

function loadSettings(): Settings {
  const defaults: Settings = { voice: true, sounds: true, conversation: true, activity: true, handsFree: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  } catch {
    return defaults;
  }
}

export interface FridayUIState {
  connected: boolean;
  phase: FridayPhase;
  /** True while Friday's voice is audible, which outlasts the server's turn. */
  speaking: boolean;
  partial: string;
  /** When the current voice turn began. */
  listeningSince: number;
  messages: Message[];
  tools: ToolCallSummary[];
  cards: UICard[];
  scenePreset: 'calm' | 'alert' | 'focused' | 'celebrate';
  lastError: string | null;
  hint: string | null;
  llm: { provider: string; model: string } | null;
  voice: { stt: string; tts: string | null } | null;
  /** Why the server's voice is not being used right now. */
  voiceProblem: string | null;
  system: SystemSample | null;
  firstWordMs: number | null;
  roundTripMs: number | null;
  settings: Settings;
  paletteOpen: boolean;
  popup: PopupName | null;
  permissions: PermissionStatus[];
  asks: PermissionAsk[];
  /** Friday wants a picture of the screen and needs a click for it. */
  screenAsk: { id: string; expiresAt: number } | null;
  upcoming: UpcomingItem[];
  alerts: Alert[];
  meeting: { startedAt: number | null; text: string };
  research: string | null;
  openCard: string | null;
  canvas: Canvas | null;
  tour: { stops: TourStop[]; at: number; state: 'waiting' | 'playing' | 'paused' } | null;
  /** What is known about places on the map, by name; null when there is no article. */
  places: Record<string, PlaceInfo | null>;
  /** The canvas also covers the side panels. */
  canvasWide: boolean;
  skills: SkillInfo[];
  skill: { name: string; title: string; talks: boolean } | null;
  /** The microphone stays open for this skill; only a click turns it on. */
  openMic: boolean;
  ambience: Ambience;
  file: MadeFile | null;
  phone: PhoneStatus | null;
  device: 'computer' | 'phone';
  /** Why another service is listening than usual. */
  listeningProblem: string | null;
  /** `follow-up`: whatever is said next is for Friday, no name needed. */
  handsFree: 'off' | 'loading' | 'on' | 'follow-up';
  availableTools: Array<{ name: string; description: string }>;
  memoryAvailable: boolean | null;
  activity: Activity | null;

  patch: (p: Partial<FridayUIState>) => void;
  /** Add to this turn's message for `role`, creating it if needed. */
  appendMessage: (turnId: string, role: Message['role'], text: string, separator?: string) => void;
  upsertTool: (t: ToolCallSummary) => void;
  pushSystem: (s: SystemSample) => void;
  pushCard: (c: UICard) => void;
  clearCards: (id?: string) => void;
  toggle: (key: keyof Settings) => void;
  reset: () => void;
}

export const useFridayStore = create<FridayUIState>((set) => ({
  connected: false,
  phase: 'idle',
  speaking: false,
  partial: '',
  listeningSince: 0,
  messages: [],
  tools: [],
  cards: [],
  scenePreset: 'calm',
  lastError: null,
  hint: null,
  llm: null,
  voice: null,
  voiceProblem: null,
  system: null,
  firstWordMs: null,
  roundTripMs: null,
  settings: loadSettings(),
  paletteOpen: false,
  popup: null,
  permissions: [],
  asks: [],
  screenAsk: null,
  upcoming: [],
  alerts: [],
  meeting: { startedAt: null, text: '' },
  research: null,
  openCard: null,
  canvas: null,
  tour: null,
  places: {},
  canvasWide: false,
  skills: [],
  skill: null,
  openMic: false,
  ambience: 'off',
  file: null,
  phone: null,
  device: 'computer',
  listeningProblem: null,
  handsFree: 'off',
  availableTools: [],
  memoryAvailable: null,
  activity: null,

  patch: (p) => set(p),
  appendMessage: (turnId, role, text, separator = '') =>
    set((s) => {
      const idx = s.messages.findIndex((m) => m.turnId === turnId && m.role === role);
      if (idx < 0) {
        const message = { id: `${turnId}:${role}`, turnId, role, text, at: Date.now() };
        return { messages: [...s.messages, message].slice(-MAX_MESSAGES) };
      }
      const messages = [...s.messages];
      const current = messages[idx];
      messages[idx] = { ...current, text: current.text + separator + text };
      return { messages };
    }),
  upsertTool: (t) =>
    set((s) => {
      const idx = s.tools.findIndex((x) => x.id === t.id);
      const tools = [...s.tools];
      if (idx >= 0) tools[idx] = { ...tools[idx], ...t };
      else tools.push(t);
      return { tools: tools.slice(-20) };
    }),
  pushSystem: (system) =>
    set({ system }),
  pushCard: (c) => set((s) => ({ cards: [...s.cards.filter((x) => x.id !== c.id).slice(-8), c] })),
  clearCards: (id) => set((s) => ({ cards: id ? s.cards.filter((c) => c.id !== id) : [] })),
  toggle: (key) =>
    set((s) => {
      const settings = { ...s.settings, [key]: !s.settings[key] };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      } catch {}
      return { settings };
    }),
  reset: () =>
    set({ partial: '', messages: [], tools: [], cards: [], lastError: null, hint: null, canvas: null, file: null }),
}));

type ModeInputs = Pick<FridayUIState, 'connected' | 'phase' | 'speaking' | 'lastError'>;

export function deriveMode(s: ModeInputs): Mode {
  if (!s.connected) return 'offline';
  switch (s.phase) {
    case 'listening':
    case 'transcribing':
      return 'listening';
    case 'thinking':
      return s.speaking ? 'speaking' : 'thinking';
    case 'tool_calling':
      return 'working';
    case 'speaking':
      return 'speaking';
    default:
      if (s.speaking) return 'speaking';
      return s.lastError ? 'error' : 'idle';
  }
}

export const useMode = (): Mode => useFridayStore(deriveMode);
