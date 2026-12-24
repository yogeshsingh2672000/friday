import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { SarvamSTTSession, type STTEvent } from '@friday/stt';
import { SarvamTTSSession, type TTSEvent } from '@friday/tts';

let server: WebSocketServer | null = null;

/** A stand-in for Sarvam that follows its documented messages. */
async function fake(onMessage: (ws: WebSocket, msg: any, binary: boolean) => void, status = 101) {
  const seen = { urls: [] as string[], keys: [] as unknown[], sockets: [] as WebSocket[] };
  server = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    verifyClient: (_info: unknown, cb: (ok: boolean, code?: number) => void) =>
      cb(status === 101, status),
  });
  server.on('connection', (ws, req) => {
    seen.urls.push(req.url ?? '');
    seen.keys.push(req.headers['api-subscription-key']);
    seen.sockets.push(ws);
    ws.on('message', (raw, binary) =>
      onMessage(ws, binary ? raw : JSON.parse(raw.toString()), binary),
    );
  });
  await new Promise((r) => server!.once('listening', r));
  return { seen, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

afterEach(() => {
  server?.clients.forEach((c) => c.terminate());
  server?.close();
  server = null;
});

const reply = (ws: WebSocket, msg: unknown) => ws.send(JSON.stringify(msg));

describe('Sarvam speech-to-text', () => {
  const session = (url: string, extra = {}) => {
    const stt = new SarvamSTTSession({
      apiKey: 'secret',
      model: 'saaras:v4',
      language: 'en-IN',
      url,
      ...extra,
    });
    const events: STTEvent[] = [];
    stt.on((ev) => void events.push(ev));
    return { stt, events, types: () => events.map((e) => e.type) };
  };

  it('sends audio, including what was said before connecting, and ends on the final text', async () => {
    let bytes = 0;
    const { url, seen } = await fake((ws, msg, binary) => {
      if (!binary) return;
      bytes += msg.length;
      if (bytes < 1280) return;
      reply(ws, { event: 'vad.speech_start' });
      reply(ws, { event: 'transcript.partial', text: 'what is' });
      reply(ws, { event: 'transcript.final', text: 'What is the time?' });
    });
    const { stt, events, types } = session(url);
    stt.send(new Int16Array(320));
    await stt.open();
    stt.send(new Int16Array(320));
    await vi.waitFor(() => expect(types()).toContain('utterance_end'));
    expect(events.flatMap((e) => (e.type === 'transcript' ? [e.segment.text] : []))).toEqual([
      'what is',
      'What is the time?',
    ]);
    expect(seen.keys).toEqual(['secret']);
    expect(seen.urls[0]).not.toContain('secret');
    expect(seen.urls[0]).toContain('model=saaras%3Av4');
    await stt.close();
    await stt.close();
  });

  it('waits for the last words when the user presses send', async () => {
    const { url } = await fake((ws, msg, binary) => {
      if (binary || msg.event !== 'end') return;
      setTimeout(() => {
        reply(ws, { event: 'transcript.final', text: 'last words' });
        reply(ws, { event: 'session.end' });
      }, 50);
    });
    const { stt, events } = session(url);
    void stt.open();
    stt.send(new Int16Array(320));
    await stt.finish();
    expect(events.some((e) => e.type === 'transcript' && e.segment.text === 'last words')).toBe(true);
    await stt.close();
  });

  it('ends the turn when nothing is said', async () => {
    const { url } = await fake(() => {});
    const { stt, types } = session(url, { noSpeechMs: 40 });
    await stt.open();
    await vi.waitFor(() => expect(types()).toContain('utterance_end'));
    await stt.close();
  });

  it('explains a rejected key and a lost connection', async () => {
    const refused = await fake(() => {}, 403);
    const a = session(refused.url);
    await expect(a.stt.open()).rejects.toThrow(/SARVAM_API_KEY/);
    server!.close();

    const dropped = await fake((ws) => ws.close(1011));
    const b = session(dropped.url);
    await b.stt.open();
    b.stt.send(new Int16Array(320));
    await vi.waitFor(() => expect(b.types()).toContain('error'));
  });
});

describe('Sarvam text-to-speech', () => {
  const session = (url: string) => {
    const tts = new SarvamTTSSession({ apiKey: 'secret', model: 'bulbul:v4-flash', voice: 'v', url });
    const events: TTSEvent[] = [];
    tts.on((ev) => void events.push(ev));
    const samples = () => events.flatMap((e) => (e.type === 'audio' ? [...e.pcm] : []));
    return { tts, events, samples };
  };

  it('speaks sentence by sentence, keeps early text and delivers all audio', async () => {
    const sent: any[] = [];
    const { url, seen } = await fake((ws, msg) => {
      sent.push(msg);
      if (msg.type !== 'flush') return;
      // Three bytes, then five: the second sample is split across messages.
      setTimeout(() => {
        const pcm = Buffer.from(new Int16Array([1, 2, 3, 4]).buffer);
        reply(ws, { type: 'audio', data: { audio: pcm.subarray(0, 3).toString('base64') } });
        reply(ws, { type: 'audio', data: { audio: pcm.subarray(3).toString('base64') } });
        reply(ws, { type: 'event', data: { event_type: 'final' } });
      }, 60);
    });
    const { tts, samples } = session(url);
    tts.feedSentenceAware('It is 3.5 degrees. ');
    const opened = tts.open();
    await opened;
    tts.feedSentenceAware('नमस्ते दोस्त। Bye');
    await tts.finish();
    expect(sent.filter((m) => m.type === 'text').map((m) => m.data.text)).toEqual([
      'It is 3.5 degrees.',
      'नमस्ते दोस्त।',
      'Bye',
    ]);
    expect(sent.filter((m) => m.type === 'config').map((m) => m.data.language_code)).toEqual([
      'en-IN',
      'hi-IN',
      'en-IN',
    ]);
    expect(sent[0].type).toBe('config');
    expect(samples()).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]);
    expect(seen.keys).toEqual(['secret']);
  });

  it('does not cut the audio off if completion events come early', async () => {
    const { url } = await fake((ws, msg) => {
      if (msg.type !== 'flush') return;
      reply(ws, { type: 'event', data: { event_type: 'final' } });
      setTimeout(
        () => reply(ws, { type: 'audio', data: { audio: Buffer.from([7, 0]).toString('base64') } }),
        150,
      );
    });
    const { tts, samples } = session(url);
    await tts.open();
    tts.feedSentenceAware('Hello.');
    await tts.finish();
    expect(samples()).toEqual([7]);
  });

  it('goes quiet at once when interrupted, and finishes at once with nothing to say', async () => {
    const { url } = await fake((ws, msg) => {
      if (msg.type === 'flush') {
        setTimeout(() => reply(ws, { type: 'audio', data: { audio: 'AAAA' } }), 50);
      }
    });
    const { tts, events } = session(url);
    await tts.open();
    tts.feedSentenceAware('Hello there. ');
    tts.interrupt();
    tts.interrupt();
    await new Promise((r) => setTimeout(r, 120));
    expect(events.map((e) => e.type)).toEqual(['open']);

    const silent = session(url);
    await silent.tts.open();
    const from = Date.now();
    await silent.tts.finish();
    expect(Date.now() - from).toBeLessThan(200);
  });

  it('reports a rejected key once', async () => {
    const { url } = await fake(() => {}, 403);
    const { tts, events } = session(url);
    await expect(tts.open()).rejects.toThrow();
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.type === 'error' && errors[0]!.error.message).toMatch(/SARVAM_API_KEY/);
  });
});
