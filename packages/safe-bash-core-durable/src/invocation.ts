import { FsError, validateExitCode, type CommandContext, type CommandResult } from 'safe-bash-contracts';

const byteArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const byteArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!;

export interface InvocationHandleState { id: number; fd: number; mode: 'r' | 'w' | 'rw' }
export interface InvocationHandle extends Readonly<InvocationHandleState> {
  read(size: number, signal?: AbortSignal): Promise<Uint8Array | null>;
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
export type IORequest = { id: number; kind: 'read'; fd?: number; handle?: number; size?: number }
  | { id: number; kind: 'write'; fd?: number; handle?: number; bytes: number[]; offset: number; charged: boolean }
  | { id: number; kind: 'open'; fd: number; mode: InvocationHandleState['mode'] }
  | { id: number; kind: 'close'; handle: number };
export interface InvocationCheckpoint { issued: number; completed: number; requests: IORequest[]; handles: InvocationHandleState[] }
export interface PendingInvocationIO { request: IORequest; result: Promise<Uint8Array | null | void | InvocationHandle> }
export type InvocationContinuation = (context: CommandContext, pending: readonly PendingInvocationIO[], handles: readonly InvocationHandle[]) => CommandResult | Promise<CommandResult>;
type Outcome = { ok: true; value: Uint8Array | null } | { ok: false; reason: unknown };

/** Live host capability. Its IO receipts are serializable; its JavaScript stack is not. */
export class Invocation {
  readonly #requests: IORequest[] = [];
  readonly #active = new Set<number>();
  readonly #handles = new Map<number, InvocationHandleState>();
  readonly #handleReleases = new Map<number, () => void>();
  readonly #waiting = new Map<number, {
    resolve: (value: Uint8Array | null | void | InvocationHandle) => void;
    reject: (reason: unknown) => void;
    release: () => void;
    removeAbort?: () => void;
    cancelled?: { reason: unknown };
  }>();
  #finishExecution!: () => void;
  readonly finished = new Promise<void>(resolve => { this.#finishExecution = resolve; });
  readonly #wake: () => void;
  readonly #reserve: (bytes: number) => () => void;
  readonly #signal: AbortSignal;
  readonly #aborted: () => void;
  #issued = 0;
  #completed = 0;
  #closed = false;
  #result: CommandResult | undefined;
  #failure: { reason: unknown } | undefined;

  constructor(context: Omit<CommandContext, 'stdin' | 'stdout' | 'stderr'>, execute: InvocationContinuation,
    wake: () => void, reserve: (bytes: number) => () => void, checkpoint?: InvocationCheckpoint) {
    this.#wake = wake; this.#reserve = reserve; this.#signal = context.signal;
    this.#aborted = () => { this.#fail(context.signal.reason); };
    if (context.signal.aborted) {
      this.#closed = true; this.#aborted(); return;
    }
    context.signal.addEventListener('abort', this.#aborted, { once: true });
    const pending: PendingInvocationIO[] = [];
    if (checkpoint) {
      this.#issued = checkpoint.issued; this.#completed = checkpoint.completed;
      for (const handle of checkpoint.handles) {
        this.#handles.set(handle.id, { ...handle });
        this.#handleReleases.set(handle.id, this.#reserve(0));
      }
      for (const request of checkpoint.requests) {
        const restored = structuredClone(request);
        pending.push({ request: structuredClone(restored), result: this.#queue(restored) });
        if (this.#failure) { this.#closed = true; this.#finish(); return; }
      }
    }
    const invoked: CommandContext = { ...context, stdin: this.#read(),
      stdout: { write: bytes => this.#request({ kind: 'write', fd: 1, bytes }) },
      stderr: { write: bytes => this.#request({ kind: 'write', fd: 2, bytes }) } };
    void (async () => {
      try {
        const result = await execute(invoked, pending, [...this.#handles.keys()].map(id => this.#handle(id)));
        const exitCode = validateExitCode(result.exitCode);
        const launchFailure = result.launchFailure;
        this.#result = { exitCode, ...(launchFailure === undefined ? {} : { launchFailure }) };
      } catch (reason) {
        if (reason instanceof FsError && reason.code === 'EPIPE') this.#result = { exitCode: 141 };
        else this.#fail(reason);
      }
      finally {
        if (!this.#failure) {
          try {
            for (const id of this.#handles.keys()) {
              if (!this.#requests.some(request => request.kind === 'close' && request.handle === id)) await this.#handle(id).close();
            }
          } catch (reason) { this.#fail(reason); }
        }
        this.#closed = true; this.#finish();
      }
    })();
  }

  get requests(): readonly IORequest[] { return this.#requests; }
  get result(): CommandResult | undefined { return this.#requests.length || this.#failure ? undefined : this.#result; }
  get failure(): { reason: unknown } | undefined { return this.#failure; }

  get handles(): readonly InvocationHandleState[] { return [...this.#handles.values()]; }

  openDescriptor(fd: number, mode: InvocationHandleState['mode'], signal?: AbortSignal): Promise<InvocationHandle> {
    if (!Number.isSafeInteger(fd) || fd < 0 || !['r', 'w', 'rw'].includes(mode)) return Promise.reject(new FsError('EINVAL'));
    return this.#request({ kind: 'open', fd, mode }, signal);
  }

  /** Retire reservations after interruption; the scheduler releases the pipe endpoints. */
  releaseHandles(): InvocationHandleState[] {
    const handles = [...this.#handles.values()]; this.#handles.clear();
    for (const release of this.#handleReleases.values()) release();
    this.#handleReleases.clear(); return handles;
  }

  readDescriptor(fd: number, size: number, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (!Number.isSafeInteger(fd) || fd < 0 || !Number.isSafeInteger(size) || size < 0) return Promise.reject(new FsError('EINVAL'));
    return this.#request({ kind: 'read', fd, size }, signal);
  }

  writeDescriptor(fd: number, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(fd) || fd < 0) return Promise.reject(new FsError('EINVAL'));
    return this.#request({ kind: 'write', fd, bytes }, signal);
  }

  checkpoint(): InvocationCheckpoint {
    if (this.#failure) throw new Error('Command invocation failed');
    return { issued: this.#issued, completed: this.#completed, requests: structuredClone(this.#requests), handles: structuredClone([...this.#handles.values()]) };
  }

  matches(checkpoint: InvocationCheckpoint): boolean {
    return !this.#failure && checkpoint.completed === this.#completed && checkpoint.issued <= this.#issued &&
      JSON.stringify(checkpoint.handles) === JSON.stringify(this.handles) &&
      checkpoint.issued - checkpoint.completed === checkpoint.requests.length &&
      checkpoint.requests.every((request, index) => JSON.stringify(request) === JSON.stringify(this.#requests[index]));
  }

  begin(id: number): void {
    if (!this.#waiting.has(id) || this.#active.has(id)) throw new Error('Unknown or active command IO request');
    this.#active.add(id);
  }

  defer(id: number): void {
    if (!this.#active.delete(id)) throw new Error('Command IO request is not active');
    if (this.#failure) this.settle(id, { ok: false, reason: this.#failure.reason });
    else if (this.#waiting.get(id)?.cancelled) this.settle(id, { ok: false, reason: this.#waiting.get(id)!.cancelled!.reason });
  }

  settle(id: number, outcome: Outcome): void {
    const index = this.#requests.findIndex(request => request.id === id);
    const request = this.#requests[index], waiting = this.#waiting.get(id);
    if (!request || !waiting) throw new Error('Unknown command IO request');
    if (waiting.cancelled) outcome = { ok: false, reason: waiting.cancelled.reason };
    if (outcome.ok && request.kind === 'write' && request.offset !== request.bytes.length) throw new Error('Incomplete command write');
    this.#active.delete(id);
    this.#requests.splice(index, 1); this.#waiting.delete(id); this.#completed++;
    waiting.removeAbort?.();
    try {
      if (outcome.ok && request.kind === 'open') {
        this.#handles.set(id, { id, fd: request.fd, mode: request.mode });
        this.#handleReleases.set(id, waiting.release);
      } else waiting.release();
      if (outcome.ok && request.kind === 'close') {
        this.#handles.delete(request.handle);
        this.#handleReleases.get(request.handle)?.(); this.#handleReleases.delete(request.handle);
      }
    }
    catch (reason) { waiting.reject(reason); this.#fail(reason); return; }
    if (outcome.ok) waiting.resolve(request.kind === 'read' ? outcome.value : request.kind === 'open' ? this.#handle(id) : undefined);
    else waiting.reject(outcome.reason);
    this.#finish();
  }

  async *#read(): AsyncGenerator<Uint8Array> {
    while (true) {
      const bytes = await this.#request({ kind: 'read' });
      if (bytes === null) return;
      yield bytes;
    }
  }

  #handle(id: number): InvocationHandle {
    const handle = this.#handles.get(id)!;
    const available = (): boolean => this.#handles.has(id) && !this.#requests.some(request => request.kind === 'close' && request.handle === id);
    return { ...handle,
      read: (size, signal) => !available() || handle.mode === 'w' ? Promise.reject(new FsError('EBADF'))
        : !Number.isSafeInteger(size) || size < 0 ? Promise.reject(new FsError('EINVAL')) : this.#request({ kind: 'read', handle: id, size }, signal),
      write: (bytes, signal) => !available() || handle.mode === 'r' ? Promise.reject(new FsError('EBADF')) : this.#request({ kind: 'write', handle: id, bytes }, signal),
      close: () => this.#failure ? Promise.resolve() : !available() ? Promise.reject(new FsError('EBADF')) : this.#request({ kind: 'close', handle: id }),
    };
  }

  #request(operation: { kind: 'read'; fd?: number; handle?: number; size?: number }, signal?: AbortSignal): Promise<Uint8Array | null>;
  #request(operation: { kind: 'write'; fd?: number; handle?: number; bytes: Uint8Array } | { kind: 'close'; handle: number }, signal?: AbortSignal): Promise<void>;
  #request(operation: { kind: 'open'; fd: number; mode: InvocationHandleState['mode'] }, signal?: AbortSignal): Promise<InvocationHandle>;
  #request(operation: { kind: 'read'; fd?: number; handle?: number; size?: number } | { kind: 'write'; fd?: number; handle?: number; bytes: Uint8Array }
    | { kind: 'open'; fd: number; mode: InvocationHandleState['mode'] } | { kind: 'close'; handle: number }, signal?: AbortSignal): Promise<Uint8Array | null | void | InvocationHandle> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!this.#failure && !this.#closed && operation.kind === 'write' && byteArrayType.call(operation.bytes) !== 'Uint8Array') {
      this.#fail(new TypeError('Command output must be a Uint8Array'));
    }
    const id = this.#issued;
    if (!this.#failure && !this.#closed) this.#issued++;
    return this.#queue(operation.kind !== 'write' ? { id, ...operation }
      : { id, ...operation, offset: 0, charged: false }, signal);
  }

  #queue(operation: IORequest | (Omit<Extract<IORequest, { kind: 'write' }>, 'bytes'> & { bytes: Uint8Array }), signal?: AbortSignal): Promise<Uint8Array | null | void | InvocationHandle> {
    let resolve!: (value: Uint8Array | null | void | InvocationHandle) => void, reject!: (reason: unknown) => void;
    const promise = new Promise<Uint8Array | null | void | InvocationHandle>((done, failed) => { resolve = done; reject = failed; });
    // Retain the rejection for callers even when a handler neglects to await its IO.
    void promise.catch(() => {});
    if (this.#failure || this.#closed) {
      reject(this.#failure ? this.#failure.reason : new Error('Command IO is closed'));
      return promise;
    }
    let release = (): void => {};
    try {
      const bytes = operation.kind === 'write' ? operation.bytes : null;
      if (bytes !== null && !Array.isArray(bytes) && byteArrayType.call(bytes) !== 'Uint8Array') throw new TypeError('Command output must be a Uint8Array');
      const size = bytes === null ? 0 : Array.isArray(bytes) ? bytes.length : byteArrayLength.call(bytes) as number;
      // Closing uses its handle's reservation, so a full budget never prevents release.
      if (operation.kind !== 'close') release = this.#reserve(size);
      const id = operation.id;
      const request: IORequest = operation.kind !== 'write' ? { ...operation }
        : { ...operation, bytes: Array.from(Array.isArray(operation.bytes) ? operation.bytes : Uint8Array.prototype.values.call(operation.bytes)) };
      this.#requests.push(request); this.#waiting.set(id, { resolve, reject, release });
      if (signal) {
        const abort = (): void => {
          const waiting = this.#waiting.get(id);
          if (!waiting) return;
          if (this.#active.has(id)) waiting.cancelled = { reason: signal.reason };
          else this.settle(id, { ok: false, reason: signal.reason });
          this.#wake();
        };
        this.#waiting.get(id)!.removeAbort = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }
    } catch (reason) {
      try { release(); } catch (cleanup) { reason = new AggregateError([reason, cleanup], 'Command admission and cleanup failed'); }
      reject(reason); this.#fail(reason);
    }
    this.#wake();
    return promise;
  }

  #finish(): void {
    if (this.#closed && this.#requests.length === 0) {
      this.#signal.removeEventListener('abort', this.#aborted);
      this.#finishExecution();
    }
    this.#wake();
  }

  #fail(reason: unknown): void {
    if (this.#failure) return;
    this.#failure = { reason };
    const errors = [reason];
    for (const [id, waiting] of this.#waiting) {
      if (this.#active.has(id)) continue;
      waiting.removeAbort?.();
      waiting.reject(reason);
      try { waiting.release(); } catch (cleanup) { errors.push(cleanup); }
      this.#waiting.delete(id);
    }
    for (let index = this.#requests.length - 1; index >= 0; index--) if (!this.#active.has(this.#requests[index]!.id)) this.#requests.splice(index, 1);
    if (errors.length > 1) this.#failure.reason = new AggregateError(errors, 'Command and cleanup failed');
    this.#finish();
  }
}
