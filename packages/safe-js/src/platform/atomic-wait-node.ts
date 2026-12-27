import { nativeTypedArrayView } from "../interp/typed-array.js";
import { Worker } from "node:worker_threads";
import type { Budget } from "../interp/budget.js";
import { runResources, type RunResources } from "../interp/resources.js";

type WaitResult = { async: false; value: string } | { async: true; value: Promise<string>; startedAt?: number };
type Registration = {
  buffer: ArrayBufferLike;
  ready: (result: WaitResult) => void;
  failed: (reason: unknown) => void;
  resolve: (value: string) => void;
  reject: (reason: unknown) => void;
  value: Promise<string>;
};
const nativeWait = Reflect.get(Atomics, "waitAsync") as (...args: unknown[]) => WaitResult;
const nativeNotify = Atomics.notify;
const typedArrayPrototype = Object.getPrototypeOf(Int32Array.prototype);
const readBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
const readOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const readTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag)!.get!;
const workers = new WeakMap<RunResources, AtomicWaiter>();
const workerSource = `
const { parentPort } = require("node:worker_threads");
parentPort.on("message", async ({ id, buffer, offset, bigint, expected, timeout, notify, count }) => {
  try {
    const view = bigint ? new BigInt64Array(buffer, offset, 1) : new Int32Array(buffer, offset, 1);
    if (notify) {
      const value = Atomics.notify(view, 0, count);
      if (value !== 0) {
        // Node delivers native wakeups through an ordered per-isolate queue.
        // Wait for earlier wakeups before acknowledging the guest notification.
        const fence = new Int32Array(new SharedArrayBuffer(4));
        const settled = Atomics.waitAsync(fence, 0, 0);
        Atomics.notify(fence, 0);
        await settled.value;
      }
      parentPort.postMessage({ id, kind: "notified", value });
      return;
    }
    const startedAt = performance.timeOrigin + performance.now();
    const result = Atomics.waitAsync(view, 0, expected, timeout);
    parentPort.postMessage({ id, kind: "registered", async: result.async, startedAt, value: result.async ? undefined : result.value });
    if (result.async) result.value.then(value => parentPort.postMessage({ id, kind: "settled", value }));
  } catch (error) {
    parentPort.postMessage({ id, kind: "failed", name: error.name, message: error.message });
  }
});`;

class AtomicWaiter {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Registration>();
  private readonly notifications = new Map<number, {resolve: (value: number) => void; reject: (reason: unknown) => void}>();
  private nextId = 1;
  private closing?: Promise<void>;
  private failure?: { reason: unknown };

  constructor(resources: RunResources, private readonly budget: Budget) {
    budget.setRetainedDataUsage(this, 1);
    const abort = () => {
      this.fail(resources.signal.reason);
      void this.close().catch(() => undefined);
    };
    let detach: (() => void) | void = undefined;
    try {
      // Admit the cleanup before acquiring a worker that needs it.
      detach = resources.add(async () => {
        resources.signal.removeEventListener("abort", abort);
        try { await this.close(); }
        finally {
          this.budget.setRetainedValues(this, undefined);
          this.budget.setRetainedDataUsage(this, 0);
        }
      });
      this.worker = new Worker(workerSource, { eval: true, execArgv: [] });
    } catch (error) {
      detach?.();
      budget.setRetainedDataUsage(this, 0);
      throw error;
    }
    budget.setRetainedValues(this, () => [...this.pending.values()].map(entry => entry.buffer));
    this.worker.on("message", (message: { id: number; kind: string; async?: boolean; startedAt?: number; value: string | number; name?: string; message?: string }) => {
      const notification = this.notifications.get(message.id);
      if (notification !== undefined) {
        try { this.budget.setRetainedDataUsage(this, this.pending.size + this.notifications.size); }
        catch (error) { this.fail(error); return; }
        this.notifications.delete(message.id);
        if (message.kind === "failed") {
          const error = new Error(message.message);
          error.name = message.name ?? "Error";
          notification.reject(error);
        } else notification.resolve(message.value as number);
        return;
      }
      const entry = this.pending.get(message.id);
      if (entry === undefined) return;
      if (message.kind === "registered" && message.async) {
        entry.ready({ async: true, value: entry.value,
          startedAt: message.startedAt === undefined ? performance.now() : message.startedAt - performance.timeOrigin });
        return;
      }
      try { this.budget.setRetainedDataUsage(this, this.pending.size + this.notifications.size); }
      catch (error) { this.fail(error); return; }
      this.pending.delete(message.id);
      if (message.kind === "failed") {
        const error = new Error(message.message);
        error.name = message.name ?? "Error";
        entry.failed(error);
        entry.reject(error);
      } else {
        if (message.kind === "registered") entry.ready({ async: false, value: message.value as string });
        entry.resolve(message.value as string);
      }
    });
    this.worker.on("error", error => this.fail(error));
    this.worker.on("exit", code => this.fail(new Error(`Atomic waiter worker exited (${code}).`)));
    resources.signal.addEventListener("abort", abort, { once: true });
    if (resources.signal.aborted) abort();
  }

  wait(view: Int32Array | BigInt64Array, index: number, expected: number | bigint, timeout: number): Promise<WaitResult> {
    if (this.failure !== undefined) return Promise.reject(this.failure.reason);
    const native = nativeTypedArrayView(view);
    const buffer = Reflect.apply(readBuffer, native, []) as ArrayBufferLike;
    const byteOffset = Reflect.apply(readOffset, native, []) as number;
    const bigint = Reflect.apply(readTag, native, []) === "BigInt64Array";
    this.budget.setRetainedDataUsage(this, 2 + this.pending.size + this.notifications.size);
    const id = this.nextId++;
    let resolve!: (value: string) => void;
    let reject!: (reason: unknown) => void;
    const value = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
    void value.catch(() => undefined);
    return new Promise<WaitResult>((ready, failed) => {
      this.pending.set(id, { buffer, ready, failed, resolve, reject, value });
      try {
        this.worker.postMessage({ id, buffer, offset: byteOffset + index * (bigint ? 8 : 4),
          bigint, expected, timeout });
      } catch (error) {
        this.pending.delete(id);
        this.budget.setRetainedDataUsage(this, 1 + this.pending.size + this.notifications.size);
        failed(error);
        reject(error);
      }
    });
  }

  notify(view: Int32Array | BigInt64Array, index: number, count: number | undefined): Promise<number> {
    if (this.failure !== undefined) return Promise.reject(this.failure.reason);
    const native = nativeTypedArrayView(view);
    const buffer = Reflect.apply(readBuffer, native, []) as ArrayBufferLike;
    const byteOffset = Reflect.apply(readOffset, native, []) as number;
    const bigint = Reflect.apply(readTag, native, []) === "BigInt64Array";
    this.budget.setRetainedDataUsage(this, 2 + this.pending.size + this.notifications.size);
    const id = this.nextId++;
    return new Promise<number>((resolve, reject) => {
      this.notifications.set(id, {resolve, reject});
      try {
        this.worker.postMessage({id, notify: true, buffer,
          offset: byteOffset + index * (bigint ? 8 : 4), bigint, count});
      } catch (error) {
        this.notifications.delete(id);
        this.budget.setRetainedDataUsage(this, 1 + this.pending.size + this.notifications.size);
        reject(error);
      }
    });
  }

  private fail(reason: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = { reason };
    for (const entry of this.pending.values()) {
      entry.failed(reason);
      entry.reject(reason);
    }
    this.pending.clear();
    for (const notification of this.notifications.values()) notification.reject(reason);
    this.notifications.clear();
  }

  private close(): Promise<void> {
    return this.closing ??= this.worker.terminate().then(() => undefined);
  }
}

export async function waitForAtomicValue(
  view: Int32Array | BigInt64Array,
  index: number, expected: number | bigint, timeout: number, budget: Budget
): Promise<WaitResult> {
  const resources = runResources.getStore();
  if (resources === undefined) {
    const startedAt = performance.now();
    const result = Reflect.apply(nativeWait, Atomics, [nativeTypedArrayView(view), index, expected, timeout]) as WaitResult;
    return result.async ? {...result, startedAt} : result;
  }
  resources.signal.throwIfAborted();
  const immediate = Reflect.apply(nativeWait, Atomics, [nativeTypedArrayView(view), index, expected, 0]) as { async: false; value: string };
  if (immediate.value === "not-equal" || timeout <= 0) return immediate;
  let worker = workers.get(resources);
  if (worker === undefined) {
    worker = new AtomicWaiter(resources, budget);
    workers.set(resources, worker);
  }
  return worker.wait(view, index, expected, timeout);
}

export function notifyAtomicWaiters(view: Int32Array | BigInt64Array, index: number, count: number | undefined): number | Promise<number> {
  const native = nativeTypedArrayView(view) as Int32Array | BigInt64Array;
  const resources = runResources.getStore();
  const worker = resources === undefined ? undefined : workers.get(resources);
  return worker === undefined ? Reflect.apply(nativeNotify, Atomics, [native, index, count]) as number : worker.notify(native, index, count);
}
