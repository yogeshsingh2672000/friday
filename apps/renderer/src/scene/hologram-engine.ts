import type { ToolCallSummary } from '@friday/shared';
import type { FridayUIState, Mode } from '../lib/state-store';
import { BANDS, signals, voiceLevel } from '../lib/signals';
import { toolLabel } from '../lib/format';

type RGB = [number, number, number];

interface Look {
  color: RGB;
  /** Sphere rotation, radians per second. */
  spin: number;
  /** Surface unrest at rest, before any sound. */
  unrest: number;
  size: number;
  rings: number;
  glow: number;
}

const LOOKS: Record<Mode, Look> = {
  offline: { color: [112, 124, 142], spin: 0.04, unrest: 0.01, size: 0.86, rings: 0.1, glow: 0.15 },
  idle: { color: [74, 178, 255], spin: 0.14, unrest: 0.025, size: 0.94, rings: 0.35, glow: 0.45 },
  listening: { color: [84, 214, 255], spin: 0.22, unrest: 0.03, size: 1.02, rings: 0.6, glow: 0.75 },
  thinking: { color: [255, 176, 64], spin: 1.15, unrest: 0.075, size: 0.88, rings: 2.6, glow: 0.7 },
  working: { color: [255, 158, 44], spin: 0.7, unrest: 0.05, size: 0.9, rings: 1.8, glow: 0.8 },
  speaking: { color: [255, 170, 72], spin: 0.3, unrest: 0.03, size: 1, rings: 0.8, glow: 0.9 },
  error: { color: [255, 74, 74], spin: 0.1, unrest: 0.06, size: 0.92, rings: 0.3, glow: 0.65 },
};

/** Resting colour for each mood Friday can set with the `ui_set_scene` tool. */
const MOODS: Record<FridayUIState['scenePreset'], RGB> = {
  calm: LOOKS.idle.color,
  alert: [255, 122, 92],
  focused: [134, 146, 255],
  celebrate: [92, 230, 170],
};

/** Detail levels: down when frames run long, back up once they stay smooth. */
const TIERS = [
  { points: 900, dpr: 1.5 },
  { points: 640, dpr: 1.25 },
  { points: 420, dpr: 1 },
];
const RESTING_AFTER_MS = 4000;
const SLOW_FRAME_MS = 22;
const SMOOTH_FRAME_MS = 17.5;
const SLOW_FOR_MS = 1500;
const SMOOTH_FOR_MS = 8000;
/** Stop climbing back after this many drops, so detail does not flap. */
const MAX_DROPS = 3;
const TAU = Math.PI * 2;
const DEPTHS = 4;
const TICKS = BANDS * 4;
const ORBITS = [
  { tilt: 1.15, roll: 0.35, radius: 1.2, speed: 0.55, gaps: 3 },
  { tilt: 1.35, roll: -0.8, radius: 1.31, speed: -0.38, gaps: 2 },
  { tilt: 0.95, roll: 1.9, radius: 1.42, speed: 0.27, gaps: 5 },
];

const ease = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

/** Canvas 2D hologram. Holds no React state; `frame` is driven by rAF. */
export class HologramEngine {
  mode: Mode = 'offline';
  tools: ToolCallSummary[] = [];
  mood: FridayUIState['scenePreset'] = 'calm';
  reducedMotion = false;

  private readonly ctx: CanvasRenderingContext2D;
  private look: Look = { ...LOOKS.offline, color: [...LOOKS.offline.color] };
  private width = 0;
  private height = 0;
  private tier = 0;
  private slowness = 16;
  private activeAt = performance.now();
  private owedMs = 0;
  private skipNext = false;
  private slowFor = 0;
  private smoothFor = 0;
  private drops = 0;

  private count = 0;
  private base = new Float32Array(0);
  private scatter = new Float32Array(0);
  private screen = new Float32Array(0);
  private edges = new Uint16Array(0);

  private time = 0;
  private yaw = 0;
  private pitch = 0;
  private spinPush = 0;
  private pitchPush = 0;
  private assembly = 0;
  private level = 0;
  private readonly bands = new Float32Array(BANDS);
  private waves: number[] = [];
  private seenWords = 0;
  private flash = 0;
  private pointer = { x: 0, y: 0, inside: false, strength: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.build();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const dpr = Math.min(window.devicePixelRatio || 1, TIERS[this.tier].dpr);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.waves.push(0);
    this.flash = 1;
  }

  /** Pointer position relative to the canvas, or null once it leaves. */
  setPointer(at: { x: number; y: number } | null): void {
    this.pointer.inside = at !== null;
    if (at) Object.assign(this.pointer, at);
  }

  drag(dx: number, dy: number): void {
    this.spinPush = Math.max(-9, Math.min(9, this.spinPush + dx * 0.05));
    this.pitchPush = Math.max(-1.1, Math.min(1.1, this.pitchPush + dy * 0.005));
  }

  /** Finish the assembly animation at once. */
  skipAssembly(): void {
    this.assembly = 1;
  }

  frame(now: number, elapsedMs: number): void {
    if (this.width === 0) return;
    this.watchSpeed(elapsedMs);
    this.owedMs += elapsedMs;
    // At rest the sphere turns slowly enough that half the frames look the same
    // and cost half the power.
    const resting = this.mode === 'idle' || this.mode === 'offline';
    if (!resting || this.pointer.inside || Math.abs(this.spinPush) > 0.05) this.activeAt = now;
    this.skipNext = !this.skipNext && now - this.activeAt > RESTING_AFTER_MS;
    if (this.skipNext) return;
    const dt = Math.min(this.owedMs, 50) / 1000;
    this.owedMs = 0;
    this.advance(now, dt);
    this.project();
    this.draw();
  }

  private build(): void {
    const n = TIERS[this.tier].points;
    this.count = n;
    this.base = new Float32Array(n * 3);
    this.scatter = new Float32Array(n * 3);
    this.screen = new Float32Array(n * 3);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (2 * (i + 0.5)) / n;
      const r = Math.sqrt(1 - y * y);
      const p = [Math.cos(golden * i) * r, y, Math.sin(golden * i) * r];
      const far = 1.8 + Math.random() * 2.4;
      for (let k = 0; k < 3; k++) {
        this.base[i * 3 + k] = p[k];
        this.scatter[i * 3 + k] = p[k] * far + (Math.random() - 0.5);
      }
    }
    // On a Fibonacci sphere the nearest neighbours sit at Fibonacci offsets.
    const [a, b] = n > 600 ? [21, 34] : [13, 21];
    const edges: number[] = [];
    for (let i = 0; i < n; i++) {
      for (const step of [a, b]) {
        const j = i + step;
        if (j < n && this.distance(i, j) < 5 / Math.sqrt(n)) edges.push(i, j);
      }
    }
    this.edges = new Uint16Array(edges);
  }

  private distance(i: number, j: number): number {
    const b = this.base;
    return Math.hypot(b[i * 3] - b[j * 3], b[i * 3 + 1] - b[j * 3 + 1], b[i * 3 + 2] - b[j * 3 + 2]);
  }

  private watchSpeed(elapsedMs: number): void {
    // Long gaps mean the tab was hidden, not that drawing was slow.
    if (elapsedMs > 200) return;
    this.slowness += (elapsedMs - this.slowness) * 0.03;
    this.slowFor = this.slowness > SLOW_FRAME_MS ? this.slowFor + elapsedMs : 0;
    this.smoothFor = this.slowness < SMOOTH_FRAME_MS ? this.smoothFor + elapsedMs : 0;
    if (this.slowFor > SLOW_FOR_MS && this.tier < TIERS.length - 1) {
      this.drops++;
      this.setTier(this.tier + 1);
    } else if (this.smoothFor > SMOOTH_FOR_MS && this.tier > 0 && this.drops < MAX_DROPS && this.mode === 'idle') {
      this.setTier(this.tier - 1);
    }
    this.canvas.dataset.tier = String(this.tier);
  }

  private setTier(tier: number): void {
    this.tier = tier;
    this.slowFor = 0;
    this.smoothFor = 0;
    this.slowness = 16;
    this.build();
    this.resize(this.width, this.height);
  }

  private advance(now: number, dt: number): void {
    const target = LOOKS[this.mode];
    const look = this.look;
    const calm = this.reducedMotion ? 0.2 : 1;
    const color = this.mode === 'idle' ? MOODS[this.mood] : target.color;
    for (let k = 0; k < 3; k++) look.color[k] = ease(look.color[k], color[k], 5, dt);
    look.spin = ease(look.spin, target.spin * calm, 3, dt);
    look.unrest = ease(look.unrest, target.unrest * calm, 4, dt);
    look.size = ease(look.size, target.size, 4.5, dt);
    look.rings = ease(look.rings, target.rings * calm, 3, dt);
    look.glow = ease(look.glow, target.glow, 4, dt);

    this.time += dt;
    this.assembly = this.reducedMotion ? 1 : Math.min(1, this.assembly + dt / 1.5);
    this.flash = ease(this.flash, 0, 4, dt);

    const voice = voiceLevel(now);
    const mic = this.mode === 'listening' ? Math.min(1, signals.micLevel * 7) : 0;
    const loud = Math.max(voice, mic);
    // Rise at once, fall gently: that is what makes it read as live.
    this.level = ease(this.level, loud, loud > this.level ? 30 : 8, dt);
    for (let b = 0; b < BANDS; b++) {
      const shape = 0.45 + 0.55 * Math.sin(b * 0.9 + signals.words * 1.7 + now / 90);
      const value = mic > 0 ? signals.micBands[b] : voice * shape * (1 - (b / BANDS) * 0.6);
      this.bands[b] = ease(this.bands[b], value, value > this.bands[b] ? 32 : 9, dt);
    }

    if (signals.words !== this.seenWords) {
      this.seenWords = signals.words;
      if (!this.reducedMotion) this.waves.push(0);
    }
    this.waves = this.waves.map((w) => w + dt * 1.5).filter((w) => w < 1).slice(-5);

    this.spinPush = ease(this.spinPush, 0, 1.6, dt);
    this.pitchPush = ease(this.pitchPush, 0, 0.8, dt);
    this.yaw += (look.spin + this.spinPush) * dt;
    const { pointer } = this;
    pointer.strength = ease(pointer.strength, pointer.inside ? 1 : 0, 6, dt);
    const lean = pointer.inside ? (pointer.y / this.height - 0.5) * 0.5 : 0;
    this.pitch = ease(this.pitch, 0.28 + lean + this.pitchPush, 5, dt);
  }

  private get radius(): number {
    return Math.min(this.width, this.height) * 0.315 * this.look.size;
  }

  /** Rotate a unit-space point and project it to canvas pixels. */
  private place(x: number, y: number, z: number, out: Float32Array, at: number): void {
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const x1 = x * cy + z * sy;
    const z1 = z * cy - x * sy;
    const y2 = y * cp - z1 * sp;
    const z2 = z1 * cp + y * sp;
    const scale = (this.radius * 3.4) / (3.4 - z2);
    out[at] = this.width / 2 + x1 * scale;
    out[at + 1] = this.height / 2 + y2 * scale;
    out[at + 2] = z2;
  }

  private project(): void {
    const { base, scatter, screen, bands, waves, pointer, time, level } = this;
    const unrest = this.look.unrest;
    const jitter = this.mode === 'error' && !this.reducedMotion ? 0.02 : 0;
    for (let i = 0; i < this.count; i++) {
      const at = i * 3;
      const x = base[at];
      const y = base[at + 1];
      const z = base[at + 2];
      const noise =
        Math.sin(x * 3.1 + time * 1.7) + Math.sin(y * 4.3 - time * 1.3) + Math.sin(z * 3.7 + time * 0.9);
      const band = bands[Math.min(BANDS - 1, (Math.abs(y) * BANDS) | 0)];
      let r = 1 + (noise / 3) * (unrest + level * 0.07) + band * 0.3;
      const down = (1 - y) / 2;
      for (const w of waves) {
        const d = (down - w) * 9;
        if (d > -2.5 && d < 2.5) r += Math.exp(-d * d) * 0.1 * (1 - w);
      }
      if (jitter) r += (Math.random() - 0.5) * jitter;

      const progress = Math.min(1, Math.max(0, this.assembly * 1.6 - down * 0.6));
      const mix = 1 - Math.pow(1 - progress, 4);
      this.place(
        scatter[at] + (x * r - scatter[at]) * mix,
        scatter[at + 1] + (y * r - scatter[at + 1]) * mix,
        scatter[at + 2] + (z * r - scatter[at + 2]) * mix,
        screen,
        at,
      );

      if (pointer.strength > 0.01) {
        const dx = screen[at] - pointer.x;
        const dy = screen[at + 1] - pointer.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 8100) {
          const push = ((1 - Math.sqrt(d2) / 90) ** 2 * 22 * pointer.strength) / (Math.sqrt(d2) + 1);
          screen[at] += dx * push;
          screen[at + 1] += dy * push;
        }
      }
    }
  }

  private paint(alpha: number, lift = 0): string {
    const [r, g, b] = this.look.color;
    const up = (c: number) => Math.round(c + (255 - c) * lift);
    return `rgba(${up(r)},${up(g)},${up(b)},${Math.min(1, Math.max(0, alpha))})`;
  }

  private draw(): void {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = 'lighter';
    this.drawGlow();
    this.drawSphere();
    this.drawOrbits();
    this.drawDial();
    if (this.mode === 'thinking' || this.mode === 'working') this.drawSweep();
    this.drawTools();
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawGlow(): void {
    const { ctx, width, height } = this;
    const strength = (this.look.glow * 0.3 + this.level * 0.3 + this.flash * 0.15) * this.assembly;
    const outer = this.radius * (1.7 + this.level * 0.25);
    const g = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, outer);
    g.addColorStop(0, this.paint(strength, 0.35));
    g.addColorStop(0.22, this.paint(strength * 0.55));
    g.addColorStop(0.6, this.paint(strength * 0.14));
    g.addColorStop(1, this.paint(0));
    ctx.fillStyle = g;
    ctx.fillRect(width / 2 - outer, height / 2 - outer, outer * 2, outer * 2);
  }

  /** Grouping by depth keeps this to a handful of draw calls for 900 points. */
  private drawSphere(): void {
    const { ctx, screen, edges, count } = this;
    const depthOf = (z: number) =>
      Math.min(DEPTHS - 1, Math.max(0, Math.floor(((z + 1) / 2) * DEPTHS)));
    const visible = Math.max(0, this.assembly * 2 - 1);

    if (visible > 0) {
      ctx.lineWidth = 0.7;
      for (let d = 0; d < DEPTHS; d++) {
        ctx.beginPath();
        for (let e = 0; e < edges.length; e += 2) {
          const a = edges[e] * 3;
          if (depthOf(screen[a + 2]) !== d) continue;
          const b = edges[e + 1] * 3;
          ctx.moveTo(screen[a], screen[a + 1]);
          ctx.lineTo(screen[b], screen[b + 1]);
        }
        ctx.strokeStyle = this.paint((0.04 + d * 0.075 + this.level * 0.12) * visible);
        ctx.stroke();
      }
    }

    for (let d = 0; d < DEPTHS; d++) {
      const size = 0.9 + d * 0.5 + this.level * 0.7;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const at = i * 3;
        if (depthOf(screen[at + 2]) === d) {
          ctx.rect(screen[at] - size / 2, screen[at + 1] - size / 2, size, size);
        }
      }
      ctx.fillStyle = this.paint(0.2 + d * 0.24, d === DEPTHS - 1 ? 0.45 : 0.1);
      ctx.fill();
    }
  }

  private readonly spot = new Float32Array(3);

  private orbitPoint(orbit: (typeof ORBITS)[number], angle: number): Float32Array {
    const r = orbit.radius + this.level * 0.05;
    const x = Math.cos(angle) * r;
    const flat = Math.sin(angle) * r;
    const y = flat * Math.cos(orbit.tilt);
    const z = flat * Math.sin(orbit.tilt);
    const c = Math.cos(orbit.roll);
    const s = Math.sin(orbit.roll);
    this.place(x * c - y * s, x * s + y * c, z, this.spot, 0);
    return this.spot;
  }

  private spinAngle = 0;
  private lastTime = 0;

  private drawOrbits(): void {
    const { ctx } = this;
    this.spinAngle += (this.time - this.lastTime) * this.look.rings;
    this.lastTime = this.time;
    const steps = 80;
    ctx.lineWidth = 1;
    for (const orbit of ORBITS) {
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= steps * this.assembly; i++) {
        const gap = ((i / steps) * orbit.gaps) % 1 > 0.82;
        if (gap) {
          pen = false;
          continue;
        }
        const p = this.orbitPoint(orbit, (i / steps) * TAU + this.spinAngle * orbit.speed);
        if (pen) ctx.lineTo(p[0], p[1]);
        else ctx.moveTo(p[0], p[1]);
        pen = true;
      }
      ctx.strokeStyle = this.paint(0.2 + this.look.rings * 0.06);
      ctx.stroke();

      const p = this.orbitPoint(orbit, this.spinAngle * orbit.speed * 2.2);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 2 + this.level * 1.5, 0, TAU);
      ctx.fillStyle = this.paint(0.9 * this.assembly, 0.5);
      ctx.fill();
    }
  }

  private get dialRadius(): number {
    return Math.min(this.width, this.height) * 0.47;
  }

  /** Outer dial: a live spectrum, mirrored so it reads the same on both sides. */
  private drawDial(): void {
    const { ctx, width, height, bands } = this;
    const cx = width / 2;
    const cy = height / 2;
    const r = this.dialRadius;
    const shown = Math.floor(TICKS * this.assembly);
    ctx.beginPath();
    for (let i = 0; i < shown; i++) {
      const half = TICKS / 2;
      const mirrored = i < half ? i : TICKS - 1 - i;
      const band = bands[Math.min(BANDS - 1, Math.floor((mirrored / half) * BANDS))];
      const angle = (i / TICKS) * TAU + Math.PI / 2;
      const length = (i % 8 === 0 ? 7 : 3) + band * 20;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      ctx.moveTo(cx + c * r, cy + s * r);
      ctx.lineTo(cx + c * (r + length), cy + s * (r + length));
    }
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = this.paint(0.32 + this.level * 0.45, 0.1);
    ctx.stroke();

    const arcs = [
      { r: r - 9, from: this.spinAngle * 0.35, span: 1.1, w: 2.5, a: 0.55 },
      { r: r - 9, from: this.spinAngle * 0.35 + Math.PI, span: 0.7, w: 2.5, a: 0.55 },
      { r: r - 17, from: -this.spinAngle * 0.5, span: 2.4, w: 1, a: 0.3 },
      { r: r - 17, from: -this.spinAngle * 0.5 + 3.3, span: 1.6, w: 1, a: 0.3 },
    ];
    for (const arc of arcs) {
      ctx.beginPath();
      ctx.arc(cx, cy, arc.r, arc.from, arc.from + arc.span * this.assembly);
      ctx.lineWidth = arc.w;
      ctx.strokeStyle = this.paint(arc.a + this.flash * 0.3);
      ctx.stroke();
    }
  }

  private drawSweep(): void {
    const { ctx, width, height } = this;
    const head = this.time * (this.reducedMotion ? 0.5 : 2.8);
    ctx.lineWidth = 5;
    for (let i = 0; i < 14; i++) {
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, this.dialRadius - 26, head - (i + 1) * 0.075, head - i * 0.075);
      ctx.strokeStyle = this.paint(0.5 * (1 - i / 14) ** 2, 0.15);
      ctx.stroke();
    }
  }

  /** Each running tool gets a labelled node on the dial, wired to the core. */
  private drawTools(): void {
    const running = this.tools.filter((t) => t.status === 'pending' || t.status === 'running');
    if (running.length === 0) return;
    const { ctx, width, height } = this;
    ctx.font = '500 13px "Saira Variable", sans-serif';
    ctx.textBaseline = 'middle';
    running.slice(-4).forEach((tool, i, all) => {
      // Starts low on the right; the thought bubble is at the top right.
      const angle = Math.PI / 5 + (i / all.length) * TAU + Math.sin(this.time * 0.8 + i) * 0.05;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const r = this.dialRadius - 26;
      const x = width / 2 + c * r;
      const y = height / 2 + s * r;
      ctx.beginPath();
      ctx.moveTo(width / 2 + c * this.radius * 0.4, height / 2 + s * this.radius * 0.4);
      ctx.lineTo(x, y);
      ctx.lineWidth = 1;
      ctx.strokeStyle = this.paint(0.5);
      ctx.stroke();
      for (let k = 0; k < 3; k++) {
        const along = (this.time * 1.4 + k / 3) % 1;
        const pr = this.radius * 0.4 + (r - this.radius * 0.4) * along;
        ctx.fillStyle = this.paint(1 - along * 0.5, 0.5);
        ctx.fillRect(width / 2 + c * pr - 1.5, height / 2 + s * pr - 1.5, 3, 3);
      }
      ctx.beginPath();
      ctx.arc(x, y, 6 + Math.sin(this.time * 6) * 1.5, 0, TAU);
      ctx.fillStyle = this.paint(0.9, 0.3);
      ctx.fill();
      // Beside a canvas the ball is too small to have room for words.
      if (Math.min(width, height) < 220) return;
      ctx.textAlign = c >= 0 ? 'left' : 'right';
      ctx.fillStyle = this.paint(1, 0.5);
      ctx.fillText(toolLabel(tool.name), x + (c >= 0 ? 14 : -14), y);
    });
  }
}
