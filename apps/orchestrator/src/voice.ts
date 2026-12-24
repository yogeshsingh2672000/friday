import { getLogger, type Config } from '@friday/shared';
import { DeepgramSession, FallbackSTTSession, SarvamSTTSession, type STTSession } from '@friday/stt';
import { ElevenLabsTTSSession, SarvamTTSSession, type TTSSession } from '@friday/tts';

const log = getLogger('orchestrator:voice');
/** How long a service that failed is left alone. */
const REST_MS = 10 * 60_000;

export interface ListenOptions {
  /** Expect any language, not only the configured one. */
  anyLanguage?: boolean;
}

export interface Voice {
  stt: string;
  /** Null when the client speaks replies itself. */
  tts: string | null;
  createStt: (opts?: ListenOptions) => STTSession;
  /** Told when another service takes over listening, and when the usual one is back. */
  onListeningChange: ((stt: string, problem: string | null) => void) | null;
  createTts: (() => TTSSession) | null;
}

/** Pick the speech services: Sarvam when it has a key, otherwise the older ones. */
export function createVoice(cfg: Config): Voice {
  const voice: Voice = { ...pickStt(cfg, (stt, problem) => voice.onListeningChange?.(stt, problem)), ...pickTts(cfg), onListeningChange: null };
  return voice;
}

function pickStt(cfg: Config, changed: (stt: string, problem: string | null) => void): Pick<Voice, 'stt' | 'createStt'> {
  const deepgram = deepgramStt(cfg);
  if (!cfg.SARVAM_API_KEY) return { stt: 'Deepgram', createStt: deepgram };
  const sarvam = ({ anyLanguage }: ListenOptions = {}) =>
    new SarvamSTTSession({
      apiKey: cfg.SARVAM_API_KEY,
      model: cfg.SARVAM_STT_MODEL,
      language: anyLanguage ? 'auto' : cfg.SARVAM_LANGUAGE,
    });
  if (!cfg.DEEPGRAM_API_KEY) return { stt: 'Sarvam', createStt: sarvam };

  let restUntil = 0;
  return {
    stt: 'Sarvam',
    createStt: (opts) => {
      if (Date.now() < restUntil) return deepgram(opts);
      if (restUntil) {
        restUntil = 0;
        changed('Sarvam', null);
      }
      return new FallbackSTTSession(sarvam(opts), () => deepgram(opts), (reason) => {
        restUntil = Date.now() + REST_MS;
        log.warn(`Sarvam cannot listen, so Deepgram does for the next 10 minutes. Reason: ${reason}`);
        changed('Deepgram', reason);
      });
    },
  };
}

function deepgramStt(cfg: Config): (opts?: ListenOptions) => STTSession {
  return ({ anyLanguage } = {}) =>
      new DeepgramSession({
        apiKey: cfg.DEEPGRAM_API_KEY,
        // Nova 2 cannot tell Hindi and English apart within one connection.
        model: anyLanguage ? 'nova-3' : cfg.DEEPGRAM_MODEL,
        language: anyLanguage ? 'multi' : cfg.DEEPGRAM_LANGUAGE,
        sampleRate: 16000,
        interimResults: true,
        smartFormat: true,
        vadEvents: true,
        utteranceEndMs: 1000,
        endpointingMs: 250,
      });
}

function pickTts(cfg: Config): Pick<Voice, 'tts' | 'createTts'> {
  if (cfg.FRIDAY_DISABLE_TTS) return { tts: null, createTts: null };
  if (cfg.SARVAM_API_KEY) {
    return {
      tts: 'Sarvam',
      createTts: () =>
        new SarvamTTSSession({
          apiKey: cfg.SARVAM_API_KEY,
          model: cfg.SARVAM_TTS_MODEL,
          voice: cfg.SARVAM_VOICE,
        }),
    };
  }
  if (cfg.ELEVENLABS_API_KEY) {
    return {
      tts: 'ElevenLabs',
      createTts: () =>
        new ElevenLabsTTSSession({
          apiKey: cfg.ELEVENLABS_API_KEY,
          voiceId: cfg.ELEVENLABS_VOICE_ID,
          model: cfg.ELEVENLABS_MODEL,
          outputFormat: 'pcm_24000',
        }),
    };
  }
  return { tts: null, createTts: null };
}
