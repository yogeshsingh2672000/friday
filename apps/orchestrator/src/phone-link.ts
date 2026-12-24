import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import type { WebSocket } from 'ws';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { generate } from 'selfsigned';
import { EventBus, getLogger, type PhoneStatus } from '@friday/shared';
import { JsonStore } from '@friday/tools';

const log = getLogger('orchestrator:phone');
const CODE_MS = 5 * 60_000;
const MAX_TRIES = 8;
const DEVICE_DAYS = 30;
const CERT_DAYS = 365;

interface Device {
  hash: string;
  name: string;
  since: number;
}
interface Saved {
  on: boolean;
  devices: Device[];
  cert: { key: string; cert: string; ip: string; until: number } | null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.map': 'application/json',
};
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));

/**
 * Serves Friday to phones on the same network. Off until the user turns it on
 * at the computer. A phone gets in only with the code shown there.
 */
export class PhoneLink {
  readonly bus = new EventBus<{ changed: Record<string, never> }>();
  onConnect: ((ws: WebSocket) => void) | null = null;
  private readonly store: JsonStore<Saved>;
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private code: { value: string; until: number; tries: number } | null = null;
  private url: string | null = null;
  private qr: string | null = null;
  private busy: string | null = null;
  private problem: string | null = null;

  constructor(
    file: string,
    private readonly port: number,
    /** The renderer package, whose built pages are served. */
    private readonly renderer: string,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new JsonStore<Saved>(file, { on: false, devices: [], cert: null });
  }

  get status(): PhoneStatus {
    const code = this.code && this.code.until > this.now() ? this.code : null;
    return {
      on: this.server !== null, busy: this.busy, problem: this.problem, url: this.url,
      qr: code ? this.qr : null, code: code?.value ?? null, codeUntil: code?.until ?? null,
      devices: this.devices().map(({ name, since }) => ({ name, since })),
    };
  }

  /** Continue after a restart if it was left on. */
  async resume(): Promise<void> {
    if (this.store.value.on) await this.turnOn();
  }

  async turnOn(): Promise<void> {
    if (this.server || this.busy) return;
    this.problem = null;
    try {
      const ip = lanAddress();
      if (!ip) throw new Error('This computer is not on a network.');
      this.tell('Getting the phone version ready');
      await this.prepare();
      const { key, cert } = await this.certificate(ip);
      const server = createServer({ key, cert }, (req, res) => {
        this.handle(req, res).catch((err) => {
          log.warn({ err }, 'request failed');
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      const wss = new WebSocketServer({ noServer: true, maxPayload: 16_000_000 });
      server.on('upgrade', (req, socket, head) => {
        const ok = req.headers.origin === `https://${req.headers.host}` && this.paired(req);
        if (!ok) {
          socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => this.onConnect?.(ws));
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.port, '0.0.0.0', () => resolve());
      });
      server.on('error', (err) => log.warn({ err }, 'phone server'));
      this.server = server;
      this.wss = wss;
      this.url = `https://${ip}:${this.port}`;
      this.store.save({ ...this.store.value, on: true });
      this.busy = null;
      await this.newCode();
    } catch (err) {
      this.problem = (err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${this.port} is already in use. Set FRIDAY_PHONE_PORT in .env.` : (err as Error).message;
      this.busy = null;
      this.changed();
    }
  }

  turnOff(remember = true): void {
    if (remember) this.store.save({ ...this.store.value, on: false });
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.wss?.close();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.wss = null;
    this.code = null;
    this.url = null;
    this.changed();
  }

  async newCode(): Promise<void> {
    if (!this.server) return;
    this.code = { value: String(randomInt(0, 1e8)).padStart(8, '0'), until: this.now() + CODE_MS, tries: 0 };
    // After "#", so the code never appears in a request or a log.
    this.qr = await QRCode.toDataURL(`${this.url}/#${this.code.value}`, { margin: 1, width: 360 });
    this.changed();
  }

  forgetDevices(): void {
    this.store.save({ ...this.store.value, devices: [] });
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.changed();
  }

  /** A token for a phone that knows the code, or why not. */
  pair(given: string, name: string): { token: string } | { error: string } {
    const code = this.code;
    if (!code || code.until <= this.now()) return { error: 'The code has expired. Get a new one at the computer.' };
    if (++code.tries > MAX_TRIES) {
      this.code = null;
      this.changed();
      return { error: 'Too many tries. Get a new code at the computer.' };
    }
    if (!same(given.replace(/\D/g, ''), code.value)) return { error: 'That code is not right.' };
    this.code = null;
    const token = randomBytes(32).toString('base64url');
    this.store.save({ ...this.store.value, devices: [...this.devices(), { hash: digest(token), name, since: this.now() }].slice(-10) });
    this.changed();
    return { token };
  }

  isPaired(token: string | undefined): boolean {
    if (!token) return false;
    const hash = digest(token);
    return this.devices().some((d) => same(d.hash, hash));
  }

  private devices(): Device[] {
    return this.store.value.devices.filter((d) => this.now() - d.since < DEVICE_DAYS * 86_400_000);
  }

  private paired(req: IncomingMessage): boolean {
    return this.isPaired(/(?:^|;\s*)friday=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    const path = decodeURIComponent(new URL(req.url ?? '/', 'https://x').pathname);
    if (req.method === 'POST' && path === '/pair') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1000) break;
      }
      const result = this.pair(body.slice(0, 20), deviceName(req.headers['user-agent']));
      if ('error' in result) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end(result.error);
        return;
      }
      res.writeHead(204, {
        'set-cookie': `friday=${result.token}; Max-Age=${DEVICE_DAYS * 86_400}; Path=/; HttpOnly; Secure; SameSite=Strict`,
      }).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (!this.paired(req)) {
      res.writeHead(path === '/' ? 200 : 401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAIR_PAGE);
      return;
    }
    const dist = resolve(this.renderer, 'dist');
    const file = resolve(dist, `.${path === '/' ? '/index.html' : path}`);
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': path.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'no-store',
    });
    createReadStream(file).pipe(res);
  }

  private async certificate(ip: string): Promise<{ key: string; cert: string }> {
    const known = this.store.value.cert;
    if (known && known.ip === ip && known.until > this.now() + 86_400_000) return known;
    const until = this.now() + CERT_DAYS * 86_400_000;
    const made = await generate([{ name: 'commonName', value: ip }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(until),
      extensions: [{ name: 'basicConstraints', cA: false }, { name: 'subjectAltName', altNames: [{ type: 7, ip }] }],
    } as Parameters<typeof generate>[1]);
    const cert = { key: made.private, cert: made.cert, ip, until };
    this.store.save({ ...this.store.value, cert });
    return cert;
  }

  /** Build the pages if there are none, or if the source has changed since. */
  private async prepare(): Promise<void> {
    const built = join(this.renderer, 'dist', 'index.html');
    if (existsSync(built) && statSync(built).mtimeMs > newest(join(this.renderer, 'src'))) return;
    const vite = createRequire(join(this.renderer, 'package.json')).resolve('vite/package.json');
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, [join(vite, '..', 'bin', 'vite.js'), 'build'], {
        cwd: this.renderer, stdio: 'ignore', windowsHide: true, env: { ...process.env, NODE_ENV: 'production' },
      });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? done() : reject(new Error('The phone version could not be built. Run `pnpm build` to see why.'))));
    });
  }

  private tell(text: string): void {
    this.busy = text;
    this.changed();
  }

  private changed(): void {
    void this.bus.emit('changed', {});
  }
}

function newest(dir: string): number {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    latest = Math.max(latest, entry.isDirectory() ? newest(path) : statSync(path).mtimeMs);
  }
  return latest;
}

/** The address of this computer on the home network, not one of a virtual machine. */
export function lanAddress(all = networkInterfaces()): string | null {
  const found = Object.entries(all).flatMap(([name, list]) =>
    (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ name, ip: a.address })),
  );
  const real = found.filter((f) => !/vEthernet|WSL|VirtualBox|VMware|docker|tailscale|vpn|tun/i.test(f.name));
  return (real.find((f) => f.ip.startsWith('192.168.')) ?? real[0] ?? found[0])?.ip ?? null;
}

function deviceName(agent = ''): string {
  return /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : 'Other device';
}

const PAIR_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Friday</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#05080d;color:#e8eef6;font:17px/1.5 system-ui,sans-serif}form{display:grid;gap:16px;width:min(320px,86vw);text-align:center}h1{font-weight:600;margin:0}p{margin:0;color:#93a1b5}input{font:600 28px/1 system-ui;letter-spacing:.18em;text-align:center;padding:16px 8px;border-radius:14px;border:1px solid #2b3a4e;background:#0d141f;color:inherit;min-width:0}button{font:600 17px system-ui;padding:14px;border:0;border-radius:14px;background:#4ab2ff;color:#04121f}#e{color:#ff8f8f;min-height:1.5em}</style>
<form><h1>Friday</h1><p>Type the code shown on your computer.</p><input id="c" inputmode="numeric" autocomplete="one-time-code" maxlength="9" aria-label="Code"><button>Connect</button><p id="e" role="alert"></p></form>
<script>const c=document.getElementById('c'),e=document.getElementById('e');async function go(){e.textContent='';try{const r=await fetch('/pair',{method:'POST',body:c.value});if(r.ok){history.replaceState(null,'','/');location.reload()}else e.textContent=await r.text()}catch{e.textContent='The computer did not answer.'}}
document.querySelector('form').onsubmit=(v)=>{v.preventDefault();go()};const k=location.hash.slice(1);if(/^\\d{8}$/.test(k)){c.value=k;go()}</script></html>`;
