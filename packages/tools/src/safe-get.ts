import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

// Two lists: an IPv4 address checked against IPv6 ranges also matches ::ffff:0:0/96.
const PRIVATE_V4 = new BlockList();
const PRIVATE_V6 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) {
  PRIVATE_V4.addSubnet(net, bits, 'ipv4');
}
// Only 2000::/3 is public; the tunnels inside it can wrap a private IPv4 address.
for (const [net, bits] of [['::', 3], ['4000::', 2], ['8000::', 1], ['2001::', 32], ['2002::', 16]] as const) {
  PRIVATE_V6.addSubnet(net, bits, 'ipv6');
}

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 0) return true;
  return v === 6 ? PRIVATE_V6.check(ip, 'ipv6') : PRIVATE_V4.check(ip, 'ipv4');
}

const blocked = (host: string) =>
  new Error(`${host} is on this computer or a private network, which web tools may not open.`);

/** Checks the address actually connected to, so a name cannot change in between. */
function publicLookup(
  host: string,
  opts: { all?: boolean; family?: number | string },
  cb: (err: Error | null, address: any, family?: number) => void,
): void {
  dnsLookup(host, { all: true }, (err, found: LookupAddress[]) => {
    if (err) return cb(err, '');
    if (found.length === 0 || found.some((a) => isPrivateAddress(a.address))) {
      return cb(blocked(host), '');
    }
    if (opts.all) return cb(null, found);
    cb(null, found[0]!.address, found[0]!.family);
  });
}

export function publicUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Only web addresses can be opened, not ${url.protocol}`);
  }
  if (url.username || url.password) throw new Error('Addresses with a password are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isPrivateAddress(host)) throw blocked(host);
  return url;
}

/** Same check for an address the browser will load itself. */
export async function assertPublicHost(raw: string): Promise<void> {
  const url = publicUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return;
  await new Promise<void>((resolve, reject) =>
    publicLookup(host, {}, (err) => (err ? reject(err) : resolve())),
  );
}

export interface GetResult {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

export interface GetOptions {
  signal?: AbortSignal;
  accept?: string;
  maxBytes?: number;
  timeoutMs?: number;
}

/** GET from the public internet. Never sends cookies, credentials or a body. */
export async function safeGet(raw: string, opts: GetOptions = {}): Promise<GetResult> {
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  let url = publicUrl(raw);
  for (let hop = 0; hop < 6; hop++) {
    const res = await open(url, opts.accept, signal);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.destroy();
      url = publicUrl(new URL(res.headers.location, url).href);
      continue;
    }
    const { body, truncated } = await read(res, opts.maxBytes ?? 1_000_000);
    const contentType = res.headers['content-type'] ?? '';
    return { url: url.href, status, contentType, body, truncated };
  }
  throw new Error('Too many redirects.');
}

function open(url: URL, accept: string | undefined, signal: AbortSignal): Promise<IncomingMessage> {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        signal,
        lookup: publicLookup as any,
        headers: {
          accept: accept ?? 'text/html,application/xhtml+xml,application/json,text/*;q=0.9,*/*;q=0.5',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en-IN,en;q=0.9',
          'user-agent': 'Mozilla/5.0 (compatible; personal-assistant)',
        },
      },
      resolve,
    );
    req.on('error', (err) => reject(signal.aborted ? new Error('The website took too long.') : err));
    req.end();
  });
}

async function read(res: IncomingMessage, cap: number): Promise<{ body: Buffer; truncated: boolean }> {
  const encoding = res.headers['content-encoding'];
  const decoder =
    encoding === 'gzip' ? createGunzip()
    : encoding === 'br' ? createBrotliDecompress()
    : encoding === 'deflate' ? createInflate()
    : null;
  if (decoder) res.on('error', (err) => decoder.destroy(err));
  const stream: Readable = decoder ? res.pipe(decoder) : res;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= cap) break;
  }
  res.destroy();
  return { body: Buffer.concat(chunks).subarray(0, cap), truncated: size >= cap };
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', rupee: '₹', euro: '€', pound: '£',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[\da-f]+|\w+);/gi, (all, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

const SKIPPED = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'form', 'iframe', 'template', 'head']);
const NEW_LINE = new Set(['br', 'p', 'div', 'li', 'tr', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/**
 * The readable part of a page: its title and text, without menus or scripts.
 * One pass from start to end, because regular expressions over a whole page can
 * be made to run for minutes by a page written to do so.
 */
export function readable(html: string): { title: string; text: string } {
  const lower = html.toLowerCase();
  const missing = new Set<string>();
  // Once something is not found it is not further on either, so never look twice.
  const find = (what: string, from: number) => {
    if (missing.has(what)) return -1;
    const at = lower.indexOf(what, from);
    if (at < 0) missing.add(what);
    return at;
  };
  const tagEnd = (from: number) => {
    for (let i = from; i < html.length; i++) {
      const c = html[i]!;
      if (c === '>') return i;
      if ((c === '"' || c === "'") && html[i - 1] === '=') {
        const close = find(c, i + 1);
        if (close > 0) i = close;
      }
    }
    return html.length;
  };

  const out: string[] = [];
  let mainFrom = -1;
  let mainTo = -1;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    if (html.startsWith('<!--', open)) {
      const end = find('-->', open);
      at = end < 0 ? open + 4 : end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]*)/.exec(lower.slice(open, open + 20))?.[1];
    if (!name) {
      out.push('<');
      at = open + 1;
      continue;
    }
    const closing = html[open + 1] === '/';
    const end = tagEnd(open + name.length + 1);
    at = end + 1;
    if (SKIPPED.has(name) && !closing) {
      const close = find(`</${name}`, at);
      if (close >= 0) at = close;
      continue;
    }
    if (name === 'main' || name === 'article') {
      if (closing) mainTo = out.length;
      else if (mainFrom < 0) mainFrom = out.length;
    }
    out.push(name === 'li' && !closing ? '\n• ' : NEW_LINE.has(name) ? '\n' : ' ');
  }
  const tidy = (parts: string[]) =>
    decodeEntities(parts.join('')).replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
  const main = mainFrom >= 0 && mainTo > mainFrom ? tidy(out.slice(mainFrom, mainTo)) : '';
  const titleAt = lower.indexOf('<title');
  const titleFrom = titleAt < 0 ? -1 : html.indexOf('>', titleAt);
  const title = titleFrom < 0 ? '' : html.slice(titleFrom + 1, html.indexOf('<', titleFrom));
  return {
    title: decodeEntities(title).replace(/\s+/g, ' ').trim(),
    text: main.length > 500 ? main : tidy(out),
  };
}

export async function readPage(
  url: string,
  opts: GetOptions & { maxChars?: number } = {},
): Promise<{ url: string; status: number; title: string; text: string; html: string }> {
  const res = await safeGet(url, opts);
  const raw = new TextDecoder().decode(res.body);
  const isHtml = /html/i.test(res.contentType) || /^\s*<(!doctype|html)/i.test(raw);
  const { title, text } = isHtml ? readable(raw) : { title: '', text: raw };
  return { url: res.url, status: res.status, title, text: text.slice(0, opts.maxChars ?? 20_000), html: isHtml ? raw : '' };
}
