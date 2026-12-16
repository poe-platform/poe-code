/** Timer handles and promise APIs executed inside the guest. */
export const timersSource = String.raw`
const timerRef = globalThis.__timerRef;
delete globalThis.__timerRef;
const handles = new Map();
class Timeout {
  constructor(callback, delay, args, repeat, immediate = false) {
    if (typeof callback !== 'function') throw new TypeError('Timer callback must be a function');
    this.callback = callback; this.args = args; this.delay = Number(delay);
    this.repeat = repeat; this.immediate = immediate; this.referenced = true;
    this.refresh();
  }
  refresh() {
    if (this.canceled) return this;
    this.id = schedule(() => {
      handles.delete(this.id);
      if (this.repeat) this.refresh();
      runCallback(() => this.callback.apply(this, this.args), []);
    }, this.delay, this.immediate, this.referenced, this.id || 0);
    handles.set(this.id, this);
    return this;
  }
  ref() { this.referenced = true; timerRef(this.id, true); return this; }
  unref() { this.referenced = false; timerRef(this.id, false); return this; }
  hasRef() { return this.referenced; }
  close() { clearTimeout(this); return this; }
  [Symbol.toPrimitive]() { return this.id; }
}
class Immediate {
  constructor(callback, args) {
    const timer = new Timeout(callback, 0, args, false, true);
    // The callback receives the public Immediate handle as its receiver.
    timer.callback = function(...values) { return callback.apply(handle, values); };
    const handle = this;
    this.timer = timer;
  }
  ref() { this.timer.ref(); return this; }
  unref() { this.timer.unref(); return this; }
  hasRef() { return this.timer.hasRef(); }
}
globalThis.setTimeout = (callback, delay = 1, ...args) => new Timeout(callback, delay, args, false);
globalThis.setInterval = (callback, delay = 1, ...args) => new Timeout(callback, delay, args, true);
globalThis.clearTimeout = timer => {
  const id = Number(timer);
  const handle = timer instanceof Timeout ? timer : handles.get(id);
  if (handle) handle.canceled = true;
  cancelTimer(id); handles.delete(id);
};
globalThis.clearInterval = clearTimeout;
globalThis.setImmediate = (callback, ...args) => new Immediate(callback, args);
globalThis.clearImmediate = handle => { if (handle instanceof Immediate) clearTimeout(handle.timer); };
if (Symbol.dispose) {
  Timeout.prototype[Symbol.dispose] = function() { clearTimeout(this); };
  Immediate.prototype[Symbol.dispose] = function() { clearImmediate(this); };
}
const abortTimerError = signal => Object.assign(new Error('The operation was aborted'), {name:'AbortError',code:'ABORT_ERR',cause:signal.reason});
const timerOptions = options => {
  if (options === null || typeof options !== 'object') throw new TypeError('Expected timer options');
  if (options.ref !== undefined && typeof options.ref !== 'boolean') throw new TypeError('Expected boolean ref');
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError('Expected AbortSignal');
  return options;
};
const promiseTimer = (immediate, delay, value, options = {}) => new Promise((resolve, reject) => {
  const {signal, ref = true} = timerOptions(options);
  if (signal?.aborted) { reject(abortTimerError(signal)); return; }
  const done = () => { signal?.removeEventListener('abort', abort); resolve(value); };
  const handle = immediate ? setImmediate(done) : setTimeout(done, delay);
  if (!ref) handle.unref();
  const abort = () => {
    (immediate ? clearImmediate : clearTimeout)(handle);
    signal.removeEventListener('abort', abort);
    reject(abortTimerError(signal));
  };
  signal?.addEventListener('abort', abort, {once:true});
});
const timerPromises = {
  setTimeout: (delay, value, options) => promiseTimer(false, delay, value, options),
  setImmediate: (value, options) => promiseTimer(true, 0, value, options),
  async *setInterval(delay, value, options = {}) {
    const {signal, ref = true} = timerOptions(options);
    if (signal?.aborted) throw abortTimerError(signal);
    let pending = 0, wake;
    const handle = setInterval(() => { pending++; wake?.(); }, delay);
    if (!ref) handle.unref();
    const abort = () => wake?.();
    signal?.addEventListener('abort', abort, {once:true});
    try {
      while (true) {
        if (signal?.aborted) throw abortTimerError(signal);
        if (!pending) await new Promise(resolve => { wake = resolve; });
        wake = undefined;
        if (signal?.aborted) throw abortTimerError(signal);
        while (pending > 0) { pending--; yield value; }
      }
    } finally { clearInterval(handle); signal?.removeEventListener('abort', abort); }
  },
  scheduler: { yield: () => promiseTimer(true, 0), wait: (delay, options) => promiseTimer(false, delay, undefined, options) },
};
`;
