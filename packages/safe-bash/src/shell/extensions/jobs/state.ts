export type JobOutcome = Readonly<{ kind: "status"; status: number } | { kind: "failure"; reason: unknown }>;
export type JobCleanup = () => void | Promise<void>;

export interface JobTaskContext {
  readonly signal: AbortSignal;
  registerCleanup(cleanup: JobCleanup): void;
}

export interface PreparedJob {
  run(): number | Promise<number>;
}

export interface JobHandle {
  readonly jobId: number;
  readonly completion: Promise<JobOutcome>;
}

export type JobTarget = Readonly<{ handle: JobHandle } | { jobId: number }>;
export interface JobWaitOptions { readonly signal?: AbortSignal }
export interface JobWaitResult {
  readonly outcome: JobOutcome;
  readonly handle?: JobHandle;
  readonly unknown: readonly JobTarget[];
}

export interface JobSnapshot {
  readonly handle: JobHandle;
  readonly listed: boolean;
  readonly notified: boolean;
  readonly nohup: boolean;
  readonly residency: "active-unnotified" | "active-notified" | "saved";
  readonly state: "preparing" | "running" | "done";
  readonly outcome?: JobOutcome;
}

/** Quotas are unlimited when omitted or explicitly set to positive Infinity. */
export interface JobStateOptions {
  readonly maxJobs?: number;
  readonly maxWaiters?: number;
  readonly maxCleanupsPerJob?: number;
  readonly signal?: AbortSignal;
  readonly registerCleanup?: (cleanup: () => Promise<void>) => void;
}

export interface JobState {
  readonly listingVersion: number;
  start(prepare: (context: JobTaskContext) => PreparedJob | Promise<PreparedJob>, listed?: boolean): Promise<JobHandle>;
  snapshot(listedOnly?: boolean): readonly JobSnapshot[];
  listedJob(jobId: number): JobHandle | undefined;
  retireNotified(): void;
  isActive(handle: JobHandle): boolean;
  savedStatus(handle: JobHandle): number | undefined;
  disown(handle: JobHandle, nohupOnly?: boolean): boolean;
  signal(handle: JobHandle, signal: number): boolean;
  wait(targets?: readonly JobTarget[], options?: JobWaitOptions): Promise<JobWaitResult>;
  waitNext(targets?: readonly JobTarget[], options?: JobWaitOptions): Promise<JobWaitResult>;
  finish(): Promise<void>;
  close(reason?: unknown): Promise<void>;
}

interface JobRecord {
  readonly handle: JobHandle;
  readonly order: number;
  readyIndex: number;
  readonly controller: AbortController;
  readonly cleanups: JobCleanup[];
  readonly cleanupFailures: unknown[];
  readonly complete: (outcome: JobOutcome) => void;
  listed: boolean;
  notified: boolean;
  saved: boolean;
  disowned: boolean;
  nohup: boolean;
  state: JobSnapshot["state"];
  outcome?: JobOutcome;
  terminationStatus?: number;
  cleaning?: Promise<void>;
}

interface JobLimits {
  readonly maxJobs: number;
  readonly maxWaiters: number;
  readonly maxCleanupsPerJob: number;
}

class JobRegistry implements JobState {
  listingVersion = 0;
  readonly #pendingRetirement = new Set<JobRecord>();
  readonly #records = new Map<JobHandle, JobRecord>();
  readonly #jobs = new Map<number, JobRecord>();
  readonly #occupied = new Map<number, JobRecord>();
  #highestOccupied = 0;
  readonly #ready: JobRecord[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #owner: AbortSignal | undefined;
  readonly #abortOwner: () => void;
  #accepting = true;
  #cancelling = false;
  #finished = false;
  #waiters = 0;
  #terminal: Promise<void> | undefined;
  #latest: JobHandle | undefined;
  #order = 0;

  constructor(readonly limits: JobLimits, options: JobStateOptions) {
    this.#owner = options.signal;
    this.#abortOwner = () => { void this.close(this.#owner!.reason).catch(() => {}); };
    options.registerCleanup?.(() => this.#terminal ?? this.close());
    if (this.#owner?.aborted) this.#abortOwner();
    else this.#owner?.addEventListener("abort", this.#abortOwner, { once: true });
  }

  async start(prepare: (context: JobTaskContext) => PreparedJob | Promise<PreparedJob>, listed = true): Promise<JobHandle> {
    this.#owner?.throwIfAborted();
    if (!this.#accepting) throw new Error("job state is closed to admission");
    if (typeof prepare !== "function") throw new TypeError("job preparation must be a function");
    if (this.#records.size >= this.limits.maxJobs) throw new Error("job limit exceeded: maxJobs");
    const jobId = this.#highestOccupied + 1;
    if (!Number.isSafeInteger(jobId)) throw new Error("job ID exhausted");
    let complete!: (outcome: JobOutcome) => void;
    const completion = new Promise<JobOutcome>(resolve => { complete = resolve; });
    const handle = Object.freeze({ jobId, completion });
    const record: JobRecord = {
      order: this.#order++, readyIndex: -1,
      handle, complete, controller: new AbortController(), cleanups: [], cleanupFailures: [],
      listed: false, notified: false, saved: false, disowned: false, nohup: false, state: "preparing",
    };
    this.#records.set(handle, record);
    this.#occupied.set(jobId, record);
    this.#highestOccupied = jobId;
    this.#notify();
    const context: JobTaskContext = Object.freeze({
      signal: record.controller.signal,
      registerCleanup: (cleanup: JobCleanup): void => {
        if (record.cleaning || record.controller.signal.aborted || record.state === "done") throw new Error("job cleanup admission is closed");
        if (typeof cleanup !== "function") throw new TypeError("job cleanup must be a function");
        if (record.cleanups.length >= this.limits.maxCleanupsPerJob) throw new Error("job limit exceeded: maxCleanupsPerJob");
        record.cleanups.push(cleanup);
      },
    });
    let run: (() => number | Promise<number>) | undefined;
    let failure: { reason: unknown } | undefined;
    try {
      const prepared = await prepare(context);
      if (!record.controller.signal.aborted) {
        const runner = prepared?.run;
        if (typeof runner !== "function") throw new TypeError("job preparation must return a runner");
        run = () => Reflect.apply(runner, prepared, []);
      }
    } catch (reason) { failure = { reason }; }
    if (failure || record.controller.signal.aborted) {
      await this.#settle(record, failure);
      this.#forget(record);
      throw (record.outcome as Extract<JobOutcome, { kind: "failure" }>).reason;
    }
    this.retireNotified();
    record.listed = listed;
    this.#latest = handle;
    if (listed) {
      this.#jobs.set(jobId, record);
      this.listingVersion++;
    }
    this.#notify();
    queueMicrotask(() => { void this.#execute(record, run!); });
    return handle;
  }

  async #execute(record: JobRecord, run: () => number | Promise<number>): Promise<void> {
    let result = 0;
    let failure: { reason: unknown } | undefined;
    if (!record.controller.signal.aborted) {
      record.state = "running";
      if (!record.listed) this.#releaseId(record);
      this.#notify();
      try {
        result = await run();
        if (!Number.isInteger(result) || result < 0 || result > 255) throw new TypeError("job exit status must be an integer from 0 to 255");
      } catch (reason) { failure = { reason }; }
    }
    await this.#settle(record, failure, result);
  }

  #clean(record: JobRecord): Promise<void> {
    if (!record.cleaning) {
      record.cleaning = Promise.resolve().then(async () => {
        const results = await Promise.allSettled(record.cleanups.map(async cleanup => cleanup()));
        for (const result of results) if (result.status === "rejected") record.cleanupFailures.push(result.reason);
        record.cleanups.length = 0;
      });
    }
    return record.cleaning;
  }

  async #settle(record: JobRecord, failure?: { reason: unknown }, result = 0): Promise<void> {
    await this.#clean(record);
    let outcome: JobOutcome;
    if (this.#owner?.aborted) outcome = { kind: "failure", reason: this.#owner.reason };
    else if (record.terminationStatus !== undefined && (!failure || failure.reason === record.controller.signal.reason)) {
      outcome = record.cleanupFailures.length
        ? { kind: "failure", reason: record.cleanupFailures[0] }
        : { kind: "status", status: record.terminationStatus };
    }
    else if (failure) outcome = { kind: "failure", reason: failure.reason };
    else if (record.controller.signal.aborted) outcome = { kind: "failure", reason: record.controller.signal.reason };
    else if (record.cleanupFailures.length) outcome = { kind: "failure", reason: record.cleanupFailures[0] };
    else outcome = { kind: "status", status: result };
    record.outcome = Object.freeze(outcome);
    record.state = "done";
    if (!record.listed) this.#releaseId(record);
    if (!record.saved && !record.notified) {
      const index = this.#ready.length;
      this.#ready.push(record);
      this.#placeReady(record, index);
    }
    record.complete(record.outcome);
    // Failed jobs remain owned so finish/close can propagate their errors.
    if (record.disowned && record.outcome.kind === "status") this.#forget(record);
    else this.#notify();
  }

  #before(first: JobRecord, second: JobRecord): boolean {
    return first.handle.jobId < second.handle.jobId || first.handle.jobId === second.handle.jobId && first.order < second.order;
  }

  // Keep completed, unnotified jobs in a min-heap. An index on each record
  // lets ordinary waits and disown remove entries without retaining stale jobs.
  #placeReady(record: JobRecord, index: number): void {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      const entry = this.#ready[parent]!;
      if (!this.#before(record, entry)) break;
      this.#ready[index] = entry;
      entry.readyIndex = index;
      index = parent;
    }
    for (;;) {
      let child = index * 2 + 1;
      if (child >= this.#ready.length) break;
      if (child + 1 < this.#ready.length && this.#before(this.#ready[child + 1]!, this.#ready[child]!)) child++;
      const entry = this.#ready[child]!;
      if (!this.#before(entry, record)) break;
      this.#ready[index] = entry;
      entry.readyIndex = index;
      index = child;
    }
    this.#ready[index] = record;
    record.readyIndex = index;
  }

  #removeReady(record: JobRecord): void {
    const index = record.readyIndex;
    if (index < 0) return;
    const last = this.#ready.pop()!;
    if (index < this.#ready.length) this.#placeReady(last, index);
    record.readyIndex = -1;
  }

  #releaseId(record: JobRecord): void {
    const jobId = record.handle.jobId;
    // Saved and unlisted handles can outlive reuse of their job number.
    if (this.#occupied.get(jobId) !== record) return;
    this.#occupied.delete(jobId);
    while (this.#highestOccupied > 0 && !this.#occupied.has(this.#highestOccupied)) this.#highestOccupied--;
  }

  #unlist(record: JobRecord): void {
    if (record.listed) this.listingVersion++;
    record.listed = false;
    if (record.state !== "preparing") this.#releaseId(record);
    if (this.#jobs.get(record.handle.jobId) === record) this.#jobs.delete(record.handle.jobId);
  }

  #forget(record: JobRecord): void {
    this.#pendingRetirement.delete(record);
    this.#removeReady(record);
    this.#unlist(record);
    this.#records.delete(record.handle);
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  snapshot(listedOnly = false): readonly JobSnapshot[] {
    const records = listedOnly ? this.#jobs : this.#records;
    return Object.freeze([...records.values()].map(record => Object.freeze({
      handle: record.handle, listed: record.listed, notified: record.notified, nohup: record.nohup, state: record.state,
      residency: record.saved ? "saved" as const : record.notified ? "active-notified" as const : "active-unnotified" as const,
      ...(record.outcome === undefined ? {} : { outcome: record.outcome }),
    })));
  }

  listedJob(jobId: number): JobHandle | undefined {
    return this.#jobs.get(jobId)?.handle;
  }

  #canRetire(record: JobRecord): boolean {
    return !record.saved && record.state === "done" && record.notified && record.outcome?.kind === "status";
  }

  retireNotified(): void {
    if (!this.#pendingRetirement.size) return;
    let changed = false;
    for (const record of this.#pendingRetirement) {
      if (this.#canRetire(record)) {
        record.saved = true;
        this.#unlist(record);
        changed = true;
      }
    }
    this.#pendingRetirement.clear();
    if (changed) this.#notify();
  }

  isActive(handle: JobHandle): boolean {
    const record = this.#records.get(handle);
    return record !== undefined && !record.saved;
  }

  savedStatus(handle: JobHandle): number | undefined {
    const record = this.#records.get(handle);
    return record?.saved && record.outcome?.kind === "status" ? record.outcome.status : undefined;
  }

  disown(handle: JobHandle, nohupOnly = false): boolean {
    const record = this.#records.get(handle);
    if (!record || !record.listed) return false;
    record.nohup = true;
    if (!nohupOnly) {
      this.#removeReady(record);
      this.#unlist(record);
      record.disowned = true;
      record.saved = true;
    }
    if (record.disowned && record.outcome?.kind === "status") this.#forget(record);
    else this.#notify();
    return true;
  }

  signal(handle: JobHandle, signal: number): boolean {
    if (!Number.isInteger(signal) || signal < 0 || signal > 31) throw new TypeError("invalid job signal");
    const record = this.#records.get(handle);
    if (!record || record.state === "done") return false;
    if (signal !== 0) {
      record.terminationStatus ??= 128 + signal;
      record.controller.abort(new Error(`Job terminated by signal ${signal}`));
    }
    return true;
  }

  #targets(targets: readonly JobTarget[] | undefined): readonly JobTarget[] | undefined {
    if (targets === undefined) return undefined;
    if (!Array.isArray(targets)) throw new TypeError("job targets must be an array");
    if (targets.length === 0) return undefined;
    if (targets.length > this.limits.maxJobs) throw new Error("job target limit exceeded");
    const selected: JobTarget[] = [];
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      if (!target || typeof target !== "object" || Reflect.ownKeys(target).length !== 1) throw new TypeError("invalid job target");
      if ("jobId" in target && Number.isSafeInteger(target.jobId) && target.jobId > 0) selected.push(Object.freeze({ jobId: target.jobId }));
      else if ("handle" in target && target.handle && typeof target.handle === "object") selected.push(Object.freeze({ handle: target.handle }));
      else throw new TypeError("invalid job target");
    }
    return selected;
  }

  #lookup(target: JobTarget): JobRecord | undefined {
    const record = "handle" in target ? this.#records.get(target.handle) : this.#jobs.get(target.jobId);
    return record?.disowned ? undefined : record;
  }

  #waitSignal(options: JobWaitOptions): AbortSignal | undefined {
    if (!options || typeof options !== "object" || Reflect.ownKeys(options).some(key => key !== "signal")) throw new TypeError("invalid job wait options");
    if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError("invalid job wait signal");
    options.signal?.throwIfAborted();
    return options.signal;
  }

  #changed(signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => { this.#listeners.delete(changed); signal?.removeEventListener("abort", aborted); };
      const changed = () => { cleanup(); resolve(); };
      const aborted = () => { cleanup(); reject(signal!.reason); };
      this.#listeners.add(changed);
      if (signal?.aborted) aborted();
      else signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  async wait(targets?: readonly JobTarget[], options: JobWaitOptions = {}): Promise<JobWaitResult> {
    const selected = this.#targets(targets);
    const signal = this.#waitSignal(options);
    if (this.#waiters >= this.limits.maxWaiters) throw new Error("job limit exceeded: maxWaiters");
    this.#waiters++;
    const unknown: JobTarget[] = [];
    let outcome: JobOutcome = Object.freeze({ kind: "status", status: 0 });
    let failure: JobOutcome | undefined;
    try {
      if (selected === undefined) {
        const records = [...this.#records.values()].filter(record => !record.disowned);
        const activelyWaited = new Set<JobRecord>();
        for (const record of records) {
          if (record.state !== "done") activelyWaited.add(record);
          while (record.state !== "done") { signal?.throwIfAborted(); await this.#changed(signal); }
          if (record.outcome!.kind === "failure") failure ??= record.outcome;
        }
        signal?.throwIfAborted();
        for (const record of records) {
          // Bash keeps the latest unnotified child only if wait did not have
          // to join it. Keep it in the registry so quotas still account for it.
          if (record.handle === this.#latest && !record.notified && !record.saved
            && !activelyWaited.has(record) && record.outcome?.kind === "status") continue;
          this.#forget(record);
        }
      } else for (const target of selected) {
        signal?.throwIfAborted();
        const record = this.#lookup(target);
        if (!record) {
          unknown.push(target);
          outcome = Object.freeze({ kind: "status", status: 127 });
          continue;
        }
        while (record.state !== "done") { signal?.throwIfAborted(); await this.#changed(signal); }
        signal?.throwIfAborted();
        if (!record.saved) this.retireNotified();
        record.notified = true;
        if (this.#canRetire(record)) {
          if (this.#records.has(record.handle)) this.#pendingRetirement.add(record);
          this.#releaseId(record);
        }
        this.#removeReady(record);
        if ("handle" in target) this.#unlist(record);
        outcome = record.outcome!;
        if (outcome.kind === "failure") failure ??= outcome;
        this.#notify();
      }
      return Object.freeze({ outcome: failure ?? outcome, unknown: Object.freeze(unknown) });
    } finally { this.#waiters--; }
  }

  async waitNext(targets?: readonly JobTarget[], options: JobWaitOptions = {}): Promise<JobWaitResult> {
    const selected = this.#targets(targets);
    const signal = this.#waitSignal(options);
    if (this.#waiters >= this.limits.maxWaiters) throw new Error("job limit exceeded: maxWaiters");
    this.#waiters++;
    const unknown: JobTarget[] = [];
    let records = selected === undefined ? undefined : new Set<JobRecord>();
    if (selected) for (const target of selected) {
      const record = this.#lookup(target);
      if (!record || record.saved) unknown.push(target);
      else records!.add(record);
    }
    try {
      for (;;) {
        signal?.throwIfAborted();
        let ready = records === undefined ? this.#ready[0] : undefined;
        let eligible = false;
        if (!ready) {
          // Capture the pool only when waiting for a future completion. Jobs
          // admitted after this wait began must not become candidates.
          records ??= new Set(this.#records.values());
          for (const record of records) {
            if (record.saved || record.notified) continue;
            eligible = true;
            if (record.state === "done" && (!ready || record.handle.jobId < ready.handle.jobId)) ready = record;
          }
        }
        if (ready) {
          this.#removeReady(ready);
          ready.notified = true;
          ready.saved = ready.outcome!.kind === "status";
          this.#unlist(ready);
          this.#notify();
          return Object.freeze({ outcome: ready.outcome!, handle: ready.handle, unknown: Object.freeze(unknown) });
        }
        if (!eligible) return Object.freeze({ outcome: Object.freeze({ kind: "status", status: 127 }), unknown: Object.freeze(unknown) });
        await this.#changed(signal);
      }
    } finally { this.#waiters--; }
  }

  finish(): Promise<void> {
    this.#accepting = false;
    return this.#drain();
  }

  close(reason: unknown = new Error("job state closed")): Promise<void> {
    this.#accepting = false;
    if (!this.#finished && !this.#cancelling) {
      this.#cancelling = true;
      for (const record of this.#records.values()) if (record.state !== "done") {
        record.controller.abort(reason);
        void this.#clean(record);
      }
    }
    return this.#drain();
  }

  #drain(): Promise<void> {
    if (!this.#terminal) {
      const records = [...this.#records.values()];
      this.#terminal = (async () => {
        try {
          await Promise.all(records.map(record => record.handle.completion));
          if (!this.#cancelling) {
            const failure = records.find(record => record.outcome?.kind === "failure");
            if (failure?.outcome?.kind === "failure") throw failure.outcome.reason;
          }
          const errors = records.flatMap(record => record.cleanupFailures);
          if (errors.length) throw new AggregateError(errors, "job cleanup failed");
        } finally {
          this.#finished = true;
          this.#owner?.removeEventListener("abort", this.#abortOwner);
        }
      })();
      void this.#terminal.catch(() => {});
    }
    return this.#terminal;
  }
}

export function createJobState(options: JobStateOptions = {}): JobState {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("invalid job options");
  const limits = { maxJobs: Infinity, maxWaiters: Infinity, maxCleanupsPerJob: Infinity };
  for (const key of Reflect.ownKeys(options)) {
    if (key === "signal" || key === "registerCleanup") continue;
    if (typeof key !== "string" || !Object.hasOwn(limits, key)) throw new TypeError("unknown job option");
    const name = key as keyof JobLimits;
    const value = options[name];
    if (value === undefined) continue;
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new TypeError(`invalid job limit: ${key}`);
    limits[name] = value;
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError("invalid job owner signal");
  if (options.registerCleanup !== undefined && typeof options.registerCleanup !== "function") throw new TypeError("invalid job owner cleanup registration");
  return new JobRegistry(Object.freeze(limits), options);
}
