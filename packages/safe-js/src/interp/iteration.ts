import type {PropertyOperationState} from "./property-operation-state.js";
import {
  createSandboxPromise,
  isSandboxClosure,
  isSandboxGenerator,
  isSandboxMap,
  isSandboxSet,
  type SandboxGenerator,
  type SandboxPromise,
  type SandboxClosure,
  type SandboxCallContext,
  type SandboxValue
} from "./values.js";
import { enterRunningState } from "./running-state.js";
import { isNumericTypedArray } from "./typed-array.js";
import { typedArrayPrototypes } from "./typed-array-prototypes.js";
import { boxedValue, isSandboxBox } from "./boxed.js";
import { getHostObjectIterator, isGuestHostObject } from "./host-capabilities.js";
import { isSandboxCollectionIterator, nextCollectionIterator } from "./collection-iterator.js";
import { isSandboxRegExpIterator } from "./regexp-iterator.js";
import { nextObservableRegExpIterator, nextRegExpIterator } from "./methods/regexp-iterator.js";
import { Budget, isFatalSandboxError } from "./budget.js";
import { sandboxNumber, sandboxString } from "./string-coercion.js";
import { isSandboxArguments, type SandboxArguments } from "./arguments.js";
import { awaitSandboxValue, awaitWithSignal } from "./cancel.js";
import { isFatalHostError } from "./host-call.js";
import { SandboxJobQueue, suspendJob } from "./jobs.js";
import { executionCheckpoint } from "./generator.js";
import { getGeneratorOrigin } from "./closure-origin.js";
import { enqueueAsyncGeneratorRequest } from "./async-generator-driver.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { getBoxedPrototype, getSandboxPropertyDescriptor, getSandboxPrototype, hasExplicitSandboxPrototype } from "./object-model.js";
import { getIntrinsicIdentity } from "./intrinsics.js";
import { readPropertyDescriptor } from "./accessors.js";
import { createIteratorResult } from "./iterator-result.js";
import { sandboxGetProperty, finishProxyGet } from "./guest-proxy-get.js";
import { attachPendingPromiseReaction, createPendingPromiseCapability, prepareAwaitedPromise } from "./promise.js";
import { promiseReplayContext } from "./promise-replay.js";
import { createThrowCompletion } from "./exceptions.js";

export type IteratorAwaitState = {kind: "result"} | {kind: "value"; done: boolean; closeOnReject: boolean; result?: true};
export type IteratorAcquisition<T = SandboxValue> = {
  factory?: T; fromSync?: true; phase?: "method" | "next"; iteratorObject?: T;
  lookup?: {value?: T; depth?: number};
  property?: T;
};

export function readIteratorProperty(value: SandboxValue, key: PropertyKey, budget: Budget,
  context: SandboxCallContext, invoke: NonNullable<SandboxCallContext["invokeClosure"]>,
  invokeProxy?: SandboxCallContext["invokeClosure"], acquisition?: IteratorAcquisition): SandboxValue | Promise<SandboxValue> {
  const lookup = value !== null && value !== undefined && typeof value !== "object" ? getBoxedPrototype(value, budget) : value;
  let proxy = false;
  const descriptor = getSandboxPropertyDescriptor(lookup, key, budget, () => {proxy = true;}, undefined,
    acquisition === undefined ? undefined : acquisition.lookup ??= {});
  if (acquisition !== undefined) delete acquisition.lookup;
  // Proxy reads need their trap and post-call invariant checks.
  return !proxy && descriptor !== undefined
    ? readPropertyDescriptor(descriptor, value, {...context, invokeClosure: invoke}, true)
    : proxy && invokeProxy !== undefined ? sandboxGetProperty(value, key, value, budget, context, invokeProxy)
    : context.getProperty!(value, key);
}

export type SandboxIterator = {
  delegated?: true;
  invokeOperation?(operation: SandboxClosure, receiver: SandboxValue, args: readonly SandboxValue[], getter?: true, proxyTarget?: SandboxValue, property?: PropertyOperationState): Promise<SandboxValue>;
  suspendOperation?(error?: unknown): Promise<void>;
  awaitValue?(value: SandboxValue, state: IteratorAwaitState): Promise<SandboxValue>;
  prepareValue?(value: SandboxValue, state: IteratorAwaitState): Promise<SandboxPromise>;
  resumeAwait?(state: IteratorAwaitState, value: () => Promise<SandboxValue>): Promise<IteratorResult<SandboxValue>>;
  snapshot?(): IteratorSnapshot;
  readonly asyncProtocol?: true;
  readonly generator?: true;
  readonly asynchronous?: true;
  readonly retainedValue?: SandboxValue;
  getOperation?(method: "next" | "return" | "throw", progress?: PropertyOperationState): Promise<SandboxIterator["next"] | undefined>;
  readResultProperty?(
    result: IteratorResult<SandboxValue>,
    property: "done" | "value",
    invoke?: SandboxCallContext["invokeClosure"],
    invokeProxy?: SandboxCallContext["invokeClosure"],
    progress?: PropertyOperationState
  ): Promise<{ value: SandboxValue }>;
  snapshotIndex?(): number;
  next(value?: SandboxValue): IteratorResult<SandboxValue> | Promise<IteratorResult<SandboxValue>>;
  return?(
    value?: SandboxValue
  ): IteratorResult<SandboxValue> | Promise<IteratorResult<SandboxValue>>;
  throw?(
    error?: SandboxValue
  ): IteratorResult<SandboxValue> | Promise<IteratorResult<SandboxValue>>;
};

export type IteratorSnapshot<T = SandboxValue> =
  | { kind: "guest"; value: T; next: T; async: boolean }
  | { kind: "builtin"; value: T; index: number; exhausted?: boolean }
  | { kind: "async-from-sync"; inner: IteratorSnapshot<T>; operation?: {method: "return" | "throw"; close?: true; lookup?: T}; prepare?: {value: T; done: boolean; result?: true}; read?: {iteration: T; property: "done" | "value"; done?: boolean; getter?: T; lookup?: T; proxyTarget?: T}; cleanup?: {reason: T; callee?: T; getter?: true} }
  | { kind: "unsupported" };

export function mapIteratorSnapshot<T, U>(snapshot: IteratorSnapshot<T>, map: (value: T) => U): IteratorSnapshot<U> {
  if (snapshot.kind === "unsupported") throw new TypeError("Host-owned iterator cannot be portably snapshotted.");
  if (snapshot.kind === "async-from-sync") return { kind: snapshot.kind, inner: mapIteratorSnapshot(snapshot.inner, map),
    ...(snapshot.operation === undefined ? {} : {operation: {method: snapshot.operation.method, ...(snapshot.operation.close ? {close: true as const} : {}),
      ...(snapshot.operation.lookup === undefined ? {} : {lookup: map(snapshot.operation.lookup)})}}),
    ...(snapshot.prepare === undefined ? {} : {prepare: {value: map(snapshot.prepare.value), done: snapshot.prepare.done,
      ...(snapshot.prepare.result ? {result: true as const} : {})}}),
    ...(snapshot.read === undefined ? {} : {read: {property: snapshot.read.property, ...(snapshot.read.done === undefined ? {} : {done: snapshot.read.done}),
      iteration: map(snapshot.read.iteration),
      ...(snapshot.read.getter === undefined ? {} : {getter: map(snapshot.read.getter)}),
      ...(snapshot.read.lookup === undefined ? {} : {lookup: map(snapshot.read.lookup)}),
      ...(snapshot.read.proxyTarget === undefined ? {} : {proxyTarget: map(snapshot.read.proxyTarget)})}}),
    ...(snapshot.cleanup === undefined ? {} : {cleanup: {reason: map(snapshot.cleanup.reason),
      ...(snapshot.cleanup.callee === undefined ? {} : {callee: map(snapshot.cleanup.callee)}), ...(snapshot.cleanup.getter ? {getter: true as const} : {})}}) };
  return snapshot.kind === "guest" ? { ...snapshot, value: map(snapshot.value), next: map(snapshot.next) }
    : { ...snapshot, value: map(snapshot.value) };
}

export async function restoreSandboxIterator(snapshot: IteratorSnapshot, budget: Budget, context: SandboxCallContext, signal?: AbortSignal, savedOperation?: {method: "return" | "throw"; callee: SandboxValue; getter?: true; delegated?: true}): Promise<SandboxIterator> {
  if (snapshot.kind === "unsupported") throw new TypeError("Host-owned iterator cannot be restored.");
  if (snapshot.kind === "guest") return guestIterator(snapshot.value, snapshot.next, snapshot.async, budget, context, signal, savedOperation);
  if (snapshot.kind === "async-from-sync") return asyncFromSyncIterator(await restoreSandboxIterator(snapshot.inner, budget, context, signal,
    snapshot.cleanup === undefined ? snapshot.read !== undefined ? undefined
      : snapshot.operation?.close && savedOperation !== undefined ? {...savedOperation, method: "return"} : savedOperation
      : {method: "return", callee: snapshot.cleanup.callee, getter: snapshot.cleanup.getter}), budget, signal, context,
      snapshot.operation === undefined && snapshot.read === undefined && snapshot.prepare === undefined && snapshot.cleanup === undefined && savedOperation?.delegated
        ? {...snapshot, operation: {method: savedOperation.method}} : snapshot);
  if (isGuestHostObject(snapshot.value)) {
    const iterator = getHostObjectIterator(snapshot.value, snapshot.index, snapshot.exhausted);
    if (iterator === undefined) throw new TypeError("Restored host object lacks indexed support.");
    return iterator;
  }
  if (Array.isArray(snapshot.value) || isSandboxArguments(snapshot.value)) return arrayIterator(snapshot.value, context, budget, snapshot.index);
  const iterator = isSandboxGenerator(snapshot.value)
    ? Object.assign(generatorObjectIterator(snapshot.value, budget, context),
        snapshot.value.async ? { asyncProtocol: true as const } : {})
    : getSandboxIterator(snapshot.value, budget, context);
  if (iterator === undefined) throw new TypeError("Invalid builtin iterator snapshot.");
  // Builtin cursor restoration never invokes a guest iterator factory or next getter.
  for (let index = 0; index < snapshot.index; index++) await iterator.next();
  return iterator;
}

export async function acquireSandboxIterator(
  value: SandboxValue,
  budget: Budget,
  context: SandboxCallContext,
  asyncProtocol = false,
  signal?: AbortSignal,
  acquisition?: IteratorAcquisition
): Promise<SandboxIterator | undefined> {
  if (value === null || value === undefined) return undefined;
  if (asyncProtocol && acquisition?.fromSync) {
    const iterator = await acquireSandboxIterator(value, budget, context, false, signal, acquisition);
    return iterator === undefined ? undefined : asyncFromSyncIterator(iterator, budget, signal, context);
  }
  if (acquisition?.factory !== undefined) {
    return getSandboxIteratorFromMethod(value, acquisition.factory, budget, context, asyncProtocol, signal, acquisition);
  }
  const key = asyncProtocol ? Symbol.asyncIterator : Symbol.iterator;
  if (context.getProperty === undefined || isGuestHostObject(value))
    return asyncProtocol
      ? getSandboxAsyncIterator(value, budget, context, signal)
      : getSandboxIterator(value, budget, context);
  if (acquisition?.phase !== "method") {
    const lookupTarget = value !== undefined && value !== null && typeof value !== "object"
      ? getBoxedPrototype(value, budget) : value;
    let proxy = false;
    const descriptor = getSandboxPropertyDescriptor(lookupTarget, key, budget, () => { proxy = true; }, undefined,
      acquisition === undefined ? undefined : acquisition.lookup ??= {});
    if (acquisition !== undefined) delete acquisition.lookup;
    if (descriptor === undefined && !proxy &&
        !(isSandboxRegExpIterator(value) && !asyncProtocol && getSandboxPropertyDescriptor(value, "next", budget) !== undefined)) {
      if (isSandboxGenerator(value)) {
        if (!hasExplicitSandboxPrototype(value) && (value.async === true) === asyncProtocol && getSandboxPropertyDescriptor(value, "next", budget) !== undefined)
          return guestIterator(value, await context.getProperty(value, "next"), asyncProtocol, budget, context, signal);
      }
      // An installed guest prototype makes the absence of the method observable.
      // Only legacy callers without that prototype may use implicit built-ins.
      if (!asyncProtocol && (typeof value === "string" ? lookupTarget !== undefined
        : (Array.isArray(value) || isSandboxBox(value) || isSandboxMap(value) || isSandboxSet(value) || isSandboxCollectionIterator(value)) &&
          (hasExplicitSandboxPrototype(value) || getSandboxPrototype(value, budget) !== null))) return undefined;
      if (!asyncProtocol) {
        const iterator = getSandboxIterator(value, budget, context);
        if (iterator !== undefined) return iterator;
      } else {
        if (isSandboxGenerator(value) && value.async && !hasExplicitSandboxPrototype(value))
          return getSandboxAsyncIterator(value, budget, context, signal);
        if (acquisition !== undefined) acquisition.fromSync = true;
        const iterator = await acquireSandboxIterator(value, budget, context, false, signal, acquisition);
        return iterator === undefined ? undefined : asyncFromSyncIterator(iterator, budget, signal, context);
      }
    }
  }
  if (acquisition !== undefined) acquisition.phase = "method";
  const factory = await context.getProperty(value, key);
  if (acquisition !== undefined) delete acquisition.phase;
  // Legacy interpret callers can supply built-ins installed under another
  // budget while their evaluation context still uses implicit array iteration.
  if (!asyncProtocol && factory === undefined && Array.isArray(value) && !hasExplicitSandboxPrototype(value)) {
    const installed = getSandboxPropertyDescriptor(value, key, budget)?.value;
    if (typeof installed === "object" && installed !== null &&
        getIntrinsicIdentity(installed) === JSON.stringify(["Array", "prototype", "values"]))
      return arrayIterator(value, context, budget);
  }
  if (factory === null || factory === undefined) {
    if (!asyncProtocol) return undefined;
    if (acquisition !== undefined) acquisition.fromSync = true;
    const iterator = await acquireSandboxIterator(value, budget, context, false, signal, acquisition);
    return iterator === undefined ? undefined : asyncFromSyncIterator(iterator, budget, signal, context);
  }
  if (acquisition !== undefined) acquisition.factory = factory;
  return getSandboxIteratorFromMethod(value, factory, budget, context, asyncProtocol, signal, acquisition);
}

export async function getSandboxIteratorFromMethod(
  value: SandboxValue,
  factory: SandboxValue,
  budget: Budget,
  context: SandboxCallContext,
  asyncProtocol = false,
  signal?: AbortSignal,
  acquisition?: IteratorAcquisition
): Promise<SandboxIterator> {
  if (!asyncProtocol && isSandboxArguments(value) && typeof factory === "function" && factory === Array.prototype.values)
    return arrayIterator(value, context, budget);
  if (!isSandboxClosure(factory)) {
    if (typeof factory !== "function") throw new TypeError("Iterator method must be callable.");
    if (asyncProtocol) return nativeAsyncIterator(value, factory, signal);
    const iterator = Reflect.apply(factory, value, []) as Iterator<SandboxValue>;
    if ((typeof iterator !== "object" && typeof iterator !== "function") || iterator === null)
      throw new TypeError("Iterator must be an object.");
    return syncIterator(iterator);
  }
  const iterator = acquisition?.iteratorObject ?? await invokeBuiltinClosure(factory, [], budget, context, value);
  if ((typeof iterator !== "object" && typeof iterator !== "function") || iterator === null)
    throw new TypeError("Iterator must be an object.");
  if (acquisition !== undefined) {
    acquisition.iteratorObject = iterator;
    acquisition.phase = "next";
  }
  if (!asyncProtocol && isSandboxGenerator(iterator) && !iterator.async &&
      !hasExplicitSandboxPrototype(iterator) && getSandboxPropertyDescriptor(iterator, "next", budget, undefined, undefined,
        acquisition === undefined ? undefined : acquisition.lookup ??= {}) === undefined) {
    if (acquisition !== undefined) delete acquisition.lookup;
    return getSandboxIterator(iterator, budget, context)!;
  }
  const next = await context.getProperty!(iterator, "next");
  return guestIterator(iterator, next, asyncProtocol, budget, context, signal);
}

function guestIterator(iterator: SandboxValue, next: SandboxValue, asyncProtocol: boolean, budget: Budget, context: SandboxCallContext, signal?: AbortSignal, savedOperation?: {method: "return" | "throw"; callee: SandboxValue; getter?: true}): SandboxIterator {
  const resumeAwait = async (state: IteratorAwaitState, value: () => Promise<SandboxValue>): Promise<IteratorResult<SandboxValue>> => {
    if (state.kind !== "result") throw new TypeError("Invalid async iterator await state.");
    const result = await value();
    if ((typeof result !== "object" && typeof result !== "function") || result === null)
      throw new TypeError("Iterator result must be an object.");
    return result as unknown as IteratorResult<SandboxValue>;
  };
  const invoke = async (
    operation: SandboxValue,
    args: readonly SandboxValue[]
  ): Promise<IteratorResult<SandboxValue>> => {
    if (!isSandboxClosure(operation)) throw new TypeError("Iterator operation must be callable.");
    const returned = wrapper.invokeOperation === undefined
      ? await invokeBuiltinClosure(operation, args, budget, context, iterator)
      : await wrapper.invokeOperation(operation, iterator, args);
    if (asyncProtocol && wrapper.awaitValue !== undefined)
      return resumeAwait({kind: "result"}, () => wrapper.awaitValue!(returned, {kind: "result"}));
    const result = asyncProtocol ? await awaitSandboxValue(returned, signal, budget, context) : returned;
    if ((typeof result !== "object" && typeof result !== "function") || result === null)
      throw new TypeError("Iterator result must be an object.");
    return result as unknown as IteratorResult<SandboxValue>;
  };
  const wrapper: SandboxIterator = {
    resumeAwait,
    ...(asyncProtocol ? { asyncProtocol: true as const } : {}),
    asynchronous: true,
    retainedValue: [iterator, next],
    snapshot: () => ({ kind: "guest", value: iterator, next, async: asyncProtocol }),
    next: (...args) => invoke(next, args),
    getOperation: async (method, progress) => {
      // A suspended operation has already read its observable method property.
      const invokeGetter = (callee: SandboxClosure, args: readonly SandboxValue[], receiver: SandboxValue) =>
        wrapper.invokeOperation === undefined ? invokeBuiltinClosure(callee, args, budget, context, receiver)
          : wrapper.invokeOperation(callee, receiver, args, true);
      const lookupContext: SandboxCallContext = progress === undefined ? context : {...context, invokeClosure: invokeGetter,
        getProperty: (target, key, _source, child) => sandboxGetProperty(target, key, target, budget, lookupContext, undefined, child)};
      const operation = method === "next" ? next : method === savedOperation?.method && !savedOperation.getter ? savedOperation.callee
        : progress !== undefined
        ? await sandboxGetProperty(iterator, method, iterator, budget, lookupContext, undefined, progress)
        : method === savedOperation?.method
        ? savedOperation.getter ? await invokeGetter(savedOperation.callee as SandboxClosure, [], iterator) : savedOperation.callee
        : await readIteratorProperty(iterator, method, budget, context, invokeGetter);
      if (method === savedOperation?.method) savedOperation = undefined;
      return method !== "next" && (operation === undefined || operation === null)
        ? undefined
        : (...args) => invoke(operation, args);
    },
    readResultProperty: async (result, property, invoke, invokeProxy, progress) => {
      if (progress !== undefined) {
        const lookupContext: SandboxCallContext = {...context, invokeClosure: invoke,
          getProperty: (target, key, _source, child) => sandboxGetProperty(target, key, target, budget, lookupContext, undefined, child)};
        return {value: await sandboxGetProperty(result as unknown as SandboxValue, property,
          result as unknown as SandboxValue, budget, lookupContext, undefined, progress)};
      }
      return {value: await (invoke === undefined ? context.getProperty!(result as unknown as SandboxValue, property)
        : readIteratorProperty(result as unknown as SandboxValue, property, budget, context, invoke, invokeProxy))};
    }
  };
  return wrapper;
}

export async function readIteratorResult(
  iterator: SandboxIterator,
  result: IteratorResult<SandboxValue>,
  property: "done" | "value",
  invoke?: SandboxCallContext["invokeClosure"],
  invokeProxy?: SandboxCallContext["invokeClosure"],
  progress?: PropertyOperationState
): Promise<{ value: SandboxValue }> {
  // Box the property value so this runtime await does not assimilate a guest value.
  return iterator.readResultProperty === undefined
    ? { value: result[property] }
    : iterator.readResultProperty(result, property, invoke, invokeProxy, progress);
}

export function getSandboxAsyncIterator(
  value: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  signal?: AbortSignal
): SandboxIterator | undefined {
  if (isSandboxGenerator(value) && value.async) {
    return hasExplicitSandboxPrototype(value) ? context?.getProperty === undefined
      ? guestProtocolAdapter(value, budget, context, true, signal) : undefined
      : Object.assign(generatorObjectIterator(value, budget, context), {asyncProtocol: true as const});
  }
  if (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    !isGuestHostObject(value)
  ) {
    const method = (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator];
    if (method !== undefined && method !== null) {
      return nativeAsyncIterator(value, method, signal);
    }
  }
  const iterator = getSandboxIterator(value, budget, context);
  return iterator === undefined ? undefined : asyncFromSyncIterator(iterator, budget, signal, context);
}

function nativeAsyncIterator(
  value: SandboxValue,
  method: unknown,
  signal?: AbortSignal
): SandboxIterator {
  if (typeof method !== "function") throw new TypeError("Async iterator method must be callable.");
  const iterator = Reflect.apply(method, value, []) as Record<string, unknown>;
  if ((typeof iterator !== "object" && typeof iterator !== "function") || iterator === null) {
    throw new TypeError("Async iterator must be an object.");
  }
  const next = iterator.next;
  const resumeAwait = async (state: IteratorAwaitState, value: () => Promise<SandboxValue>): Promise<IteratorResult<SandboxValue>> => {
    if (state.kind !== "result") throw new TypeError("Invalid native iterator await state.");
    const {result} = await value() as unknown as {result: IteratorResult<SandboxValue>};
    if ((typeof result !== "object" && typeof result !== "function") || result === null)
      throw new TypeError("Iterator result must be an object.");
    return {
      get done() { return result.done; },
      get value() { return result.value; }
    };
  };
  const invoke = async (
    operation: unknown,
    args: readonly SandboxValue[]
  ): Promise<IteratorResult<SandboxValue>> => {
    if (typeof operation !== "function")
      throw new TypeError("Async iterator operation must be callable.");
    const pending = Promise.resolve(Reflect.apply(operation, iterator, args)).then((result) => ({
      result
    }));
    // Keep protocol reads lazy without re-assimilating the result's `then` property.
    return resumeAwait({kind: "result"}, () => wrapper.awaitValue === undefined
      ? awaitWithSignal(pending, signal)
      : wrapper.awaitValue(createSandboxPromise(pending), {kind: "result"}));
  };
  const wrapper: SandboxIterator = {
    resumeAwait,
    asyncProtocol: true,
    retainedValue: value,
    next: (...args) => invoke(next, args),
    get return() {
      const operation = iterator.return;
      return operation === undefined || operation === null
        ? undefined
        : (...args: [value?: SandboxValue]) => invoke(operation, args);
    },
    get throw() {
      const operation = iterator.throw;
      return operation === undefined || operation === null
        ? undefined
        : (...args: [value?: SandboxValue]) => invoke(operation, args);
    }
  };
  return wrapper;
}

function asyncFromSyncIterator(
  iterator: SandboxIterator,
  budget: Budget,
  signal?: AbortSignal,
  context?: SandboxCallContext,
  restored?: Extract<IteratorSnapshot, {kind: "async-from-sync"}>
): SandboxIterator {
  let readState = restored?.read === undefined ? undefined : {...restored.read};
  let preparation = restored?.prepare === undefined ? undefined : {...restored.prepare};
  let cleanup = restored?.cleanup === undefined ? undefined : {...restored.cleanup};
  let operationState = restored?.operation === undefined ? undefined : {...restored.operation};
  const resumeAwait = async (state: IteratorAwaitState, value: () => Promise<SandboxValue>): Promise<IteratorResult<SandboxValue>> => {
    if (state.kind !== "value") throw new TypeError("Invalid async-from-sync await state.");
    try {
      const resolved = await value();
      return state.result ? resolved as unknown as IteratorResult<SandboxValue> : {done: state.done, value: resolved};
    }
    catch (error) {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      if (state.closeOnReject && !state.result) await closeIterator(iterator, true);
      throw error;
    }
  };
  const invoke = async (
    method: "next" | "return" | "throw",
    args: [value?: SandboxValue],
    progress?: PropertyOperationState
  ): Promise<IteratorResult<SandboxValue>> => {
    const adapted = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
    let awaited: SandboxValue = adapted.promise;
    // Loop closing owns its lookup in the for-of frame; delegation keeps it here.
    if (method !== "next" && wrapper.delegated && wrapper.suspendOperation !== undefined && progress === undefined &&
        preparation === undefined && readState === undefined && cleanup === undefined)
      operationState ??= {method, lookup: {phase: "init"}};
    const invokeOperation: SandboxIterator["invokeOperation"] = wrapper.invokeOperation === undefined ? undefined
      : (callee, receiver, args, getter, proxyTarget, property) => {
        if (!getter && operationState !== undefined) delete operationState.lookup;
        return wrapper.invokeOperation!(callee, receiver, args, getter, proxyTarget, property ?? operationState?.lookup as PropertyOperationState | undefined);
      };
    const savedRead = readState;
    let done = preparation?.done ?? savedRead?.done ?? false;
    let failure = cleanup === undefined ? undefined : {value: cleanup.reason};
    let closeOnFailure = cleanup !== undefined;
    if (failure === undefined) {
      try {
        const previous = iterator.invokeOperation;
        let operation: SandboxIterator["next"] | undefined;
        iterator.invokeOperation = invokeOperation;
        try {
          if (operationState !== undefined) await wrapper.suspendOperation?.();
          if (savedRead === undefined && preparation === undefined && !operationState?.close)
            operation = iterator.getOperation === undefined ? iterator[method] : await iterator.getOperation(method, progress ?? operationState?.lookup as PropertyOperationState | undefined);
        }
        finally {iterator.invokeOperation = previous;}
        if (preparation?.result || operation === undefined && savedRead === undefined && preparation === undefined) {
          done = true;
          if (method === "throw") {
            if (operationState !== undefined && !operationState.close) operationState = {method: "throw", close: true, lookup: {phase: "init"}};
            iterator.invokeOperation = invokeOperation;
            try {await closeIterator(iterator, false, undefined, operationState?.lookup as PropertyOperationState | undefined);}
            finally {iterator.invokeOperation = previous;}
            operationState = undefined;
            throw new TypeError("Delegated iterator does not provide a throw method.");
          }
          operationState = undefined;
          // Retain resolution of the complete result, including its `then`
          // lookup, before awaiting the adapter promise.
          preparation ??= {value: createIteratorResult(args[0], true, budget), done: true, result: true};
          try {awaited = wrapper.prepareValue === undefined ? await prepareAwaitedPromise(preparation.value, budget, context)
            : await wrapper.prepareValue(preparation.value, {kind: "value", done: true, closeOnReject: false, result: true});}
          finally {preparation = undefined;}
        } else {
          let resultValue: SandboxValue;
          if (preparation !== undefined) resultValue = preparation.value;
          else {
          let result: IteratorResult<SandboxValue>;
          iterator.invokeOperation = invokeOperation;
          try {
            if (savedRead !== undefined) result = savedRead.iteration as unknown as IteratorResult<SandboxValue>;
            else {
              const returned = operation!(...args);
              result = iterator.generator || iterator.asynchronous ? await returned : returned as IteratorResult<SandboxValue>;
            }
          } finally {iterator.invokeOperation = previous;}
          operationState = undefined;
          if ((typeof result !== "object" && typeof result !== "function") || result === null)
            throw new TypeError("Iterator result must be an object.");
          const read = async (property: "done" | "value"): Promise<{value: SandboxValue}> => {
            if (wrapper.suspendOperation !== undefined) {
              readState = savedRead?.property === property && savedRead.lookup !== undefined ? savedRead
                : {iteration: result as unknown as SandboxValue, property, ...(property === "value" ? {done} : {}), lookup: {phase: "init"}};
              await wrapper.suspendOperation();
            }
            const invoke = async (getter: SandboxClosure, args: readonly SandboxValue[], receiver: SandboxValue, proxyTarget?: SandboxValue) => {
              readState = {...readState, iteration: result as unknown as SandboxValue, property, getter, ...(property === "value" ? {done} : {}),
                ...(proxyTarget === undefined ? {} : {proxyTarget})};
              try {
                return wrapper.invokeOperation === undefined ? await invokeBuiltinClosure(getter, args, budget, context, receiver)
                  : await wrapper.invokeOperation(getter, receiver, args, true, proxyTarget, readState.lookup as PropertyOperationState | undefined);
              } finally {if (readState?.lookup === undefined) readState = undefined;}
            };
            if (savedRead?.property === property && savedRead.lookup === undefined) {
              if (!isSandboxClosure(savedRead.getter)) throw new TypeError("Invalid async-from-sync result getter.");
              const value = await invoke(savedRead.getter, [], result as unknown as SandboxValue, savedRead.proxyTarget);
              readState = undefined;
              return {value: savedRead.proxyTarget === undefined ? value : await finishProxyGet(savedRead.proxyTarget, property, value, budget, context)};
            }
            try {
              const value = await readIteratorResult(iterator, result, property, wrapper.invokeOperation === undefined ? undefined : (callee, args, receiver) => invoke(callee, args, receiver),
                wrapper.invokeOperation === undefined ? undefined : (callee, args, receiver) => invoke(callee, args, receiver, args[0]), readState?.lookup as PropertyOperationState | undefined);
              readState = undefined;
              return value;
            } catch (error) {await wrapper.suspendOperation?.(error); throw error;}
          };
          if (savedRead?.property !== "value") done = Boolean((await read("done")).value);
          resultValue = (await read("value")).value;
          }
          preparation = {value: resultValue, done};
          // AsyncFromSyncIteratorContinuation closes only failures from value
          // resolution; iterator calls and result reads reject directly.
          closeOnFailure = !done && method !== "return";
          let source: SandboxPromise;
          try {source = wrapper.prepareValue === undefined ? await prepareAwaitedPromise(resultValue, budget, context)
            : await wrapper.prepareValue(resultValue, {kind: "value", done, closeOnReject: !done && method !== "return", result: true});}
          finally {preparation = undefined;}
          attachPendingPromiseReaction(source, adapted, undefined, undefined, budget, context, undefined,
            {done, ...(!done && method !== "return" ? {close: iterator} : {})});
        }
      } catch (error) {
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          if (operationState !== undefined) await wrapper.suspendOperation?.(error);
          throw error;
        }
        operationState = undefined;
        readState = undefined;
        failure = {value: createThrowCompletion(error, budget, context?.stack ?? []).value};
      }
    }
    if (failure !== undefined) {
      if (closeOnFailure) {
        const closing: NonNullable<typeof cleanup> = {reason: failure.value};
        cleanup = closing;
        const previous = iterator.invokeOperation;
        if (wrapper.invokeOperation !== undefined) iterator.invokeOperation = (callee, receiver, args, getter) => {
          closing.callee = callee;
          if (getter) closing.getter = true; else delete closing.getter;
          return wrapper.invokeOperation!(callee, receiver, args, getter);
        };
        try {await closeIterator(iterator, true);}
        finally {iterator.invokeOperation = previous; cleanup = undefined;}
      }
      await adapted.reject.call([failure.value], context);
    }
    const state: IteratorAwaitState = {kind: "value", done, closeOnReject: !done && method !== "return", result: true};
    return resumeAwait(state, () => wrapper.awaitValue === undefined
      ? awaitSandboxValue(awaited, signal, budget, context)
      : wrapper.awaitValue(awaited, state));
  };
  const wrapper: SandboxIterator = {
    resumeAwait,
    asyncProtocol: true,
    snapshotIndex: iterator.snapshotIndex,
    snapshot: () => ({ kind: "async-from-sync", inner: iterator.snapshot?.() ?? { kind: "unsupported" }, ...(operationState === undefined ? {} : {operation: {...operationState}}), ...(preparation === undefined ? {} : {prepare: {...preparation}}), ...(readState === undefined ? {} : {read: {...readState}}), ...(cleanup === undefined ? {} : {cleanup: {...cleanup}}) }),
    get retainedValue() {
      return readState === undefined && cleanup === undefined && preparation === undefined && operationState === undefined ? iterator.retainedValue
        : [iterator.retainedValue, operationState?.lookup, preparation?.value, readState?.iteration, readState?.lookup, readState?.getter, readState?.proxyTarget, cleanup?.reason, cleanup?.callee];
    },
    getOperation: async (method, progress) => (...args) => invoke(method, args, progress),
    next: (...args) => invoke("next", args),
    return: (...args) => invoke("return", args),
    throw: (...args) => invoke("throw", args)
  };
  return wrapper;
}

export async function closeIterator(
  iterator: SandboxIterator,
  preserveThrow = false,
  awaitResult: <T>(pending: Promise<T>) => Promise<T> = suspendJob,
  progress?: PropertyOperationState
): Promise<void> {
  try {
    const close =
      iterator.getOperation === undefined ? iterator.return : await iterator.getOperation("return", progress);
    if (close === undefined) return;
    const returned = close();
    const result = iterator.asyncProtocol
      ? iterator.awaitValue === undefined ? await awaitResult(Promise.resolve(returned)) : await returned
      : iterator.generator || iterator.asynchronous
        ? await returned
        : returned;
    if ((typeof result !== "object" && typeof result !== "function") || result === null) {
      throw new TypeError("Iterator return result must be an object.");
    }
  } catch (error) {
    if (!preserveThrow || isFatalSandboxError(error) || isFatalHostError(error))
      throw error;
  }
}

export function getSandboxIterator(
  value: SandboxValue,
  budget?: Budget,
  context?: SandboxCallContext
): SandboxIterator | undefined {
  if (isSandboxBox(value) && typeof boxedValue(value) === "string") {
    const primitive = boxedValue(value);
    let text: string | undefined;
    let iterator: SandboxIterator | undefined;
    let initialized: Promise<void> | undefined;
    return {
      asynchronous: true,
      get retainedValue() {
        return text === primitive ? undefined : text;
      },
      next: async () => {
        initialized ??= Promise.resolve(sandboxString(value, budget ?? new Budget(), context)).then(
          (converted) => {
            text = converted;
            iterator = syncIterator(converted[Symbol.iterator]());
          }
        );
        await initialized;
        return iterator!.next();
      }
    };
  }
  if (isSandboxCollectionIterator(value) && hasExplicitSandboxPrototype(value))
    return context?.getProperty === undefined ? guestProtocolAdapter(value, budget ?? new Budget(), context, false) : undefined;
  if (isSandboxCollectionIterator(value))
    return { next: () => nextCollectionIterator(value, budget), snapshotIndex: () => 0,
      snapshot: () => ({ kind: "builtin", value, index: 0 }) };
  if (isSandboxRegExpIterator(value) && hasExplicitSandboxPrototype(value))
    return context?.getProperty === undefined ? guestProtocolAdapter(value, budget ?? new Budget(), context, false) : undefined;
  if (isSandboxRegExpIterator(value)) {
    if (context !== undefined && budget !== undefined)
      return { asynchronous: true, next: () => nextObservableRegExpIterator(value, budget, context), snapshotIndex: () => 0,
        snapshot: () => ({ kind: "builtin", value, index: 0 }) };
    return { next: () => nextRegExpIterator(value, budget), snapshotIndex: () => 0,
      snapshot: () => ({ kind: "builtin", value, index: 0 }) };
  }
  if (isGuestHostObject(value)) return getHostObjectIterator(value);
  if (isNumericTypedArray(value)) {
    if (hasExplicitSandboxPrototype(value) || (budget !== undefined && typedArrayPrototypes.has(budget.realm))) {
      if (getSandboxPropertyDescriptor(value, Symbol.iterator, budget) === undefined) return undefined;
      return guestProtocolAdapter(value, budget ?? new Budget(), context, false);
    }
    return syncIterator(Float32Array.prototype.values.call(value));
  }
  if (isSandboxGenerator(value)) {
    if (value.async) return undefined;
    if (hasExplicitSandboxPrototype(value)) return context?.getProperty === undefined
      ? guestProtocolAdapter(value, budget ?? new Budget(), context, false) : undefined;
    return generatorObjectIterator(value, budget, context);
  }

  if (typeof value === "string") {
    const iterator = value[Symbol.iterator]();
    let index = 0;
    return {
      snapshot: () => ({ kind: "builtin", value, index }),
      next: () => {
        const result = iterator.next();
        if (!result.done) index++;
        return result;
      }
    };
  }

  if (isSandboxMap(value)) {
    return collectionIterator(value.entries, value);
  }

  if (isSandboxSet(value)) {
    return collectionIterator(value.values, value);
  }

  if (Array.isArray(value) && hasExplicitSandboxPrototype(value))
    return context?.getProperty === undefined
      ? guestProtocolAdapter(value, budget ?? new Budget(), context, false) : undefined;
  if (Array.isArray(value) && context?.getProperty !== undefined) {
    return arrayIterator(value, context, budget);
  }

  if ((typeof value !== "object" && typeof value !== "function") || value === null) {
    return undefined;
  }

  const iteratorMethod = (value as { [Symbol.iterator]?: unknown })[Symbol.iterator];
  if (iteratorMethod === undefined || iteratorMethod === null) return undefined;
  if (typeof iteratorMethod !== "function") {
    throw new TypeError("Iterator method must be callable.");
  }

  const iterator = Reflect.apply(iteratorMethod, value, []) as Iterator<SandboxValue>;
  if ((typeof iterator !== "object" && typeof iterator !== "function") || iterator === null) {
    throw new TypeError("Iterator must be an object.");
  }
  return syncIterator(iterator);
}

function arrayIterator(value: SandboxValue[] | SandboxArguments, context: SandboxCallContext, budget?: Budget, initialIndex = 0): SandboxIterator {
  let index = initialIndex;
  return {
    asynchronous: true,
    snapshotIndex: () => index,
    snapshot: () => ({ kind: "builtin", value, index }),
    next: async () => {
      const length = Array.isArray(value) ? value.length
        : await sandboxNumber(await context.getProperty!(value, "length"), budget ?? new Budget(), context);
      if (index >= (Number.isNaN(length) ? 0 : Math.min(Math.max(Math.trunc(length), 0), Number.MAX_SAFE_INTEGER)))
        return { done: true, value: undefined };
      budget?.visitNode();
      return { done: false, value: await context.getProperty!(value, index++) };
    }
  };
}

function collectionIterator(
  collection: Map<SandboxValue, SandboxValue> | Set<SandboxValue>,
  value: SandboxValue
): SandboxIterator {
  let iterator: Iterator<SandboxValue> = collection[Symbol.iterator]();
  let exhausted = false;
  const adapter: SandboxIterator = {
    ...syncIterator({
      next: () => {
        if (exhausted) return { done: true, value: undefined };
        const result = iterator.next();
        exhausted = result.done === true;
        return result;
      }
    }),
    snapshotIndex: () => {
      if (exhausted) return collection.size;
      let remaining = 0;
      while (!iterator.next().done) remaining += 1;
      const index = collection.size - remaining;
      iterator = collection[Symbol.iterator]();
      for (let skipped = 0; skipped < index; skipped += 1) iterator.next();
      return index;
    }
  };
  adapter.snapshot = () => ({ kind: "builtin", value, index: adapter.snapshotIndex!() });
  return adapter;
}


function guestProtocolAdapter(
  value: SandboxValue,
  budget: Budget,
  context: SandboxCallContext | undefined,
  asyncProtocol: boolean,
  signal?: AbortSignal
): SandboxIterator {
  // Direct adapters still need guest property reads, receiver binding and
  // cached next methods without exposing native iterator objects.
  const bridge: SandboxCallContext = {
    ...context,
    stack: context?.stack ?? [],
    thisValue: value,
    invokeClosure: (closure, args, receiver, construct) => invokeBuiltinClosure(closure, args, budget, context, receiver, construct),
    getProperty: (target, key) => {
      const descriptor = getSandboxPropertyDescriptor(target, key, budget);
      return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, target, bridge, true);
    }
  };
  let resolved: SandboxIterator | undefined;
  let pending: Promise<SandboxIterator> | undefined;
  const initialize = () => pending ??= acquireSandboxIterator(value, budget, bridge, asyncProtocol, signal).then(iterator => {
    if (iterator === undefined) throw new TypeError("Value does not provide an iterator protocol.");
    return resolved = iterator;
  });
  return {
    asynchronous: true,
    ...(asyncProtocol ? { asyncProtocol: true as const } : {}),
    get retainedValue() { return [value, resolved?.retainedValue]; },
    snapshot: () => resolved?.snapshot?.() ?? { kind: "unsupported" },
    next: async (...args) => (await initialize()).next(...args),
    getOperation: async method => {
      const iterator = await initialize();
      return iterator.getOperation === undefined ? iterator[method] : iterator.getOperation(method);
    },
    readResultProperty: async (result, property) => readIteratorResult(await initialize(), result, property)
  };
}

function generatorObjectIterator(generator: SandboxGenerator, budget?: Budget, context?: SandboxCallContext): SandboxIterator {
  const iterator = generatorIterator(generator, budget, context);
  if (context?.getProperty === undefined) return iterator;
  return Object.assign(iterator, {
    getOperation: async method => {
      if (method === "next" || (!hasExplicitSandboxPrototype(generator) &&
          getSandboxPropertyDescriptor(generator, method, budget) === undefined)) return iterator[method];
      const operation = await context.getProperty!(generator, method);
      if (operation === undefined || operation === null) return undefined;
      if (!isSandboxClosure(operation)) throw new TypeError("Iterator operation must be callable.");
      return async (...args) => {
        const result = await invokeBuiltinClosure(operation, args, budget ?? new Budget(), context, generator);
        return (generator.async ? await awaitSandboxValue(result, undefined, budget, context) : result) as unknown as IteratorResult<SandboxValue>;
      };
    },
    readResultProperty: async (result, property) => ({
      value: await context.getProperty!(result as unknown as SandboxValue, property)
    })
  } satisfies Partial<SandboxIterator>);
}

export function generatorIterator(generator: SandboxGenerator, budget?: Budget, context?: SandboxCallContext): SandboxIterator {
  const invoke = async (
    method: "next" | "return" | "throw",
    value?: SandboxValue
  ): Promise<IteratorResult<SandboxValue>> => {
    // GeneratorValidate is a language error; it must precede the host channel
    // guard and must not change the executing generator's state.
    const origin = getGeneratorOrigin(generator);
    if (generator.state === "running" || origin?.checkpoint) throw new TypeError("Generator is already executing.");
    const leaveRunning = enterRunningState(generator);
    generator.state = "running";
    try {
      let result = await generator.channel[method](value, origin === undefined);
      while (!result.done && result.yieldedResult === executionCheckpoint) {
        if (origin === undefined) throw new TypeError("Missing generator checkpoint owner.");
        generator.state = "suspended";
        origin.checkpoint = true;
        let resume: "next" | "throw" = "next";
        let reason: SandboxValue;
        try {
          if (SandboxJobQueue.pauseRequested) await SandboxJobQueue.checkpoint();
        } catch (error) {
          if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
          resume = "throw";
          reason = createThrowCompletion(error, budget ?? new Budget(), context?.stack ?? []).value;
        } finally {delete origin.checkpoint;}
        generator.state = "running";
        result = await generator.channel[resume](reason, false);
      }
      generator.state = result.done ? "done" : "suspended";
      return result.yieldedResult !== undefined
        ? result.yieldedResult as IteratorResult<SandboxValue>
        : createIteratorResult(result.value as SandboxValue, result.done === true, budget);
    } catch (error) {
      generator.state = "done";
      throw error;
    } finally {
      leaveRunning();
    }
  };

  const request = (method: "next" | "return" | "throw", value?: SandboxValue) => {
    if (!generator.async) return invoke(method, value);
    const pending = enqueueAsyncGeneratorRequest(generator, method, value, budget ?? new Budget(), context);
    return (wrapper.awaitValue === undefined ? pending.promise : wrapper.awaitValue(pending, {kind: "result"})) as unknown as Promise<IteratorResult<SandboxValue>>;
  };

  const wrapper: SandboxIterator = {
    ...(generator.async ? {resumeAwait: async (state: IteratorAwaitState, value: () => Promise<SandboxValue>) => {
      if (state.kind !== "result") throw new TypeError("Invalid generator iterator await state.");
      return await value() as unknown as IteratorResult<SandboxValue>;
    }} : {}),
    generator: true,
    snapshot: () => ({ kind: "builtin", value: generator, index: 0 }),
    readResultProperty: async (result, property) => ({ value: context?.getProperty !== undefined
      ? await context.getProperty(result as unknown as SandboxValue, property)
      : await sandboxGetProperty(result as unknown as SandboxValue, property, result as unknown as SandboxValue, budget ?? new Budget(), context) }),
    next: (value) => request("next", value),
    return: (value) => request("return", value),
    throw: (error) => request("throw", error)
  };
  return wrapper;
}

function syncIterator(iterator: Iterator<SandboxValue>): SandboxIterator {
  const next = iterator.next;
  const invoke = (
    method: (...args: [] | [SandboxValue]) => IteratorResult<SandboxValue>,
    args: readonly SandboxValue[]
  ) => {
    const leaveRunning = enterRunningState(iterator as object);
    try {
      return Reflect.apply(method, iterator, args);
    } finally {
      leaveRunning();
    }
  };
  return {
    next: (...args: [value?: SandboxValue]) => invoke(next, args),
    get return() {
      const method = iterator.return;
      if (method === undefined || method === null) return undefined;
      if (typeof method !== "function") throw new TypeError("Iterator return must be callable.");
      return (...args: [value?: SandboxValue]) => invoke(method, args);
    },
    get throw() {
      const method = iterator.throw;
      if (method === undefined || method === null) return undefined;
      if (typeof method !== "function") throw new TypeError("Iterator throw must be callable.");
      return (...args: [value?: SandboxValue]) => invoke(method, args);
    }
  };
}
