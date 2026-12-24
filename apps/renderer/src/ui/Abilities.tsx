import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { toolLabel } from '../lib/format';
import { Icon, type IconName } from './icons';
import { Popover } from './Popover';

interface Ability {
  title: string;
  icon: IconName;
  example: string;
  /** Tools behind this ability; it is listed only if the server has one of them. */
  tools: string[];
  /** Reads personal data, so Friday asks first. */
  personal?: boolean;
}

const ABILITIES: Ability[] = [
  {
    title: 'Answer, explain and translate',
    icon: 'chat',
    example: 'Explain black holes in two sentences',
    tools: [],
  },
  {
    title: 'Search the web',
    icon: 'search',
    example: 'What are the latest changes to income tax in India?',
    tools: ['web_search', 'http_get'],
  },
  {
    title: 'Research something in depth',
    icon: 'globe',
    example: 'Research the best laptops under 70,000 rupees',
    tools: ['research_start', 'research_result'],
  },
  {
    title: 'News and weather',
    icon: 'sun',
    example: 'What is the news today?',
    tools: ['news', 'weather'],
  },
  {
    title: 'Morning briefing',
    icon: 'bell',
    example: 'Give me my morning briefing',
    tools: ['briefing', 'briefing_schedule'],
  },
  {
    title: 'Remind you and keep time',
    icon: 'clock',
    example: 'Remind me to drink water in 30 minutes',
    tools: ['reminder_set', 'upcoming_list', 'upcoming_cancel', 'get_current_time'],
  },
  {
    title: 'Watch a page for a change or price',
    icon: 'eye',
    example: 'How do I ask you to watch a price?',
    tools: ['watch_page'],
  },
  {
    title: 'Look at your screen',
    icon: 'computer',
    example: 'Look at my screen and explain what you see',
    tools: ['screen_look'],
    personal: true,
  },
  {
    title: 'Read your email',
    icon: 'mail',
    example: 'Do I have any important unread email?',
    tools: ['email_list', 'email_read'],
    personal: true,
  },
  {
    title: 'Check your calendar',
    icon: 'calendar',
    example: 'What is on my calendar tomorrow?',
    tools: ['calendar_events'],
    personal: true,
  },
  {
    title: 'Find things in your files',
    icon: 'file',
    example: 'Find the clause about payment in my documents',
    tools: ['files_search', 'file_read'],
    personal: true,
  },
  {
    title: 'Follow your code projects',
    icon: 'code',
    example: 'What did I change in my projects yesterday?',
    tools: ['code_activity', 'code_diff', 'code_search'],
    personal: true,
  },
  {
    title: 'Go through meeting notes',
    icon: 'people',
    example: 'What were the action points of my last meeting?',
    tools: ['meeting_notes'],
    personal: true,
  },
  {
    title: 'Remember things for later',
    icon: 'bookmark',
    example: 'Remember that I like tea',
    tools: ['memory_remember', 'memory_recall', 'memory_forget', 'memory_list_recent'],
    personal: true,
  },
  {
    title: 'Draft emails and messages',
    icon: 'pen',
    example: 'Draft a polite email asking my landlord to fix the tap',
    tools: ['draft_show'],
  },
  {
    title: 'Quiz you or practise interviews',
    icon: 'school',
    example: 'Give me an interview practice on SQL',
    tools: ['practice_record', 'practice_progress'],
  },
  { title: 'Do maths', icon: 'calculator', example: 'What is 18% of 2,450?', tools: ['compute'] },
  {
    title: 'Show cards, lists and pictures',
    icon: 'card',
    example: 'Give me three dinner ideas as a list',
    tools: ['ui_show_card', 'ui_show_list', 'ui_show_image', 'ui_clear'],
  },
  {
    title: 'Check this computer',
    icon: 'computer',
    example: 'How much memory is free right now?',
    tools: ['system_info'],
  },
  {
    title: 'Change the mood of the screen',
    icon: 'sparkle',
    example: 'Set the scene to celebrate',
    tools: ['ui_set_scene'],
  },
];

/** The "?" button and its pop-up of things Friday can do. */
export function Abilities({ controller }: { controller: Controller | null }) {
  const tools = useFridayStore((s) => s.availableTools);
  const memory = useFridayStore((s) => s.memoryAvailable);
  const connected = useFridayStore((s) => s.connected);
  const patch = useFridayStore((s) => s.patch);

  const names = tools.map((t) => t.name);
  const known = ABILITIES.filter(
    (a) => a.tools.length === 0 || a.tools.some((t) => names.includes(t)),
  );
  const others = tools.filter((t) => !ABILITIES.some((a) => a.tools.includes(t.name)));

  return (
    <Popover name="help" title="What I can do" buttonTitle="What Friday can do (?)" button="?">
      <ul className="scroll">
        {known.map((a) => {
          const off = memory === false && a.tools.includes('memory_recall');
          return (
            <li key={a.title}>
              <button
                type="button"
                disabled={!connected || off}
                onClick={() => {
                  patch({ popup: null });
                  controller?.sendText(a.example);
                }}
              >
                <Icon name={a.icon} />
                <span>
                  <b>
                    {a.title}
                    {a.personal && <Icon name="shield" size={13} />}
                  </b>
                  <small>
                    {off
                      ? 'Not available: the memory service could not be reached'
                      : `“${a.example}”`}
                  </small>
                </span>
              </button>
            </li>
          );
        })}
        {others.map((t) => (
          <li key={t.name} className="plain">
            <Icon name="sparkle" />
            <span>
              <b>{toolLabel(t.name)}</b>
              <small>{t.description}</small>
            </span>
          </li>
        ))}
      </ul>
      <p>Click one to try it. A shield means Friday asks before reading.</p>
    </Popover>
  );
}
