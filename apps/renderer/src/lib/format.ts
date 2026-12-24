import type { Mode } from './state-store';

/** `get_current_time` -> `Get current time`, `ui_show_card` -> `Show card` */
const TOOL_LABELS: Record<string, string> = {
  http_get: 'Read web page',
  compute: 'Calculate',
  system_info: 'Check this computer',
  memory_list_recent: 'Look at recent memories',
  memory_remember: 'Save to memory',
  memory_recall: 'Search my memory',
  web_search: 'Search the web',
  news: 'Get the news',
  weather: 'Check the weather',
  reminder_set: 'Set a reminder',
  watch_page: 'Watch a web page',
  upcoming_list: 'Look at your reminders',
  upcoming_cancel: 'Remove a reminder',
  briefing: 'Collect your morning briefing',
  briefing_schedule: 'Set the briefing time',
  research_start: 'Start research',
  research_result: 'Read the research report',
  email_list: 'Look through your email',
  email_read: 'Read an email',
  calendar_events: 'Check your calendar',
  files_search: 'Search your files',
  file_read: 'Read a file',
  code_activity: 'Check your code projects',
  code_diff: 'Read code changes',
  code_search: 'Search your code',
  screen_look: 'Look at your screen',
  meeting_notes: 'Read your meeting notes',
  draft_show: 'Write a draft',
  practice_record: 'Note your answer',
  practice_progress: 'Check your progress',
  canvas_show: 'Draw on the canvas',
  canvas_edit: 'Change the canvas',
  canvas_close: 'Close the canvas',
  ask_user: 'Ask you something',
  map_move: 'Move the map',
  map_tour: 'Prepare the tour',
  money_calculate: 'Work out the money',
  run_code: 'Run a small program',
  file_make: 'Make a file',
  market_price: 'Look up a price',
  currency_convert: 'Convert money',
  air_quality: 'Check the air quality',
  cricket_scores: 'Get the cricket scores',
  read_link: 'Read the link',
  picture_create: 'Create a picture',
  course_plan: 'Save your course',
  course_progress: 'Check your courses',
  course_lesson_done: 'Mark the lesson done',
  skill_open: 'Get ready for this',
  skill_close: 'Finish up',
};

export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  const words = name.replace(/^ui_/, '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function millis(ms: number | null): string {
  if (ms === null) return '–';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export const gigabytes = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);

export const PROVIDER_LABELS: Record<string, string> = {
  'claude-subscription': 'Claude subscription',
  anthropic: 'Anthropic API',
  openai: 'OpenAI API',
  bedrock: 'AWS Bedrock',
};

export const MODE_LABELS: Record<Mode, string> = {
  offline: 'Reconnecting',
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Using a tool',
  speaking: 'Speaking',
  error: 'Something went wrong',
};

function parse(preview: string): unknown {
  try {
    return JSON.parse(preview);
  } catch {
    return preview;
  }
}

/** Plain words for a value: `{ a: 1, b: "x" }` -> `a: 1, b: x` */
function plain(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value.length === 0 ? 'Nothing found' : value.map((v) => plain((v as any)?.text ?? v)).join('; ');
  }
  if (typeof value !== 'object') return String(value);
  return Object.entries(value)
    .filter(([key, v]) => !['id', 'ok'].includes(key) && v !== null && v !== '')
    .map(([key, v]) => `${toolLabel(key.replace(/([a-z])([A-Z])/g, '$1 $2'))}: ${plain(v)}`)
    .join(', ');
}

function count(items: unknown, word: string): string {
  const n = Array.isArray(items) ? items.length : 0;
  return `${n || 'No'} ${word}${n === 1 ? '' : 's'}`;
}

export function describeToolInput(name: string, preview: string): string {
  const input = parse(preview) as any;
  switch (name) {
    case 'get_current_time':
      return input?.timezone?.split('/').pop().replace(/_/g, ' ') ?? 'Here';
    case 'compute':
      return input?.expression ?? '';
    case 'http_get':
    case 'watch_page':
    case 'ui_show_image':
      return input?.url ?? '';
    case 'ask_user':
      return (input?.questions ?? []).map((q: any) => q.question).join(' ');
    case 'map_tour':
      return count(input?.stops, 'stop');
    case 'canvas_show':
    case 'file_make':
    case 'draft_show':
    case 'ui_show_card':
    case 'ui_show_list':
      return input?.title ?? '';
    case 'ui_set_scene':
      return input?.preset ?? '';
    default:
      return plain(input);
  }
}

export function describeToolOutput(name: string, preview: string): string {
  const output = parse(preview) as any;
  // A long result arrives cut off, so it no longer parses; the start of it means little.
  if (typeof output === 'string' && /^[[{]/.test(output)) return name.startsWith('ui_') ? 'On your display' : 'Done';
  if (typeof output !== 'object' || output === null) return String(output);
  switch (name) {
    case 'get_current_time':
      return output.formatted ?? plain(output);
    case 'compute':
      return output.result === undefined ? plain(output) : `= ${output.result}`;
    case 'http_get':
      if (output.status === undefined) return plain(output);
      return output.status < 400 ? output.title || output.url : `The page refused (${output.status})`;
    case 'draft_show':
      return 'On your display, not sent';
    case 'web_search':
    case 'news':
    case 'email_list':
    case 'calendar_events':
      return count(output, { web_search: 'page', news: 'headline', email_list: 'email', calendar_events: 'event' }[name]);
    case 'files_search':
      return `${count(output.matches, 'passage')} in ${count([...new Set((output.matches ?? []).map((m: any) => m.path))], 'file')}`;
    case 'briefing':
      return 'Everything collected';
    case 'canvas_show':
    case 'canvas_edit':
      return output.notes?.length ? output.notes.join('. ') : 'On the canvas';
    case 'ask_user':
      return 'Waiting for your answer';
    case 'map_move':
      return 'Done';
    case 'map_tour':
      return 'Starting';
    case 'money_calculate':
      return output.result ?? 'Done';
    case 'run_code':
      return [output.output, output.value !== undefined && `= ${plain(output.value)}`].filter(Boolean).join(' ') || 'Done';
    case 'file_make':
      return 'Ready to download';
    case 'skill_open':
      return output.skill ?? 'Done';
    default:
      if (name.startsWith('ui_')) return 'On your display';
      return plain(output) || 'Done';
  }
}
