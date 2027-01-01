import { AsyncLocalStorage } from "#safe-js-platform";
import { yieldToHost } from "#safe-js-platform";
import { SandboxError, type Budget } from "./budget.js";

export type ExecutionControl = {
  readonly executionState: "running" | "pausing" | "paused" | "finished";
  pause(): Promise<void>;
  resume(): void;
};

type PauseRequest = {
  acknowledged: boolean;
  acknowledgement: Promise<void>;
  acknowledge(): void;
  reject(reason: unknown): void;
  continuation: Promise<void>;
  resume(): void;
  interrupt(reason: unknown): void;
};

type ExecutionJob = {
  queue: SandboxJobQueue;
  ownsExecution: boolean;
  attribution?: ReadonlyMap<object, object | undefined>;
  prefixParent?: ExecutionJob;
  keptTargets?: Map<Budget, Set<object | symbol>>;
  keptTargetsSnapshot?: Array<object | symbol>;
};

let activeJob: AsyncLocalStorage<ExecutionJob> | undefined;
let activeAttribution: AsyncLocalStorage<{
  job: ExecutionJob | undefined;
  values: ReadonlyMap<object, object | undefined> | undefined;
}> | undefined;

function currentJobAttribution(): ReadonlyMap<object, object | undefined> | undefined {
  const job = activeJob?.getStore();
  const scoped = activeAttribution?.getStore();
  return scoped !== undefined && scoped.job === job
    ? scoped.values
    : job?.attribution ?? scoped?.values;
}

export function getJobAttribution(key: object): object | undefined {
  return currentJobAttribution()?.get(key);
}

export function withJobAttribution<Result>(key: object, value: object | undefined, task: () => Result): Result {
  const values = new Map(currentJobAttribution());
  values.set(key, value);
  return (activeAttribution ??= new AsyncLocalStorage()).run({ job: activeJob?.getStore(), values }, task);
}

export function captureJobAttribution(): <Result>(task: () => Result) => Result {
  const values = currentJobAttribution();
  return task => (activeAttribution ??= new AsyncLocalStorage()).run({ job: activeJob?.getStore(), values }, task);
}

export class SandboxJobQueue {
  private running = false;
  private pending: Array<() => void> = [];
  private ready: Array<() => void> = [];
  private readonly idle: Array<() => void> = [];
  private readonly unsettled = new Set<Promise<unknown>>();
  private readonly synchronousPrefixes = new Set<Promise<unknown>>();
  private generation = 0;
  private controlled = false;
  private nodesUntilHostTurn = 4096;
  private lastHostTurn = Date.now();
  private pauseRequest?: PauseRequest;
  private finished = false;
  private interruption?: { reason: unknown };
  private detachSignal?: () => void;
  private failureCheckpointRequested = false;
  onFailureCheckpoint?: () => void;

  get executionState(): ExecutionControl["executionState"] {
    return this.finished
      ? "finished"
      : this.pauseRequest === undefined
        ? "running"
        : this.pauseRequest.acknowledged
          ? "paused"
          : "pausing";
  }

  enableControl(signal?: AbortSignal): void {
    this.controlled = true;
    if (signal === undefined) return;
    const abort = () => this.interrupt(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    this.detachSignal = () => signal.removeEventListener("abort", abort);
    if (signal.aborted) abort();
  }

  pause(): Promise<void> {
    if (this.finished) return Promise.reject(new Error("Execution is finished."));
    if (this.interruption !== undefined) return Promise.reject(this.interruption.reason);
    let owner = activeJob?.getStore();
    while (owner !== undefined && !owner.ownsExecution) owner = owner.prefixParent;
    if (owner?.queue === this) return Promise.reject(new SandboxError("reentry"));
    if (this.pauseRequest !== undefined) return this.pauseRequest.acknowledgement;
    let acknowledge!: () => void;
    let reject!: (reason: unknown) => void;
    let resume!: () => void;
    let interrupt!: (reason: unknown) => void;
    const acknowledgement = new Promise<void>((resolve, fail) => {
      acknowledge = resolve;
      reject = fail;
    });
    const continuation = new Promise<void>((resolve, fail) => {
      resume = resolve;
      interrupt = fail;
    });
    void continuation.catch(() => undefined);
    this.pauseRequest = {
      acknowledged: false,
      acknowledgement,
      acknowledge,
      reject,
      continuation,
      resume,
      interrupt
    };
    if (!this.running) this.advance();
    return acknowledgement;
  }

  resume(): void {
    if (this.finished) throw new Error("Execution is finished.");
    const request = this.pauseRequest;
    if (request === undefined) return;
    if (!request.acknowledged) throw new Error("Wait for pause acknowledgement before resuming.");
    this.pauseRequest = undefined;
    request.resume();
    this.advance();
  }

  interrupt(reason: unknown): void {
    this.interruption ??= { reason };
    const request = this.pauseRequest;
    this.pauseRequest = undefined;
    request?.reject(reason);
    request?.interrupt(reason);
    this.advance();
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.controlled = false;
    this.detachSignal?.();
    this.detachSignal = undefined;
    this.interrupt(new Error("Execution is finished."));
  }

  static get pauseRequested(): boolean {
    const queue = activeJob?.getStore()?.queue;
    return queue?.pauseRequest !== undefined || queue?.failureCheckpointRequested === true;
  }

  static requestFailureCheckpoint(): void {
    const queue = activeJob?.getStore()?.queue;
    if (queue?.onFailureCheckpoint !== undefined) queue.failureCheckpointRequested = true;
  }

  static checkpoint(canPause = true): Promise<void> | undefined {
    const queue = activeJob?.getStore()?.queue;
    if (queue === undefined || !queue.controlled) return;
    if (canPause && queue.failureCheckpointRequested) {
      queue.failureCheckpointRequested = false;
      queue.onFailureCheckpoint?.();
    }
    if (canPause && queue.pauseRequest !== undefined) {
      queue.pauseRequest.acknowledged = true;
      queue.pauseRequest.acknowledge();
      return queue.pauseRequest.continuation;
    }
    // Full data reconciliation can make a single node expensive. Keep the
    // current job's ownership while giving host timers and cancellation a turn.
    if (--queue.nodesUntilHostTurn > 0 && Date.now() - queue.lastHostTurn < 16) return;
    queue.nodesUntilHostTurn = 4096;
    return yieldToHost().then(() => {
      queue.lastHostTurn = Date.now();
      if (!canPause || queue.pauseRequest === undefined) return;
      queue.pauseRequest.acknowledged = true;
      queue.pauseRequest.acknowledge();
      return queue.pauseRequest.continuation;
    });
  }

  bind<T>(task: () => T): T {
    return (activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run({queue: this, ownsExecution: false, attribution: currentJobAttribution()}, task);
  }

  acquire(job: ExecutionJob): Promise<void> {
    return new Promise((resolve) => {
      this.pending.push(() => {
        this.running = true;
        this.generation += 1;
        job.ownsExecution = true;
        resolve();
      });
      this.advance();
    });
  }

  release(job: ExecutionJob): void {
    job.prefixParent = undefined;
    if (!job.ownsExecution) return;
    for (const budget of job.keptTargets?.keys() ?? []) budget.setRetainedValues(job, undefined);
    job.keptTargets = undefined;
    job.keptTargetsSnapshot = undefined;
    job.ownsExecution = false;
    this.running = false;
    this.advance();
  }

  run<T>(task: () => T | Promise<T>): Promise<T> {
    if (this.finished) return Promise.reject(this.interruption?.reason ?? new Error("Execution is finished."));
    const context = AsyncLocalStorage.snapshot();
    return this.track((async () => {
      const job = { queue: this, ownsExecution: false, attribution: currentJobAttribution() };
      await this.acquire(job);
      return context(() => (activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run(job, async () => {
        try {
          return await task();
        } finally {
          this.release(job);
        }
      }));
    })());
  }

  track<T>(pending: Promise<T>): Promise<T> {
    this.unsettled.add(pending);
    void pending.then(
      () => { this.unsettled.delete(pending); },
      () => { this.unsettled.delete(pending); }
    );
    return pending;
  }

  async settle(): Promise<void> {
    while (this.unsettled.size > 0) await Promise.allSettled([...this.unsettled]);
  }

  async drain(): Promise<void> {
    let idleTurns = 0;
    while (idleTurns < 20) {
      const generation = this.generation;
      if (this.running || this.pending.length > 0 || this.ready.length > 0)
        await new Promise<void>((resolve) => this.idle.push(resolve));
      if (this.synchronousPrefixes.size > 0) await Promise.allSettled([...this.synchronousPrefixes]);
      await Promise.resolve();
      idleTurns = generation === this.generation ? idleTurns + 1 : 0;
    }
  }

  static trackSynchronousPrefix(pending: Promise<unknown>): void {
    const queue = activeJob?.getStore()?.queue;
    if (queue === undefined) return;
    queue.synchronousPrefixes.add(pending);
    const release = () => {queue.synchronousPrefixes.delete(pending); queue.generation++;};
    void pending.then(release, release);
  }

  private advance(): void {
    if (this.running) return;
    if (this.pauseRequest !== undefined) {
      this.pauseRequest.acknowledged = true;
      this.pauseRequest.acknowledge();
      if (this.pending.length === 0 && this.ready.length === 0)
        for (const resolve of this.idle.splice(0)) resolve();
      return;
    }
    if (this.ready.length === 0 && this.pending.length > 0) {
      const empty = this.ready;
      this.ready = this.pending.reverse();
      this.pending = empty;
    }
    const next = this.ready.pop();
    if (next !== undefined) {
      next();
    } else {
      for (const resolve of this.idle.splice(0)) resolve();
    }
  }
}

export function attachExecutionControl<T extends object>(
  target: T,
  queue: SandboxJobQueue,
  signal?: AbortSignal
): T & ExecutionControl {
  queue.enableControl(signal);
  return Object.defineProperties(target, {
    executionState: { get: () => queue.executionState },
    pause: { value: queue.pause.bind(queue) },
    resume: { value: queue.resume.bind(queue) }
  }) as T & ExecutionControl;
}

export function runPromiseJob<T>(task: () => T | Promise<T>): Promise<T> {
  const job = activeJob?.getStore();
  return job === undefined ? Promise.resolve().then(task) : job.queue.run(task);
}

// Native notifications do not inherit the guest invocation's async context.
// Capture ownership when registering, not when a later notice arrives.
export function captureJobScheduler(): <T>(task: () => T | Promise<T>) => Promise<T> {
  const queue = activeJob?.getStore()?.queue ?? new SandboxJobQueue();
  const context = AsyncLocalStorage.snapshot();
  const attribution = captureJobAttribution();
  return task => context(() => attribution(() => queue.run(task)));
}

export function captureJobContext(): <T>(task: () => T) => T {
  const context = AsyncLocalStorage.snapshot();
  // Reentrant callbacks already belong to their caller's current job. Only
  // callbacks entering from outside the runtime need their saved ownership.
  return task => activeJob?.getStore() === undefined ? context(task) : task();
}

export function keepJobTarget(target: object | symbol, budget: Budget): void {
  let job = activeJob?.getStore();
  while (job !== undefined && !job.ownsExecution) job = job.prefixParent;
  // Standalone intrinsic calls use their surrounding native execution lifetime.
  if (job === undefined) return;
  job.keptTargets ??= new Map();
  let targets = job.keptTargets.get(budget);
  if (targets === undefined) {
    targets = new Set();
    job.keptTargets.set(budget, targets);
    const retained = targets;
    budget.setRetainedValues(job, () => retained);
  }
  targets.add(target);
  job.keptTargetsSnapshot = undefined;
}

// A suspended frame keeps its AsyncLocalStorage record across native awaits.
// Reconnect that record to the job which is currently resuming the frame.
export function createResumableJobContext(): {run<T>(task: () => T): T; release(): void; snapshotKeptTargets(): Array<object | symbol> | undefined} {
  let frame: ExecutionJob | undefined;
  let owner: ExecutionJob | undefined;
  return {run: task => {
    const parent = activeJob?.getStore();
    if (parent === undefined) return task();
    owner = parent;
    while (owner !== undefined && !owner.ownsExecution) owner = owner.prefixParent;
    frame ??= {queue: parent.queue, ownsExecution: false};
    // Reentry already belongs to this frame's execution ancestry. Reconnecting
    // it to its descendant would make prefix-owner lookup cycle forever.
    for (let ancestor: ExecutionJob | undefined = parent; ancestor !== undefined; ancestor = ancestor.prefixParent) {
      if (ancestor === frame) return (activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run(frame, task);
    }
    frame.queue = parent.queue;
    frame.attribution = currentJobAttribution();
    frame.prefixParent = parent;
    return (activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run(frame, task);
  }, release: () => {
    if (frame !== undefined) frame.queue.release(frame);
  }, snapshotKeptTargets: () => {
    if (owner?.keptTargets === undefined) return undefined;
    return owner.keptTargetsSnapshot ??= [...new Set([...owner.keptTargets.values()].flatMap(targets => [...targets]))];
  }};
}

export function runAsyncPrefix<T>(task: () => Promise<T>, joinOwner = false): Promise<T> {
  const parent = activeJob?.getStore();
  if (parent === undefined) return task();
  let owner: ExecutionJob | undefined = parent;
  while (owner !== undefined && !owner.ownsExecution) owner = owner.prefixParent;
  if (owner === undefined) return parent.queue.run(task);
  // Authorized nested source is joined by its enclosing host call. Sharing
  // that execution token lets a guest await release/reacquire the queue; a
  // host implementation yield alone still holds the enclosing prefix.
  if (joinOwner) {
    const attribution = captureJobAttribution();
    return parent.queue.track((activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run(owner, () => attribution(task)));
  }
  const job = { queue: parent.queue, ownsExecution: false, prefixParent: parent, attribution: currentJobAttribution() };
  return job.queue.track((activeJob ??= new AsyncLocalStorage<ExecutionJob>()).run(job, async () => {
    try {
      return await task();
    } finally {
      job.queue.release(job);
    }
  }));
}

export async function suspendJob<T>(pending: Promise<T>): Promise<T> {
  const job = activeJob?.getStore();
  if (job === undefined) return pending;
  job.queue.release(job);
  try {
    return await pending;
  } finally {
    await job.queue.acquire(job);
  }
}
