/** Shared by guest events imports, process and stream EventEmitters. */
export const eventsSource = String.raw`
builtins.events.once = function once(emitter, name, options = {}) {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    const abortError = () => Object.assign(new Error('The operation was aborted', { cause: signal.reason }), { name: 'AbortError', code: 'ABORT_ERR' });
    if (signal?.aborted) { reject(abortError()); return; }
    const isEmitter = typeof emitter.on === 'function';
    const cleanup = firedListener => {
      if (isEmitter) {
        // Each once wrapper removes itself before calling its listener.
        if (firedListener !== resolver) emitter.removeListener(name, resolver);
        if (name !== 'error' && firedListener !== errorListener) emitter.removeListener('error', errorListener);
      } else emitter.removeEventListener(name, resolver);
      signal?.removeEventListener('abort', abortListener);
    };
    const resolver = (...values) => { cleanup(resolver); resolve(values); };
    const errorListener = error => { cleanup(errorListener); reject(error); };
    const abortListener = () => { cleanup(); reject(abortError()); };
    if (isEmitter) {
      emitter.once(name, resolver);
      if (name !== 'error') emitter.once('error', errorListener);
    } else if (typeof emitter.addEventListener === 'function') {
      emitter.addEventListener(name, resolver, { once: true });
    } else throw new TypeError('The "emitter" argument must be of type EventEmitter or EventTarget');
    if (signal) {
      signal.addEventListener('abort', abortListener, { once: true });
      // An emitter's newListener hook may abort while listeners are installed.
      if (signal.aborted) abortListener();
    }
  });
};
`;
