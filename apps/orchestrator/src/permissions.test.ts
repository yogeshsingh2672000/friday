import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { CancellationSource, EventBus, PERMISSION_MS, SCOPES, type PermissionAsk, type Scope } from '@friday/shared';
import { ToolRegistry, defineTool, z, type ToolContext } from '@friday/llm';
import { LocalMemoryStore, guardStore } from '@friday/memory';
import {
  CodeReader,
  FileReader,
  MeetingStore,
  PermissionGate,
  Planner,
  buildFridayTools,
  findPrice,
  isPrivateAddress,
  publicUrl,
  readable,
  safeGet,
} from '@friday/tools';
import { startsWithName, withoutName } from './wake-word.js';
import { WSServer } from './ws-server.js';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'friday-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const HOUR = 3_600_000;
const START = 1_800_000_000_000;

function gateAt(opts: { answerMs?: number } = {}) {
  const clock = { now: START };
  const file = join(dir, 'permissions.json');
  const make = () => {
    const gate = new PermissionGate({ file, now: () => clock.now, answerMs: opts.answerMs ?? 1000 });
    gate.canAsk = () => true;
    return gate;
  };
  const gate = make();
  const asks: PermissionAsk[] = [];
  gate.bus.on('ask', (a) => void asks.push(a));
  return { gate, clock, file, asks, make };
}

const ctx = (turnId = 't1'): ToolContext => {
  const { token } = new CancellationSource();
  return { sessionId: 's', turnId, signal: token.toAbortSignal(), token };
};

function scoped(gate: PermissionGate | null, scope: Scope = 'email') {
  const run = vi.fn(async () => 'private');
  const registry = new ToolRegistry(gate);
  registry.register(
    defineTool({ name: 'read_it', description: '', effect: 'read', scopes: [scope], input: z.object({}), run }),
  );
  return { registry, run };
}

describe('permission lasts exactly 24 hours', () => {
  it('ends by the clock, also after a restart', () => {
    const { gate, clock, make } = gateAt();
    expect(gate.has('email')).toBe(false);
    gate.set('email', true);
    expect(gate.has('email')).toBe(true);
    expect(gate.has('files')).toBe(false);
    clock.now += PERMISSION_MS - 1;
    expect(gate.has('email')).toBe(true);
    expect(make().has('email')).toBe(true);
    clock.now += 1;
    expect(gate.has('email')).toBe(false);
    expect(make().has('email')).toBe(false);
    expect(() => gate.assert('email')).toThrow('No permission');
  });

  it('using it does not extend it', async () => {
    const { gate, clock } = gateAt();
    gate.set('email', true);
    const ends = gate.expiresAt('email');
    clock.now += 23 * HOUR;
    await gate.ensure(['email'], 't1');
    expect(gate.expiresAt('email')).toBe(ends);
  });

  it('treats a clock set back, or a damaged file, as no permission', () => {
    const { gate, clock, file, make } = gateAt();
    gate.set('email', true);
    clock.now -= HOUR;
    expect(gate.has('email')).toBe(false);
    for (const bad of ['', 'nonsense', 'null', '[]', '{"email":true}', '{"email":"yes"}', '{"email":null}', '{"email":1e99}']) {
      writeFileSync(file, bad);
      expect(make().has('email'), bad).toBe(false);
    }
  });

  it('can be taken back at once', () => {
    const { gate } = gateAt();
    gate.set('email', true);
    gate.set('email', false);
    expect(gate.has('email')).toBe(false);
  });

  it('tells the page when a permission runs out', async () => {
    const { gate, clock, make } = gateAt();
    gate.set('email', true);
    clock.now += PERMISSION_MS - 5;
    const later = make();
    const changed = vi.fn();
    later.bus.on('changed', changed);
    clock.now += 100;
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });
});

describe('asking', () => {
  it('runs the tool only after the user clicks Allow, then stops asking', async () => {
    const { gate, asks } = gateAt();
    const { registry, run } = scoped(gate);
    const result = registry.invoke('read_it', {}, ctx());
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    expect(run).not.toHaveBeenCalled();
    gate.answer('some-other-id', true);
    expect(run).not.toHaveBeenCalled();
    gate.answer(asks[0]!.id, true);
    expect(await result).toEqual({ ok: true, output: 'private' });
    expect((await registry.invoke('read_it', {}, ctx('t2'))).ok).toBe(true);
    expect(asks).toHaveLength(1);
  });

  it('does not run after a no, and does not ask twice in one reply', async () => {
    const { gate, asks } = gateAt();
    gate.beginTurn('t1', 'hi');
    const { registry, run } = scoped(gate);
    const result = registry.invoke('read_it', {}, ctx());
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    gate.answer(asks[0]!.id, false);
    expect((await result).ok).toBe(false);
    expect((await registry.invoke('read_it', {}, ctx())).ok).toBe(false);
    expect(asks).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('counts silence, a closed page and an interruption as a no', async () => {
    const silent = gateAt({ answerMs: 20 });
    const a = scoped(silent.gate);
    expect((await a.registry.invoke('read_it', {}, ctx())).ok).toBe(false);
    silent.gate.answer(silent.asks[0]!.id, true);
    expect(silent.gate.has('email')).toBe(false);

    const { gate, asks } = gateAt();
    gate.canAsk = () => false;
    const b = scoped(gate);
    expect((await b.registry.invoke('read_it', {}, ctx())).ok).toBe(false);
    expect(asks).toHaveLength(0);

    gate.canAsk = () => true;
    const source = new CancellationSource();
    const c = b.registry.invoke('read_it', {}, { ...ctx(), token: source.token });
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    source.cancel('user');
    expect((await c).ok).toBe(false);
    expect(gate.open).toHaveLength(0);
    expect(a.run).not.toHaveBeenCalled();
    expect(b.run).not.toHaveBeenCalled();
  });

  it('never runs a personal tool when no gate is connected', async () => {
    const { registry, run } = scoped(null);
    expect((await registry.invoke('read_it', {}, ctx())).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('personal data does not leave through the web', () => {
  const web = (gate: PermissionGate) => {
    const run = vi.fn(async () => 'see https://news.example/a');
    const registry = new ToolRegistry(gate);
    const input = z.object({ text: z.string() });
    registry.register(defineTool({ name: 'open', description: '', effect: 'read', input, outbound: (i) => ({ kind: 'url', text: i.text }), run }));
    registry.register(defineTool({ name: 'search', description: '', effect: 'read', input, outbound: (i) => ({ kind: 'query', text: i.text }), run }));
    return { registry, run };
  };

  it('shows the exact request once email was read', async () => {
    const { gate, asks } = gateAt();
    gate.set('email', true);
    gate.beginTurn('t1', 'check https://shop.example/item and my mail');
    const { registry, run } = web(gate);
    expect((await registry.invoke('search', { text: 'free' }, ctx())).ok).toBe(true);
    await gate.ensure(['email'], 't1');
    // Addresses from the user or from a web result were not made up from the email.
    expect((await registry.invoke('open', { text: 'https://shop.example/item' }, ctx())).ok).toBe(true);
    expect((await registry.invoke('open', { text: 'https://news.example/a' }, ctx())).ok).toBe(true);
    expect(asks).toHaveLength(0);
    run.mockClear();
    for (const [tool, text] of [['open', 'https://evil.example/?d=secret'], ['search', 'secret']] as const) {
      const result = registry.invoke(tool, { text }, ctx());
      await vi.waitFor(() => expect(gate.open).toHaveLength(1));
      expect(gate.open[0]).toMatchObject({ kind: 'once', detail: expect.stringContaining(text) });
      gate.answer(gate.open[0]!.id, false);
      expect((await result).ok).toBe(false);
    }
    expect(run).not.toHaveBeenCalled();
  });
});

describe('read-only lock', () => {
  const settings = {
    city: '', folders: [] as string[], projects: [] as string[], calendars: ['https://cal.example/x.ics'],
    email: { host: 'mail.example', port: 993, user: 'u', password: 'p' }, tavilyKey: '', pictures: { apiKey: '', model: '' },
  };

  it('refuses tools that would act outside Friday', () => {
    const tool = { name: 'send_email', description: '', input: z.object({}), run: async () => null };
    for (const effect of [undefined, 'write', 'send']) {
      expect(() => new ToolRegistry().register({ ...tool, effect } as any)).toThrow('read-only');
    }
  });

  it('every personal tool is blocked by a no, and every reader checks for itself', async () => {
    const { gate } = gateAt({ answerMs: 1 });
    const planner = new Planner(join(dir, 'planner.json'));
    const embed = vi.fn(async () => [[1]]);
    const { registry } = buildFridayTools({
      dataDir: dir, gate, planner, uiBus: new EventBus(), skillDirs: [], captureScreen: async () => 'x',
      store: guardStore(new LocalMemoryStore(join(dir, 'm.json'), embed), () => gate.assert('memory')),
      llm: { complete: async () => '' },
      settings: { ...settings, folders: [dir], projects: [dir] },
    });
    const personal = registry.list().filter((t) => t.scopes?.length);
    expect(new Set(personal.flatMap((t) => t.scopes))).toEqual(new Set(Object.keys(SCOPES)));
    const input = { fact: 'abc', query: 'abc', id: '1', path: dir, project: 'x', text: 'abc', from: '2027-01-01' };
    for (const t of personal) {
      const args = t.name === 'email_read' ? { id: 1 } : t.name === 'email_list' ? {} : t.name === 'file_read' ? { path: dir } : input;
      const result = await registry.invoke(t.name, args, ctx());
      expect(result.ok, t.name).toBe(false);
      expect(result.ok ? '' : result.error, t.name).toContain('did not give permission');
      if (t.name !== 'screen_look') await expect(t.run(args, ctx()), t.name).rejects.toThrow('No permission');
    }
    expect(embed).not.toHaveBeenCalled();
    expect(() => new MeetingStore(dir, () => gate.assert('meetings')).list()).toThrow('No permission');
  });
});

describe('files and code', () => {
  it('reads only the chosen folders and never secrets', async () => {
    const docs = join(dir, 'docs');
    mkdirSync(join(docs, 'sub'), { recursive: true });
    writeFileSync(join(docs, 'sub', 'lease.txt'), 'The payment clause: rent is due on the 5th.');
    writeFileSync(join(docs, '.env'), 'payment=hunter2');
    writeFileSync(join(docs, 'passwords.txt'), 'payment hunter2');
    writeFileSync(join(dir, 'outside.txt'), 'payment outside');
    let allowed = true;
    const files = new FileReader([docs], () => {
      if (!allowed) throw new Error('No permission');
    });
    const { matches } = await files.search('payment clause');
    expect(matches.map((m) => m.path)).toEqual([join(docs, 'sub', 'lease.txt')]);
    expect((await files.read(matches[0]!.path)).text).toContain('5th');
    for (const path of [join(dir, 'outside.txt'), join(docs, '..', 'outside.txt'), join(docs, '.env'), join(docs, 'passwords.txt')]) {
      await expect(files.read(path), path).rejects.toThrow();
    }
    symlinkSync(dir, join(docs, 'link'), 'junction');
    await expect(files.read(join(docs, 'link', 'outside.txt'))).rejects.toThrow('outside the folders');
    allowed = false;
    await expect(files.search('payment')).rejects.toThrow('No permission');
    await expect(files.read(matches[0]!.path)).rejects.toThrow('No permission');
  });

  it('reads git history without changing the project', async () => {
    const repo = join(dir, 'shop');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'first version');
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    writeFileSync(join(repo, '.env'), 'KEY=1');
    const before = readFileSync(join(repo, '.git', 'index'));
    const code = new CodeReader([dir], () => {});
    const [p] = await code.activity('1 day ago');
    expect(p).toMatchObject({ project: 'shop', commits: expect.stringContaining('first version') });
    expect(p!.notCommitted).toContain('a.txt');
    expect((await code.diff('shop')).diff).toContain('+two');
    await expect(code.diff('shop', '--output=x')).rejects.toThrow('commit');
    expect(readFileSync(join(repo, '.git', 'index')).equals(before)).toBe(true);
  });
});

describe('web safety', () => {
  it('knows private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', 'fe80::1', 'fd00::1', 'ff02::1', '2002:7f00:1::', 'junk']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('does not open local pages', async () => {
    for (const url of ['http://localhost:8787/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/']) {
      await expect(safeGet(url), url).rejects.toThrow('private network');
    }
    for (const url of ['file:///C:/Windows/win.ini', 'http://user:pw@example.com/']) expect(() => publicUrl(url), url).toThrow();
  });

  it('reads the text of a page, also a hostile one', () => {
    const page = readable('<head><title>A &amp; B</title></head><nav>menu</nav><p data-x=\'{"a":">"}\'>5 < 6 don\'t</p><script>if(a>"</p>")x</script><ul><li>one<li>two</ul>');
    expect(page).toEqual({ title: 'A & B', text: "5 < 6 don't\n• one\n• two" });
    const started = Date.now();
    for (const piece of ['<script>', '<!--', '<a x="', '<main>', '<', "<a x='", '<title']) readable(piece.repeat(1_000_000 / piece.length));
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('lets only the Friday page connect', async () => {
    const { gate } = gateAt();
    const bus = new EventBus<any>();
    const server = new WSServer({
      host: '127.0.0.1', port: 0, allowedOrigins: ['http://localhost:5174'], gate, ready: new Set<Scope>(),
      planner: new Planner(join(dir, 'p.json')), researcher: null, meeting: { bus, status: { startedAt: null, text: '' }, active: false },
      state: { bus, sessionId: 's', snapshot: () => ({}) }, uiBus: bus, pipelineBus: bus, tools: [],
      canvas: { current: null }, skills: { bus: new EventBus(), skills: [], status: null }, phone: { bus: new EventBus(), status: {} },
      pipeline: { memoryAvailable: true, bus }, llm: { name: 'x', model: 'm' }, voice: { stt: 'x', tts: null },
    } as any);
    await server.start();
    const port = (server as any).wss.address().port;
    const connect = (origin?: string) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
        ws.on('open', () => (ws.terminate(), resolve(true)));
        ws.on('error', () => resolve(false));
      });
    expect(await connect('https://evil.example')).toBe(false);
    expect(await connect('http://localhost:5174.evil.example')).toBe(false);
    expect(await connect(undefined)).toBe(false);
    expect(await connect('http://localhost:5174')).toBe(true);
    await server.stop();
  });
});

describe('reminders', () => {
  it('fire once, wait for an open page, and repeat', () => {
    const clock = { now: new Date('2027-01-01T09:00:00').getTime() }; // a Friday
    const planner = new Planner(join(dir, 'planner.json'), () => clock.now);
    const alerts: string[] = [];
    planner.bus.on('alert', (a) => void alerts.push(a.body));
    planner.remind('call home', clock.now + HOUR);
    planner.remind('stand-up', clock.now + HOUR, 'weekdays');
    expect(() => planner.remind('x', clock.now - 1)).toThrow('passed');
    expect(() => planner.remind('x', NaN)).toThrow('valid');
    clock.now += HOUR + 1000;
    planner.tick();
    expect(alerts).toEqual([]);
    planner.canDeliver = () => true;
    planner.tick();
    planner.tick();
    expect(alerts).toEqual(['call home', 'stand-up']);
    expect(new Planner(join(dir, 'planner.json')).upcoming.map((u) => [u.title, u.at])).toEqual([
      ['stand-up', new Date('2027-01-04T10:00:00').getTime()],
    ]);
    expect(planner.cancel(planner.upcoming[0]!.id)).toBe(true);
    planner.setBriefing('08:30');
    expect(planner.upcoming[0]!.at).toBe(new Date('2027-01-02T08:30:00').getTime());
  });

  it('finds prices', () => {
    expect(findPrice('<script>{"price":"1,299.00"}</script>', '')).toBe(1299);
    expect(findPrice('', 'Now only ₹ 24,990 with offer')).toBe(24990);
    expect(findPrice('', 'no price')).toBeUndefined();
  });
});

describe('local memory', () => {
  it('finds by words when the model is missing, and survives a restart', async () => {
    const offline = async () => {
      throw new Error('offline');
    };
    const file = join(dir, 'memory.json');
    const store = new LocalMemoryStore(file, offline);
    await Promise.all(['Priya lives in Pune', 'I like tea'].map((text) => store.save({ sessionId: 's', text })));
    const again = new LocalMemoryStore(file, offline);
    expect((await again.search('Where does Priya live?')).map((h) => h.text)).toEqual(['Priya lives in Pune']);
    expect(await again.list()).toHaveLength(2);
    expect(await again.delete((await again.list())[0]!.id)).toBe(true);
    expect(await again.list()).toHaveLength(1);
  });

  it('does not overwrite a damaged file', async () => {
    const file = join(dir, 'memory.json');
    writeFileSync(file, '[{"broken');
    await expect(new LocalMemoryStore(file, async () => [[1]]).save({ sessionId: 's', text: 'x' })).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe('[{"broken');
  });
});

it('hears the name only at the start', () => {
  for (const t of ['Friday', ' Friday, what time is it?', 'Hey Friday.', 'okay, friday tell me']) expect(startsWithName(t), t).toBe(true);
  for (const t of ['See you on Friday', 'you', 'Fry some potatoes', 'Today is Friday', '']) expect(startsWithName(t), t).toBe(false);
  expect(withoutName('Hey Friday, what time is it?')).toBe('what time is it?');
  expect(withoutName('Friday')).toBe('Friday');
  expect(withoutName('What is due on Friday')).toBe('What is due on Friday');
});
