import { mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { EventBus, getLogger } from '@friday/shared';
import { defineTool, z, type AnyToolDefinition, type Effort } from '@friday/llm';

const log = getLogger('tools:skills');
const FORGET_MS = 45 * 60_000;
/** A skill that does not stay is kept for a few more messages, so follow-ups work. */
const EXTRA_TURNS = 4;
const MAX_BODY = 6000;

export interface Skill {
  name: string;
  title: string;
  description: string;
  example?: string;
  icon?: string;
  /** Words that start it without the model having to ask. */
  triggers: string[];
  /** Stays on, with its name on screen, until the user stops it. */
  stays: boolean;
  /** Offers to keep the microphone open, for skills with a lot of back and forth. */
  talks: boolean;
  /** Listens for any language instead of the usual one. */
  anyLanguage: boolean;
  /** How hard to think at least; `low` also keeps quick skills quick. */
  effort: Effort | null;
  body: string;
}

export interface SkillStatus {
  name: string;
  title: string;
  talks: boolean;
}

/** `key: value` lines between two `---` lines, then the instructions. */
export function parseSkill(name: string, source: string): Skill {
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  if (!m) throw new Error('it must begin with --- lines');
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) fields[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  const { title, description } = fields;
  if (!title || !description) throw new Error('title and description are needed');
  const yes = (v?: string) => /^(yes|true)$/i.test(v ?? '');
  return {
    name, title, description,
    ...(fields.example && { example: fields.example }),
    ...(fields.icon && { icon: fields.icon }),
    triggers: (fields.triggers ?? '').split(',').map((t) => t.trim().toLowerCase()).filter((t) => t.length > 2),
    stays: yes(fields.stays), talks: yes(fields.talks), anyLanguage: yes(fields['any language']),
    effort: /^(low|medium|high)$/.test(fields.effort ?? '') ? (fields.effort as Effort) : null,
    body: m[2]!.trim().slice(0, MAX_BODY),
  };
}

/**
 * Abilities written as text files. A skill is only instructions: it has no code
 * and cannot give Friday a tool or a permission it does not already have.
 */
export class SkillBook {
  readonly bus = new EventBus<{ changed: { active: SkillStatus | null }; list: Record<string, never> }>();
  skills: Skill[] = [];
  private active: Skill | null = null;
  private lastUsed = 0;
  private turnsLeft = 0;
  private watcher: FSWatcher | null = null;
  private reload: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly dirs: string[],
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  load(): void {
    const found = new Map<string, Skill>();
    for (const dir of this.dirs) {
      let files: string[] = [];
      try {
        files = readdirSync(dir).filter((f) => /^[\w-]+\.md$/i.test(f) && !/^readme\.md$/i.test(f));
      } catch {}
      for (const file of files) {
        const name = file.slice(0, -3).toLowerCase();
        try {
          found.set(name, parseSkill(name, readFileSync(join(dir, file), 'utf8')));
        } catch (err) {
          log.warn(`skill ${file} was skipped: ${(err as Error).message}`);
        }
      }
    }
    this.skills = [...found.values()];
  }

  /** Notice skills added or edited while Friday runs. */
  watch(): void {
    const dir = this.dirs.at(-1)!;
    try {
      mkdirSync(dir, { recursive: true });
      this.watcher = watch(dir, () => {
        clearTimeout(this.reload);
        this.reload = setTimeout(() => {
          this.load();
          void this.bus.emit('list', {});
        }, 300);
      });
    } catch (err) {
      log.warn({ err }, 'skills are not watched for changes');
    }
  }

  stopWatching(): void {
    clearTimeout(this.reload);
    this.watcher?.close();
  }

  get status(): SkillStatus | null {
    const s = this.active;
    return s?.stays ? { name: s.name, title: s.title, talks: s.talks } : null;
  }

  get anyLanguage(): boolean {
    return this.active?.anyLanguage ?? false;
  }

  get effort(): Effort | null {
    return this.active?.effort ?? null;
  }

  open(name: string): Skill {
    const skill = this.skills.find((s) => s.name === name.trim().toLowerCase());
    if (!skill) throw new Error(`There is no skill "${name}". Skills: ${this.skills.map((s) => s.name).join(', ')}`);
    this.use(skill);
    return skill;
  }

  close(): void {
    this.use(null);
  }

  private use(skill: Skill | null): void {
    const before = this.status?.name;
    this.active = skill;
    this.lastUsed = this.now();
    this.turnsLeft = EXTRA_TURNS;
    if (this.status?.name !== before) void this.bus.emit('changed', { active: this.status });
  }

  /** Instructions for this message, chosen in code so that no extra model call is needed. */
  context(userText: string): string {
    if (this.active && (this.now() - this.lastUsed > FORGET_MS || (!this.active.stays && this.turnsLeft-- <= 0))) this.use(null);
    const match = this.match(userText);
    // Something said in the middle of a lasting skill rarely means "switch".
    if (match && !this.active?.stays) this.use(match);
    if (!this.active) return '';
    this.lastUsed = this.now();
    const { title, body, stays } = this.active;
    return `Skill in use: ${title}. Follow it where it fits; if the user has moved on to something else, just answer${stays ? ' and call skill_close when they are done' : ''}.\n${body}`;
  }

  private match(text: string): Skill | null {
    const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
    let best: { skill: Skill; length: number } | null = null;
    for (const skill of this.skills) {
      for (const t of skill.triggers) {
        if (said.includes(` ${t} `) && t.length > (best?.length ?? 0)) best = { skill, length: t.length };
      }
    }
    return best?.skill ?? null;
  }
}

export function buildSkillTools(book: SkillBook): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'skill_open',
      description: 'Get instructions for a kind of request, when none are given in the context yet. Names: see the list of skills.',
      tags: ['skills'],
      effect: 'friday',
      input: z.object({ name: z.string() }),
      run: async ({ name }) => {
        const s = book.open(name);
        return { skill: s.title, instructions: s.body };
      },
    }),
    defineTool({
      name: 'skill_close',
      description: 'End the skill in use, when the user says they are done with it.',
      tags: ['skills'],
      effect: 'friday',
      input: z.object({}),
      run: async () => {
        book.close();
        return { closed: true };
      },
    }),
  ];
}
