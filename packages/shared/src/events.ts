import type { Alert, PermissionAsk, PermissionStatus, PhoneStatus, Scope, UpcomingItem } from './permissions.js';
import type { PlaceInfo } from './canvas.js';
import type { FridayPhase, FridayState, ToolCallSummary, TranscriptSegment } from './types.js';

export type ClientToServer =
  | { type: 'client.hello'; clientId: string; capabilities: string[] }
  | { type: 'client.wake'; confidence: number; keyword: string }
  | { type: 'client.audio.start'; sampleRate: number; channels: number }
  | { type: 'client.audio.frame'; pcmBase64: string; seq: number; level: number }
  | { type: 'client.audio.end' }
  | { type: 'client.interrupt'; reason: 'user_voice' | 'manual' | 'wake' }
  | { type: 'client.text'; text: string }
  | { type: 'client.tts.ended'; turnId: string }
  | { type: 'client.ping'; ts: number }
  | { type: 'client.reset' }
  /** Whether the client will play server speech; off means none is generated. */
  | { type: 'client.voice'; enabled: boolean }
  /** The user clicked a button on a permission question. */
  | { type: 'client.permission.answer'; id: string; allow: boolean }
  /** The user switched a permission on or off themselves. */
  | { type: 'client.permission.set'; scope: Scope; allow: boolean }
  | { type: 'client.upcoming.cancel'; id: string }
  /** The first moments of something said while hands-free is on. */
  | { type: 'client.hotword.warm' }
  | { type: 'client.hotword'; id: number; pcmBase64: string }
  /** The picture asked for by `server.screen.request`; null if the user declined. */
  | { type: 'client.screen'; id: string; jpegBase64: string | null }
  | { type: 'client.meeting.start' }
  | { type: 'client.meeting.audio'; pcmBase64: string }
  | { type: 'client.meeting.stop' }
  | { type: 'client.canvas'; open: string | null }
  | { type: 'client.skill.stop' }
  /** Speak a sentence outside a turn, such as one stop of a tour. */
  | { type: 'client.say'; id: string; text: string }
  /** Where a tour of the map is paused; null when there is none. */
  | { type: 'client.tour'; pausedAt: string | null }
  | { type: 'client.place'; name: string; lat: number; lon: number }
  | { type: 'client.phone'; action: 'on' | 'off' | 'code' | 'forget' };

export interface SkillInfo {
  name: string;
  title: string;
  example?: string;
  icon?: string;
}

/** Work in a turn that is neither a tool call nor the model itself. */
export interface TurnStep {
  id: string;
  label: string;
  status: 'running' | 'done' | 'failed';
  result?: string;
  ms?: number;
}

export type ServerToClient =
  | {
      type: 'server.hello';
      sessionId: string;
      serverTime: number;
      llm: { provider: string; model: string };
      /** Speech services in use; `tts` is null when the browser does the talking. */
      voice: { stt: string; tts: string | null };
      /** A phone cannot give permissions; only the computer can. */
      device: 'computer' | 'phone';
      tools: Array<{ name: string; description: string }>;
      /** Whether long-term memory works; null until it has been tried. */
      memory: boolean | null;
    }
  | { type: 'server.skills'; skills: SkillInfo[] }
  /** A skill that stays on until it is stopped; null when there is none. */
  | { type: 'server.skill'; active: { name: string; title: string; talks: boolean } | null }
  /** Everything of a `client.say` has been sent, or it was not spoken at all. */
  | { type: 'server.said'; id: string }
  | { type: 'server.place'; name: string; info: PlaceInfo | null }
  | { type: 'server.phone'; phone: PhoneStatus }
  /** Another service listens for now; null when the usual one is back. */
  | { type: 'server.listening'; stt: string; problem: string | null }
  | { type: 'server.permissions'; permissions: PermissionStatus[] }
  | { type: 'server.permission.ask'; ask: PermissionAsk }
  | { type: 'server.permission.closed'; id: string }
  | { type: 'server.upcoming'; items: UpcomingItem[] }
  | { type: 'server.alert'; alert: Alert }
  /** The wake-word model is loaded, or why it is not. */
  | { type: 'server.hotword.ready'; error: string | null }
  /** What a background research task is doing; null when it ends. */
  | { type: 'server.research'; text: string | null }
  | { type: 'server.hotword'; id: number; matched: boolean }
  | { type: 'server.screen.request'; id: string }
  | { type: 'server.meeting'; startedAt: number | null; text: string }
  | { type: 'server.memory'; available: boolean }
  | { type: 'server.step'; turnId: string; step: TurnStep }
  | { type: 'server.system'; cpu: number; memUsed: number; memTotal: number; uptimeSec: number }
  | { type: 'server.state'; state: FridayState }
  | { type: 'server.phase'; phase: FridayPhase; turnId: string | null }
  | { type: 'server.transcript'; segment: TranscriptSegment; turnId: string }
  | { type: 'server.assistant.delta'; text: string; turnId: string }
  | { type: 'server.assistant.message'; text: string; turnId: string }
  | { type: 'server.tool.update'; tool: ToolCallSummary; turnId: string }
  | { type: 'server.tts.start'; turnId: string; sampleRate: number; mime: string }
  | { type: 'server.tts.frame'; pcmBase64: string; seq: number; turnId: string }
  | { type: 'server.tts.end'; turnId: string }
  /** Server speech broke during this turn; the client should speak it instead. */
  | { type: 'server.tts.failed'; turnId: string; reason: string }
  | { type: 'server.audio.level'; level: number }
  | { type: 'server.error'; message: string; recoverable: boolean }
  | { type: 'server.pong'; ts: number };

export type AnyEvent = ClientToServer | ServerToClient;

export function encodeEvent(ev: AnyEvent): string {
  return JSON.stringify(ev);
}

export function decodeEvent<T extends AnyEvent = AnyEvent>(raw: string | Buffer): T {
  const text = typeof raw === 'string' ? raw : raw.toString('utf8');
  return JSON.parse(text) as T;
}
