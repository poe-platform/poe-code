export type ChildOutcome = Readonly<{kind:'status'; status:number} | {kind:'failure'; reason:unknown}>;
export type ChildCleanup = () => void | Promise<void>;
export interface ChildTaskContext {
  readonly signal: AbortSignal;
  registerCleanup(cleanup: ChildCleanup): void;
}
export interface PreparedChild { run(): number | Promise<number> }

/** Invocation-owned execution. Numbering, wait selection and signal conventions belong to callers. */
export class VirtualChild {
  readonly controller = new AbortController();
  readonly cleanupFailures: unknown[] = [];
  readonly completion: Promise<ChildOutcome>;
  state: 'preparing' | 'running' | 'done' = 'preparing';
  outcome?: ChildOutcome;
  #complete!: (outcome: ChildOutcome) => void;
  #cleanups: ChildCleanup[] = [];
  #cleaning?: Promise<void>;
  #runner: (() => number | Promise<number>) | undefined;
  #prepared = false;
  #started = false;
  #terminationStatus: number | undefined;

  constructor(readonly options: {readonly signal?: AbortSignal; readonly maxCleanups?: number} = {}) {
    this.completion = new Promise(resolve => { this.#complete = resolve; });
  }

  async prepare(prepare: (context: ChildTaskContext) => PreparedChild | Promise<PreparedChild>): Promise<void> {
    if (this.#prepared) throw new Error('child already prepared');
    this.#prepared = true;
    let failure: {reason:unknown} | undefined;
    try {
      const prepared = await prepare(Object.freeze({
        signal: this.controller.signal,
        registerCleanup: (cleanup: ChildCleanup) => {
          if (this.#cleaning || this.controller.signal.aborted || this.state === 'done') throw new Error('child cleanup admission is closed');
          if (typeof cleanup !== 'function') throw new TypeError('child cleanup must be a function');
          if (this.#cleanups.length >= (this.options.maxCleanups ?? Infinity)) throw new Error('child cleanup limit exceeded');
          this.#cleanups.push(cleanup);
        },
      }));
      if (!this.controller.signal.aborted) {
        const runner = prepared?.run;
        if (typeof runner !== 'function') throw new TypeError('child preparation must return a runner');
        this.#runner = () => Reflect.apply(runner, prepared, []);
      }
    } catch (reason) { failure = {reason}; }
    if (failure || this.controller.signal.aborted) {
      await this.#settle(failure);
      throw (this.outcome as Extract<ChildOutcome, {kind:'failure'}>).reason;
    }
  }

  start(): void {
    if (!this.#runner || this.#started || this.state === 'done') throw new Error('child is not ready to start');
    this.#started = true;
    queueMicrotask(() => { void this.#execute(); });
  }

  async #execute(): Promise<void> {
    let result = 0;
    let failure: {reason:unknown} | undefined;
    if (!this.controller.signal.aborted) {
      this.state = 'running';
      try {
        result = await this.#runner!();
        if (!Number.isInteger(result) || result < 0 || result > 255) throw new TypeError('child exit status must be an integer from 0 to 255');
      } catch (reason) { failure = {reason}; }
    }
    this.#runner = undefined;
    await this.#settle(failure, result);
  }

  cancel(reason: unknown, status?: number): void {
    if (this.state === 'done') return;
    this.#terminationStatus ??= status;
    this.controller.abort(reason);
  }

  clean(): Promise<void> {
    return this.#cleaning ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled(this.#cleanups.map(async cleanup => cleanup()));
      for (const result of results) if (result.status === 'rejected') this.cleanupFailures.push(result.reason);
      this.#cleanups.length = 0;
    });
  }

  async #settle(failure?: {reason:unknown}, result = 0): Promise<void> {
    await this.clean();
    let outcome: ChildOutcome;
    if (this.options.signal?.aborted) outcome = {kind:'failure', reason:this.options.signal.reason};
    else if (this.#terminationStatus !== undefined && (!failure || failure.reason === this.controller.signal.reason)) {
      outcome = this.cleanupFailures.length ? {kind:'failure', reason:this.cleanupFailures[0]} : {kind:'status', status:this.#terminationStatus};
    } else if (failure) outcome = {kind:'failure', reason:failure.reason};
    else if (this.controller.signal.aborted) outcome = {kind:'failure', reason:this.controller.signal.reason};
    else if (this.cleanupFailures.length) outcome = {kind:'failure', reason:this.cleanupFailures[0]};
    else outcome = {kind:'status', status:result};
    this.outcome = Object.freeze(outcome);
    this.state = 'done';
    this.#complete(this.outcome);
  }
}
