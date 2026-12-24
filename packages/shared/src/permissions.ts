/** Kinds of personal data. Each one needs its own permission from the user. */
export const SCOPES = {
  memory: 'What you asked me to remember',
  email: 'Your email',
  calendar: 'Your calendar',
  files: 'Your files',
  code: 'Your code projects',
  screen: 'Your screen',
  meetings: 'Your meeting notes',
} as const;

export type Scope = keyof typeof SCOPES;

export const PERMISSION_MS = 24 * 60 * 60 * 1000;

/** A question only the user can answer, by clicking. */
export interface PermissionAsk {
  id: string;
  /** `scope`: read a kind of personal data for 24 hours. `once`: this one action. */
  kind: 'scope' | 'once';
  scopes: Scope[];
  /** What is about to be done, for `once`. */
  detail?: string;
  /** When the question counts as a no. */
  expiresAt: number;
}

export interface PermissionStatus {
  scope: Scope;
  /** False when there is nothing to read yet, e.g. no email account in .env. */
  ready: boolean;
  /** When the permission ends; null when there is none. */
  expiresAt: number | null;
}

export interface UpcomingItem {
  id: string;
  kind: 'reminder' | 'watch' | 'briefing';
  title: string;
  /** Next time it fires or checks. */
  at: number;
  /** Counts down on screen. */
  timer?: boolean;
  detail?: string;
}

/** The link to phones on the same network. */
export interface PhoneStatus {
  on: boolean;
  busy: string | null;
  problem: string | null;
  url: string | null;
  /** Picture of the address and code, for the phone's camera. */
  qr: string | null;
  code: string | null;
  codeUntil: number | null;
  devices: Array<{ name: string; since: number }>;
}

export interface Alert {
  id: string;
  kind: 'reminder' | 'watch' | 'briefing' | 'research' | 'meeting';
  title: string;
  body: string;
  /** Sent as a message to Friday if the user clicks the alert's button. */
  ask?: string;
}
