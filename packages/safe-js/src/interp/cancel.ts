import {TailCallHandoff} from "./tail-call.js";
import { AsyncLocalStorage } from "#safe-js-platform";
import { collectionIteratorState, isSandboxCollectionIterator } from "./collection-iterator.js";
import { regexpIteratorState, isSandboxRegExpIterator } from "./regexp-iterator.js";
import { getSandboxPrototype } from "./object-model.js";
import {
  allocateProducedSandboxValue,
  createSandboxPromise,
  isSandboxClosure,
  isSandboxMap,
  isSandboxPromise,
  isSandboxSet,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxPromise,
  type SandboxValue
} from "./values.js";
import {
  assertPromiseExecutionAllowed,
  interruptOnFatalPromiseRejection,
  onFatalPromiseRejection,
  observeSandboxPromise,
  trackSandboxPromise
} from "./promise-tracker.js";
import { replaceErrorStack } from "../error/shape.js";
import { consumeSettledHostCall, prepareAwaitedPromise, resolveSandboxValue } from "./promise.js";
import { SandboxError, type Budget } from "./budget.js";
import {functionRealms, intrinsicRealmContexts} from "./function-realm.js";

export const activeCancellation = new AsyncLocalStorage<{ signal?: AbortSignal; host: boolean }>();
export const promiseCancellationOwners = new WeakSet<SandboxPromise>();
const sandboxPromises = new WeakSet<SandboxPromise>();
const cancelableOutcomes = new WeakMap<
  SandboxPromise,
  WeakMap<AbortSignal, Promise<SandboxValue>>
>();

export function withCancellationSignal<T>(signal: AbortSignal | undefined, task: () => T): T {
  return activeCancellation.run({ signal, host: false }, task);
}

export function invokeCancelableClosure(
  closure: SandboxClosure,
  operation: import("./values.js").ClosureOperation,
  args: readonly SandboxValue[],
  context?: SandboxCallContext,
  construct = false
): ReturnType<import("./values.js").ClosureOperation> {
  const invoke = () => {
  assertPromiseExecutionAllowed();
  const active = activeCancellation.getStore();
  if (active === undefined) return operation(args, context);
  if (closure.sandbox === true) {
    if (!active.host) return operation(args, context);
    return activeCancellation.run({ signal: active.signal, host: false }, () =>
      operation(args, context)
    );
  }
  const signal = active.signal;
  const managed = signal !== undefined && closure.cancellationSignal === signal;
  if (signal?.aborted && !managed) {
    if (!construct && closure.async === true)
      return createRejectedSandboxPromise(readAbortReason(signal));
    throw readAbortReason(signal);
  }
  return activeCancellation.run({ signal, host: true }, () => {
    const result = operation(args, context);
    if (signal === undefined || managed) return result;
    if (result instanceof Promise || isPromiseLike(result))
      return awaitWithSignal(result, signal).then((value) => {
        if (!(value instanceof TailCallHandoff)) registerCancelablePromises(value, signal);
        return value;
      });
    if (!(result instanceof TailCallHandoff)) registerCancelablePromises(result, signal);
    return result;
  });
  };
  const realm = functionRealms.get(closure);
  const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
  return context?.execution === undefined || owner === undefined
    ? invoke() : owner.budget.withExecution(context.execution.budget, invoke);
}

export function wrapCancelableBindings(
  bindings: Record<string, SandboxValue>,
  signal?: AbortSignal
): Record<string, SandboxValue> {
  if (signal !== undefined) registerCancelablePromises(bindings, signal);
  return bindings;
}

export function registerPromiseCancellation(promise: SandboxPromise): void {
  if (promise.synchronousPrefix !== undefined) promiseCancellationOwners.add(promise);
  const active = activeCancellation.getStore();
  if (active?.host === false) sandboxPromises.add(promise);
  else if (active?.signal !== undefined) managePromiseCancellation(promise, active.signal);
}

export function readPromiseCancellation(
  promise: SandboxPromise,
  original: Promise<SandboxValue>
): Promise<SandboxValue> {
  const signal = activeCancellation.getStore()?.signal;
  return signal === undefined
    ? original
    : (cancelableOutcomes.get(promise)?.get(signal) ?? original);
}

export function hasPromiseCancellation(promise: SandboxPromise, signal?: AbortSignal): boolean {
  return promiseCancellationOwners.has(promise) ||
    (signal !== undefined && cancelableOutcomes.get(promise)?.has(signal) === true);
}

function managePromiseCancellation(promise: SandboxPromise, signal: AbortSignal): void {
  let outcomes = cancelableOutcomes.get(promise);
  if (outcomes?.has(signal)) return;
  if (outcomes === undefined) {
    outcomes = new WeakMap();
    cancelableOutcomes.set(promise, outcomes);
  }
  const outcome = awaitWithSignal(promise.promise, signal);
  outcomes.set(signal, outcome);
  trackSandboxPromise(promise, outcome);
}

function registerCancelablePromises(value: SandboxValue, signal: AbortSignal): void {
  const seen = new WeakSet<object>();
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== "object" || current === null || seen.has(current)) continue;
    seen.add(current);
    const prototype = getSandboxPrototype(current);
    if (prototype !== null) pending.push(prototype as SandboxValue);
    if (isSandboxPromise(current)) {
      if (!sandboxPromises.has(current)) managePromiseCancellation(current, signal);
      continue;
    }
    if (isSandboxClosure(current)) {
      if (current.properties !== undefined) pending.push(current.properties);
    } else if (isSandboxMap(current)) {
      for (const [key, entry] of current.entries) pending.push(key, entry);
    } else if (isSandboxSet(current)) {
      for (const entry of current.values) pending.push(entry);
    } else {
      if (isSandboxCollectionIterator(current)) pending.push(collectionIteratorState(current).collection);
      if (isSandboxRegExpIterator(current)) pending.push(regexpIteratorState(current).matcher);
      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(current))) {
        if ("value" in descriptor) pending.push(descriptor.value as SandboxValue);
      }
    }
  }
}

export function awaitSandboxValue(
  value: SandboxValue,
  signal?: AbortSignal,
  budget?: Budget,
  context?: SandboxCallContext,
  represented = false
): Promise<SandboxValue> {
  if (!isSandboxPromise(value)) {
    return interruptOnFatalPromiseRejection(awaitWithSignal(resolveSandboxValue(value, { budget, context }), signal));
  }
  const observe = (value: SandboxPromise): Promise<SandboxValue> => {
    observeSandboxPromise(value, represented);
    const outcome =
      signal === undefined
        ? value.promise
        : (cancelableOutcomes.get(value)?.get(signal) ?? value.promise);
    const resolved = new Promise<SandboxValue>((resolve, reject) => {
      const detach = onFatalPromiseRejection(reject);
      const complete = (state: "fulfilled" | "rejected", result: unknown) => {
        detach?.();
        try {
          consumeSettledHostCall(value);
          const preserveRejection = state === "rejected" &&
            (result instanceof SandboxError || (signal?.aborted === true && result === signal.reason));
          if (budget !== undefined && context === undefined && !preserveRejection)
            allocateProducedSandboxValue(result as SandboxValue, budget);
          if (state === "fulfilled") resolve(result as SandboxValue);
          else reject(result);
        } catch (error) {
          reject(error);
        }
      };
      outcome.then(
        (result) => complete("fulfilled", result),
        (reason: unknown) => complete("rejected", reason)
      );
    });
    return hasPromiseCancellation(value, signal)
      ? resolved
      : awaitWithSignal(resolved, signal);
  };
  try {
    assertPromiseExecutionAllowed();
    const prepared = budget === undefined ? value : prepareAwaitedPromise(value, budget, context);
    return prepared instanceof Promise
      ? interruptOnFatalPromiseRejection(awaitWithSignal(prepared.then(observe), signal))
      : observe(prepared);
  } catch (error) {
    return Promise.reject(error);
  }
}

export function awaitWithSignal<T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return Promise.resolve(promise);
  if (signal.aborted) {
    void Promise.resolve(promise).catch(() => undefined);
    return Promise.reject(readAbortReason(signal));
  }

  return new Promise((resolve, reject) => {
    let listenerActive = true;
    let settled = false;
    const onAbort = () => {
      cleanup();
      queueMicrotask(() => {
        settle(() => reject(readAbortReason(signal)));
      });
    };
    const cleanup = () => {
      if (!listenerActive) {
        return;
      }

      listenerActive = false;
      signal.removeEventListener("abort", onAbort);
    };
    const settle = (complete: () => void) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      complete();
    };

    signal.addEventListener("abort", onAbort, { once: true });

    Promise.resolve(promise).then(
      (value) => {
        settle(() => resolve(value));
      },
      (reason) => {
        settle(() => reject(reason));
      }
    );
  });
}

function readAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? createAbortError();
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    const error = new DOMException("This operation was aborted", "AbortError");
    replaceErrorStack(error);
    return error;
  }

  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  replaceErrorStack(error);
  return error;
}

function createRejectedSandboxPromise(reason: unknown): ReturnType<typeof createSandboxPromise> {
  const promise = Promise.reject(reason) as Promise<SandboxValue>;
  promise.catch(() => undefined);
  return createSandboxPromise(promise);
}

function isPromiseLike(value: unknown): value is PromiseLike<SandboxValue> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then: unknown }).then === "function"
  );
}
