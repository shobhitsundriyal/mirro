// Dictation for a component. The microphone is let go of when the component goes.
import { useEffect, useRef, useState } from 'react';

import { Dictation, recognitionConstructor, type DictationState } from './dictation';

export function useDictation() {
  const [state, setState] = useState<DictationState>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const held = useRef<Dictation | null>(null);
  const Recognition = recognitionConstructor();

  useEffect(() => () => held.current?.abort(), []);

  /** Adds what is said to `text`, giving `onText` the whole of it as it grows. */
  const start = (text: string, onText: (text: string) => void) => {
    if (!Recognition || state !== 'idle') return;
    const callbacks = { onText, onState: setState, onMessage: setMessage };
    held.current = new Dictation(Recognition, callbacks, navigator.language);
    held.current.start(text);
  };

  return {
    supported: Recognition !== undefined,
    state,
    message,
    start,
    stop: () => held.current?.stop(),
  };
}
