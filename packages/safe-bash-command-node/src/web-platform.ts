/** Guest-owned binary values and cancellation; no host objects cross the bridge. */
export const webPlatformSource = String.raw`
globalThis.Blob = class Blob {
  #bytes; #type;
  constructor(parts = [], options = {}) {
    if (parts === null || typeof parts !== 'object' || typeof parts[Symbol.iterator] !== 'function') throw new TypeError('Blob parts must be iterable');
    const { endings = 'transparent' } = options;
    const endingMode = ''.concat(endings);
    if (endingMode !== 'transparent' && endingMode !== 'native') throw Object.assign(new TypeError("The property 'options.endings' is invalid. Received '" + endingMode + "'"), { code: 'ERR_INVALID_ARG_VALUE' });
    const chunks = [];
    let size = 0;
    for (const part of parts) {
      const bytes = part instanceof Blob ? part.#bytes : part instanceof ArrayBuffer ? new Uint8Array(part)
        : ArrayBuffer.isView(part) ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
        : new TextEncoder().encode(endingMode === 'native' ? String(part).replace(/\r\n?/g, '\n') : String(part));
      chunks.push(bytes); size += bytes.length;
    }
    this.#bytes = new Uint8Array(size);
    let offset = 0;
    for (const bytes of chunks) { this.#bytes.set(bytes, offset); offset += bytes.length; }
    const { type: mediaType = '' } = options;
    const type = String(mediaType);
    this.#type = Array.from(type).every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) <= 126) ? type.toLowerCase() : '';
  }
  get size() { return this.#bytes.length; }
  get type() { return this.#type; }
  get [Symbol.toStringTag]() { return 'Blob'; }
  async arrayBuffer() { return this.#bytes.slice().buffer; }
  async bytes() { return this.#bytes.slice(); }
  async text() { return new TextDecoder().decode(this.#bytes); }
  slice(start = 0, end = this.size, type = '') {
    start = Math.trunc(Number(start)) || 0; end = Math.trunc(Number(end)) || 0;
    start = start < 0 ? Math.max(this.size + start, 0) : Math.min(start, this.size);
    end = end < 0 ? Math.max(this.size + end, 0) : Math.min(end, this.size);
    return new Blob([this.#bytes.subarray(start, Math.max(start, end))], { type });
  }
  stream() {
    const bytes = this.#bytes;
    let offset = 0;
    return new ReadableStream({ type: 'bytes', pull(controller) {
      if (offset < bytes.length) { const end = Math.min(offset + 65536, bytes.length); controller.enqueue(bytes.slice(offset, end)); offset = end; }
      if (offset === bytes.length) { controller.close(); controller.byobRequest?.respond(0); }
    } });
  }
};
bufferModule.Blob = Blob;
const abortToken = {};
const abortStates = new WeakMap();
globalThis.AbortSignal = class AbortSignal {
  #onabort = null;
  #onabortListener = event => this.#onabort?.call(this, event);
  constructor(token) {
    if (token !== abortToken) throw new TypeError('Illegal constructor');
    abortStates.set(this, { aborted: false, reason: undefined, listeners: new Map() });
  }
  get aborted() { return abortStates.get(this).aborted; }
  get reason() { return abortStates.get(this).reason; }
  get onabort() { return this.#onabort; }
  set onabort(listener) {
    this.#onabort = typeof listener === 'function' ? listener : null;
    if (this.#onabort) this.addEventListener('abort', this.#onabortListener);
    else this.removeEventListener('abort', this.#onabortListener);
  }
  throwIfAborted() { if (this.aborted) throw this.reason; }
  addEventListener(type, listener, options = {}) {
    if (type !== 'abort' || listener == null || options?.signal?.aborted) return;
    const listeners = abortStates.get(this).listeners;
    if (!listeners.has(listener)) listeners.set(listener, { once: !!options?.once });
    options?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener), { once: true });
  }
  removeEventListener(type, listener) { if (type === 'abort') abortStates.get(this).listeners.delete(listener); }
  static abort(reason) { const controller = new AbortController(); controller.abort(reason); return controller.signal; }
};
globalThis.AbortController = class AbortController {
  #signal = new AbortSignal(abortToken);
  get signal() { return this.#signal; }
  abort(reason = new DOMException('This operation was aborted', 'AbortError')) {
    const state = abortStates.get(this.#signal);
    if (state.aborted) return;
    state.aborted = true; state.reason = reason;
    const event = { type: 'abort', target: this.#signal, currentTarget: this.#signal };
    for (const [listener, options] of state.listeners) {
      if (options.once) state.listeners.delete(listener);
      runCallback(() => typeof listener === 'function' ? listener.call(this.#signal, event) : listener.handleEvent(event), []);
    }
  }
};
`;
