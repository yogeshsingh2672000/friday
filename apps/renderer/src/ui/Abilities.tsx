import type { Controller } from '../lib/controller';
import { useFridayStore } from '../lib/state-store';
import { toolLabel } from '../lib/format';
import { Icon, isIcon, type IconName } from './icons';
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
    tools: ['practice_record', 'practice_progress', 'course_plan', 'course_progress', 'course_lesson_done', 'skill_open', 'skill_close', 'read_link'],
  },
  {
    title: 'Draw tables, charts, maps and plans',
    icon: 'chart',
    example: 'Compare electric and petrol scooters in a table',
    tools: ['canvas_show', 'canvas_edit', 'canvas_close', 'ask_user', 'ui_show_card', 'ui_show_list', 'ui_show_image', 'ui_clear'],
  },
  {
    title: 'Fly over a 3D map and take a spoken tour',
    icon: 'globe',
    example: 'Show the Colosseum, the Trevi Fountain and the Pantheon on a map with the way on foot',
    tools: ['map_move', 'map_tour'],
  },
  {
    title: 'Loans, savings, tax and GST with sliders',
    icon: 'calculator',
    example: 'What is the EMI for 20 lakh at 9% for 15 years?',
    tools: ['money_calculate', 'compute'],
  },
  {
    title: 'Exact answers by running a small program',
    icon: 'code',
    example: 'How many Friday the 13ths are there from 2026 to 2050?',
    tools: ['run_code'],
  },
  {
    title: 'Make Word, PowerPoint, Excel and PDF files',
    icon: 'file',
    example: 'Make an Excel sheet for my monthly budget',
    tools: ['file_make'],
  },
  {
    title: 'Live prices, scores, currency and air quality',
    icon: 'globe',
    example: 'What is the gold price today?',
    tools: ['market_price', 'currency_convert', 'air_quality', 'cricket_scores'],
  },
  {
    title: 'Create pictures',
    icon: 'sparkle',
    example: 'Create a picture of a lighthouse in a storm',
    tools: ['picture_create'],
  },
  {
    title: 'Background sounds',
    icon: 'sounds',
    example: 'Play rain sounds for 30 minutes',
    tools: ['background_sound'],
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
  const skills = useFridayStore((s) => s.skills);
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
        {skills.map((s) => (
          <li key={s.name}>
            <button
              type="button"
              disabled={!connected}
              onClick={() => {
                patch({ popup: null });
                controller?.sendText(s.example ?? s.title);
              }}
            >
              <Icon name={isIcon(s.icon) ? s.icon : 'sparkle'} />
              <span>
                <b>{s.title}</b>
                <small>{s.example ? `“${s.example}”` : ''}</small>
              </span>
            </button>
          </li>
        ))}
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
