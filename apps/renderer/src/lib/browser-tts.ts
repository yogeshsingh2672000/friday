/**
 * Free, zero-latency TTS via the browser's built-in Web Speech API.
 *
 * Strategy:
 *   - `feed(textChunk)` is called as Claude streams tokens.
 *   - We buffer the chunks and slice off complete sentences (anything ending
 *     in . ! ? : or a newline). Each sentence is queued to `speechSynthesis`.
 *   - `flush()` is called when the assistant message is complete to speak
 *     any trailing fragment.
 *   - `cancel()` aborts immediately on user interruption.
 *
 * Voice selection: the constructor picks the first English voice found, or
 * a configured `voiceURI` if it matches one the OS provides.
 */

/** Begin speaking at the first natural pause instead of waiting for a whole long sentence. */
const FIRST_CLAUSE = /^([\s\S]{35,}?[,;–—])\s+/;

const SCRIPTS: Array<[RegExp, string]> = [
  [/[\u0900-\u097f]/, 'hi'], [/[\u0980-\u09ff]/, 'bn'], [/[\u0a00-\u0a7f]/, 'pa'], [/[\u0a80-\u0aff]/, 'gu'],
  [/[\u0b80-\u0bff]/, 'ta'], [/[\u0c00-\u0c7f]/, 'te'], [/[\u0c80-\u0cff]/, 'kn'], [/[\u0d00-\u0d7f]/, 'ml'],
  [/[\u3040-\u30ff]/, 'ja'], [/[\uac00-\ud7af]/, 'ko'], [/[\u4e00-\u9fff]/, 'zh'], [/[\u0600-\u06ff]/, 'ar'],
  [/[\u0400-\u04ff]/, 'ru'], [/[\u0370-\u03ff]/, 'el'], [/[\u0e00-\u0e7f]/, 'th'],
];
const WORDS: Array<[string, RegExp]> = [
  ['es', /\b(el|los|las|una|está|qué|por|para|dónde|gracias|usted|muy|pero|cómo)\b/gi],
  ['fr', /\b(le|les|une|est|vous|je|nous|merci|où|avec|pour|très|mais|c'est)\b/gi],
  ['de', /\b(der|die|das|und|ist|ich|nicht|sie|wie|danke|bitte|ein|eine|mit)\b/gi],
  ['it', /\b(il|gli|una|è|sono|grazie|dove|per|molto|che|come|questo)\b/gi],
  ['pt', /\b(os|uma|está|você|não|obrigado|obrigada|onde|para|muito|mas)\b/gi],
];
const ENGLISH = /\b(the|is|are|and|you|of|to|it|this|that|with|for|your|in)\b/i;

/** Null means English, or too little to tell. */
export function languageOf(text: string): string | null {
  const script = SCRIPTS.find(([re]) => re.test(text));
  if (script) return script[1];
  if (ENGLISH.test(text)) return null;
  const found = WORDS.map(([lang, re]) => ({ lang, hits: text.match(re)?.length ?? 0 })).sort((a, b) => b.hits - a.hits)[0];
  return found.hits >= 2 ? found.lang : null;
}

export interface BrowserTTSOptions {
  /** Exact voice URI (from `speechSynthesis.getVoices()`). If unset/unmatched, picks a default English voice. */
  voiceURI?: string;
  /** Language hint used when no voiceURI is set. Defaults to "en". */
  langPrefix?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  onSpeakingChange?: (speaking: boolean) => void;
  /** Fired as each word starts, for voices that report word boundaries. */
  onWord?: () => void;
}

export class BrowserTTS {
  private synth: SpeechSynthesis;
  private voice: SpeechSynthesisVoice | null = null;
  private buffer = '';
  /** Queued and playing utterances. Holding them also stops Chrome from
   *  garbage-collecting one mid-sentence, which would lose its `onend`. */
  private pending = new Set<SpeechSynthesisUtterance>();
  private speaking = false;
  private cancelled = false;
  /** Something of this answer has been spoken. */
  private started = false;

  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  }

  constructor(private readonly opts: BrowserTTSOptions = {}) {
    this.synth = window.speechSynthesis;
    this.selectVoice();
    // Voices are populated async in some browsers (notably Chrome on Windows).
    if (typeof this.synth.addEventListener === 'function') {
      this.synth.addEventListener('voiceschanged', () => this.selectVoice());
    }
  }

  private selectVoice(): void {
    const voices = this.synth.getVoices();
    if (voices.length === 0) return;
    if (this.opts.voiceURI) {
      const exact = voices.find((v) => v.voiceURI === this.opts.voiceURI);
      if (exact) {
        this.voice = exact;
        return;
      }
    }
    const lang = (this.opts.langPrefix ?? 'en').toLowerCase();
    // Prefer non-Google network voices on Windows; they sound more natural.
    const preferred =
      voices.find((v) => v.lang.toLowerCase().startsWith(lang) && /natural|aria|jenny|eric|ryan|guy/i.test(v.name)) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(lang) && v.localService) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(lang)) ??
      voices[0];
    this.voice = preferred ?? null;
  }

  /** A voice reads other languages badly or not at all, so use one that fits the text. */
  private voiceFor(text: string): SpeechSynthesisVoice | null {
    const lang = languageOf(text);
    if (!lang) return this.voice;
    const fitting = this.synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
    return fitting.find((v) => /natural|online/i.test(v.name)) ?? fitting[0] ?? this.voice;
  }

  /** Pause or continue without losing anything. */
  hold(on: boolean): void {
    if (this.pending.size === 0) return;
    if (on) this.synth.pause();
    else this.synth.resume();
  }

  /**
   * Push a text chunk from a streaming response. Complete sentences are
   * dispatched to the synthesizer immediately; the trailing fragment is held
   * until the next chunk or until `flush()` is called.
   */
  feed(chunk: string): void {
    if (!chunk || this.cancelled) return;
    this.buffer += chunk;
    this.drainSentences();
  }

  private drainSentences(): void {
    // Match the leading sentence + its trailing whitespace.
    const re = /^([\s\S]*?[\.!\?:\n।])\s+/;
    while (true) {
      const m = this.buffer.match(re) ?? (this.started ? null : this.buffer.match(FIRST_CLAUSE));
      if (!m) break;
      const sentence = (m[1] ?? '').trim();
      this.buffer = this.buffer.slice(m[0].length);
      if (sentence) this.utter(sentence);
    }
  }

  /** Speak any remaining buffered text. Call when the assistant message ends. */
  flush(): void {
    const tail = this.buffer.trim();
    this.buffer = '';
    if (tail) this.utter(tail);
    this.started = false;
  }

  /** Hard interrupt — cancels current utterance + clears the queue. */
  cancel(): void {
    this.cancelled = true;
    this.buffer = '';
    this.started = false;
    try {
      // A paused queue would stay paused for the next answer.
      this.synth.resume();
      this.synth.cancel();
    } catch {}
    this.pending.clear();
    this.setSpeaking(false);
    // Allow feeding again on the next turn.
    setTimeout(() => {
      this.cancelled = false;
    }, 50);
  }

  /** True if anything is currently being spoken or queued. */
  get isSpeaking(): boolean {
    return this.pending.size > 0 || this.synth.speaking || this.synth.pending;
  }

  private setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.opts.onSpeakingChange?.(speaking);
  }

  private utter(text: string): void {
    if (this.cancelled) return;
    this.started = true;
    const words = text.replace(/[*_#`~]+/g, '').trim();
    if (!words) return;
    const u = new SpeechSynthesisUtterance(words);
    const voice = this.voiceFor(text);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    u.rate = this.opts.rate ?? 1.02;
    u.pitch = this.opts.pitch ?? 1.0;
    u.volume = this.opts.volume ?? 1.0;
    // Late events from a cancelled utterance find it gone from `pending`.
    const done = () => {
      if (this.pending.delete(u) && this.pending.size === 0) this.setSpeaking(false);
    };
    u.onboundary = (ev) => {
      if (ev.name === 'word' && this.pending.has(u)) this.opts.onWord?.();
    };
    u.onend = done;
    u.onerror = (ev) => {
      done();
      // 'interrupted' / 'canceled' errors are expected on user barge-in.
      if (ev.error !== 'canceled' && ev.error !== 'interrupted') {
        console.warn('[browser-tts] utterance error:', ev.error);
      }
    };
    try {
      this.pending.add(u);
      this.synth.speak(u);
      this.setSpeaking(true);
    } catch (err) {
      done();
      console.warn('[browser-tts] speak failed', err);
    }
  }
}
