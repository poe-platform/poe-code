import { AsyncLocalStorage } from "#safe-js-platform";

import { validateSnapshotData } from "../snapshot/validation.js";
import { SandboxError, type Budget } from "./budget.js";

type ReplayEvent =
  | { kind: "promise"; id: number; step: number }
  | { kind: "callback-start"; token: string; step: number; promises: number }
  | { kind: "callback-end"; token: string; step: number };

export type PromiseReplaySnapshot = {
  version: 1;
  steps: number;
  promises: number;
  settlements: Array<{ id: number; step: number }>;
  importedPromises?: number[];
  events?: ReplayEvent[];
  executionTrace?: { start: number; nodes: number[] };
};

export class PromiseReplay {
  private steps = 0;
  private nextPromise = 1;
  private position = 0;
  private readonly replaying: boolean;
  private readonly restored: PromiseReplaySnapshot;
  private readonly restoredEvents: ReplayEvent[];
  private readonly events: ReplayEvent[];
  private readonly ready = new Map<number, () => void>();
  private readonly callbackTasks = new Map<string, () => void>();
  private readonly completedCallbacks = new Set<string>();
  private readonly rejectors = new Map<number, (reason: unknown) => void>();
  private readonly importedIds = new Set<number>();
  private readonly restoredImportedIds = new Set<number>();
  private readonly promiseIds = new WeakMap<object, number>();
  private serializedImportedPromises: number[] = [];
  private failure?: { reason: unknown };
  private callbackCount = 0;
  private readonly waiting = new Set<() => void>();
  private readonly liveWaiters = new Set<{
    resolve: () => void;
    reject: (reason: unknown) => void;
  }>();
  private budget?: Budget;
  private executionTrace?: { start: number; nodes: number[] };

  constructor(snapshot?: unknown) {
    this.replaying = snapshot !== undefined;
    this.restored =
      snapshot === undefined
        ? { version: 1, steps: 0, promises: 0, settlements: [] }
        : validateReplay(snapshot);
    this.restoredEvents =
      this.restored.events ??
      this.restored.settlements.map((entry) => ({ kind: "promise", ...entry }));
    this.serializedImportedPromises = [...(this.restored.importedPromises ?? [])];
    this.events = [...this.restoredEvents];
    this.callbackCount = this.events.filter((entry) => entry.kind === "callback-start").length;
    this.executionTrace =
      this.restored.executionTrace === undefined
        ? undefined
        : structuredClone(this.restored.executionTrace);
  }

  get currentStep(): number {
    return this.steps;
  }

  identifyPromise(value: object): number | undefined {
    return this.promiseIds.get(value);
  }

  registerPromiseValue(value: object, promise: object): void {
    const id = this.promiseIds.get(promise);
    if (id !== undefined) this.promiseIds.set(value, id);
  }

  recordSerializedImportedPromises(ids: readonly number[]): void {
    const count = Math.max(this.nextPromise - 1, this.restored.promises);
    if (new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > count))
      throw new TypeError("Invalid serialized imported Promise scheduling identities.");
    this.budget?.setRetainedDataUsage(this, count * 3 + this.callbackCount * 4 +
      (this.executionTrace?.nodes.length ?? 0) + ids.length);
    this.serializedImportedPromises = [...ids];
  }

  validateImportedPromises(ids: ReadonlySet<number>): void {
    const expected = this.restored.importedPromises ?? [];
    if (expected.length !== ids.size || expected.some(id => !ids.has(id)))
      throw new TypeError("Imported Promise scheduling identities disagree with the replay header.");
  }

  reserveImportedPromise(id: number): void {
    if (!Number.isSafeInteger(id) || id < 1 || id > this.restored.promises || this.importedIds.has(id))
      throw new TypeError("Invalid imported Promise scheduling identity.");
    this.importedIds.add(id);
  }

  restoreImportedPromise<TValue>(id: number, promise: Promise<TValue>, value: object): Promise<TValue> {
    if (this.failure !== undefined) {
      void promise.catch(() => undefined);
      return Promise.reject(this.failure.reason);
    }
    if (!this.importedIds.has(id) || this.restoredImportedIds.has(id)) {
      void promise.catch(() => undefined);
      throw new TypeError("Invalid restored imported Promise scheduling identity.");
    }
    this.restoredImportedIds.add(id);
    while (this.restoredImportedIds.has(this.nextPromise)) this.nextPromise++;
    this.promiseIds.set(value, id);
    return this.trackAssigned(promise, id);
  }

  beforeNode(nodeId?: number): void | Promise<void> {
    this.assertHealthy();
    this.drain();
    this.assertHealthy();
    const expected = this.restoredEvents[this.position];
    if (expected !== undefined && expected.step <= this.steps) {
      if (expected.kind === "promise" && expected.id >= this.nextPromise) {
        throw new TypeError("Promise replay references work not created at this position.");
      }
      return new Promise<void>((resolve) => this.waiting.add(resolve)).then(() =>
        this.beforeNode(nodeId)
      );
    }
    const expectedNode =
      this.restored.executionTrace?.nodes[this.steps - this.restored.executionTrace.start];
    if (expectedNode !== undefined && expectedNode !== nodeId) {
      return new Promise<void>((resolve) => this.waiting.add(resolve)).then(() =>
        this.beforeNode(nodeId)
      );
    }
    if (nodeId !== undefined && this.callbackCount > 0) {
      this.executionTrace ??= { start: this.steps, nodes: [] };
      if (this.steps >= this.executionTrace.start + this.executionTrace.nodes.length) {
        this.budget?.setRetainedDataUsage(
          this,
          Math.max(this.nextPromise - 1, this.restored.promises) * 3 +
            this.callbackCount * 4 +
            this.executionTrace.nodes.length +
            this.serializedImportedPromises.length +
            1
        );
        this.executionTrace.nodes.push(nodeId);
      }
    }
    this.steps += 1;
    this.drain();
    for (const wake of this.waiting) wake();
    this.waiting.clear();
  }

  track<TValue>(promise: Promise<TValue>, settlement?: (value:TValue)=>TValue): Promise<TValue> {
    if (this.failure !== undefined) {
      void promise.catch(() => undefined);
      return Promise.reject(this.failure.reason);
    }
    try {
      this.budget?.setRetainedDataUsage(
        this,
        Math.max(this.nextPromise, this.restored.promises) * 3 +
          this.callbackCount * 4 +
          (this.executionTrace?.nodes.length ?? 0) + this.serializedImportedPromises.length
      );
    } catch (error) {
      void promise.catch(() => undefined);
      throw error;
    }
    while (this.importedIds.has(this.nextPromise)) this.nextPromise++;
    const id = this.nextPromise++;
    while (this.importedIds.has(this.nextPromise)) this.nextPromise++;
    return this.trackAssigned(promise, id, settlement);
  }

  private trackAssigned<TValue>(promise: Promise<TValue>, id: number, settlement?: (value: TValue) => TValue): Promise<TValue> {
    if (!this.replaying) {
      const settled = () => {
        if (this.failure !== undefined) return;
        this.events.push({ kind: "promise", id, step: this.steps });
      };
      void promise.then(settled, (reason: unknown) => {
        if (
          reason instanceof SandboxError &&
          (reason.code === "budgetExceeded" || reason.code === "reentry")
        )
          return;
        settled();
      });
      const tracked = settlement===undefined?promise:promise.then(settlement,reason=>{throw settlement(reason as TValue);});
      this.promiseIds.set(tracked, id);
      return tracked;
    }
    const tracked = new Promise<TValue>((resolve, reject) => {
      this.rejectors.set(id, reject);
      promise.then(
        (value) => {
          if (this.failure !== undefined) return;
          this.ready.set(id, () => {
            this.rejectors.delete(id);
            try {resolve(settlement===undefined?value:settlement(value));}
            catch (error) {reject(error);}
          });
          this.drain();
        },
        (reason: unknown) => {
          if (this.failure !== undefined) return;
          if (
            reason instanceof SandboxError &&
            (reason.code === "budgetExceeded" || reason.code === "reentry")
          ) {
            this.rejectors.delete(id);
            reject(reason);
            return;
          }
          this.ready.set(id, () => {
            this.rejectors.delete(id);
            try {reject(settlement===undefined?reason:settlement(reason as TValue));}
            catch (error) {reject(error);}
          });
          this.drain();
        }
      );
    });
    this.drain();
    this.promiseIds.set(tracked, id);
    return tracked;
  }

  beginCallback(token: string): void {
    const expected = this.restoredEvents[this.position];
    if (expected !== undefined) {
      if (
        expected.kind !== "callback-start" ||
        expected.token !== token ||
        expected.step !== this.steps
      ) {
        throw new TypeError("Host callback does not match its recorded invocation.");
      }
      this.position += 1;
      return;
    }
    this.budget?.setRetainedDataUsage(
      this,
      Math.max(this.nextPromise - 1, this.restored.promises) * 3 +
        (this.callbackCount + 1) * 4 +
        (this.executionTrace?.nodes.length ?? 0) + this.serializedImportedPromises.length
    );
    this.callbackCount += 1;
    this.events.push({
      kind: "callback-start",
      token,
      step: this.steps,
      promises: this.nextPromise - 1
    });
  }

  completeCallback(token: string): void {
    if (this.failure !== undefined) return;
    this.completedCallbacks.add(token);
    this.drain();
  }

  waitForLiveExecution(): void | Promise<void> {
    this.assertHealthy();
    if (
      this.position >= this.restoredEvents.length &&
      this.steps >= this.restored.steps &&
      this.nextPromise - 1 >= this.restored.promises
    )
      return;
    return new Promise<void>((resolve, reject) => this.liveWaiters.add({ resolve, reject }));
  }

  registerCallbacks(callbacks: ReadonlyArray<{ token: string; start: () => void }>): void {
    this.assertHealthy();
    for (const callback of callbacks) {
      if (this.callbackTasks.has(callback.token))
        throw new TypeError("Duplicate replay callback registration.");
      this.callbackTasks.set(callback.token, callback.start);
    }
    this.drain();
    this.assertHealthy();
  }

  private assertHealthy(): void {
    if (this.failure !== undefined) throw this.failure.reason;
  }

  fail(reason: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = { reason };
    for (const reject of this.rejectors.values()) reject(reason);
    this.rejectors.clear();
    this.ready.clear();
    this.callbackTasks.clear();
    this.completedCallbacks.clear();
    for (const wake of this.waiting) wake();
    this.waiting.clear();
    for (const waiter of this.liveWaiters) waiter.reject(reason);
    this.liveWaiters.clear();
  }

  validateCallbacks(positions: ReadonlyMap<string, number>): void {
    const callbacks = this.restoredEvents.filter((entry) => entry.kind === "callback-start");
    if (
      callbacks.length !== positions.size ||
      callbacks.some((entry) => positions.get(entry.token) !== entry.step)
    ) {
      throw new TypeError("Callback trace does not match the host call journal.");
    }
  }

  validateNodes(root: object): void {
    if (this.restored.executionTrace === undefined) return;
    const nodes = new Set<number>();
    const seen = new WeakSet<object>();
    const pending: unknown[] = [root];
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || typeof value !== "object" || seen.has(value)) continue;
      seen.add(value);
      if ("nodeId" in value && typeof value.nodeId === "number") nodes.add(value.nodeId);
      for (const child of Object.values(value)) {
        if (child !== null && typeof child === "object") pending.push(child);
      }
    }
    if (this.restored.executionTrace.nodes.some((id) => !nodes.has(id)))
      throw new TypeError("Replay execution trace references a missing source node.");
  }

  snapshot(): PromiseReplaySnapshot {
    return {
      version: 1,
      steps: Math.max(this.steps, this.restored.steps),
      promises: Math.max(this.nextPromise - 1, this.restored.promises),
      settlements: this.events
        .filter((entry) => entry.kind === "promise")
        .map(({ id, step }) => ({ id, step })),
      ...(this.serializedImportedPromises.length === 0 ? {} : { importedPromises: [...this.serializedImportedPromises] }),
      ...(this.callbackCount === 0 ? {} : { events: this.events.map((entry) => ({ ...entry })) }),
      ...(this.executionTrace === undefined
        ? {}
        : { executionTrace: structuredClone(this.executionTrace) })
    };
  }

  attachBudget(budget: Budget): void {
    if (this.budget !== undefined) throw new TypeError("Promise replay already has a budget.");
    budget.setRetainedDataUsage(
      this,
      Math.max(this.nextPromise - 1, this.restored.promises) * 3 +
        this.callbackCount * 4 +
        (this.executionTrace?.nodes.length ?? 0) + this.serializedImportedPromises.length
    );
    this.budget = budget;
  }

  dispose(): void {
    this.budget?.setRetainedDataUsage(this, 0);
    this.budget = undefined;
  }

  private drain(): void {
    if (this.failure !== undefined) return;
    while (this.position < this.restoredEvents.length) {
      const expected = this.restoredEvents[this.position]!;
      if (expected.step > this.steps) return;
      if (expected.kind === "promise") {
        const settle = this.ready.get(expected.id);
        if (settle === undefined) return;
        this.ready.delete(expected.id);
        this.position += 1;
        settle();
      } else if (expected.kind === "callback-start") {
        if (expected.promises >= this.nextPromise) return;
        const start = this.callbackTasks.get(expected.token);
        if (start === undefined) return;
        this.callbackTasks.delete(expected.token);
        this.position += 1;
        try {
          start();
        } catch (error) {
          this.fail(error);
          return;
        }
        if (this.failure !== undefined) return;
      } else {
        if (!this.completedCallbacks.delete(expected.token)) return;
        this.position += 1;
      }
      for (const wake of this.waiting) wake();
      this.waiting.clear();
    }
    if (this.steps < this.restored.steps || this.nextPromise - 1 < this.restored.promises) return;
    for (const [id, settle] of this.ready) {
      this.ready.delete(id);
      this.events.push({ kind: "promise", id, step: this.steps });
      settle();
    }
    for (const token of this.completedCallbacks) {
      this.completedCallbacks.delete(token);
      this.events.push({ kind: "callback-end", token, step: this.steps });
    }
    for (const waiter of this.liveWaiters) waiter.resolve();
    this.liveWaiters.clear();
  }
}

export const promiseReplayContext = new AsyncLocalStorage<PromiseReplay | undefined>();

function validateReplay(value: unknown): PromiseReplaySnapshot {
  validateSnapshotData(value);
  if (
    value === null ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("steps" in value) ||
    !isCounter(value.steps) ||
    !("promises" in value) ||
    !isCounter(value.promises) ||
    !("settlements" in value) ||
    !Array.isArray(value.settlements)
  ) {
    throw new TypeError("Invalid promise replay header.");
  }
  const seen = new Set<number>();
  const { promises, steps } = value;
  let previousStep = 0;
  const settlements = value.settlements.map((entry: unknown) => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      !("id" in entry) ||
      !isCounter(entry.id) ||
      entry.id === 0 ||
      entry.id > promises ||
      seen.has(entry.id) ||
      !("step" in entry) ||
      !isCounter(entry.step) ||
      entry.step < previousStep ||
      entry.step > steps
    ) {
      throw new TypeError("Invalid promise replay settlement.");
    }
    previousStep = entry.step;
    seen.add(entry.id);
    return { id: entry.id, step: entry.step };
  });
  const events =
    "events" in value ? validateEvents(value.events, steps, promises, settlements) : undefined;
  let importedPromises: number[] | undefined;
  if ("importedPromises" in value) {
    if (!Array.isArray(value.importedPromises) ||
        value.importedPromises.some(id => !isCounter(id) || id === 0 || id > promises) ||
        new Set(value.importedPromises).size !== value.importedPromises.length)
      throw new TypeError("Invalid imported Promise scheduling header.");
    importedPromises = [...value.importedPromises];
  }
  let executionTrace: PromiseReplaySnapshot["executionTrace"];
  if ("executionTrace" in value) {
    const trace = value.executionTrace;
    if (
      trace === null ||
      typeof trace !== "object" ||
      !("start" in trace) ||
      !isCounter(trace.start) ||
      !("nodes" in trace) ||
      !Array.isArray(trace.nodes) ||
      trace.start + trace.nodes.length !== steps ||
      trace.nodes.some((node) => !isCounter(node))
    )
      throw new TypeError("Invalid replay execution trace.");
    executionTrace = { start: trace.start, nodes: [...trace.nodes] };
  }
  return {
    version: 1,
    steps,
    promises,
    settlements,
    ...(importedPromises === undefined ? {} : { importedPromises }),
    ...(events === undefined ? {} : { events }),
    ...(executionTrace === undefined ? {} : { executionTrace })
  };
}

function validateEvents(
  value: unknown,
  steps: number,
  promises: number,
  settlements: PromiseReplaySnapshot["settlements"]
): ReplayEvent[] {
  if (!Array.isArray(value)) throw new TypeError("Invalid replay event trace.");
  const started = new Set<string>();
  const completed = new Set<string>();
  let previousStep = 0;
  let promisePosition = 0;
  const events = value.map((entry: unknown): ReplayEvent => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      !("step" in entry) ||
      !isCounter(entry.step) ||
      entry.step < previousStep ||
      entry.step > steps ||
      !("kind" in entry)
    ) {
      throw new TypeError("Invalid replay event position.");
    }
    previousStep = entry.step;
    if (entry.kind === "promise") {
      const settlement = settlements[promisePosition++];
      if (!("id" in entry) || settlement?.id !== entry.id || settlement.step !== entry.step)
        throw new TypeError("Replay events disagree with promise settlements.");
      return { kind: "promise", id: settlement.id, step: entry.step };
    }
    if (!("token" in entry) || typeof entry.token !== "string" || entry.token.length === 0)
      throw new TypeError("Invalid replay callback token.");
    if (entry.kind === "callback-start") {
      if (
        started.has(entry.token) ||
        !("promises" in entry) ||
        !isCounter(entry.promises) ||
        entry.promises > promises
      )
        throw new TypeError("Invalid callback start event.");
      started.add(entry.token);
      return {
        kind: "callback-start",
        token: entry.token,
        step: entry.step,
        promises: entry.promises
      };
    }
    if (entry.kind !== "callback-end" || !started.has(entry.token) || completed.has(entry.token))
      throw new TypeError("Invalid callback completion event.");
    completed.add(entry.token);
    return { kind: "callback-end", token: entry.token, step: entry.step };
  });
  if (promisePosition !== settlements.length)
    throw new TypeError("Replay events omit promise settlements.");
  return events;
}

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
