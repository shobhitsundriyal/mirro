import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Dictation, type Recognition, type DictationState } from './dictation';

class Fake implements Recognition {
  static made: Fake[] = [];
  static refuses = false;
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: Recognition['onresult'] = null;
  onerror: Recognition['onerror'] = null;
  onend: Recognition['onend'] = null;
  start = vi.fn(() => {
    if (Fake.refuses) throw new Error('InvalidStateError');
  });
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    Fake.made.push(this);
  }

  /** All that this run has heard: `final` parts are settled, the others are guesses. */
  hear(...parts: [transcript: string, final?: boolean][]) {
    this.onresult?.({
      results: parts.map(([transcript, final]) =>
        Object.assign([{ transcript }], { isFinal: final === true }),
      ),
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  Fake.made = [];
  Fake.refuses = false;
});
afterEach(() => {
  vi.useRealTimers();
});

function dictate(text = '') {
  const seen = { text, state: 'idle' as DictationState, message: null as string | null };
  const dictation = new Dictation(
    Fake,
    {
      onText: (next) => (seen.text = next),
      onState: (state) => (seen.state = state),
      onMessage: (message) => (seen.message = message),
    },
    'en-GB',
  );
  dictation.start(text);
  return { dictation, seen };
}

const run = () => Fake.made.at(-1)!;
const OTHER = 'Dictation stopped working. Try again, or type instead.';

describe('dictation', () => {
  it('listens continuously in the given language', () => {
    const { seen } = dictate();
    expect(run()).toMatchObject({ continuous: true, interimResults: true, lang: 'en-GB' });
    expect(run().start).toHaveBeenCalledOnce();
    expect(seen.state).toBe('listening');
  });

  it('adds to the text there was, rebuilding it from all results each time', () => {
    const { seen } = dictate('Typed.');
    run().hear(['dark']);
    expect(seen.text).toBe('Typed. dark');
    run().hear(['dark mode', true], [' and']);
    run().hear(['dark mode', true], [' and search', true]);
    expect(seen.text).toBe('Typed. dark mode and search');
  });

  it('adds no space after one', () => {
    const { seen } = dictate('Typed\n');
    run().hear([' dark mode']);
    expect(seen.text).toBe('Typed\ndark mode');
  });

  it('starts again after a silence, keeping what was heard', () => {
    const { seen } = dictate();
    run().hear(['first', true], [' second']);
    run().onerror?.({ error: 'no-speech' });
    run().onend?.();
    expect(Fake.made).toHaveLength(2);
    expect(run().start).toHaveBeenCalledOnce();
    run().hear(['third']);
    expect(seen).toEqual({ text: 'first second third', state: 'listening', message: null });
  });

  it('gives up after three runs in a row that end at once having heard nothing', () => {
    const { seen } = dictate('Typed');
    run().onend?.();
    run().onerror?.({ error: 'aborted' });
    run().onend?.();
    expect(seen.state).toBe('listening');
    run().onend?.();
    expect(Fake.made).toHaveLength(3);
    expect(seen).toEqual({ text: 'Typed', state: 'idle', message: OTHER });
  });

  it.each([
    ['one that heard something', () => run().hear(['yes'])],
    ['one that lasted', () => vi.advanceTimersByTime(1000)],
  ])('counts again after %s', (_, between) => {
    const { seen } = dictate();
    run().onend?.();
    run().onend?.();
    between();
    run().onend?.();
    run().onend?.();
    run().onend?.();
    expect(seen.state).toBe('listening');
  });

  it('waits for the last words after Stop', () => {
    const { dictation, seen } = dictate();
    run().hear(['dark']);
    dictation.stop();
    expect(run().stop).toHaveBeenCalledOnce();
    expect(seen.state).toBe('stopping');
    run().hear(['dark mode', true]);
    run().onend?.();
    expect(seen).toEqual({ text: 'dark mode', state: 'idle', message: null });
    vi.advanceTimersByTime(5000);
    expect(run().abort).not.toHaveBeenCalled();
    expect(Fake.made).toHaveLength(1);
  });

  it.each([
    ['nothing more comes', () => {}],
    ['the guess is dropped', () => run().hear()],
  ])('keeps a guess that was never settled when %s', (_, then) => {
    const { dictation, seen } = dictate();
    run().hear(['dark mode']);
    dictation.stop();
    then();
    run().onend?.();
    expect(seen.text).toBe('dark mode');
  });

  it('aborts a recogniser that does not end within 2 seconds, then ignores it', () => {
    const { dictation, seen } = dictate();
    run().hear(['kept']);
    dictation.stop();
    vi.advanceTimersByTime(1999);
    expect(seen.state).toBe('stopping');
    vi.advanceTimersByTime(1);
    expect(run().abort).toHaveBeenCalledOnce();
    expect(seen.state).toBe('idle');
    run().hear(['late']);
    run().onerror?.({ error: 'network' });
    run().onend?.();
    expect(seen).toEqual({ text: 'kept', state: 'idle', message: null });
    expect(Fake.made).toHaveLength(1);
  });

  it('ignores an old run', () => {
    const { seen } = dictate();
    run().hear(['first', true]);
    const old = run();
    old.onend?.();
    old.hear(['again', true]);
    old.onerror?.({ error: 'network' });
    old.onend?.();
    expect(seen).toEqual({ text: 'first', state: 'listening', message: null });
    expect(Fake.made).toHaveLength(2);
  });

  it('lets go of the microphone when aborted', () => {
    const { dictation, seen } = dictate();
    run().hear(['kept']);
    dictation.abort();
    expect(run().abort).toHaveBeenCalledOnce();
    run().onend?.();
    expect(seen).toEqual({ text: 'kept', state: 'idle', message: null });
    expect(Fake.made).toHaveLength(1);
  });

  it.each([
    ['not-allowed', 'Allow the microphone for this site to dictate, or type instead.'],
    ['service-not-allowed', 'Allow the microphone for this site to dictate, or type instead.'],
    ['audio-capture', 'No microphone was found. You can type instead.'],
    ['network', 'Speech recognition could not be reached. You can type instead.'],
    [
      'language-not-supported',
      'This browser cannot recognise your language. You can type instead.',
    ],
    ['bad-grammar', OTHER],
  ])('stops on %s, keeping the text', (error, message) => {
    const { seen } = dictate();
    run().hear(['kept']);
    run().onerror?.({ error });
    run().onend?.();
    expect(run().abort).toHaveBeenCalledOnce();
    expect(seen).toEqual({ text: 'kept', state: 'idle', message });
    expect(Fake.made).toHaveLength(1);
  });

  it('says so when it cannot start', () => {
    Fake.refuses = true;
    const { seen } = dictate('Typed');
    expect(seen).toEqual({ text: 'Typed', state: 'idle', message: OTHER });
  });

  it('stops by itself at 4000 characters', () => {
    const { seen } = dictate('a'.repeat(3990));
    run().hear(['b'.repeat(20)]);
    expect(seen.text).toBe(`${'a'.repeat(3990)} ${'b'.repeat(9)}`);
    expect(seen.state).toBe('idle');
    expect(seen.message).toBe('Dictation stopped: the text has reached 4000 characters.');
    expect(run().abort).toHaveBeenCalledOnce();
  });

  it('does not start on a full box', () => {
    const { seen } = dictate('a'.repeat(4000));
    expect(Fake.made).toHaveLength(0);
    expect(seen.state).toBe('idle');
    expect(seen.message).toContain('4000');
  });
});
