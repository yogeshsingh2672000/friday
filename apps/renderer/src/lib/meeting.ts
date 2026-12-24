import { Microphone, int16ToBase64 } from '@friday/audio/browser';
import type { WSClient } from './ws-client';

export type MeetingSource = 'room' | 'call';

/** Sends a meeting's sound to the server: the microphone, plus the call's own sound if chosen. */
export class MeetingAudio {
  private mic: Microphone | null = null;
  private streams: MediaStream[] = [];
  private ctx: AudioContext | null = null;
  private shared: MediaStream | null = null;

  constructor(private readonly ws: WSClient) {}

  /** For a call, let the user pick what to listen to. Needs a fresh click. */
  async pick(source: MeetingSource): Promise<void> {
    this.stop();
    if (source === 'room') return;
    const options = {
      video: true,
      audio: true,
      systemAudio: 'include',
    } as DisplayMediaStreamOptions;
    const stream = await navigator.mediaDevices.getDisplayMedia(options);
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('That was shared without sound. Try again and turn on "Also share audio".');
    }
    // Only the sound is used; ending the picture track would end the sound too.
    this.shared = stream;
    this.streams.push(stream);
  }

  /** Called once the server is ready, after the user has given permission. */
  async start(onEnded: () => void): Promise<void> {
    if (this.mic) return;
    const voice = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.streams.push(voice);
    let stream = voice;
    if (this.shared) {
      this.ctx = new AudioContext();
      const mix = this.ctx.createMediaStreamDestination();
      const sound = new MediaStream(this.shared.getAudioTracks());
      for (const s of [voice, sound]) this.ctx.createMediaStreamSource(s).connect(mix);
      stream = mix.stream;
      this.shared.getAudioTracks()[0].addEventListener('ended', onEnded);
    }
    this.mic = new Microphone({
      stream,
      onFrame: (frame) =>
        this.ws.send({ type: 'client.meeting.audio', pcmBase64: int16ToBase64(frame) }),
    });
    await this.mic.start();
  }

  stop(): void {
    void this.mic?.stop();
    void this.ctx?.close();
    for (const s of this.streams) s.getTracks().forEach((t) => t.stop());
    this.mic = null;
    this.ctx = null;
    this.shared = null;
    this.streams = [];
  }
}
