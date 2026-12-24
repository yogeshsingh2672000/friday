import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { isSimple, ToolRegistry } from '@friday/llm';
import { CALCS, calcValues, CancellationSource, emi, EventBus, incomeTax, rankOptions } from '@friday/shared';
import { FallbackSTTSession, type STTEvent, type STTListener, type STTSession } from '@friday/stt';
import { blockSchema, buildCanvasTools, buildCodeTools, CanvasStore, makeFile, parseSkill, PermissionGate, Planner, runCode, SkillBook, type UIEventMap } from '@friday/tools';
import { InterruptionDetector } from '../../renderer/src/lib/interruption.js';
import { lanAddress, PhoneLink } from './phone-link.js';

const dir = mkdtempSync(join(tmpdir(), 'friday-features-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const skillDir = resolve(import.meta.dirname, '../../../skills');

describe('money', () => {
  it('matches the published income tax examples', () => {
    expect(incomeTax(1_275_000, 0, true).newRegime).toBe(0);
    expect(incomeTax(1_600_000, 0, false).newRegime).toBe(124_800);
    expect(incomeTax(2_400_000, 0, false).newRegime).toBe(312_000);
    expect(incomeTax(550_000, 50_000, false).oldRegime).toBe(0);
    expect(incomeTax(1_000_000, 0, false).oldRegime).toBe(117_000);
  });
  it('never takes more than the extra income just above a limit', () => {
    expect(incomeTax(1_210_000, 0, false).newRegime).toBe(10_400);
    const at = incomeTax(5_000_000, 0, false).newRegime;
    expect(incomeTax(5_010_000, 0, false).newRegime - at).toBeLessThanOrEqual(10_400);
    for (let i = 1e6; i < 6e7; i += 137_000) {
      const [a, b] = [incomeTax(i, 0, true), incomeTax(i + 137_000, 0, true)];
      expect(b.newRegime).toBeGreaterThanOrEqual(a.newRegime);
      expect(b.oldRegime).toBeGreaterThanOrEqual(a.oldRegime);
    }
  });
  it('works out loans and savings', () => {
    expect(emi(1_000_000, 9, 120)).toBeCloseTo(12_667.58, 1);
    expect(emi(1200, 0, 12)).toBe(100);
    const sip = CALCS.sip.run({ monthly: 10_000, rate: 12, years: 10, raise: 0 });
    expect(sip[0]!.value).toBeCloseTo(2_323_391, 0);
    for (const calc of Object.keys(CALCS) as Array<keyof typeof CALCS>) {
      for (const r of CALCS[calc].run(calcValues(calc))) expect(Number.isFinite(r.value)).toBe(true);
    }
  });
  it('ranks options by weight', () => {
    const rank = rankOptions({ criteria: [{ name: 'a', weight: 3 }, { name: 'b', weight: 1 }], options: [{ name: 'x', scores: [2, 10] }, { name: 'y', scores: [8, 0] }] });
    expect(rank).toEqual([{ name: 'y', score: 6 }, { name: 'x', score: 4 }]);
  });
});

function setup() {
  const bus = new EventBus<UIEventMap>();
  const seen: Array<[string, any]> = [];
  bus.onAny((name, payload) => void seen.push([String(name), payload]));
  const gate = new PermissionGate({ file: join(dir, `gate-${Math.random()}.json`) });
  const canvas = new CanvasStore(bus, gate);
  const registry = new ToolRegistry(gate).registerAll([...buildCanvasTools(canvas), ...buildCodeTools(canvas)]);
  const source = new CancellationSource();
  gate.beginTurn('t', '');
  const call = (name: string, input: unknown) =>
    registry.invoke(name, input, { sessionId: 's', turnId: 't', signal: new AbortController().signal, token: source.token });
  return { canvas, gate, seen, call };
}

describe('canvas', () => {
  const table = { type: 'table', id: 'phones', columns: ['Phone', 'Price'], rows: [['A', '1'], ['B', '2'], ['C']] };
  it('changes one row without redrawing the rest', async () => {
    const { canvas, call } = setup();
    expect(await call('canvas_show', { title: 'Phones', blocks: [table, { type: 'text', text: 'x' }] })).toMatchObject({ ok: true });
    const id = canvas.current!.id;
    expect(await call('canvas_edit', { rows: { block: 'phones', remove: ['b'], put: [['A', '9'], ['D', '4']], best: 'D' } })).toMatchObject({ ok: true });
    expect(canvas.current).toMatchObject({ id, blocks: [{ rows: [['A', '9'], ['C', ''], ['D', '4']], best: 'D' }, { text: 'x' }] });
    expect(canvas.context('t')).toContain('"phones"');
  });
  it('says what is wrong instead of guessing', async () => {
    const { call } = setup();
    expect(await call('canvas_edit', { title: 'x' })).toMatchObject({ ok: false });
    await call('canvas_show', { title: 'Phones', blocks: [table] });
    const wrong = await call('canvas_edit', { rows: { block: 'phones', remove: ['Z'] } });
    expect(wrong).toMatchObject({ ok: false, error: expect.stringContaining('A, B, C') });
    expect(await call('canvas_show', { title: 'x', blocks: [{ type: 'table' }] })).toMatchObject({ ok: false, error: expect.stringContaining('blocks.0.columns') });
  });
  it('disappears when the permission behind it ends', async () => {
    const { canvas, gate, seen, call } = setup();
    gate.set('email', true);
    gate.markRead('t', 'email');
    await call('canvas_show', { title: 'Mail', blocks: [table] });
    const { id } = canvas.current!;
    gate.set('email', false);
    await new Promise((r) => setTimeout(r, 10));
    expect(canvas.current).toBeNull();
    expect(seen).toContainEqual(['ui.clear', { id }]);
    canvas.open(id);
    expect(canvas.current).toBeNull();
  });
});

describe('sealed code', () => {
  it('calculates, prints and draws', async () => {
    expect(await runCode('print("sum", [1,2,3].reduce((a,b)=>a+b)); 2 ** 10')).toMatchObject({ output: 'sum 6', value: 1024 });
    const { canvas, call } = setup();
    const res = await call('run_code', { code: 'show("Squares", {type:"chart",kind:"bar",labels:["1","2"],series:[{name:"n",values:[1,4]}]})' });
    expect(res).toMatchObject({ ok: true, output: { shownOnCanvas: true } });
    expect(canvas.current?.title).toBe('Squares');
  });
  it('has no way out', async () => {
    const names = ['process', 'require', 'fetch', 'module', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'Deno', 'Worker'];
    expect((await runCode(`${JSON.stringify(names)}.filter(n => typeof globalThis[n] !== 'undefined')`)).value).toEqual([]);
    expect((await runCode('import("node:fs").then(() => print("in")); 1')).output).toBe('');
    expect((await runCode('this.constructor.constructor("return typeof process")()')).value).toBe('undefined');
  });
  it('stops endless loops and greedy memory', async () => {
    expect((await runCode('while(true){}', undefined, 300)).error).toMatch(/too long/);
    expect((await runCode('const a=[]; while(true) a.push(new Array(1e6).fill(1))', undefined, 1500)).error).toBeTruthy();
  }, 15_000);
});

describe('skills', () => {
  it('reads every skill that comes with Friday', () => {
    const book = new SkillBook([skillDir]);
    expect(book.skills.length).toBeGreaterThanOrEqual(14);
    for (const s of book.skills) expect(s.example, s.name).toBeTruthy();
  });
  it('starts the right one from what was said, and only then', () => {
    const start = (text: string) => {
      const book = new SkillBook([skillDir]);
      book.context(text);
      return /in use: ([^.]+)/.exec(book.context(''))?.[1] ?? null;
    };
    expect(start('Help me cook dal for two')).toBe('Cooking and step by step');
    expect(start('Is it true that bats are blind?')).toBe('Fact check');
    expect(start('plan a trip to Goa')).toBe('Travel planner');
    for (const plain of ['What time is it?', 'Should I take an umbrella?', 'How to make money', 'draw a chart', 'What is 18% of 2450?']) expect(start(plain), plain).toBeNull();
  });
  it('keeps a lasting skill on, and lets a short one go', () => {
    let now = 0;
    const book = new SkillBook([skillDir], () => now);
    book.context('be my interpreter');
    expect(book.status?.name).toBe('interpreter');
    expect(book.anyLanguage).toBe(true);
    expect(book.context('plan a trip to Goa')).toContain('Interpreter');
    now = 46 * 60_000;
    expect(book.context('hello')).toBe('');
    book.context('is this fake');
    const left = [1, 2, 3, 4, 5, 6].map(() => book.context('ok') !== '');
    expect(left.filter(Boolean).length).toBe(4);
  });
  it('lets the user replace one with their own file', () => {
    writeFileSync(join(dir, 'cook.md'), '---\r\ntitle: Mine\r\ndescription: d\r\n---\r\nDo it.');
    writeFileSync(join(dir, 'broken.md'), 'no header');
    const book = new SkillBook([skillDir, dir]);
    expect(book.skills.find((s) => s.name === 'cook')?.title).toBe('Mine');
    expect(book.skills.some((s) => s.name === 'broken')).toBe(false);
    expect(() => parseSkill('x', '---\ntitle: a\n---\n')).toThrow(/description/);
  });
});

class FakeSTT implements STTSession {
  got: number[] = [];
  closed = false;
  private cbs = new Set<STTListener>();
  constructor(private readonly fail: 'open' | 'never' | null = null) {}
  on(cb: STTListener) { this.cbs.add(cb); return () => this.cbs.delete(cb); }
  async open() { if (this.fail === 'open') { this.say({ type: 'error', error: new Error('402') }); throw new Error('402'); } }
  send(f: Int16Array) { this.got.push(f[0]!); }
  async finish() {}
  async close() { this.closed = true; }
  say(ev: STTEvent) { for (const cb of this.cbs) cb(ev); }
}
const heard = (text: string): STTEvent => ({ type: 'transcript', segment: { text, isFinal: true, confidence: 1, startMs: 0, endMs: 0 } });

describe('listening fallback', () => {
  it('moves on without losing a word or showing an error', async () => {
    const backup = new FakeSTT();
    const reasons: string[] = [];
    const stt = new FallbackSTTSession(new FakeSTT('open'), () => backup, (r) => reasons.push(r));
    const events: string[] = [];
    stt.on((e) => events.push(e.type));
    stt.send(Int16Array.of(1));
    await stt.open();
    stt.send(Int16Array.of(2));
    backup.say(heard('hello'));
    expect(backup.got).toEqual([1, 2]);
    expect(reasons).toEqual(['402']);
    expect(events).toEqual(['transcript']);
  });
  it('also replays when the first one breaks in the middle', async () => {
    const [first, backup] = [new FakeSTT(), new FakeSTT()];
    const stt = new FallbackSTTSession(first, () => backup, () => {});
    await stt.open();
    stt.send(Int16Array.of(7));
    first.say({ type: 'error', error: new Error('gone') });
    await new Promise((r) => setTimeout(r));
    expect(backup.got).toEqual([7]);
    expect(first.closed).toBe(true);
  });
});

describe('files', () => {
  const sections = [{ heading: 'Plan', text: 'कीमत ₹500 & more', bullets: ['One'], table: { columns: ['A', 'B'], rows: [['x', 2]] } }];
  it('makes files that open', async () => {
    for (const kind of ['docx', 'pptx'] as const) {
      const parts = unzipSync(await makeFile(kind, 'Test', sections));
      const text = Object.entries(parts).filter(([n]) => /document\.xml$|slides\/slide2\.xml$/.test(n)).map(([, b]) => strFromU8(b)).join('');
      expect(text, kind).toContain('कीमत ₹500 &amp; more');
    }
    expect((await makeFile('pdf', 'Test', sections)).subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('keeps formulas, except those that reach out', async () => {
    const parts = unzipSync(await makeFile('xlsx', 'T', [], [{ name: 'a/b', rows: [['n', 'sum'], [1, '=SUM(A2:A2)'], [2, '=WEBSERVICE("https://x.y")']] }]));
    const sheet = strFromU8(parts['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('<f>SUM(A2:A2)</f>');
    expect(sheet).not.toContain('<f>WEBSERVICE');
    expect((await makeFile('csv', 'T', [], [{ name: 'a', rows: [['=cmd()', -5]] }])).toString()).toBe("\ufeff'=cmd(),-5");
  });
});

describe('phone link', () => {
  const link = (now = { t: 0 }) => ({ now, phone: new PhoneLink(join(dir, `phone-${Math.random()}.json`), 0, dir, () => now.t) });
  const withCode = (phone: PhoneLink, until = 1000) => Object.assign(phone, { code: { value: '12345678', until, tries: 0 } });
  it('lets a phone in once per code', () => {
    const { phone, now } = link();
    withCode(phone);
    expect(phone.pair('00000000', 'x')).toHaveProperty('error');
    const ok = phone.pair('1234 5678', 'iPhone') as { token: string };
    expect(phone.isPaired(ok.token)).toBe(true);
    expect(phone.isPaired('guess')).toBe(false);
    expect(phone.pair('12345678', 'x')).toHaveProperty('error');
    now.t = 31 * 86_400_000;
    expect(phone.isPaired(ok.token)).toBe(false);
  });
  it('stops guessing and expires', () => {
    const { phone, now } = link();
    withCode(phone);
    for (let i = 0; i < 9; i++) phone.pair('1', 'x');
    expect(phone.pair('12345678', 'x')).toHaveProperty('error');
    withCode(phone);
    now.t = 2000;
    expect(phone.pair('12345678', 'x')).toHaveProperty('error');
  });
  it('picks the home network address', () => {
    const a = (address: string, internal = false) => [{ address, internal, family: 'IPv4' }] as any;
    expect(lanAddress({ 'vEthernet (WSL)': a('172.20.1.1'), lo: a('127.0.0.1', true), 'Wi-Fi': a('10.0.0.5') })).toBe('10.0.0.5');
  });
});

it('skips the extra routing call for plain requests', () => {
  expect(isSimple('What is the capital of Australia?')).toBe(true);
  expect(isSimple('Compare these two designs')).toBe(false);
});

it('marks timers so they can count down on screen', () => {
  const planner = new Planner(join(dir, 'planner.json'));
  planner.remind('Rice', Date.now() + 60_000, 'none', true);
  expect(planner.upcoming).toMatchObject([{ title: 'Rice', timer: true }]);
});

it('describes every canvas block to the model', () => {
  const registry = new ToolRegistry().registerAll(buildCanvasTools(setup().canvas));
  const show = registry.describe().find((t) => t.name === 'canvas_show') as any;
  expect(show.input_schema.properties.blocks.items.anyOf).toHaveLength(blockSchema.options.length);
});

describe('talking over Friday', () => {
  /** The room: Friday's echo is heard only while Friday is not paused. */
  const room = (audible: boolean, echo: () => number, user: (frame: number) => number) => {
    let held = false;
    let holds = 0;
    let quietFor = 0;
    const d = new InterruptionDetector({ isAudible: () => audible, hold: (on) => { held = on; if (on) holds++; } });
    for (let i = 0; i < 500; i++) {
      quietFor = held ? quietFor + 1 : 0;
      const level = Math.max(quietFor > 4 ? 0.003 : echo(), user(i), 0.003);
      const said = d.process(Int16Array.of(i), level);
      if (said) return { at: i, first: said[0]![0]!, holds, held };
    }
    return { at: -1, first: -1, holds, held };
  };
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const speech = (loud: number) => () => (random() < 0.25 ? 0.004 : loud * (0.5 + random() / 2));

  it('hears the user over Friday, with the beginning of what was said', () => {
    const r = room(true, speech(0.05), (i) => (i >= 200 ? speech(0.14)() : 0));
    expect(r.at).toBeGreaterThan(200);
    expect(r.at).toBeLessThan(245);
    expect(r.first).toBeLessThanOrEqual(205);
    expect(r.held).toBe(false);
  });
  it('is not fooled by its own voice, and always goes on speaking', () => {
    for (const loud of [0.02, 0.06, 0.15, 0.3]) {
      const r = room(true, speech(loud), () => 0);
      expect(r.at, String(loud)).toBe(-1);
      expect(r.holds).toBeLessThanOrEqual(3);
      expect(r.held).toBe(false);
    }
  });
  it('ignores a cough while thinking, but not a sentence', () => {
    expect(room(false, () => 0, (i) => (i > 100 && i < 110 ? 0.2 : 0)).at).toBe(-1);
    expect(room(false, () => 0, (i) => (i > 100 ? 0.08 : 0)).at).toBeGreaterThan(100);
  });
});
