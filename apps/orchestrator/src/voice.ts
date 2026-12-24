import type { Config } from '@friday/shared';
import { DeepgramSession, SarvamSTTSession, type STTSession } from '@friday/stt';
import { ElevenLabsTTSSession, SarvamTTSSession, type TTSSession } from '@friday/tts';

export interface Voice {
  stt: string;
  /** Null when the client speaks replies itself. */
  tts: string | null;
  createStt: () => STTSession;
  createTts: (() => TTSSession) | null;
}

/** Pick the speech services: Sarvam when it has a key, otherwise the older ones. */
export function createVoice(cfg: Config): Voice {
  return { ...pickStt(cfg), ...pickTts(cfg) };
}

function pickStt(cfg: Config): Pick<Voice, 'stt' | 'createStt'> {
  if (cfg.SARVAM_API_KEY) {
    return {
      stt: 'Sarvam',
      createStt: () =>
        new SarvamSTTSession({
          apiKey: cfg.SARVAM_API_KEY,
          model: cfg.SARVAM_STT_MODEL,
          language: cfg.SARVAM_LANGUAGE,
        }),
    };
  }
  return {
    stt: 'Deepgram',
    createStt: () =>
      new DeepgramSession({
        apiKey: cfg.DEEPGRAM_API_KEY,
        model: cfg.DEEPGRAM_MODEL,
        language: cfg.DEEPGRAM_LANGUAGE,
        sampleRate: 16000,
        interimResults: true,
        smartFormat: true,
        vadEvents: true,
        utteranceEndMs: 1000,
        endpointingMs: 250,
      }),
  };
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
