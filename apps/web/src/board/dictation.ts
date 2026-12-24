// Dictation with the browser's speech recognition, without React, so that it can be tested.
import { MAX_AI_SPEECH_LENGTH } from '@mirro/shared';

/** As much of the browser's SpeechRecognition as is used here. TypeScript does not declare it. */
export interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionResults) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
/** Everything heard since start(), each part with its best guess first. */
export interface RecognitionResults {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
export type RecognitionConstructor = new () => Recognition;

/** Undefined where the browser cannot recognise speech. */
export function recognitionConstructor(): RecognitionConstructor | undefined {
  const browser = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export type DictationState = 'idle' | 'listening' | 'stopping';

export interface DictationCallbacks {
  onText: (text: string) => void;
  onState: (state: DictationState) => void;
  onMessage: (message: string | null) => void;
}

/** How long a stopped recogniser has to deliver its last words. */
const STOP_MS = 2000;
/** A run that ends this soon, having heard nothing, is not working. */
const QUICK_END_MS = 1000;
const MAX_QUICK_ENDS = 3;

const NOT_ALLOWED = 'Allow the microphone for this site to dictate, or type instead.';
const OTHER = 'Dictation stopped working. Try again, or type instead.';
const FULL = `Dictation stopped: the text has reached ${MAX_AI_SPEECH_LENGTH} characters.`;
const MESSAGES: Record<string, string> = {
  'not-allowed': NOT_ALLOWED,
  'service-not-allowed': NOT_ALLOWED,
  'audio-capture': 'No microphone was found. You can type instead.',
  network: 'Speech recognition could not be reached. You can type instead.',
  'language-not-supported': 'This browser cannot recognise your language. You can type instead.',
};
/** These only mean that a run is over. */
const HARMLESS = new Set(['no-speech', 'aborted']);

/** Puts a space between, unless one is there already. */
const join = (before: string, after: string) =>
  !before || !after || /\s$/.test(before) || /^\s/.test(after)
    ? before + after
    : `${before} ${after}`;

/** At most `max` long, without half of a surrogate pair at the end. */
const clip = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

export class Dictation {
  private readonly Recognition: RecognitionConstructor;
  private readonly callbacks: DictationCallbacks;
  private readonly lang: string;
  private state: DictationState = 'idle';
  /** The run in progress. Events of any other are ignored. */
  private run: Recognition | null = null;
  /** The text as last shown, and as it was when this run began. */
  private shown = '';
  private base = '';
  private heard = false;
  private startedAt = 0;
  private quickEnds = 0;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(Recognition: RecognitionConstructor, callbacks: DictationCallbacks, lang: string) {
    this.Recognition = Recognition;
    this.callbacks = callbacks;
    this.lang = lang;
  }

  /** Adds what is said to `text`. */
  start(text: string) {
    if (this.state !== 'idle') return;
    this.shown = text;
    this.quickEnds = 0;
    if (text.length >= MAX_AI_SPEECH_LENGTH) return this.callbacks.onMessage(FULL);
    this.callbacks.onMessage(null);
    this.setState('listening');
    this.listen();
  }

  /** Waits for the last words, which arrive before the run ends. */
  stop() {
    if (this.state !== 'listening') return;
    this.setState('stopping');
    this.stopTimer = setTimeout(() => this.abort(), STOP_MS);
    this.run?.stop();
  }

  /** Lets go of the microphone at once. The text shown so far stays. */
  abort() {
    const run = this.run;
    this.finish();
    run?.abort();
  }

  /** The browser ends a run by itself after a silence, so there may be many for one dictation. */
  private listen() {
    this.base = this.shown;
    this.heard = false;
    this.startedAt = Date.now();
    try {
      const run = new this.Recognition();
      run.continuous = true;
      run.interimResults = true;
      run.lang = this.lang;
      run.onresult = (event) => this.onResult(run, event);
      run.onerror = ({ error }) => {
        if (run === this.run && !HARMLESS.has(error)) this.fail(MESSAGES[error] ?? OTHER);
      };
      run.onend = () => this.onEnd(run);
      this.run = run;
      run.start();
    } catch {
      this.fail(OTHER);
    }
  }

  private onResult(run: Recognition, { results }: RecognitionResults) {
    if (run !== this.run) return;
    // Rebuilt from all the results each time, so that nothing is ever added twice.
    const parts = Array.from(results);
    const words = [
      ...parts.filter((part) => part.isFinal),
      ...parts.filter((part) => !part.isFinal),
    ]
      .reduce((said, part) => join(said, part[0]?.transcript ?? ''), '')
      .trim();
    // A stopping recogniser may drop its guess without settling it. The guess is kept.
    if (!words && this.state === 'stopping') return;
    this.heard ||= words !== '';
    const text = join(this.base, words);
    const full = text.length >= MAX_AI_SPEECH_LENGTH;
    this.shown = clip(text, MAX_AI_SPEECH_LENGTH);
    this.callbacks.onText(this.shown);
    if (full) this.fail(FULL);
  }

  private onEnd(run: Recognition) {
    if (run !== this.run) return;
    if (this.state === 'stopping') return this.finish();
    const quick = !this.heard && Date.now() - this.startedAt < QUICK_END_MS;
    this.quickEnds = quick ? this.quickEnds + 1 : 0;
    if (this.quickEnds >= MAX_QUICK_ENDS) this.fail(OTHER);
    else this.listen();
  }

  private fail(message: string) {
    this.abort();
    this.callbacks.onMessage(message);
  }

  private finish() {
    clearTimeout(this.stopTimer);
    this.run = null;
    this.setState('idle');
  }

  private setState(state: DictationState) {
    this.state = state;
    this.callbacks.onState(state);
  }
}
