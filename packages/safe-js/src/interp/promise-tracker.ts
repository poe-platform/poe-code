import {isFatalHostError} from "./host-call.js";
import { asyncFunctionResultOwners } from "./async-function-driver.js";
import { getGeneratorOrigin } from "./closure-origin.js";
import { AsyncLocalStorage } from "#safe-js-platform";

import type { ErrorSourceSpan } from "../error/shape.js";
import { isFatalSandboxError } from "./budget.js";
import { getJobAttribution, withJobAttribution } from "./jobs.js";
import { promiseStates } from "./promise-state.js";
import { runResources } from "./resources.js";
import type { SandboxCallContext, SandboxPromise, SandboxValue } from "./values.js";

type TrackedPromise = {
  observed: boolean;
  promise: SandboxPromise;
  rejectionReason?: SandboxValue;
  rejected: boolean;
};

// Saved promises and queued jobs share the token whose lifetime the realm owns.
export const promiseRejectionOwners = new WeakMap<SandboxPromise, object>();

export const unrepresentedPromiseContinuations = new WeakSet<SandboxPromise>();

export class SandboxPromiseRejectionTracker {
  private readonly records = new Set<TrackedPromise>();
  private readonly recordsByPromise = new WeakMap<SandboxPromise, TrackedPromise>();
  private readonly activeOperations = new WeakSet<object>();
  private fatalRejection: Error | undefined;
  private readonly fatalWaiters = new Set<(error: Error) => void>();

  get failure(): Error | undefined {
    return this.fatalRejection;
  }

  startOperation(owner: object = Object.create(null)): object {
    this.activeOperations.add(owner);
    return owner;
  }

  withOperation<Result>(owner: object | undefined, task: () => Result): Result {
    return withJobAttribution(this, owner, task);
  }

  finishOperation(owner: object | undefined): void {
    if (owner !== undefined) this.activeOperations.delete(owner);
  }

  onFatalRejection(interrupt: (error: Error) => void): () => void {
    if (this.fatalRejection === undefined) this.fatalWaiters.add(interrupt);
    else interrupt(this.fatalRejection);
    return () => this.fatalWaiters.delete(interrupt);
  }

  interruptOnFatalRejection(pending: Promise<SandboxValue>): Promise<SandboxValue> {
    return new Promise((resolve, reject) => {
      const detach = this.onFatalRejection(reject);
      pending.then(
        (value) => {
          detach();
          resolve(value);
        },
        (reason: unknown) => {
          detach();
          reject(reason);
        }
      );
    });
  }

  observe(promise: SandboxPromise): void {
    const record = this.recordsByPromise.get(promise);
    if (record !== undefined) {
      record.observed = true;
    }
  }

  recordFatalRejection(reason: unknown): void {
    if (this.fatalRejection !== undefined || !(isFatalSandboxError(reason) || isFatalHostError(reason))) return;
    this.fatalRejection = reason;
    for (const interrupt of this.fatalWaiters) interrupt(reason);
    this.fatalWaiters.clear();
  }

  track(promise: SandboxPromise, outcome?: Promise<SandboxValue>): void {
    const existing = this.recordsByPromise.get(promise);
    if (existing !== undefined && outcome === undefined) {
      return;
    }

    const record: TrackedPromise = existing ?? {
      observed: false,
      promise,
      rejected: false
    };
    const owner = getJobAttribution(this);
    if (existing === undefined && owner !== undefined) promiseRejectionOwners.set(promise, owner);
    this.records.add(record);
    this.recordsByPromise.set(promise, record);

    const pending = outcome ?? promise.promise;
    pending.then(
      () => undefined,
      (reason: SandboxValue) => {
        this.recordFatalRejection(reason);
        if (record.rejected) return;
        record.rejected = true;
        record.rejectionReason = reason;
      }
    );
    pending.catch(() => undefined);
  }

  snapshot(): SandboxPromise[] {
    return [...this.records]
      // A caller-owned async prefix has not returned its Promise to guest code.
      // The saved call frame recreates that private result when it hands off.
      .filter(record => {
        const generator = asyncFunctionResultOwners.get(record.promise)?.generator;
        return generator === undefined || getGeneratorOrigin(generator)?.syncFrame === undefined;
      })
      .filter(record => !record.observed && !observedSandboxPromises.has(record.promise) && (record.rejected || promiseStates.get(record.promise)?.status !== "fulfilled"))
      .map(record => record.promise);
  }

  restore(promises: readonly SandboxPromise[]): void {
    // Heap reconstruction can visit promises in a different order than their creation.
    const current = [...this.records];
    this.records.clear();
    for (const promise of promises) {
      const record = this.recordsByPromise.get(promise);
      if (record !== undefined) this.records.add(record);
    }
    for (const record of current) this.records.add(record);
  }

  async findUnhandledRejection(owner?: object): Promise<
    | {
        reason: SandboxValue | undefined;
        span: ErrorSourceSpan | undefined;
      }
    | undefined
  > {
    await flushPromiseJobs();

    if (this.fatalRejection !== undefined) throw this.fatalRejection;

    for (const record of this.records) {
      const recordOwner = promiseRejectionOwners.get(record.promise);
      if (
        record.rejected && !record.observed && !observedSandboxPromises.has(record.promise) &&
        (owner === undefined || recordOwner === undefined || recordOwner === owner ||
          !this.activeOperations.has(recordOwner))
      ) {
        return {
          reason: record.rejectionReason,
          span: record.promise.span
        };
      }
    }

    return undefined;
  }
}

export const activePromiseTracker = new AsyncLocalStorage<SandboxPromiseRejectionTracker>();
export const fatalRejectionCleanup = new AsyncLocalStorage<boolean>();

export function assertPromiseExecutionAllowed(): void {
  const failure = activePromiseTracker.getStore()?.failure;
  if (failure !== undefined && fatalRejectionCleanup.getStore() !== true) throw failure;
}

export function onFatalPromiseRejection(
  interrupt: (error: Error) => void
): (() => void) | undefined {
  if (fatalRejectionCleanup.getStore() === true) return undefined;
  return activePromiseTracker.getStore()?.onFatalRejection(interrupt);
}

export function interruptOnFatalPromiseRejection(
  pending: Promise<SandboxValue>
): Promise<SandboxValue> {
  if (fatalRejectionCleanup.getStore() === true) return pending;
  return activePromiseTracker.getStore()?.interruptOnFatalRejection(pending) ?? pending;
}

export function withFatalPromiseCleanup<TResult>(callback: () => TResult): TResult {
  return fatalRejectionCleanup.run(true, callback);
}

export function createSandboxPromiseRejectionTracker(): SandboxPromiseRejectionTracker {
  return new SandboxPromiseRejectionTracker();
}

export const observedSandboxPromises = new WeakSet<SandboxPromise>();

export function observeSandboxPromise(promise: SandboxPromise, represented = false): void {
  observedSandboxPromises.add(promise);
  if (!represented) unrepresentedPromiseContinuations.add(promise);
  (activePromiseTracker.getStore() ?? runResources.getStore()?.promiseTracker)?.observe(promise);
}

export function trackSandboxPromise(
  promise: SandboxPromise,
  outcome?: Promise<SandboxValue>,
  context?: SandboxCallContext
): void {
  const tracker = context?.execution?.resources?.promiseTracker ?? activePromiseTracker.getStore() ?? runResources.getStore()?.promiseTracker;
  if (context?.execution?.withJob === undefined) tracker?.track(promise, outcome);
  else context.execution.withJob(() => tracker?.track(promise, outcome));
}

export function withSandboxPromiseRejectionTracker<TResult>(
  tracker: SandboxPromiseRejectionTracker,
  callback: () => TResult
): TResult {
  return activePromiseTracker.run(tracker, callback);
}

async function flushPromiseJobs(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}
