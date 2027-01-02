import {promiseContinuations} from "./promise-continuations.js";
import {asyncFunctionResultOwners} from "./async-function-driver.js";
import {assertSandboxDataDepth} from "../graph-depth.js";
import {reflectionMethods} from "./reflection-frame.js";
import {hostInputStates, reconnectHostInput, type HostCopyProgress, type HostInputProgress, type HostInputIdentity} from "./host-input-state.js";
import { restrictedArgumentsAccessors, retainedAccessorClosures } from "./accessors.js";
import {SnapshotValidationError} from "../error/shape.js";
import {invokeRawClosure} from "./values.js";
import {runCallTrampoline} from "./tail-call.js";
import {internalSymbols} from "./internal-symbols.js";
import {getClosureOrigin} from "./closure-origin.js";
import {classOrigins} from "./classes.js";
import { captureJobContext, captureJobScheduler, SandboxJobQueue, suspendJob } from "./jobs.js";
import { resolveSandboxValue, pendingPromiseFulfillers } from "./promise.js";
import { readNativeMap, readNativeSet, nativeMapIteratorNext, nativeSetIteratorNext } from "./native-collections.js";
import { getCollectionProperties, collectionGuestProperties } from "./collection-properties.js";
import { runDataCopy, type DataCopyOperation } from "./data-copy.js";
import { runResources, type RunResources } from "./resources.js";
import { nativeConstructorName } from "./native-constructor-name.js";
import { types } from "#safe-js-platform";
import { nativePromiseDataProperties } from "./native-promise-properties.js";
import { readNativeRegExp } from "./native-regexp.js";
import { importedPromises } from "./promise-state.js";
import { activePromiseTracker, observeSandboxPromise } from "./promise-tracker.js";
import { guestProxyStates } from "./guest-proxy.js";
import { prepareGuestProxyCall } from "./guest-proxy-call.js";
import { sandboxGetProperty } from "./guest-proxy-get.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { hostCapabilityIdentities, hostCallInvocations, type HostCallInvocation } from "./host-call-state.js";
import { moduleFunctionOrigins } from "./module-function-origin.js";
import { hostFunctionMetadata } from "./host-function-metadata.js";
import { copyNativeDate, dateDataProperties } from "./date.js";
import { createSandboxTemporalInstant, hostTemporalInstantEpoch } from "./temporal-instant.js";
import { createSandboxTemporalDuration, hostTemporalDurationFields } from "./temporal-duration.js";
import { createSandboxTemporalPlainTime, hostTemporalPlainTimeFields } from "./temporal-plain-time.js";
import { createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields } from "./temporal-plain-date-time.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields } from "./temporal-plain-date.js";
import { createSandboxTemporalPlainMonthDay, hostTemporalPlainMonthDayFields } from "./temporal-plain-month-day.js";
import { createSandboxTemporalPlainYearMonth, hostTemporalPlainYearMonthFields } from "./temporal-plain-year-month.js";
import { createSandboxTemporalZonedDateTime, hostTemporalZonedDateTimeFields } from "./temporal-zoned-date-time.js";
import { createIntrinsicObject, getArrayValuesIntrinsic, getSandboxPrototype, hasExplicitSandboxPrototype, hasNullObjectPrototype, hasManagedDescriptors, markDescriptorObject, materializeFunctionProperties, setSandboxPrototype } from "./object-model.js";
import { copySandboxArgumentPropertiesOperation, createSandboxArguments, isSandboxArguments, unrestrictedArgumentObjects } from "./arguments.js";
import { createSandboxBox, nativeBoxedValue } from "./boxed.js";
import { hostConstructors, hostConstructorChecks, hostObjectMethods, hostObjectMethod, exportHostCapability, importHostCapability, isGuestHostObject, isLiveCapability } from "./host-capabilities.js";
import { activeCancellation, awaitSandboxValue } from "./cancel.js";
import { ordinaryHasInstance } from "./instanceof.js";
import { attachErrorSpan, replaceErrorStack, type ErrorSourceSpan } from "../error/shape.js";
import { SandboxError, resumableBudgetErrors, type Budget, type CompileOwner, type CompileTicket } from "./budget.js";
import {createRegexParseState, type RegexParseState} from "./regex/parse.js";
import { CompileScope, regexCompiledData } from "./regex/compile-guard.js";
import { arrayBufferDataProperties, arrayBufferLength, arrayBufferOptions, copyArrayBufferStorage, isSandboxArrayBuffer } from "./array-buffer.js";
import { isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "./shared-array-buffer.js";
import { copyDataViewStorage, dataViewBuffer, dataViewDataProperties, isSandboxDataView } from "./data-view.js";
import {
  copyTypedArrayStorage,
  typedArrayDataProperties, typedArrayProperties,
  typedArrayStorage,
  isNumericTypedArray
} from "./typed-array.js";
import { coerceThrownValue, createSubsetErrorValue, createThrowCompletion, isCapturedException } from "./exceptions.js";
import { bindOtelSpan, getBoundOtelSpan } from "../observability/otel.js";
import {
  readRegisteredPendingHostCallPolicy,
  type PendingHostCallPolicyMode
} from "../snapshot/policy.js";
import {
  digestHostCallArguments,
  HostCallResumabilityError,
  isFatalHostError,
  UnresolvedReplayCapabilityError,
  type HostCallJournal,
  type HostCallOutcome,
  type HostCallRecord
} from "./host-call.js";
import {
  assertNativeProxyCopyable,
  copiedPlainObjects,
  cloneSandboxValue,
  createSandboxClosure,
  createSandboxMap,
  createSandboxPromise,
  getPromiseProperties,
  createSandboxRegex,
  getRegexProperties,
  getSandboxRegexPattern,
  isSandboxRegex,
  createSandboxSet,
  deepCopyFromSandbox,
  deepCopyToSandbox,
  defineOwnDataProperty,
  isArrayIndexKey,
  isSandboxClosure,
  isSandboxMap,
  isSandboxSet,
  isSandboxPromise,
  measureSandboxData,
  createSandboxDataMeasurement,
  defaultDataMeasurementOptions,
  type SandboxClosure,
  type SandboxPromise,
  type SandboxCallContext,
  type SandboxObject,
  type SandboxValue
} from "./values.js";
import { enterRunningState } from "./running-state.js";
import { promiseReplayContext } from "./promise-replay.js";
import { hostErrorData, sandboxErrorTypes, sandboxErrorNames, type SandboxErrorName } from "../error/shape.js";
import { readHostErrorDiagnostic } from "../error/host-diagnostics.js";
import { encodeReplayData, type ReplayData } from "../snapshot/replay-data.js";
import type { RunLifecycle } from "../snapshot/dump.js";

const AsyncFunction = (async () => undefined).constructor;
const constructorPromiseThen = Promise.prototype.then;

const hostErrorMetadata = {
  code: "string",
  dest: "string",
  errno: "number",
  path: "string",
  syscall: "string"
} as const;

type CallerInjectedFunction = {
  bivarianceHack(...args: readonly unknown[]): unknown;
}["bivarianceHack"];

const awaitedHostOperations = new WeakSet<CallerInjectedFunction>();
const scheduledCallbackOperations = new WeakSet<CallerInjectedFunction>();

export function schedulesHostCallbacks(operation: CallerInjectedFunction): boolean {
  return scheduledCallbackOperations.has(operation);
}

const budgetedHostOperations = new WeakMap<CallerInjectedFunction, (args: readonly unknown[], budget: Budget) => unknown>();

export function declareBudgetedHostOperation(operation: CallerInjectedFunction, invoke: (args: readonly unknown[], budget: Budget) => unknown): void {
  budgetedHostOperations.set(operation, invoke);
}

const hostOperationPolicies = new WeakMap<CallerInjectedFunction, PendingHostCallPolicyMode>();
const hostOperationReplayHandlers = new WeakMap<
  CallerInjectedFunction,
  (args: readonly unknown[], outcome: HostCallOutcome) => void
>();

export type CallbackExports = {ids: number[]; index?: number};

export type RealmBridge = {
  readonly owner: object;
  hostCalls?: HostCallJournal;
  inputPromises?: WeakMap<object, SandboxPromise>;
  prepareInputPromise?(create: () => SandboxPromise, id: string): SandboxPromise | undefined;
  assertActive(): void;
  wrapCallback(closure: SandboxClosure, owned?: boolean, queued?: boolean, journal?: HostCallbacks, exports?: CallbackExports): (...args: readonly unknown[]) => Promise<unknown>;
  invoke(operation: CallerInjectedFunction, call: () => unknown, nested?: import("./host-call-state.js").HostCallInvocation["nested"]): unknown;
  awaitResult(operation: CallerInjectedFunction): boolean;
  captureArguments(operation: CallerInjectedFunction, args: readonly SandboxValue[], copy: (
    values: readonly SandboxValue[], wrapClosure?: RealmBridge["wrapCallback"]
  ) => unknown[], journal?: HostCallbacks): { args: unknown[]; retainedFrom?: number; rollback(): void };
};

export type HostBridgeOptions = {
  dataOnly?: true;
  hostInputIdentity?: HostInputIdentity;
  prepareInputPromise?: RealmBridge["prepareInputPromise"];
  resources?: RunResources;
  realm?: RealmBridge;
  registerCapabilities?: boolean;
  capabilityPath?: readonly string[];
  moduleCapabilities?: Map<string, SandboxClosure>;
  budget: Budget;
  compileOwner?: CompileOwner;
  hostCalls?: HostCallJournal;
  moduleId?: string;
  operation?: string;
  signal?: AbortSignal;
  lifecycle?: RunLifecycle;
  proofFunctions?: WeakMap<object, SandboxClosure>;
  promiseReplacements?: WeakMap<SandboxPromise, SandboxPromise>;
  nativePromises?: WeakMap<object, SandboxPromise>;
};

export type HostCallbacks = {
  schedule?: ReturnType<typeof captureJobScheduler>;
  record?: HostCallRecord;
  journal?: HostCallJournal;
  entries: Map<number, (args: SandboxValue[], token?: string, receiver?: SandboxValue) => Promise<unknown>>;
  hostFunctions: Map<number, (...args: readonly unknown[]) => Promise<unknown>>;
  sourceFunctions: Map<number, SandboxClosure>;
  proofFunctions: WeakMap<object, SandboxClosure>;
  active: Set<Promise<unknown>>;
  seen: WeakMap<SandboxClosure, (...args: readonly unknown[]) => Promise<unknown>>;
  nextReissuedInvocation?: number;
  outcomes: import("./host-call-state.js").HostCallInvocation["callbacks"];
  restored: Array<{ id: number; arguments: ReplayData; hasReceiver?: true; start?: () => void; result: Promise<unknown> }>;
};

export type CallerInjectedBinding =
  | SandboxValue
  | CallerInjectedFunction
  | PromiseLike<unknown>
  | readonly CallerInjectedBinding[]
  | {
      readonly [key: string]: CallerInjectedBinding;
    };

export function declareHostOperation<TFunction extends CallerInjectedFunction>(
  operation: TFunction,
  policy: PendingHostCallPolicyMode,
  options: { onReplay?: (args: readonly unknown[], outcome: HostCallOutcome) => void; awaitResult?: boolean; /** Queue exported callbacks after the current guest synchronous prefix. */ callbackScheduling?: "after-prefix" } = {}
): TFunction {
  if (options.callbackScheduling !== undefined && options.callbackScheduling !== "after-prefix") throw new TypeError("Host callbackScheduling must be after-prefix.");
  if (options.callbackScheduling === "after-prefix" && options.awaitResult === true) throw new TypeError("Queued callbacks cannot be combined with awaitResult.");
  hostOperationPolicies.set(operation, policy);
  if (options.callbackScheduling === "after-prefix") scheduledCallbackOperations.add(operation);
  else scheduledCallbackOperations.delete(operation);
  if (options.awaitResult === true) awaitedHostOperations.add(operation);
  else awaitedHostOperations.delete(operation);
  if (options.onReplay !== undefined) hostOperationReplayHandlers.set(operation, options.onReplay);
  return operation;
}

export function readHostOperationPolicy(
  operation: CallerInjectedFunction
): PendingHostCallPolicyMode | undefined {
  return hostOperationPolicies.get(operation);
}

export function wrapCallerInjectedBindings(
  bindings: Record<string, CallerInjectedBinding>,
  options: HostBridgeOptions,
  progress?: HostInputProgress,
  identity?: HostInputIdentity
): Record<string, SandboxValue> {
  const operation = options.budget.acquireCompileOwner(false, options.compileOwner);
  const allocation = new HostCopyAllocation(options.budget, operation.owner, true);
  options = { ...options, hostInputIdentity: identity ?? options.hostInputIdentity, resources: options.resources ?? runResources.getStore(), registerCapabilities: true, compileOwner: operation.owner,
    prepareInputPromise: options.prepareInputPromise ?? options.realm?.prepareInputPromise };
  try {
    if (progress !== undefined) reconnectHostInput(progress, identity);
    if (progress?.section === "entry") options.budget.allocateArrayLength(progress.entry!.length);
    if (progress !== undefined) allocation.inputSymbols = hostInputStates.get(progress)!.symbols ??= new Set();
    const state: HostCopyState = { seen: progress === undefined ? new WeakMap<object, SandboxValue>() : hostInputStates.get(progress)!.seen, allocation, progress };
    restoreHostCopyBuffers(state);
    const copied = (progress?.copied ?? {}) as Record<string, SandboxValue>;
    for (const value of Object.values(copied)) allocation.complete(value);
    if (progress !== undefined && progress.frames.length > 0) {
      for (const frame of progress.frames) if (frame.copy !== undefined) allocation.borrow(frame.copy);
      allocation.refreshOnComplete = true;
      allocation.beforeCompile();
    }
    const proxyBindings = types.isProxy(bindings);
    const saved = progress === undefined ? undefined : hostInputStates.get(progress)!;
    if (saved !== undefined) saved.reading = true;
    const names = progress === undefined ? Object.getOwnPropertyNames(bindings) : progress.names ??= Object.getOwnPropertyNames(bindings);
    if (saved !== undefined) saved.reading = false;
    for (let index = progress?.index ?? 0; index < names.length; index++) {
      if (progress !== undefined) progress.index = index;
      const name = names[index]!;
      const pending = progress?.frames[0];
      if (pending !== undefined) {
        const binding = copyHostValueToSandbox(pending.input, [], {...options, operation: name, capabilityPath: [...(options.capabilityPath ?? []), name]}, state, "<root>");
        Object.defineProperty(copied, name, {value: binding, enumerable: true, configurable: true, writable: true});
        if (progress !== undefined) progress.index = index + 1;
        allocation.complete(binding);
        continue;
      }
      if (saved !== undefined) saved.reading = true;
      const descriptor = Object.getOwnPropertyDescriptor(bindings, name);
      if (proxyBindings && state.mutableReferences) allocation.refresh();
      if (!descriptor?.enumerable) {
        if (saved !== undefined) saved.reading = false;
        if (progress !== undefined) progress.index = index + 1;
        continue;
      }
      const value = bindings[name];
      if (progress !== undefined) {
        progress.frames.push({input: value, kind:
          (typeof value === "object" && value !== null) || typeof value === "function" ? "unsupported" : "value", index: 0, descriptorUnits: 0});
        saved!.reading = false;
      }
      if (state.mutableReferences && (proxyBindings || !("value" in descriptor))) allocation.refresh();
      if (progress !== undefined && typeof value === "function" && !options.dataOnly) {
        state.depth = 1;
      }
      const binding = typeof value === "function" && !isLiveCapability(value) && !options.dataOnly
        ? wrapCallerInjectedFunction(name, value, { ...options, capabilityPath: [...(options.capabilityPath ?? []), name] }, state, undefined, false, progress?.frames[0])
        : copyHostValueToSandbox(value, [], { ...options, operation: name, capabilityPath: [...(options.capabilityPath ?? []), name] }, state, "<root>");
      if (progress !== undefined) {progress.frames.length = 0; state.depth = 0;}
      Object.defineProperty(copied, name, {value: binding, enumerable: true, configurable: true, writable: true});
      if (progress !== undefined) progress.index = index + 1;
      allocation.complete(binding);
    }
    if (progress !== undefined) progress.index = names.length;
    allocation.commit(allocation.provisional ? measureSandboxData(Object.values(copied)) : allocation.measured);
    if (progress !== undefined) {
      state.seen = new WeakMap(hostInputStates.get(progress)!.seen);
      state.progress = undefined;
      // Later input sections copy data independently; only capabilities and
      // shared native Promises still need the earlier native identities.
      const completed = hostInputStates.get(progress)!.seen;
      for (const [native, guest] of completed)
        if (!isSandboxClosure(guest) && !isSandboxPromise(guest)) completed.delete(native);
    }
    return copied;
  } finally {
    allocation.dispose();
    operation.release();
  }
}

export function wrapHostConstructor(
  name: string,
  construct: CallerInjectedFunction,
  options: HostBridgeOptions,
  definition: { parent?: SandboxValue; hasInstance?: CallerInjectedFunction; constants: Record<string, number> }
): SandboxClosure {
  if (options.realm === undefined || options.hostCalls !== undefined)
    throw new TypeError("Host constructors require a persistent realm without replay.");
  const parent = definition.parent;
  if (parent !== undefined && (!isSandboxClosure(parent) || !hostConstructors.has(parent)))
    throw new TypeError("Host constructor parent must be a native constructor from this realm.");
  const invocation = wrapCallerInjectedFunction(name, construct, options, { seen: new WeakMap() }, result => {
    if (types.isPromise(result)) {
      try {
        Reflect.apply(constructorPromiseThen, result, [undefined, () => undefined]);
      } catch {
        // An exotic species hook must not replace the constructor contract error.
      }
    }
    if (typeof result !== "object" || result === null || !isLiveCapability(result))
      throw new TypeError("Host constructors must synchronously return a live host object.");
    const guest = importHostCapability(result, options.realm!.owner);
    if (!isGuestHostObject(guest) || exportHostCapability(guest, options.realm!.owner) !== result)
      throw new TypeError("Host constructors must synchronously return a live host object.");
    return result;
  }) as SandboxClosure;
  const constructor = createSandboxClosure({
    guest: true,
    name,
    length: 0,
    cancellationSignal: options.signal,
    call: () => { throw new TypeError("Host constructor requires new."); },
    construct: (args, context) => {
      options.realm!.assertActive();
      if (activeCancellation.getStore()?.signal !== options.signal)
        throw new TypeError("Host constructors require their owning realm.");
      return invocation.call(args, context);
    },
    retainedValues: () => [invocation]
  });
  const properties = materializeFunctionProperties(constructor);
  const prototype = properties.prototype as SandboxObject;
  if (parent !== undefined) {
    const parentPrototype = materializeFunctionProperties(parent as SandboxClosure).prototype;
    if (typeof parentPrototype !== "object" || parentPrototype === null)
      throw new TypeError("Host constructor parent must have an object prototype.");
    setSandboxPrototype(constructor, parent as SandboxClosure, options.budget);
    setSandboxPrototype(prototype, parentPrototype, options.budget);
  }
  for (const [key, value] of Object.entries(definition.constants)) {
    Object.defineProperty(properties, key, { value, enumerable: true });
    Object.defineProperty(prototype, key, { value, enumerable: true });
  }
  if (definition.hasInstance !== undefined) {
    const check = wrapCallerInjectedFunction("[Symbol.hasInstance]", definition.hasInstance, options, { seen: new WeakMap() }, result => {
      if (types.isPromise(result)) {
        try { Reflect.apply(constructorPromiseThen, result, [undefined, () => undefined]); }
        catch { /* Preserve the synchronous result contract if a species hook fails. */ }
      }
      if (typeof result !== "boolean") throw new TypeError("Host instance checks must synchronously return a boolean.");
      return result;
    }) as SandboxClosure;
    Object.defineProperty(properties, Symbol.hasInstance, { value: createSandboxClosure({
      guest: true,
      sandbox: true,
      name: "[Symbol.hasInstance]",
      length: 1,
      cancellationSignal: options.signal,
      call: ([value], context) => {
        options.realm!.assertActive();
        if (context?.thisValue !== constructor)
          return ordinaryHasInstance(value, context?.thisValue, options.budget, context).catch(error => {
            if (error instanceof TypeError && error.message === "Live host object descriptors are not supported.") return false;
            throw error;
          });
        return isGuestHostObject(value) ? check.call([value], context) : false;
      },
      retainedValues: () => [constructor, check]
    }) });
    Object.defineProperty(prototype, Symbol.toStringTag, { value: name, configurable: true });
  }
  const check = Object.getOwnPropertyDescriptor(properties, Symbol.hasInstance)?.value as SandboxClosure | undefined;
  hostConstructors.set(constructor, {check});
  if (check !== undefined) hostConstructorChecks.set(check, constructor);
  return constructor;
}

export function reconnectHostInputFunction(value: unknown, capability: string, options: HostBridgeOptions): void {
  if (typeof value !== "function" || !capability.startsWith("host:")) throw new TypeError("Invalid restored input function.");
  const path: unknown = JSON.parse(capability.slice("host:".length));
  if (!Array.isArray(path) || path.length < 2 || !path.every(part => typeof part === "string"))
    throw new TypeError("Invalid restored input function path.");
  wrapCallerInjectedFunction(path[path.length - 1], value as CallerInjectedFunction,
    {...options, registerCapabilities: true, moduleId: path[0], capabilityPath: path.slice(1)}, {seen: new WeakMap()}, undefined, true);
}

function wrapCallerInjectedFunction(
  name: string,
  value: CallerInjectedFunction,
  options: HostBridgeOptions,
  state: HostCopyState,
  validateResult?: (result: unknown) => unknown,
  restoredProperties = false,
  progress?: HostCopyProgress
): SandboxValue {
  const capabilities = options.hostCalls ?? options.realm?.hostCalls;
  const existing = state.seen.get(value) ?? capabilities?.nativeClosures.get(value);
  if (progress?.copy !== undefined) {
    copyFunctionProperties(value, [], options, state, options.operation ?? progress.name!, progress);
    return progress.copy;
  }
  if (progress !== undefined) progress.kind = "function";
  if (existing !== undefined) {
    if (!state.seen.has(value)) {
      state.mutableReferences = true;
      if (typeof existing === "object" && existing !== null) state.allocation?.reference(existing);
    }
    if (isSandboxClosure(existing) && options.moduleCapabilities !== undefined && options.moduleId !== undefined)
      options.moduleCapabilities.set(JSON.stringify([options.moduleId, ...(options.capabilityPath ?? [name])]), existing);
    return existing;
  }
  const nativeName = progress?.name === undefined && name === "default" ? Object.getOwnPropertyDescriptor(value, "name")?.value : undefined;
  const bindingName = progress?.name ?? (typeof nativeName === "string" && nativeName.length > 0 ? nativeName : name);
  if (progress !== undefined) progress.name = bindingName;
  const declaredPolicy = readHostOperationPolicy(value) ??
    readRegisteredPendingHostCallPolicy(options.moduleId ?? "<bindings>", options.operation ?? bindingName);
  if (options.realm?.hostCalls !== undefined && options.hostCalls === undefined)
    options = {...options, hostCalls: declaredPolicy === undefined ? undefined : capabilities};
  const callable = value as (...args: readonly unknown[]) => unknown;
  const nestedOperation = options.realm?.awaitResult(callable) === true;
  const awaitResult = awaitedHostOperations.has(value) || nestedOperation;
  if (awaitResult && schedulesHostCallbacks(callable)) throw new TypeError("Queued callbacks cannot be combined with awaitResult or nestedOperation.");

  const definingOptions = options;
  state.allocation?.stage(2);
  return createSandboxClosure({
    ...(isAsyncFunction(callable) && !awaitResult ? { async: true as const } : {}),
    cancellationSignal: options.signal,
    call: (args, context) => {
      const options = {...definingOptions,
        ...(declaredPolicy === undefined || definingOptions.hostCalls !== undefined ? {} : {hostCalls: definingOptions.realm?.hostCalls}),
        ...(context?.execution === undefined ? {} : {
          budget: context.execution.budget, compileOwner: context.compilation?.owner, signal: context.execution.signal})};
      options.realm?.assertActive();
      const waiting = context?.reflectionFrame?.operation === "Host.await" ? context.reflectionFrame : undefined;
      if (waiting !== undefined && isSandboxPromise(waiting.state)) return waiting.state;
      const outputFrame = context?.reflectionFrame?.operation === "Host.output" ? context.reflectionFrame : undefined;
      const hostCalls = options.hostCalls?.disposed ? undefined : options.hostCalls;
      const operationLease = options.budget.acquireCompileOwner(false, options.compileOwner);
      const compilation = new CompileScope(operationLease.owner);
      let captured: ReturnType<RealmBridge["captureArguments"]> | undefined;
      try {
        if (options.signal?.aborted) throw readAbortReason(options.signal);
        if (outputFrame?.state !== undefined) {
          const record = hostCalls?.records.find(record => record.id === outputFrame.key);
          if (record === undefined) throw new HostCallResumabilityError({id: String(outputFrame.key), lifecycle: "running"},
            "external-reconciliation", "Missing host output journal record.");
          hostCalls!.issue({moduleId: options.moduleId ?? "<bindings>", operation: options.operation ?? bindingName,
            argumentDigest: record.argumentDigest, policy: declaredPolicy ?? "re-issue"}, record.id);
          const value = copyHostCallOutput(outputFrame.state as unknown as HostInputProgress, context?.stack ?? [], options);
          hostCalls!.settle(record, {status: "fulfilled", value});
          hostCalls!.consume(record);
          hostCalls!.releaseCompletedOutcome(record);
          return value;
        }
        if (context?.restoredHostCall !== undefined && hostCalls === undefined)
          throw new HostCallResumabilityError({id: context.restoredHostCall.id, lifecycle: "running"}, "external-reconciliation",
            "Restored host operation requires its recovery declaration.");
        if (context?.restoredHostCall?.retainedRecovery && !hostOperationReplayHandlers.has(value))
          throw new HostCallResumabilityError({id: context.restoredHostCall.id, lifecycle: "consumed"}, "external-reconciliation",
            "Restored retained resources require their onReplay recovery hook.");
        const stackFrames = context?.stack ?? [];
        const callbacks: HostCallbacks = {
          record: context?.restoredHostCall === undefined ? undefined
            : hostCalls?.records.find(record => record.id === context?.restoredHostCall?.id),
          ...(schedulesHostCallbacks(callable) ? { schedule: captureJobScheduler() } : {}),
          journal: hostCalls,
          entries: new Map(),
          hostFunctions: new Map(),
          sourceFunctions: new Map(),
          proofFunctions: new WeakMap(),
          active: new Set(),
          seen: new WeakMap(),
          outcomes: context?.restoredHostCall?.callbacks ?? [],
          restored: []
        };
        const nested = hostCalls !== undefined && nestedOperation ? context?.restoredHostCall?.nested ?? [] : undefined;
        const exportedSharedArguments: SharedArrayBuffer[] = [];
        const copyArguments = (values: readonly SandboxValue[], wrapClosure?: RealmBridge["wrapCallback"]) => deepCopyFromSandbox([...values], {
          compilation,
          representedPromises: hostCalls !== undefined,
          promiseProperties: context?.restoredHostCall?.promiseProperties === undefined ? undefined : new Map(context.restoredHostCall.promiseProperties),
          onSharedBuffer: value => { exportedSharedArguments.push(value); },
          unwrapHostObject: options.realm === undefined ? undefined : object => exportHostCapability(object, options.realm!.owner),
          wrapClosure: closure => {
            return wrapClosure?.(closure, false, false, hostCalls === undefined ? undefined : callbacks) ?? options.realm?.wrapCallback(closure, false, false, hostCalls === undefined ? undefined : callbacks) ?? wrapSandboxClosureForHost(
              closure,
              stackFrames,
              options.budget,
              operationLease.owner,
              callbacks,
              options.signal
            );
          }
        }) as unknown[];
        captured = options.realm?.captureArguments(callable, args, copyArguments, hostCalls === undefined ? undefined : callbacks);
        const hostArgs = captured?.args ?? copyArguments(args);
        const retainedFrom = captured?.retainedFrom;
        if (context?.restoredHostCall !== undefined && context.restoredHostCall.retainedFrom !== retainedFrom)
          throw new HostCallResumabilityError({id: context.restoredHostCall.id, lifecycle: "running"}, "external-reconciliation",
            "Restored host operation changed its retained argument declaration.");

        const budgetedOperation = budgetedHostOperations.get(callable);
        const invokeOperation = () => {
          const result = budgetedOperation === undefined
            ? Reflect.apply(callable, undefined, hostArgs)
            : budgetedOperation(hostArgs, options.budget);
          return validateResult === undefined ? result : validateResult(result);
        };
        const resources = options.resources;
        const invoke = resources === undefined
          ? invokeOperation
          : () => runResources.run(resources, invokeOperation);
        const callOperation = options.realm === undefined ? invoke : () => {
          const result = options.realm!.invoke(callable, invoke, nested);
          // A successful invocation transfers its captured references to the host.
          captured = undefined;
          return result;
        };

        const operation = options.operation ?? bindingName;
        const moduleId = options.moduleId ?? "<bindings>";
        const policy =
          readHostOperationPolicy(value) ??
          readRegisteredPendingHostCallPolicy(moduleId, operation) ??
          "re-issue";
        if (hostCalls === undefined) {
          const result = invokeHostCallback(callOperation, options);
          if (awaitResult) {
            return wrapHostPromiseWithSignal(Promise.resolve(result), options.signal)
              .then(value => copyHostValueToSandbox(value, stackFrames, {...options, registerCapabilities: false}, {seen: new WeakMap()}, "<root>"), error => {
                if (isFatalBridgeError(error)) throw error;
                throw createHostErrorValue(error, stackFrames, options, context?.span);
              });
          }
          return copyHostValueToSandbox(result, stackFrames, {...options, registerCapabilities: false}, {seen: new WeakMap()}, "<root>");
        }

        const sharedArguments:SharedArrayBuffer[]=[];
        const issued = hostCalls.issue({
          argumentDigest: digestHostCallArguments(hostArgs,sharedArguments),
          moduleId,
          operation,
          policy
        }, context?.restoredHostCall?.id);
        hostCalls.registerSharedArguments(issued.record, sharedArguments, exportedSharedArguments, issued.restored);
        callbacks.record = issued.record;
        const retainedArguments = retainedFrom === undefined ? undefined : args.slice(retainedFrom);
        if (issued.restored && issued.record.retainedCount !== retainedArguments?.length)
          throw new HostCallResumabilityError(issued.record, "external-reconciliation", "Restored host operation changed its retained argument declaration.");
        if (retainedArguments !== undefined) {
          issued.record.retainedCount = retainedArguments.length;
          hostCalls.retainedArguments.set(issued.record.id, retainedArguments);
        }
        for (const [id, closure] of callbacks.sourceFunctions) {
          hostCalls.registerCallbackFunction(
            issued.record,
            id,
            closure,
            callbacks.hostFunctions.get(id)!
          );
        }
        if (context?.restoredHostCall !== undefined) {
          callbacks.restored = (issued.record.callbacks ?? []).map((invocation, index) => {
            const outcome = callbacks.outcomes[index];
            if (outcome === undefined) throw new TypeError("Missing completed host callback result.");
            const exportOutcome = (completed: Extract<NonNullable<HostCallbacks["outcomes"][number]>, {status: string}>) => {
              const exports: CallbackExports = {ids: completed.callbackIds ?? [], ...(completed.callbackIds === undefined ? {} : {index: 0})};
              const copied = deepCopyFromSandbox(completed.value, {compilation,
                representedPromises: true,
                onSharedBuffer: callbacks.journal?.registerSharedStorage.bind(callbacks.journal),
                unwrapHostObject: options.realm === undefined ? undefined : object => exportHostCapability(object, options.realm!.owner),
                wrapClosure: closure => {
                  if (options.realm === undefined) return wrapSandboxClosureForHost(closure, stackFrames, options.budget,
                    operationLease.owner, callbacks, options.signal);
                  const wrapped = options.realm.wrapCallback(closure, false, false, callbacks, exports);
                  completed.callbackIds = exports.ids;
                  return wrapped;
                }});
              if (completed.status === "rejected") throw copied;
              return copied;
            };
            const settlement = (async () => {
              if (!("pending" in outcome)) return outcome;
              observeSandboxPromise(outcome.pending, true);
              let status: "fulfilled" | "rejected" = "fulfilled";
              let value: SandboxValue;
              try {
                value = options.realm === undefined ? await outcome.pending.promise
                  : await awaitSandboxValue(outcome.pending, options.signal, options.budget, undefined, true);
              } catch (error) {
                if (isFatalBridgeError(error) || options.signal?.aborted && error === options.signal.reason) throw error;
                status = "rejected";
                value = coerceThrownValue(error, options.budget, stackFrames);
              }
              const completed = {status, value: cloneSandboxValue(value, {compilation})};
              callbacks.outcomes[index] = completed;
              return completed;
            })();
            void settlement.catch(() => undefined);
            let start!: () => void;
            const result = new Promise<unknown>((resolve, reject) => {
              let started = false;
              start = () => {
                if (started) return;
                started = true;
                void settlement.then(exportOutcome).then(resolve, reject);
              };
            });
            callbacks.active.add(settlement);
            void settlement.then(() => callbacks.active.delete(settlement), () => callbacks.active.delete(settlement));
            return {...invocation, result, start};
          });
        } else if (issued.restored) {
          promiseReplayContext.getStore()?.registerCallbacks(
            (issued.record.callbacks ?? []).map((invocation, index) => {
              let resolve!: (value: unknown) => void;
              let reject!: (reason: unknown) => void;
              const result = new Promise<unknown>((resolveResult, rejectResult) => {
                resolve = resolveResult;
                reject = rejectResult;
              });
              void result.catch(() => undefined);
              callbacks.active.add(result);
              void result.then(
                () => {
                  callbacks.active.delete(result);
                },
                () => {
                  callbacks.active.delete(result);
                }
              );
              callbacks.restored.push({
                id: invocation.id,
                arguments: invocation.arguments,
                hasReceiver: invocation.hasReceiver,
                result
              });
              const token = `${issued.record.id}/callback/${index + 1}`;
              return {
                token,
                start: () => {
                  const callbackLease = options.budget.acquireCompileOwner(
                    false,
                    options.compileOwner
                  );
                  const callbackCompilation = new CompileScope(callbackLease.owner);
                  try {
                    const callback = callbacks.entries.get(invocation.id);
                    if (callback === undefined)
                      throw new TypeError("Missing restored host callback.");
                    const args = hostCalls.replayCallbackArguments(invocation, callbackCompilation, retainedArguments);
                    void callback(invocation.hasReceiver ? args.slice(1) : args, token, invocation.hasReceiver ? args[0] : undefined)
                      .then(resolve, reject)
                      .finally(() => {
                        callbackCompilation.dispose();
                        callbackLease.release();
                      });
                  } catch (error) {
                    callbackCompilation.dispose();
                    callbackLease.release();
                    throw error;
                  }
                }
              };
            })
          );
        }
        if (issued.restored)
          hostCalls.trackCallbackCompletion(
            issued.record,
            callbacks.restored.map((invocation) => invocation.result)
          );
        const promisePropertyCopies = new Map<SandboxPromise, SandboxObject>();
        let invocationArgs = context?.restoredHostCall?.args;
        if (invocationArgs === undefined) {
          const copied = cloneSandboxValue(args.slice(0, retainedFrom), {compilation, promisePropertyCopies}) as SandboxValue[];
          if (retainedArguments !== undefined) copied.push(...retainedArguments);
          invocationArgs = copied;
        }
        const promiseProperties = context?.restoredHostCall?.promiseProperties ?? (promisePropertyCopies.size === 0 ? undefined : [...promisePropertyCopies]);
        let invocation: HostCallInvocation | undefined;
        let output = context?.restoredHostCall?.output;
        let result: SandboxValue = undefined;
        try {
          result = executeHostCall(
            issued.record,
            context?.restoredHostCall === undefined ? issued.restored : "continuation",
            hostArgs,
            () => invokeHostCallback(callOperation, options),
            stackFrames,
            options,
            context?.span,
            callbacks,
            hostOperationReplayHandlers.get(value)?.bind(undefined, hostArgs),
            awaitResult && waiting === undefined,
            output,
            progress => {
              output = progress;
              if (invocation !== undefined) invocation.output = progress;
              const frame = outputFrame ?? (issued.record.asynchronous === false ? waiting : undefined);
              if (frame !== undefined) {frame.operation = "Host.output"; frame.key = issued.record.id; frame.state = progress as unknown as SandboxValue;}
            },
            () => { captured = undefined; }
          );
        } finally {
          // The restored promise owns this internal reissue before the async bridge returns it.
          if (context?.restoredHostCall !== undefined && isSandboxPromise(result)) observeSandboxPromise(result, true);
          const closure = state.seen.get(value);
          const identity = isSandboxClosure(closure) ? hostCapabilityIdentities.get(closure) : undefined;
          const method = isSandboxClosure(closure) ? hostObjectMethods.get(closure) : undefined;
          const capability = method !== undefined ? hostObjectMethod(method.object, method.name)
            : identity === undefined ? undefined : hostCalls.resolveCapability(identity);
          if (capability !== undefined) {
            invocation = {id: issued.record.id, capability, args: invocationArgs,
              ...(promiseProperties === undefined ? {} : {promiseProperties}),
              ...(hostOperationReplayHandlers.has(value) && (retainedFrom !== undefined || callbacks.sourceFunctions.size > 0) ? {retainedRecovery: true as const} : {}), ...(retainedFrom === undefined ? {} : {retainedFrom}), callbacks: callbacks.outcomes, ...(!isSandboxPromise(result) || output === undefined ? {} : {output}), ...(nested === undefined ? {} : {nested})};
            if (isSandboxPromise(result)) {
              hostCallInvocations.set(result, invocation);
              if (context?.restoredHostCall === undefined) hostCalls.pendingPromises.set(issued.record.id, result);
            }
            if (callbacks.sourceFunctions.size > 0 || hostOperationReplayHandlers.has(value))
              hostCalls.reconnectableCalls.set(issued.record.id, invocation);
          }
          hostCalls.releaseCompletedOutcome(issued.record);
        }
        if (waiting !== undefined && isSandboxPromise(result)) {
          waiting.state = result; return result;
        }
        return awaitResult && isSandboxPromise(result)
          ? resolveSandboxValue(result)
          : result;
      } catch (error) {
        compilation.dispose();
        if (
          isFatalBridgeError(error) ||
          (typeof error === "object" && error !== null && sandboxErrorTypes.has(error))
        ) {
          throw error;
        }

        throw createHostErrorValue(error, context?.stack ?? [], options, context?.span);
      } finally {
        try { captured?.rollback(); }
        finally {
          compilation.dispose();
          operationLease.release();
        }
      }
    },
    name: bindingName,
    properties: (closure) => {
      state.seen.set(value, closure);
      if (options.hostCalls !== undefined || declaredPolicy !== undefined) reflectionMethods.set(closure, awaitResult ? "Host.await" : "Host.output");
      // Constructor callbacks are operations, not host function property sources.
      if (validateResult !== undefined) return {};
      if (options.registerCapabilities) {
        if (options.moduleCapabilities !== undefined && options.moduleId !== undefined) {
          const origin = { module: options.moduleId, path: [...(options.capabilityPath ?? [bindingName])] };
          moduleFunctionOrigins.set(closure, origin);
          options.moduleCapabilities.set(JSON.stringify([origin.module, ...origin.path]), closure);
        }
        capabilities?.registerHostCapability(
          JSON.stringify([
            options.moduleId ?? "<bindings>",
            ...(options.capabilityPath ?? [bindingName])
          ]),
          closure,
          value
        );
      }
      if (restoredProperties) return {};
      if (progress !== undefined) {
        progress.copy = closure;
        materializeFunctionProperties(closure, createIntrinsicObject({}));
      }
      return copyFunctionProperties(callable, [], options, state, options.operation ?? bindingName, progress) ?? {};
    }
  });
}

function invokeHostCallback(invoke: () => unknown, options: HostBridgeOptions): unknown {
  const lifecycle = options.lifecycle;
  if (lifecycle === undefined) {
    return invoke();
  }

  lifecycle.hostCallbackDepth += 1;
  try {
    const result = lifecycle.hostCallbackContext.run(true, invoke);
    if (isPromiseLike(result)) {
      return Promise.resolve(result).finally(() => {
        lifecycle.hostCallbackDepth -= 1;
      });
    }
    lifecycle.hostCallbackDepth -= 1;
    return result;
  } catch (error) {
    lifecycle.hostCallbackDepth -= 1;
    throw error;
  }
}

function executeHostCall(
  record: HostCallRecord,
  restored: boolean | "continuation",
  hostArgs: readonly unknown[],
  invoke: () => unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions,
  span?: ErrorSourceSpan,
  callbacks?: HostCallbacks,
  onReplay?: (outcome: HostCallOutcome) => void,
  awaitResult = false,
  output?: HostInputProgress,
  saveOutput?: (progress: HostInputProgress) => void,
  transferArguments?: () => void
): SandboxValue {
  const hostCalls = options.hostCalls as HostCallJournal;
  const admit = (value: unknown): SandboxValue => {
    if (output === undefined) {
      output = {names: ["value"], index: 0, copied: {}, copies: [], frames: [{input: value,
        kind: (typeof value === "object" && value !== null) || typeof value === "function" ? "unsupported" : "value", index: 0, descriptorUnits: 0}]};
      hostInputStates.set(output, {seen: new Map(), identity: options.hostInputIdentity});
      saveOutput?.(output);
    }
    return copyHostCallOutput(output, stackFrames, options);
  };
  const admitAsync = (value: unknown): HostCallOutcome | Promise<never> => {
    try {return {status: "fulfilled", value: admit(value)};}
    catch (error) {
      if (error instanceof SandboxError && error.code === "budgetExceeded") {
        SandboxJobQueue.requestFailureCheckpoint();
        return Promise.resolve(SandboxJobQueue.checkpoint()).then(() => {throw error;});
      }
      if (isFatalBridgeError(error)) throw error;
      return {status: "rejected", reason: createHostErrorValue(error, stackFrames, options, span)};
    }
  };
  if (output !== undefined) {
    if (record.asynchronous) return createHostCallPromise(record, Promise.resolve().then(() => admitAsync(undefined)), hostCalls);
    const value = admit(undefined);
    hostCalls.settle(record, {status: "fulfilled", value});
    hostCalls.consume(record);
    return value;
  }
  let replayed: HostCallOutcome | undefined;
  try {
    replayed = restored ? hostCalls.replayOutcome(record) : undefined;
  } catch (error) {
    if (!(error instanceof UnresolvedReplayCapabilityError) || !record.asynchronous) throw error;
    if (onReplay !== undefined) transferArguments?.();
    const promise = (async () => {
      let missing = error;
      while (true) {
        await hostCalls.waitForCapability(missing.id);
        try {
          const outcome = hostCalls.replayOutcome(record);
          if (outcome === undefined) throw new TypeError("Missing restored host outcome.");
          restoreReplayedHostState(record, outcome, onReplay);
          if (outcome.status === "rejected") throw outcome.reason;
          return outcome.value;
        } catch (error) {
          if (!(error instanceof UnresolvedReplayCapabilityError)) throw error;
          missing = error;
        }
      }
    })();
    void promise.catch(() => undefined);
    return createSandboxPromise(promise, { hostCall: record, hostCallJournal: hostCalls });
  }
  if (replayed !== undefined) {
    restoreReplayedHostState(record, replayed, onReplay);
    if (onReplay !== undefined) transferArguments?.();
    if (record.asynchronous) return createReplayedHostCallResult(replayed, record, hostCalls);
    // Synchronous continuation calls only reconnect completed host bindings.
    if (replayed.status === "rejected" && restored !== "continuation") throw replayed.reason;
    return replayed.status === "fulfilled" ? replayed.value : undefined;
  }
  if (
    restored &&
    record.policy === "read-side-effect" &&
    record.lifecycle === "consumed" &&
    record.outcome !== undefined
  ) {
    return createReplayedHostCallResult(record.outcome, record, hostCalls);
  }
  if (
    restored &&
    record.policy === "read-side-effect" &&
    record.lifecycle === "settled" &&
    record.outcome !== undefined
  ) {
    return createHostCallPromise(record, Promise.resolve(record.outcome), hostCalls);
  }
  if (restored && record.lifecycle === "cancelled" && record.policy === "read-side-effect") {
    throw new HostCallResumabilityError(
      record,
      "reset",
      `Host call ${record.id} was cancelled; reset is required.`
    );
  }
  if (restored && record.policy === "read-side-effect" && record.lifecycle !== "created") {
    if (restored !== "continuation") hostCalls.replaySharedPrefix(record);
    let active = true;
    const context =
      callbacks === undefined
        ? undefined
        : {
            arguments: hostArgs,
            callbacks: new Map(callbacks.hostFunctions),
            replayed: callbacks.restored.map((invocation) => ({
              callbackId: invocation.id,
              get result() {
                invocation.start?.();
                return invocation.result;
              }
            })),
            async waitForCallbacks() {
              while (callbacks.active.size > 0) await Promise.allSettled([...callbacks.active]);
            },
            toSandboxValue(value: unknown): SandboxValue {
              if (!active) throw new TypeError("Host call resume context is no longer active.");
              if (options.signal?.aborted) throw readAbortReason(options.signal);
              return copyHostValueToSandbox(
                value,
                stackFrames,
                { ...options, proofFunctions: callbacks.proofFunctions },
                { seen: new WeakMap() },
                "<root>"
              );
            }
          };
    transferArguments?.();
    const outcome = hostCalls.reconcile(record, context).finally(() => {
      active = false;
    });
    return createHostCallPromise(record, outcome, hostCalls);
  }

  if (restored && callbacks !== undefined) callbacks.nextReissuedInvocation = 0;
  hostCalls.start(record);
  let result: unknown;
  try {
    result = invoke();
  } catch (error) {
    if (!types.isProxy(error) && isFatalHostError(error)) {
      throw error;
    }

    const reason = createHostErrorValue(error, stackFrames, options, span);
    hostCalls.settle(record, { status: "rejected", reason });
    throw error;
  }

  if (!isPromiseLike(result)) {
    record.asynchronous = false;
    const value = admit(result);
    hostCalls.settle(record, { status: "fulfilled", value });
    hostCalls.consume(record);
    return value;
  }

  record.asynchronous = true;
  hostCalls.captureSharedPrefix(record);
  // Ordinary promise results can checkpoint after the current guest job yields.
  // awaitResult retains that job, so its cancellation must remain immediate.
  const outcome = wrapHostPromiseWithSignal(Promise.resolve(result), options.signal,
    awaitResult || options.signal === undefined ? undefined : captureJobScheduler()).then(
    admitAsync,
    (error): HostCallOutcome | Promise<never> => {
      if (isFatalBridgeError(error)) {
        return Promise.reject(error);
      }

      return {
        status: "rejected",
        reason: record.moduleId === "<inputs>"
          ? copyHostValueToSandbox(error, stackFrames, {...options, registerCapabilities: false}, {seen: new WeakMap()}, "<root>")
          : createHostErrorValue(error, stackFrames, options, span)
      };
    }
  );
  return createHostCallPromise(record, outcome, hostCalls);
}

function copyHostCallOutput(progress: HostInputProgress, stack: readonly string[], options: HostBridgeOptions): SandboxValue {
  reconnectHostInput(progress, options.hostInputIdentity);
  const operation = options.budget.acquireCompileOwner(false, options.compileOwner);
  const allocation = new HostCopyAllocation(options.budget, operation.owner);
  const saved = hostInputStates.get(progress)!;
  allocation.inputSymbols = saved.symbols ??= new Set();
  const copied = progress.copied as SandboxObject;
  const state: HostCopyState = {seen: saved.seen, allocation, progress};
  restoreHostCopyBuffers(state);
  try {
    for (const frame of progress.frames) if (frame.copy !== undefined) allocation.borrow(frame.copy);
    if (progress.index === 0) {
      copied.value = copyHostValueToSandbox(progress.frames[0]!.input, stack,
        {...options, registerCapabilities: false, compileOwner: operation.owner}, state, "<root>");
      progress.index = 1;
      saved.seen.clear();
      saved.symbols?.clear();
    }
    allocation.commit(measureSandboxData([copied.value], {...defaultDataMeasurementOptions,
      ignoreHostObjectPrototypes: true, excludedValues: allocation.references}));
    return copied.value;
  } catch (error) {
    if (error instanceof SandboxError && error.code === "budgetExceeded") resumableBudgetErrors.add(error);
    throw error;
  } finally {allocation.dispose(); operation.release();}
}

function restoreReplayedHostState(
  record: HostCallRecord,
  outcome: HostCallOutcome,
  onReplay: ((outcome: HostCallOutcome) => void) | undefined
): void {
  try {
    const result = onReplay?.(outcome);
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError("Host replay state hooks must complete synchronously.");
    }
  } catch (reason) {
    const error = new HostCallResumabilityError(
      record,
      "reset",
      `Cannot restore host-local state for ${record.id}: ${reason instanceof Error ? reason.message : String(reason)}`
    );
    promiseReplayContext.getStore()?.fail(error);
    throw error;
  }
}

function createReplayedHostCallResult(
  outcome: HostCallOutcome,
  record: HostCallRecord,
  hostCalls: HostCallJournal
): SandboxValue {
  const promise =
    outcome.status === "fulfilled"
      ? Promise.resolve(outcome.value)
      : Promise.reject(outcome.reason);
  promise.catch(() => undefined);
  return createSandboxPromise(promise, { hostCall: record, hostCallJournal: hostCalls,
    replaySettlement:value=>hostCalls.replaySettlement(record,value) });
}

function createHostCallPromise(
  record: HostCallRecord,
  outcomePromise: Promise<HostCallOutcome>,
  hostCalls: HostCallJournal
): SandboxValue {
  const promise = outcomePromise.then((outcome) => {
    if (outcome.status === "rejected" && isAbortReason(outcome.reason)) {
      hostCalls.cancel(record, outcome.reason);
    } else {
      hostCalls.settle(record, outcome);
    }
    return outcome.status === "fulfilled" ? outcome.value : Promise.reject(outcome.reason);
  });
  promise.catch(() => undefined);
  return createSandboxPromise(promise, { hostCall: record, hostCallJournal: hostCalls });
}

function isAbortReason(reason: SandboxValue): boolean {
  return (
    typeof reason === "object" &&
    reason !== null &&
    (("name" in reason && reason.name === "AbortError") ||
      ("code" in reason && reason.code === "aborted"))
  );
}

function createHostErrorValue(
  reason: unknown,
  stackFrames: readonly string[],
  options: Pick<HostBridgeOptions, "budget" | "compileOwner">,
  span?: ErrorSourceSpan
): SandboxObject {
  const {budget} = options;
  const state: HostCopyState = {seen: new WeakMap()};
  const proxy = types.isProxy(reason);
  const nativeError = !proxy && (types.isNativeError(reason) || reason instanceof Error);
  const error =
    nativeError
      ? createSubsetErrorValue(readHostErrorDiagnostic(reason, "name", "Error"), readHostErrorDiagnostic(reason, "message", ""), stackFrames, budget, {
          cause: reason,
          chargeBudget: false,
          transport: true
        })
      : createSubsetErrorValue("Error", proxy ? "Host operation failed." : describeThrownReason(reason), stackFrames, budget, {
          chargeBudget: false,
          transport: true
        });

  if (nativeError) {
    state.seen.set(reason, error);
    copyHostErrorMetadata(error, reason, budget, false);
    const data = readHostErrorData(reason);
    if (data !== undefined) {
      const copied = copyHostValueToSandbox(
        data,
        stackFrames,
        { ...options, errorData: true },
        state,
        "<error>"
      ) as SandboxObject;
      Object.defineProperties(error, Object.getOwnPropertyDescriptors(copied));
    }
  }

  attachErrorSpan(error, span);
  return error;
}

function readHostErrorData(reason: Error): Record<string, unknown> | undefined {
  let data = hostErrorData.get(reason);
  for (const key of ["errors", "error", "suppressed"]) {
    const descriptor = Object.getOwnPropertyDescriptor(reason, key);
    if (descriptor !== undefined && "value" in descriptor) data = {...data, [key]: descriptor.value};
  }
  return data;
}

function* copyHostErrorNode(reason: Error, stackFrames: readonly string[], options: HostBridgeOptions,
  state: HostCopyState, progress?: HostCopyProgress): DataCopyOperation<SandboxValue> {
  const existing = state.seen.get(reason);
  if (existing !== undefined && progress?.copy === undefined) return existing;
  const {budget} = options;
  if (progress !== undefined) progress.kind = "error";
  const diagnostics = progress?.diagnostics ?? {name: readHostErrorDiagnostic(reason, "name", "Error"), message: readHostErrorDiagnostic(reason, "message", "")};
  if (progress !== undefined) progress.diagnostics = diagnostics;
  let error = progress?.copy as SandboxObject | undefined;
  if (error === undefined) {
    error = createSubsetErrorValue(diagnostics.name, diagnostics.message, stackFrames, budget, {cause: reason, transport: true});
    state.seen.set(reason, error);
    if (progress !== undefined) {progress.copy = error; progress.phase = "metadata";}
  }
  if (progress?.phase !== "data") {
    const metadata = progress?.properties ?? [];
    if (progress !== undefined) progress.properties = metadata;
    const fields = Object.entries(hostErrorMetadata);
    for (let index = progress?.index ?? 0; index < fields.length; index++) {
      const [key, expectedType] = fields[index]!;
      let entry = metadata[index];
      if (entry === undefined) {
        const descriptor = Object.getOwnPropertyDescriptor(reason, key);
        entry = metadata[index] = {key, enumerable: true, ...(descriptor !== undefined && "value" in descriptor && typeof descriptor.value === expectedType ? {value: descriptor.value} : {})};
      }
      if ("value" in entry) error[key] = typeof entry.value === "string" ? budget.allocateString(entry.value) : entry.value as number;
      if (progress !== undefined) progress.index = index + 1;
    }
    if (progress !== undefined) {progress.phase = "data"; progress.properties = undefined; progress.index = 0;}
    state.allocation!.stage(measureSandboxData([error]));
  }
  let properties = progress?.properties;
  if (properties === undefined) {
    const data = readHostErrorData(reason);
    if (data === undefined) return error;
    assertNativeProxyCopyable(data);
    if (!isPlainObject(data)) throw new TypeError("Host error metadata requires a plain data object.");
    properties = readHostCopyProperties(data);
    if (progress !== undefined) progress.properties = properties;
  }
  const hasSymbols = properties.some(property => typeof property.key === "symbol");
  for (let index = progress?.index ?? 0; index < properties.length; index++) {
    const descriptor = properties[index]!;
    const key = descriptor.key as string | symbol;
    if (!descriptor.enumerable) continue;
    const segment = hasSymbols
      ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
    if (!("value" in descriptor)) throw new TypeError(`Unsupported sandbox value at ${joinPath("<error>", segment)}: accessor property`);
    if (typeof key === "string") budget.allocateString(key);
    else {
      if (key.description !== undefined) budget.allocateString(key.description);
      state.allocation!.stageSymbol(key);
    }
    const previous = Object.getOwnPropertyDescriptor(error, key);
    if (previous === undefined) state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
    const copied = yield copyHostValueNode(descriptor.value, stackFrames,
      {...options, errorData: true, capabilityPath: [...(options.capabilityPath ?? []), segment]}, state, joinPath("<error>", segment));
    defineOwnDataProperty(error, key, copied);
    if (progress !== undefined) progress.index = index + 1;
    if (previous !== undefined && typeof previous.value === "string") state.allocation!.stage(-previous.value.length);
  }
  return error;
}

function copyHostErrorMetadata(
  error: SandboxObject,
  reason: Error,
  budget: Budget,
  chargeBudget: boolean
): void {
  const resumeChecks = chargeBudget ? undefined : budget.suspendChecks();

  try {
    for (const [key, expectedType] of Object.entries(hostErrorMetadata)) {
      const descriptor = Object.getOwnPropertyDescriptor(reason, key);
      if (descriptor === undefined || "get" in descriptor || "set" in descriptor) {
        continue;
      }

      const value = descriptor.value as unknown;
      if (typeof value !== expectedType) {
        continue;
      }

      error[key] = typeof value === "string" ? budget.allocateString(value) : (value as number);
    }
  } finally {
    resumeChecks?.();
  }
}

export function invokeJournaledCallback(
  callbacks: HostCallbacks | undefined,
  id: number,
  invocationValues: SandboxValue[],
  hasReceiver: boolean,
  invoke: (token?: string) => Promise<unknown>
): Promise<unknown> {
  const restored =
    callbacks?.nextReissuedInvocation === undefined
      ? undefined
      : callbacks.restored[callbacks.nextReissuedInvocation++];
  if (restored !== undefined) {
    if (
      restored.id !== id ||
      (restored.hasReceiver === true) !== hasReceiver ||
      JSON.stringify(
        encodeReplayData(invocationValues, {
          identifyCapability: callbacks?.journal?.identifyCapability,
          retainedArguments: callbacks?.record === undefined ? undefined : callbacks.journal?.retainedArguments.get(callbacks.record.id)
        })
      ) !== JSON.stringify(restored.arguments)
    ) {
      const error = new HostCallResumabilityError(
        callbacks!.record!,
        "external-reconciliation",
        "Host callback arguments changed while re-issuing the operation; external reconciliation is required."
      );
      promiseReplayContext.getStore()?.fail(error);
      throw error;
    }
    restored.start?.();
    return restored.result;
  }
  return (async () => {
    const replay = promiseReplayContext.getStore();
    const catchUp = replay?.waitForLiveExecution();
    if (catchUp !== undefined) await catchUp;
    const token =
      callbacks?.record === undefined
        ? undefined
        : callbacks.journal?.recordCallback(
            callbacks.record,
            id,
            invocationValues,
            replay?.currentStep ?? 0,
            hasReceiver
          );
    if (token !== undefined) replay?.beginCallback(token);
    const index = callbacks?.record?.callbacks === undefined ? undefined : callbacks.record.callbacks.length - 1;
    if (index !== undefined) callbacks!.outcomes[index] = undefined;
    const pending = invoke(token);
    callbacks?.active.add(pending);
    void pending.then(
      () => {
        callbacks?.active.delete(pending);
      },
      () => {
        callbacks?.active.delete(pending);
      }
    );
    return await pending;
  })();
}

function wrapSandboxClosureForHost(
  closure: SandboxClosure,
  stackFrames: readonly string[],
  budget: Budget,
  compileOwner: CompileOwner,
  callbacks?: HostCallbacks,
  signal?: AbortSignal
): (...args: readonly unknown[]) => Promise<unknown> {
  const existing = callbacks?.seen.get(closure);
  if (existing !== undefined) return existing;
  const id = (callbacks?.sourceFunctions.size ?? 0) + 1;
  const invocationContext = captureJobContext();
  const invokeNow = async (sandboxArgs: SandboxValue[], token?: string, receiver?: SandboxValue) => {
    const operation = budget.acquireCompileOwner(false, compileOwner);
    const compilation = new CompileScope(operation.owner);
    let leaveRunning: (() => void) | undefined;
    let leaveCall: (() => void) | undefined;
    const wrapClosure = (nestedClosure: SandboxClosure) =>
      wrapSandboxClosureForHost(nestedClosure, stackFrames, budget, compileOwner, callbacks, signal);
    const onSharedBuffer = callbacks?.journal?.registerSharedStorage.bind(callbacks.journal);
    const index = token === undefined ? undefined : Number(token.slice(token.lastIndexOf("/") + 1)) - 1;
    const capture = (status: "fulfilled" | "rejected", value: SandboxValue) => {
      if (index !== undefined && callbacks !== undefined)
        callbacks.outcomes[index] = {status, value: cloneSandboxValue(value, {compilation})};
    };

    try {
      signal?.throwIfAborted();
      leaveRunning = enterRunningState(closure);
      leaveCall = budget.enterCall();
      let result: SandboxValue | Promise<SandboxValue>;
      try {
        result = runCallTrampoline({callee: closure, args: sandboxArgs, thisValue: receiver}, (target, _hop, executionBudget) => {
          const callerContext: SandboxCallContext = {
            compilation,
            stack: stackFrames,
            thisValue: target.thisValue,
            sourceReference: target.sourceReference,
            getProperty: (object, key) => sandboxGetProperty(object, key, object, budget, bridge)
          };
          const bridge: SandboxCallContext = {
            ...callerContext,
            invokeClosure: (target, values, receiver, construct, newTarget) =>
              invokeBuiltinClosure(target, values, budget, callerContext, receiver, construct, newTarget)
          };
          return guestProxyStates.has(target.callee)
            ? prepareGuestProxyCall(target.callee, target.args, budget, bridge, target.thisValue)
            : invokeRawClosure(target.callee, target.args, callerContext, false, executionBudget);
        }, budget);
        if (result instanceof Promise) {
          SandboxJobQueue.trackSynchronousPrefix(result);
          result = await result;
        }
      } catch (caught) {
        const error = isCapturedException(caught) ? createThrowCompletion(caught, budget, stackFrames).value : caught;
        if (isSandboxLikeValue(error)) {
          capture("rejected", error);
          throw deepCopyFromSandbox(error, {
            compilation,
            wrapClosure,
            onSharedBuffer
          });
        }
        if (index !== undefined && callbacks !== undefined && !isFatalBridgeError(error))
          capture("rejected", coerceThrownValue(error, budget, stackFrames));
        throw error;
      }

      const normalized = result;
      if (index !== undefined && callbacks !== undefined && isSandboxPromise(normalized))
        callbacks.outcomes[index] = {pending: normalized};
      if (isSandboxPromise(normalized)) observeSandboxPromise(normalized, index !== undefined);
      const settlement = (async () => {
        let value: SandboxValue;
        try {
          value = isSandboxPromise(normalized) ? await normalized.promise : normalized;
        } catch (error) {
          if (!isSandboxLikeValue(error) || isFatalBridgeError(error)) throw error;
          capture("rejected", error);
          throw deepCopyFromSandbox(error, {compilation, wrapClosure, onSharedBuffer});
        }
        capture("fulfilled", value);
        return deepCopyFromSandbox(value, {compilation, wrapClosure, onSharedBuffer});
      })();
      if (callbacks?.schedule !== undefined) {
        void settlement.catch(() => undefined);
        if (isSandboxPromise(result) && result.synchronousPrefix !== undefined) await result.synchronousPrefix;
        return await suspendJob(settlement);
      }
      return await settlement;
    } catch (error) {
      if (isFatalBridgeError(error)) {
        promiseReplayContext.getStore()?.fail(error);
        activePromiseTracker.getStore()?.recordFatalRejection(error);
        runResources.getStore()?.reportError?.(error);
      }
      throw error;
    } finally {
      compilation.dispose();
      operation.release();
      leaveCall?.();
      leaveRunning?.();
      if (token !== undefined) promiseReplayContext.getStore()?.completeCallback(token);
    }
  };
  const invoke = callbacks?.schedule === undefined ? invokeNow
    : (args: SandboxValue[], token?: string, receiver?: SandboxValue) => callbacks.schedule!(() => invokeNow(args, token, receiver));
  const wrapped = async function (this: unknown, ...args: readonly unknown[]) {
    const operation = budget.acquireCompileOwner(false, compileOwner);
    try {
      const hasReceiver = this !== undefined;
      const invocationValues = copyHostValueToSandbox(
        hasReceiver ? [this, ...args] : [...args],
        stackFrames,
        {
          budget,
          compileOwner,
          hostCalls: callbacks?.journal
        },
        { seen: new WeakMap() },
        "<callback>"
      ) as SandboxValue[];
      const receiver = hasReceiver ? invocationValues[0] : undefined;
      const sandboxArgs = hasReceiver ? invocationValues.slice(1) : invocationValues;
      return await invokeJournaledCallback(callbacks, id, invocationValues, hasReceiver, token =>
        callbacks?.journal?.disposed === false
          ? invocationContext(() => invoke(sandboxArgs, token, receiver))
          : invoke(sandboxArgs, token, receiver));
    } finally {
      operation.release();
    }
  };
  if (closure.length !== undefined)
    Object.defineProperty(wrapped, "length", { value: closure.length });
  callbacks?.seen.set(closure, wrapped);
  callbacks?.entries.set(id, invoke);
  callbacks?.hostFunctions.set(id, wrapped);
  callbacks?.sourceFunctions.set(id, closure);
  callbacks?.proofFunctions.set(wrapped, closure);
  if (callbacks?.record !== undefined)
    callbacks.journal?.registerCallbackFunction(callbacks.record, id, closure, wrapped);
  return wrapped;
}

function isSandboxLikeValue(value: unknown): value is SandboxValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (isSandboxClosure(value) || isSandboxPromise(value)) {
    return true;
  }

  if (Array.isArray(value)) {
    return Object.getPrototypeOf(value) === Array.prototype;
  }

  if (typeof value !== "object") {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isAsyncFunction(value: (...args: readonly unknown[]) => unknown): boolean {
  return value instanceof AsyncFunction;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (isLiveCapability(value)) return false;
  assertNativeProxyCopyable(value);
  return typeof value === "object" && value !== null && "then" in value;
}

function isFatalBridgeError(error: unknown): error is SandboxError | HostCallResumabilityError | SnapshotValidationError {
  return (
    !types.isProxy(error) && (
      isFatalHostError(error) ||
      (error instanceof SandboxError && (error.code === "budgetExceeded" || error.code === "reentry"))
    )
  );
}

function wrapHostPromiseWithSignal<TValue>(
  promise: Promise<TValue>,
  signal: AbortSignal | undefined,
  schedule?: ReturnType<typeof captureJobScheduler>
): Promise<TValue> {
  if (signal === undefined) {
    return promise;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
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
    const onAbort = () => {
      settle(() => {
        if (schedule === undefined) reject(readAbortReason(signal));
        else void schedule(() => {
          SandboxJobQueue.requestFailureCheckpoint();
          return SandboxJobQueue.checkpoint();
        }).then(() => reject(readAbortReason(signal)), error => reject(isFatalBridgeError(error) ? error : readAbortReason(signal)));
      });
    };

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(
      (value) => {
        settle(() => resolve(value));
      },
      (reason) => {
        settle(() => reject(reason));
      }
    );
  });
}

// A copy owns temporary storage until its complete graph is admitted. Keep
// that storage visible to compiler scratch checks without charging it again
// when the caller measures the graph. Unrelated jobs retain their own charges.
class HostCopyAllocation {
  readonly compilation: CompileScope;
  readonly references = new Set<unknown>();
  readonly copiedPromises = new WeakSet<object>();
  // Completed roots and borrowed subgraphs share one identity walk. Slots of
  // the current unfinished copy stay separate until its root is complete.
  readonly roots: SandboxValue[] = [];
  readonly borrowed = new Set<unknown>();
  readonly pendingBorrowed: unknown[] = [];
  readonly symbols = new Set<symbol>();
  inputSymbols?: Set<symbol>;
  readonly measuredTickets = new Set<CompileTicket>();
  measurement: ReturnType<typeof createSandboxDataMeasurement> | undefined;
  measured = 0;
  measuredCompiled = 0;
  // Copy-only roots may disappear from the completed graph (e.g. Map overwrites).
  provisional = false;
  refreshOnComplete = false;
  scratch = 0;
  copied = 0;
  compiled = 0;

  constructor(readonly budget: Budget, owner: CompileOwner, readonly bindings = false) {
    this.compilation = new CompileScope(owner);
    this.measurement = createSandboxDataMeasurement({...defaultDataMeasurementOptions,
      compileTickets: this.measuredTickets, ignoreHostObjectPrototypes: !bindings,
      excludedValues: bindings ? undefined : this.references});
  }

  stage(units: number): void {
    this.copied += units;
    this.update();
  }

  stageSymbol(value: symbol): void {
    this.inputSymbols?.add(value);
    this.symbols.add(value);
    this.provisional = true;
    this.measured = this.measurement!.add(value);
    this.update();
  }

  borrow(value: unknown): void {
    if (typeof value === "object" && value !== null && this.copiedPromises.has(value)) return;
    if (this.borrowed.has(value)) return;
    this.borrowed.add(value);
    this.pendingBorrowed.push(value);
  }

  reference(value: unknown, returned: unknown = value): void {
    this.references.add(value);
    if (this.bindings) this.borrow(returned);
    else {
      this.refresh();
      if (returned !== value) this.borrow(returned);
    }
  }

  refresh(): void {
    this.measurement!.dispose();
    this.measuredTickets.clear();
    this.measuredCompiled = 0;
    this.measured = 0;
    this.measurement = createSandboxDataMeasurement({...defaultDataMeasurementOptions,
      compileTickets: this.measuredTickets, ignoreHostObjectPrototypes: !this.bindings,
      excludedValues: this.bindings ? undefined : this.references});
    for (const root of this.roots) this.measured = this.measurement!.add(root);
    this.pendingBorrowed.length = 0;
    for (const root of this.borrowed) this.pendingBorrowed.push(root);
    for (const symbol of this.symbols) this.measured = this.measurement!.add(symbol);
    this.update(true);
  }

  complete(value: SandboxValue): void {
    this.roots.push(value);
    this.copied = 0;
    this.borrowed.clear();
    this.pendingBorrowed.length = 0;
    this.symbols.clear();
    if (this.refreshOnComplete) {
      this.refreshOnComplete = false;
      this.provisional = false;
      this.refresh();
    } else {
      this.measured = this.measurement!.add(value);
      this.update(typeof value === "object" && value !== null || typeof value === "symbol");
    }
  }

  beforeCompile(): void {
    if (this.borrowed.size > 0) this.provisional = true;
    for (const root of this.pendingBorrowed) this.measured = this.measurement!.add(root);
    this.pendingBorrowed.length = 0;
    this.update(true);
  }

  update(drain = false): void {
    if (drain) this.measured = this.measurement!.size();
    for (const ticket of this.measuredTickets)
      if (this.compilation.tickets.has(ticket)) this.measuredCompiled += this.budget.compileTicketUsage(ticket);
    // Consume newly observed tickets so interleaved copies do not repeatedly
    // scan earlier compilation owners.
    this.measuredTickets.clear();
    const staged = this.copied + this.measured - this.measuredCompiled;
    this.budget.setRetainedDataUsage(this, staged);
  }

  commit(size: number): void {
    this.budget.setRetainedDataUsage(this, size - this.compiled);
    this.budget.setRetainedDataUsage(this, 0);
    const retained = this.budget.reconciliationDeferred ? this.compiled : 0;
    this.compilation.dispose();
    this.budget.chargeDataUsage(size - retained - (this.budget.reconciliationDeferred ? 0 : this.scratch));
    this.compiled = 0;
  }

  dispose(): void {
    this.budget.setRetainedDataUsage(this, 0);
    this.compilation.dispose();
    this.measurement!.dispose();
    this.measurement = undefined;
    this.roots.length = 0;
    this.borrowed.clear();
    this.pendingBorrowed.length = 0;
    this.symbols.clear();
    this.measuredTickets.clear();
  }
}

type HostCopyState = {
  seen: WeakMap<object, SandboxValue> | Map<object, SandboxValue>;
  progress?: HostInputProgress;
  depth?: number;
  mutableReferences?: boolean;
  float32Buffers?: WeakMap<ArrayBufferLike, ArrayBufferLike>;
  promiseIdentities?: WeakMap<object, SandboxValue>;
  sharedBufferSizes?: WeakMap<object, number>;
  allocation?: HostCopyAllocation;
};

function restoreHostCopyBuffers(state: HostCopyState): void {
  if (state.seen instanceof Map) for (const [native, copied] of state.seen) {
    if (isSandboxArrayBuffer(native) && isSandboxArrayBuffer(copied) ||
        isSandboxSharedArrayBuffer(native) && isSandboxSharedArrayBuffer(copied))
      (state.float32Buffers ??= new WeakMap()).set(native, copied);
    else if (isNumericTypedArray(native) && isNumericTypedArray(copied))
      (state.float32Buffers ??= new WeakMap()).set(typedArrayStorage(native).buffer, typedArrayStorage(copied).buffer);
    else if (isSandboxDataView(native) && isSandboxDataView(copied))
      (state.float32Buffers ??= new WeakMap()).set(dataViewBuffer(native), dataViewBuffer(copied));
  }
}

function checkHostBufferAllocation(buffer: ArrayBufferLike, view: object | undefined, budget: Budget, state: HostCopyState): void {
  const length = arrayBufferLength(buffer);
  budget.allocateArrayLength(arrayBufferOptions(buffer)?.maxByteLength ?? length);
  const shared = isSandboxSharedArrayBuffer(buffer) ? sharedArrayBufferStorage(buffer) : undefined;
  const copied = state.float32Buffers?.has(buffer) === true;
  const storageUnits = shared === undefined ? copied ? 0 : length
    : length - (state.sharedBufferSizes?.get(shared.block) ?? 0);
  state.allocation!.stage((view === undefined ? 0 : 1) + (copied ? 0 : 1) + storageUnits);
  if (shared !== undefined) (state.sharedBufferSizes ??= new WeakMap()).set(shared.block, length);
}

export function copyHostValueToSandbox(
  value: unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions & { errorData?: boolean },
  state: HostCopyState,
  path: string
): SandboxValue {
  if (state.allocation !== undefined)
    return runDataCopy(copyHostValueNode(value, stackFrames, options, state, path));
  const cached = ((typeof value === "object" && value !== null) || typeof value === "function") && state.seen.has(value);
  const operation = options.budget.acquireCompileOwner(false, options.compileOwner);
  const allocation = new HostCopyAllocation(options.budget, operation.owner);
  state.allocation = allocation;
  try {
    const copied = runDataCopy(copyHostValueNode(value, stackFrames, {...options, compileOwner: operation.owner}, state, path));
    if (!cached) allocation.commit(measureSandboxData([copied], {...defaultDataMeasurementOptions, ignoreHostObjectPrototypes: true, excludedValues: allocation.references}));
    return copied;
  } finally {
    allocation.dispose();
    state.allocation = undefined;
    operation.release();
  }
}

function* copyHostValueNode(
  value: unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions & { errorData?: boolean },
  state: HostCopyState,
  path: string
): DataCopyOperation<SandboxValue> {
  if (state.progress === undefined) return yield copyHostValueBody(value, stackFrames, options, state, path);
  const depth = state.depth ?? 0;
  state.depth = depth + 1;
  const frame = state.progress.frames[depth] ??= {input: value, kind:
    (typeof value === "object" && value !== null) || typeof value === "function" ? "unsupported" : "value", index: 0, descriptorUnits: 0};
  try {
    const result = yield copyHostValueBody(frame.input, stackFrames, options, state, path, frame);
    state.progress.frames.length = depth;
    return result;
  } finally {state.depth = depth;}
}

function* copyHostValueBody(
  value: unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions & {errorData?: boolean},
  state: HostCopyState,
  path: string,
  progress?: HostCopyProgress
): DataCopyOperation<SandboxValue> {
  const { budget } = options;

  if (isLiveCapability(value)) {
    if (options.realm === undefined || options.errorData) throw new TypeError("Live capabilities are not portable replay or error data.");
    state.mutableReferences = true;
    const reference = importHostCapability(value as object, options.realm.owner);
    state.allocation!.reference(reference);
    return reference;
  }

  assertNativeProxyCopyable(value);

  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    if (typeof value === "bigint") state.allocation!.stage(value.toString(16).length);
    return value;
  }

  if (typeof value === "string") {
    budget.allocateString(value);
    state.allocation!.stage(value.length);
    return value;
  }

  if (typeof value === "symbol") {
    if (options.proofFunctions !== undefined)
      throw new TypeError(`Unsupported proof value at ${path}: symbol`);
    if (value.description !== undefined) budget.allocateString(value.description);
    state.allocation!.stageSymbol(value);
    return value;
  }

  if (typeof value === "object" && value !== null &&
      (sandboxErrorTypes.has(value) || options.dataOnly && types.isNativeError(value))) {
    const native = !sandboxErrorTypes.has(value);
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) progress.kind = "guest-error";
    let copy = progress?.copy as SandboxObject | undefined;
    if (copy === undefined) {
      state.allocation!.stage(1);
      copy = {};
      state.seen.set(value, copy);
      let errorType: SandboxErrorName = sandboxErrorTypes.get(value) ?? "Error";
      if (native) {
        let prototype: object | null = Object.getPrototypeOf(value);
        let depth = 0;
        while (prototype !== null && !types.isProxy(prototype)) {
          assertSandboxDataDepth(++depth);
          const name = Object.getOwnPropertyDescriptor(prototype, "name")?.value;
          const known = sandboxErrorNames.find(type => type === name);
          if (known !== undefined) {errorType = known; break;}
          prototype = Object.getPrototypeOf(prototype);
        }
      }
      sandboxErrorTypes.set(copy, errorType);
      if (!native && hasExplicitSandboxPrototype(value)) {
        state.mutableReferences = true;
        const prototype = getSandboxPrototype(value);
        state.allocation!.borrow(prototype);
        setSandboxPrototype(copy, prototype);
      }
      if (progress !== undefined) progress.copy = copy;
    }
    const diagnostics = native ? progress?.diagnostics ?? {name: readHostErrorDiagnostic(value, "name", sandboxErrorTypes.get(copy)!),
      message: readHostErrorDiagnostic(value, "message", "")} : undefined;
    if (progress !== undefined && diagnostics !== undefined) progress.diagnostics = diagnostics;
    const keys = progress?.keys ?? Reflect.ownKeys(value).filter(key => typeof key !== "symbol" || !internalSymbols.has(key));
    const descriptors = progress?.properties ?? [];
    if (progress !== undefined) {progress.keys = keys; progress.properties = descriptors;}
    for (let index = progress?.index ?? 0; index < keys.length; index++) {
      const key = keys[index] as string | symbol;
      if (descriptors[index] === undefined) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        if (!("value" in descriptor) && !(native && key === "stack")) throw new TypeError("Error accessor properties cannot be copied as data.");
        descriptors[index] = {key, enumerable: descriptor.enumerable === true,
          configurable: descriptor.configurable === true, ...("value" in descriptor ? {value: descriptor.value, writable: descriptor.writable === true} : {})};
      }
      if (!("value" in descriptors[index])) {if (progress !== undefined) progress.index = index + 1; continue;}
      const {key: ignoredKey, ...descriptor} = descriptors[index];
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      const segment = keys.some(key => typeof key === "symbol")
        ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
      Object.defineProperty(copy, typeof key === "string" ? budget.allocateString(key) : key, {...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames,
          {...options, capabilityPath: [...(options.capabilityPath ?? []), segment]}, state, joinPath(path, String(key)))});
      if (progress !== undefined) progress.index = index + 1;
    }
    if (diagnostics !== undefined) {
      const defaults = {enumerable: true, writable: !Object.isFrozen(value), configurable: !Object.isSealed(value)};
      if (!Object.hasOwn(copy, "name")) {
        state.allocation!.stage(5 + diagnostics.name.length);
        Object.defineProperty(copy, "name", {...defaults, value: budget.allocateString(diagnostics.name)});
      }
      if (!Object.hasOwn(copy, "message")) {
        state.allocation!.stage(8 + diagnostics.message.length);
        Object.defineProperty(copy, "message", {...defaults, value: budget.allocateString(diagnostics.message)});
      }
      if (!Object.hasOwn(copy, "stack")) {
        const name = typeof copy.name === "string" ? copy.name : diagnostics.name;
        const stack = typeof copy.message === "string" && copy.message !== "" ? `${name}: ${copy.message}` : name;
        state.allocation!.stage(6 + stack.length);
        Object.defineProperty(copy, "stack", {...defaults, value: budget.allocateString(stack)});
      }
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (types.isNativeError(value) || value instanceof Error) {
    return yield copyHostErrorNode(value, stackFrames, options, state, progress);
  }

  if (
    options.errorData &&
    (typeof value === "function" ||
      isSandboxClosure(value) ||
      isSandboxPromise(value) ||
      value instanceof Promise)
  ) {
    throw new TypeError("Host error data must not contain functions or promises.");
  }

  if (isSandboxClosure(value) || isSandboxPromise(value)) {
    state.mutableReferences = true;
    if (options.proofFunctions !== undefined)
      throw new TypeError(`Unsupported proof value at ${path}: sandbox capability`);
    if (isSandboxPromise(value)) {
      const prepare = options.prepareInputPromise;
      const external = options.registerCapabilities && prepare !== undefined && value.hostCall === undefined &&
        !promiseContinuations.has(value) && !pendingPromiseFulfillers.has(value) && !asyncFunctionResultOwners.has(value);
      const replacement = options.promiseReplacements?.get(value);
      if (replacement !== undefined) {
        if (state.seen.get(value) !== replacement) state.allocation!.borrow(replacement);
        return replacement;
      }
      if (!external && (options.promiseReplacements === undefined || !importedPromises.has(value))) {
        state.allocation!.borrow(value);
        return value;
      }
      const existing = state.seen.get(value) ?? state.promiseIdentities?.get(value);
      if (existing !== undefined) return existing;
      observeSandboxPromise(value);
      const copied = yield copyHostValueNode(value.promise, stackFrames, options, state, path);
      if (!isSandboxPromise(copied)) throw new TypeError("Invalid copied imported Promise.");
      options.promiseReplacements?.set(value, copied);
      state.seen.set(value, copied);
      (state.promiseIdentities ??= new WeakMap()).set(value, copied);
      const properties = getPromiseProperties(value);
      for (const key of Reflect.ownKeys(properties)) {
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        if (!("value" in descriptor)) throw new TypeError("Imported Promise accessors require an explicit capability.");
        if (typeof key === "symbol") {
          if (key.description !== undefined) budget.allocateString(key.description);
          state.allocation!.stageSymbol(key);
        }
        state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
        Object.defineProperty(getPromiseProperties(copied), typeof key === "string" ? budget.allocateString(key) : key, { ...descriptor,
          value: yield copyHostValueNode(descriptor.value, stackFrames, options, state, joinPath(path, String(key))) });
      }
      if (!Object.isExtensible(properties)) Object.preventExtensions(getPromiseProperties(copied));
      return copied;
    }
    if (options.registerCapabilities && options.hostCalls !== undefined) {
      const pending = [{value, path: options.capabilityPath ?? []}];
      const seen = new WeakSet<object>();
      while (pending.length > 0) {
        const entry = pending.pop()!;
        if (seen.has(entry.value)) continue;
        seen.add(entry.value);
        if (getClosureOrigin(entry.value) === undefined && !classOrigins.has(entry.value))
          options.hostCalls.registerHostCapability(JSON.stringify([options.moduleId ?? "<bindings>", ...entry.path]), entry.value, entry.value);
        for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(entry.value.properties ?? {}))) {
          if ("value" in descriptor && isSandboxClosure(descriptor.value))
            pending.push({value: descriptor.value, path: [...entry.path, key]});
        }
      }
    }
    state.allocation!.borrow(value);
    return deepCopyToSandbox(value);
  }

  if (isSandboxRegex(value) || types.isRegExp(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    const sandbox = isSandboxRegex(value);
    const regex = progress?.regex ?? (sandbox ? {source: value.source, flags: value.flags} : readNativeRegExp(value));
    if (progress !== undefined) {progress.kind = "regex"; progress.regex = regex;}
    const {source, flags} = regex;
    const compilation = new CompileScope(options.compileOwner);
    try {
      let copy = progress?.copy as import("./values.js").SandboxRegex | undefined;
      if (copy === undefined) {
        state.allocation!.beforeCompile();
        const parser = progress === undefined ? undefined
          : progress.regex!.parser ??= createRegexParseState() as unknown as SandboxValue;
        copy = createSandboxRegex(source, flags, 0, compilation, parser as unknown as RegexParseState | undefined);
        const retained = regexCompiledData(getSandboxRegexPattern(copy)).units + 7 + source.length + flags.length;
        for (const ticket of compilation.tickets) {
          const usage = budget.compileTicketUsage(ticket);
          state.allocation!.compiled += usage;
          state.allocation!.scratch += Math.max(0, usage - retained);
        }
        compilation.forward(compilation.tickets, state.allocation!.compilation);
        state.seen.set(value, copy);
        if (progress !== undefined) {progress.copy = copy; delete progress.regex!.parser;}
      }
      const properties = sandbox ? getRegexProperties(value) : value;
      const keys = progress?.keys ?? Reflect.ownKeys(properties);
      const descriptors = progress?.properties ?? [];
      if (progress !== undefined) {progress.keys = keys; progress.properties = descriptors;}
      for (let index = progress?.index ?? 0; index < keys.length; index++) {
        const key = keys[index] as string | symbol;
        if (descriptors[index] === undefined) {
          const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
          if (!("value" in descriptor)) throw new TypeError("Host RegExp accessors are not data.");
          descriptors[index] = {...descriptor, key, enumerable: descriptor.enumerable === true};
        }
        const {key: ignoredKey, ...descriptor} = descriptors[index];
        if (typeof key === "symbol") {
          if (key.description !== undefined) budget.allocateString(key.description);
          state.allocation!.stageSymbol(key);
        }
        const segment = keys.some(key => typeof key === "symbol")
          ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
        if (key !== "lastIndex") state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
        Object.defineProperty(getRegexProperties(copy), typeof key === "string" && key !== "lastIndex" ? budget.allocateString(key) : key, {
          ...descriptor,
          value: yield copyHostValueNode(descriptor.value, stackFrames,
            { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state,
            joinPath(path, segment))
        });
        if (progress !== undefined) progress.index = index + 1;
      }
      if (!Object.isExtensible(properties)) Object.preventExtensions(getRegexProperties(copy));
      return copy;
    } finally {
      compilation.dispose();
    }
  }

  if (typeof value === "function") {
    if (options.dataOnly) throw new TypeError(`Unsupported sandbox value at ${path}: function`);
    if (options.proofFunctions !== undefined) {
      const sourceClosure = options.proofFunctions.get(value);
      if (sourceClosure === undefined)
        throw new TypeError(`Unsupported proof value at ${path}: function`);
      state.mutableReferences = true;
      state.allocation!.reference(sourceClosure);
      return sourceClosure;
    }
    if (progress?.copy !== undefined)
      return wrapCallerInjectedFunction(progress.name!, value as CallerInjectedFunction, options, state, undefined, false, progress);
    const sourceClosure = options.hostCalls?.nativeClosures.get(value);
    if (sourceClosure !== undefined) {
      state.mutableReferences = true;
      state.allocation!.reference(sourceClosure);
      return sourceClosure;
    }
    const callable = value as (...args: readonly unknown[]) => unknown;
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    return wrapCallerInjectedFunction(
      progress?.name ?? (callable.name.length > 0 ? callable.name : readPathName(path)),
      callable,
      {
        ...options,
        operation: path.startsWith("<root>")
          ? `${options.operation ?? "<root>"}${path.slice(6)}`
          : path
      },
      state, undefined, false, progress
    );
  }

  const primitive = progress?.kind === "boxed" ? progress.scalar : nativeBoxedValue(value);
  if (primitive !== undefined) {
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) {progress.kind = "boxed"; progress.scalar = primitive;}
    let copy = progress?.copy as SandboxObject | undefined;
    if (copy === undefined) {
      if (typeof primitive === "string") budget.allocateString(primitive);
      copy = createSandboxBox(primitive);
      state.seen.set(original, copy);
      if (progress !== undefined) progress.copy = copy;
      state.allocation!.stage(1 + (typeof primitive === "symbol" ? 0 : typeof primitive === "string" ? primitive.length : 8));
      if (typeof primitive === "symbol") {
        if (primitive.description !== undefined) budget.allocateString(primitive.description);
        state.allocation!.stageSymbol(primitive);
      }
    }
    const properties = progress?.properties ?? readHostCopyProperties(original).filter(({key}) => {
      if (typeof primitive !== "string" || typeof key !== "string") return true;
      if (key === "length") return false;
      const index = Number(key);
      return !(Number.isInteger(index) && index >= 0 && index < primitive.length && String(index) === key);
    });
    if (progress !== undefined) progress.properties = properties;
    yield copyHostProperties(copy, properties, stackFrames, options, state, path, progress);
    if (runResources.getStore()?.hostDataMetadata !== false && !Object.isExtensible(original)) Object.preventExtensions(copy);
    return copy;
  }

  const instantEpoch = hostTemporalInstantEpoch(value);
  const durationFields = hostTemporalDurationFields(value);
  const timeFields = hostTemporalPlainTimeFields(value);
  const dateTimeFields = hostTemporalPlainDateTimeFields(value);
  const dateFields = hostTemporalPlainDateFields(value);
  const monthDayFields = hostTemporalPlainMonthDayFields(value);
  const yearMonthFields = hostTemporalPlainYearMonthFields(value);
  const zonedFields = hostTemporalZonedDateTimeFields(value);
  if (progress?.kind === "temporal" || instantEpoch !== undefined || durationFields !== undefined || timeFields !== undefined || dateTimeFields !== undefined || dateFields !== undefined || monthDayFields !== undefined || yearMonthFields !== undefined || zonedFields !== undefined) {
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) progress.kind = "temporal";
    let copy = progress?.copy as SandboxObject | undefined;
    if (copy === undefined) {
      copy = instantEpoch !== undefined
      ? createSandboxTemporalInstant(instantEpoch)
      : durationFields !== undefined
        ? createSandboxTemporalDuration(durationFields)
        : timeFields !== undefined
          ? createSandboxTemporalPlainTime(timeFields)
          : dateTimeFields !== undefined
            ? createSandboxTemporalPlainDateTime(dateTimeFields)
            : dateFields !== undefined
              ? createSandboxTemporalPlainDate(dateFields)
              : monthDayFields !== undefined
                ? createSandboxTemporalPlainMonthDay(monthDayFields)
                : yearMonthFields !== undefined
                  ? createSandboxTemporalPlainYearMonth(yearMonthFields)
                  : createSandboxTemporalZonedDateTime(zonedFields!);
      state.seen.set(original, copy);
      if (progress !== undefined) {progress.copy = copy; progress.phase = "prototype";}
      state.allocation!.stage(measureSandboxData([copy]));
    }
    if (progress?.phase !== "properties") {
      if (Object.getPrototypeOf(original) === null) setSandboxPrototype(copy, null);
      if (progress !== undefined) progress.phase = "properties";
    }
    const properties = progress?.properties ?? [];
    if (progress !== undefined) progress.properties = properties;
    yield copyHostProperties(copy, properties, stackFrames, options, state, path, progress,
      "Host Temporal symbol properties require an explicit capability path.", original);
    if (!Object.isExtensible(original)) Object.preventExtensions(copy);
    return copy;
  }

  const date = progress?.kind === "date" ? progress.copy as Date : copyNativeDate(value);
  if (date !== undefined) {
    const existing = state.seen.get(value as object);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) {progress.kind = "date"; progress.copy = date;}
    if (existing === undefined) {
      state.allocation!.stage(9);
      state.seen.set(value as object, date);
    }
    if (options.dataOnly) {
      const properties = progress?.properties ?? dateDataProperties(value as Date).map(([key, descriptor]) => ({...descriptor, key, enumerable: descriptor.enumerable === true}));
      if (progress !== undefined) progress.properties = properties;
      yield copyHostProperties(date, properties, stackFrames, options, state, path, progress);
      if (!Object.isExtensible(value)) Object.preventExtensions(date);
    }
    return date;
  }

  if (isSandboxDataView(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) progress.kind = "data-view";
    let copy = progress?.copy as DataView | undefined;
    if (copy === undefined) {
      const buffer = dataViewBuffer(value);
      checkHostBufferAllocation(buffer, value, budget, state);
      copy = copyDataViewStorage(value, state);
      state.seen.set(value, copy);
      if (progress !== undefined) {progress.copy = copy; progress.phase = "buffer";}
    }
    if (progress?.phase !== "properties") {
      yield copyHostValueNode(dataViewBuffer(value), stackFrames,
        { ...options, capabilityPath: [...(options.capabilityPath ?? []), "buffer"] }, state, `${path}.buffer`);
      if (progress !== undefined) progress.phase = "properties";
    }
    const properties = progress?.properties ?? dataViewDataProperties(value).map(([key, descriptor]) => ({...descriptor, key, enumerable: descriptor.enumerable === true}));
    if (progress !== undefined) progress.properties = properties;
    yield copyHostProperties(copy, properties, stackFrames, options, state, path, progress,
      "Host DataView symbol properties require an explicit capability path.");
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) progress.kind = "arraybuffer";
    let copy = progress?.copy as ArrayBufferLike | undefined;
    if (copy === undefined) {
      checkHostBufferAllocation(value, undefined, budget, state);
      copy = copyArrayBufferStorage(value, state);
      state.seen.set(value, copy);
      if (progress !== undefined) progress.copy = copy;
      if (isSandboxSharedArrayBuffer(copy)) {
        state.mutableReferences = true;
        options.hostCalls?.registerSharedStorage(copy);
      }
    }
    const properties = progress?.properties ?? arrayBufferDataProperties(value).map(([key, descriptor]) => ({...descriptor, key, enumerable: descriptor.enumerable === true}));
    if (progress !== undefined) progress.properties = properties;
    yield copyHostProperties(copy, properties, stackFrames, options, state, path, progress,
      "Host ArrayBuffer symbol properties require an explicit capability path.");
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isNumericTypedArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    if (progress !== undefined) progress.kind = "typed-array";
    let copy = progress?.copy as ReturnType<typeof copyTypedArrayStorage> | undefined;
    if (copy === undefined) {
      const storage = typedArrayStorage(value);
      checkHostBufferAllocation(storage.buffer, value, budget, state);
      copy = copyTypedArrayStorage(value, state, true);
      state.seen.set(value, copy);
      if (progress !== undefined) {progress.copy = copy; progress.phase = "buffer";}
    }
    if (progress?.phase !== "properties") {
      yield copyHostValueNode(typedArrayStorage(value).buffer, stackFrames,
        { ...options, capabilityPath: [...(options.capabilityPath ?? []), "buffer"] }, state, `${path}.buffer`);
      if (progress !== undefined) progress.phase = "properties";
    }
    const properties = progress?.properties ?? (options.dataOnly ? typedArrayProperties(value) : typedArrayDataProperties(value)).map(([key, descriptor]) => ({...descriptor, key, enumerable: descriptor.enumerable === true}));
    if (progress !== undefined) progress.properties = properties;
    yield copyHostProperties(copy, properties, stackFrames, options, state, path, progress);
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (!options.errorData && (options.dataOnly ? types.isPromise(value) : isPromiseLike(value))) {
    if (options.proofFunctions !== undefined)
      throw new TypeError(`Unsupported proof value at ${path}: promise`);
    const promiseIdentities = state.promiseIdentities ??= options.registerCapabilities
      ? options.nativePromises ?? options.realm?.inputPromises ?? new WeakMap<object, SandboxValue>() : new WeakMap<object, SandboxValue>();
    const existing = state.seen.get(value) ?? promiseIdentities.get(value);
    const prepareInputPromise = options.prepareInputPromise;
    if (existing !== undefined && progress?.copy === undefined) {
      const owned = !state.seen.has(value);
      if (owned) state.mutableReferences = true;
      let returned: SandboxValue = existing;
      if (isSandboxPromise(existing) && existing.hostCall === undefined && options.registerCapabilities && prepareInputPromise !== undefined) {
        const path = options.moduleId === undefined || options.moduleId === "<bindings>"
          ? ["bindings", ...(options.capabilityPath ?? [])]
          : ["moduleNamespaces", options.moduleId, ...(options.capabilityPath ?? [])];
        returned = prepareInputPromise!(() => existing, JSON.stringify(path));
        if (returned !== undefined) {
          state.seen.set(value, returned);
          promiseIdentities.set(value, returned);
        }
      } else if (isSandboxPromise(existing)) returned = options.promiseReplacements?.get(existing) ?? existing;
      if (owned && typeof existing === "object" && existing !== null) state.allocation!.reference(existing, returned);
      else if (returned !== existing) state.allocation!.borrow(returned);
      return returned;
    }
    if (progress !== undefined) progress.kind = "host-promise";
    const resumed = progress?.copy !== undefined;
    let imported: SandboxPromise | undefined;
    let descriptors: ReturnType<typeof nativePromiseDataProperties> = progress?.properties?.map(({key, ...descriptor}) => [key as string | symbol, descriptor]) ?? [];
    const create = () => {
      descriptors = types.isPromise(value) ? nativePromiseDataProperties(value) : [];
      if (progress !== undefined) progress.properties = descriptors.map(([key, descriptor]) => ({...descriptor, key, enumerable: descriptor.enumerable === true}));
      const observed = types.isPromise(value)
        ? Reflect.apply(Promise.prototype.then, value, [(settled: unknown) => settled]) as Promise<unknown>
        : Promise.resolve(value);
      const promise = wrapHostPromiseWithSignal(observed, options.signal).then(
        (resolved) => {
          try {
            return copyHostValueToSandbox(
              resolved,
              stackFrames,
              {...options, prepareInputPromise: undefined},
              {
                seen: new WeakMap(),
                promiseIdentities
              },
              "<root>"
            );
          } catch (error) {
            if (isFatalBridgeError(error)) {
              return Promise.reject(error);
            }

            return Promise.reject(createHostErrorValue(error, stackFrames, options));
          }
        },
        (reason) => {
          if (isFatalBridgeError(reason)) {
            return Promise.reject(reason);
          }

          return Promise.reject(options.registerCapabilities
            ? copyHostValueToSandbox(reason, stackFrames, {...options, prepareInputPromise: undefined}, {seen: new WeakMap(), promiseIdentities}, "<root>")
            : createHostErrorValue(reason, stackFrames, options));
        }
      );
      imported = createSandboxPromise(promise, { importCompileOwner: options.compileOwner });
      importedPromises.add(imported);
      return imported;
    };
    let sandboxPromise = progress?.copy as SandboxPromise | undefined;
    if (sandboxPromise === undefined && options.registerCapabilities && prepareInputPromise !== undefined) {
      const path = options.moduleId === undefined || options.moduleId === "<bindings>"
        ? ["bindings", ...(options.capabilityPath ?? [])]
        : ["moduleNamespaces", options.moduleId, ...(options.capabilityPath ?? [])];
      sandboxPromise = prepareInputPromise!(create, JSON.stringify(path));
    } else if (sandboxPromise === undefined) sandboxPromise = create();
    if (sandboxPromise === undefined) return undefined;
    state.seen.set(value, sandboxPromise);
    promiseIdentities.set(value, sandboxPromise);
    if (imported === undefined && !resumed) {
      state.mutableReferences = true;
      state.allocation!.borrow(sandboxPromise);
      return sandboxPromise;
    }
    if (progress !== undefined) progress.copy = sandboxPromise;
    const prepared = sandboxPromise !== imported;
    if (prepared) {
      // A realm can return a wrapper carrying its own retained graph. Measure
      // that graph before adding native properties, rather than charging a
      // second empty Promise shell in its place.
      state.mutableReferences = true;
      state.allocation!.borrow(sandboxPromise);
      state.allocation!.beforeCompile();
    } else {
      state.allocation!.copiedPromises.add(sandboxPromise);
      // The Promise shell owns its tag slot and string; the symbol is shared.
      state.allocation!.stage(2 + Object.getOwnPropertyDescriptor(sandboxPromise, Symbol.toStringTag)!.value.length);
      state.allocation!.stageSymbol(Symbol.toStringTag);
    }
    if (types.isPromise(value)) {
      const properties = getPromiseProperties(sandboxPromise);
      const hasSymbols = descriptors.some(([key]) => typeof key === "symbol");
      for (let index = progress?.index ?? 0; index < descriptors.length; index++) {
        const [key, descriptor] = descriptors[index];
        if (typeof key === "symbol") {
          if (key.description !== undefined) budget.allocateString(key.description);
          state.allocation!.stageSymbol(key);
        }
        const segment = hasSymbols
          ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
        const previous = prepared ? Object.getOwnPropertyDescriptor(properties, key) : undefined;
        if (previous === undefined) state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
        Object.defineProperty(properties, typeof key === "string" ? budget.allocateString(key) : key, { ...descriptor,
          value: yield copyHostValueNode(descriptor.value, stackFrames,
            { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state, joinPath(path, String(key))) });
        if (progress !== undefined) progress.index = index + 1;
        if (prepared) {
          // New fields still belong to the unfinished copy, and can alias
          // earlier copied siblings. Remeasure only when their enclosing root
          // is complete; doing so here would count those siblings twice.
          state.allocation!.refreshOnComplete = true;
          if (typeof previous?.value === "string") state.allocation!.stage(-previous.value.length);
          else if (typeof previous?.value === "bigint") state.allocation!.stage(-previous.value.toString(16).length);
        }
      }
      if (!Object.isExtensible(value)) Object.preventExtensions(properties);
    }
    const span = getBoundOtelSpan(value);
    if (span !== undefined) {
      if (imported !== undefined) bindOtelSpan(imported.promise, span);
      bindOtelSpan(sandboxPromise, span);
    }
    return sandboxPromise;
  }

  if (Array.isArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) {
      return existing;
    }

    if (progress !== undefined) progress.kind = "array";
    const length = progress === undefined ? value.length : progress.length ??= value.length;
    let copy = progress?.copy as SandboxValue[] | undefined;
    if (copy === undefined) {
      budget.allocateArrayLength(length);
      state.allocation!.stage(1 + length);
      copy = new Array(length) as SandboxValue[];
      if (hasManagedDescriptors(value)) markDescriptorObject(copy);
      state.seen.set(value, copy);
      if (progress !== undefined) progress.copy = copy;
    }
    let descriptorUnits = progress?.descriptorUnits ?? 0;
    const properties = progress?.properties ?? readHostCopyProperties(value);
    if (progress !== undefined) progress.properties = properties;
    const keys = properties.map(property => property.key as string | symbol);
    const hasSymbols = keys.some(key => typeof key === "symbol");
    for (let index = progress?.index ?? 0; index < properties.length; index++) {
      const descriptor = properties[index]!;
      const key = descriptor.key as string | symbol;
      const indexed = typeof key === "string" && isArrayIndexKey(key);
      if (key === "length" || (!descriptor.enumerable && !indexed)) continue;
      const segment = hasSymbols
        ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
      const entryPath = indexed ? `${path}[${key}]` : joinPath(path, segment);
      if (!("value" in descriptor)) {
        throw new TypeError(`Unsupported sandbox value at ${entryPath}: accessor property`);
      }
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      if (typeof key === "string") descriptorUnits += 1 + key.length;
      if (typeof key === "string" && !indexed && !hasManagedDescriptors(copy)) {
        markDescriptorObject(copy);
        state.allocation!.stage(descriptorUnits);
      } else if (typeof key === "symbol" || hasManagedDescriptors(copy)) {
        state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      }
      defineOwnDataProperty(
        copy,
        typeof key === "symbol" || indexed ? key : budget.allocateString(key),
        yield copyHostValueNode(
          descriptor.value,
          stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] },
          state,
          entryPath
        )
      );
      if (progress !== undefined) {progress.index = index + 1; progress.descriptorUnits = descriptorUnits;}
    }

    return copy;
  }

  if (isSandboxMap(value) || value instanceof Map || isSandboxSet(value) || value instanceof Set) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) return existing;
    const map = isSandboxMap(value) || value instanceof Map;
    const saved: HostCopyProgress = progress ?? {input: value, kind: map ? "map" : "set", index: 0, descriptorUnits: 0};
    saved.kind = map ? "map" : "set";
    if (saved.cursor === undefined) {
      const native = isSandboxMap(value) ? {size: value.entries.size, entries: value.entries.entries()}
        : isSandboxSet(value) ? {size: value.values.size, entries: value.values.values()}
        : map ? readNativeMap(value as Map<unknown, unknown>) : readNativeSet(value as Set<unknown>);
      saved.cursor = native.entries;
      saved.length = native.size;
      saved.phase = "properties";
    }
    let copy = saved.copy as import("./values.js").SandboxMap | import("./values.js").SandboxSet | undefined;
    if (copy === undefined) {
      state.allocation!.stage(1);
      copy = map ? createSandboxMap() : createSandboxSet();
      state.seen.set(value, copy);
      saved.copy = copy;
    }
    budget.allocateCollectionEntries(saved.length!);
    if (saved.phase === "properties") {
      if (runResources.getStore()?.hostDataMetadata !== false) {
        const properties = collectionGuestProperties.get(value) ?? value;
        saved.keys ??= Reflect.ownKeys(properties);
        saved.properties ??= [];
        for (; saved.index < saved.keys.length; saved.index++) {
          const key = saved.keys[saved.index] as string | symbol;
          let descriptor = saved.properties[saved.index];
          if (descriptor === undefined) {
            const current = Object.getOwnPropertyDescriptor(properties, key)!;
            if (!("value" in current)) throw new TypeError("Collection accessor properties cannot be copied as data.");
            descriptor = saved.properties[saved.index] = {key, value: current.value, enumerable: current.enumerable === true,
              configurable: current.configurable === true, writable: current.writable === true};
          }
          if (typeof key === "string") budget.allocateString(key);
          else {
            if (key.description !== undefined) budget.allocateString(key.description);
            state.allocation!.stageSymbol(key);
          }
          const segment = JSON.stringify(["property", typeof key === "symbol" ? ["symbol", saved.descriptorUnits] : ["string", key]]);
          state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
          const copied = yield copyHostValueNode(descriptor.value, stackFrames,
            {...options, capabilityPath: [...(options.capabilityPath ?? []), segment]}, state, joinPath(path, segment));
          const {key: ignoredKey, ...flags} = descriptor;
          Object.defineProperty(getCollectionProperties(copy), key, {...flags, value: copied});
          if (typeof key === "symbol") saved.descriptorUnits++;
        }
        if (!Object.isExtensible(properties)) Object.preventExtensions(getCollectionProperties(copy));
      }
      saved.phase = "entries";
    }
    while (true) {
      if (saved.phase === "entries") {
        const next = Reflect.apply(map ? nativeMapIteratorNext : nativeSetIteratorNext, saved.cursor, []) as IteratorResult<unknown>;
        if (next.done) return copy;
        saved.entry = map ? next.value as unknown[] : [next.value];
        saved.phase = map ? "key" : "value";
      }
      const ordinal = isSandboxMap(copy) ? copy.entries.size : copy.values.size;
      if (saved.phase === "key") {
        saved.scalar = yield copyHostValueNode(saved.entry![0], stackFrames,
          {...options, capabilityPath: [...(options.capabilityPath ?? []), `key:${ordinal}`]}, state, `${path}.<key>`);
        saved.phase = "value";
      }
      if (saved.phase === "value") {
        if (isSandboxMap(copy) && !copy.entries.has(saved.scalar)) state.allocation!.stage(1);
        saved.result = yield copyHostValueNode(saved.entry![map ? 1 : 0], stackFrames,
          {...options, capabilityPath: [...(options.capabilityPath ?? []), map ? `value:${ordinal}` : String(ordinal)]}, state, `${path}.<value>`);
        saved.phase = "commit";
      }
      if (isSandboxMap(copy)) {
        const previous = copy.entries.get(saved.scalar);
        copy.entries.set(saved.scalar, saved.result);
        if (typeof previous === "string") state.allocation!.stage(-previous.length);
        else if (typeof previous === "bigint") state.allocation!.stage(-previous.toString(16).length);
      } else {
        const size = copy.values.size;
        copy.values.add(saved.result);
        state.allocation!.stage(copy.values.size - size);
      }
      delete saved.entry;
      delete saved.scalar;
      delete saved.result;
      saved.phase = "entries";
    }
  }

  if (isSandboxArguments(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createSandboxArguments([], unrestrictedArgumentObjects.has(value) ? {callee: undefined} : undefined,
      getArrayValuesIntrinsic(budget), restrictedArgumentsAccessors.get(budget.realm));
    state.seen.set(value, copy);
    state.allocation!.stage(1);
    if (Object.hasOwn(value, Symbol.iterator)) {
      state.allocation!.stageSymbol(Symbol.iterator);
      state.allocation!.stage(1);
    }
    if (retainedAccessorClosures(Object.getOwnPropertyDescriptor(copy, "callee") ?? {}).length > 0)
      state.allocation!.stage(1 + "callee".length);
    yield copySandboxArgumentPropertiesOperation(value, copy, function* (entry, key): DataCopyOperation<SandboxValue> {
      const segment = budget.allocateString(String(key));
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      const copied = yield copyHostValueNode(entry, stackFrames,
        { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state, joinPath(path, segment));
      return copied;
    });
    return copy;
  }

  if (isPlainObject(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined && progress?.copy === undefined) {
      return existing;
    }

    if (progress !== undefined) progress.kind = "object";
    let copy = progress?.copy as SandboxObject | undefined;
    if (copy === undefined) {
      state.allocation!.stage(1);
      copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
      if (runResources.getStore()?.hostDataMetadata !== false &&
          (hasNullObjectPrototype(value) || (!copiedPlainObjects.has(value) && !hasExplicitSandboxPrototype(value) && Object.getPrototypeOf(value) === null)))
        setSandboxPrototype(copy!, null);
      copiedPlainObjects.add(copy!);
      state.seen.set(value, copy!);
      if (progress !== undefined) progress.copy = copy!;
    }
    const properties = progress?.properties ?? readHostCopyProperties(value);
    if (progress !== undefined) progress.properties = properties;
    const keys = properties.map(property => property.key as string | symbol);
    const hasSymbols = keys.some(key => typeof key === "symbol");
    for (let index = progress?.index ?? 0; index < properties.length; index++) {
      const descriptor = properties[index]!;
      const key = descriptor.key as string | symbol;
      if (!descriptor.enumerable) continue;
      const segment = hasSymbols
        ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
      if (!("value" in descriptor)) {
        throw new TypeError(
          `Unsupported sandbox value at ${joinPath(path, segment)}: accessor property`
        );
      }
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      Object.defineProperty(copy, typeof key === "string" ? budget.allocateString(key) : key, {
        enumerable: true,
        configurable: true,
        writable: true,
        value: yield copyHostValueNode(
          descriptor.value,
          stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] },
          state,
          joinPath(path, segment)
        )
      });
      if (progress !== undefined) progress.index = index + 1;
    }

    return copy!;
  }

  throw new TypeError(`Unsupported sandbox value at ${path}: ${describeValue(value)}`);
}

function readHostCopyProperties(value: object, includeSymbols = runResources.getStore()?.hostDataMetadata !== false): NonNullable<HostCopyProgress["properties"]> {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = includeSymbols ? Reflect.ownKeys(descriptors) : Object.keys(descriptors);
  return keys.map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
    return {key, enumerable: descriptor.enumerable === true, configurable: descriptor.configurable === true,
      ...("value" in descriptor ? {value: descriptor.value, writable: descriptor.writable === true} : {})};
  });
}

function* copyHostProperties(target: object, properties: NonNullable<HostCopyProgress["properties"]>, stackFrames: readonly string[],
  options: HostBridgeOptions, state: HostCopyState, path: string, progress?: HostCopyProgress, symbolError?: string, source?: object): DataCopyOperation<SandboxValue> {
  const {budget} = options;
  const keys = source === undefined ? undefined : progress?.keys ?? Reflect.ownKeys(source);
  if (progress !== undefined && keys !== undefined) progress.keys = keys;
  if (options.dataOnly) symbolError = undefined;
  const hasSymbols = symbolError === undefined && (keys ?? properties.map(property => property.key)).some(key => typeof key === "symbol");
  for (let index = progress?.index ?? 0; index < (keys?.length ?? properties.length); index++) {
    const key = (keys?.[index] ?? properties[index]!.key) as string | symbol;
    if (typeof key === "symbol" && symbolError !== undefined) throw new TypeError(symbolError);
    if (properties[index] === undefined) {
      const descriptor = Object.getOwnPropertyDescriptor(source!, key)!;
      properties[index] = {key, enumerable: descriptor.enumerable === true, configurable: descriptor.configurable === true,
        ...("value" in descriptor ? {value: descriptor.value, writable: descriptor.writable === true} : {})};
    }
    const {key: ignoredKey, ...descriptor} = properties[index]!;
    const segment = hasSymbols ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
    if (!("value" in descriptor)) throw new TypeError(`Unsupported sandbox value at ${joinPath(path, segment)}: accessor property`);
    if (typeof key === "symbol") {
      if (key.description !== undefined) budget.allocateString(key.description);
      state.allocation!.stageSymbol(key);
    }
    state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
    Object.defineProperty(target, typeof key === "string" ? budget.allocateString(key) : key, {...descriptor,
      value: yield copyHostValueNode(descriptor.value, stackFrames,
        {...options, capabilityPath: [...(options.capabilityPath ?? []), segment]}, state, joinPath(path, segment))});
    if (progress !== undefined) progress.index = index + 1;
  }
  return undefined;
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

function describeThrownReason(reason: unknown): string {
  if (reason === undefined) {
    return "";
  }

  if (typeof reason === "string") {
    return reason;
  }

  if (
    reason === null ||
    typeof reason === "number" ||
    typeof reason === "boolean" ||
    typeof reason === "bigint" ||
    typeof reason === "symbol"
  ) {
    return String(reason);
  }

  if (typeof reason === "object") {
    const message = readStringProperty(reason, "message");
    if (message !== undefined && message.length > 0) {
      return message;
    }

    const name = readStringProperty(reason, "name");
    if (name !== undefined && name.length > 0) {
      return name;
    }
  }

  return "Host operation failed.";
}

function readStringProperty(value: object, key: string): string | undefined {
  if (types.isProxy(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
    ? descriptor.value : undefined;
}

function copyFunctionProperties(
  callable: (...args: readonly unknown[]) => unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions,
  state: HostCopyState,
  path: string,
  progress?: HostCopyProgress
): SandboxObject | undefined {
  const properties = progress?.copy === undefined ? createIntrinsicObject({})
    : materializeFunctionProperties(progress.copy as SandboxClosure);
  const metadata = new Map(hostFunctionMetadata.get(properties));
  if (progress !== undefined) {
    for (const key of ["name", "length"]) {
      const descriptor = Object.getOwnPropertyDescriptor(properties, key);
      if (descriptor !== undefined) metadata.set(key, descriptor);
    }
  }
  hostFunctionMetadata.set(properties, metadata);
  const keys = progress?.keys ?? Object.getOwnPropertyNames(callable);
  const descriptors = progress?.properties ?? [];
  if (progress !== undefined) {progress.keys = keys; progress.properties = descriptors;}
  for (let index = progress?.index ?? 0; index < keys.length; index++) {
    const key = keys[index] as string;
    if (descriptors[index] === undefined) {
      const descriptor = Object.getOwnPropertyDescriptor(callable, key);
      descriptors[index] = {key, enumerable: descriptor?.enumerable === true,
        ...(descriptor === undefined || !("value" in descriptor) ||
            !(typeof descriptor.value === "function" || key === "name" && typeof descriptor.value === "string" || key === "length" && typeof descriptor.value === "number") ? {} : {
          value: descriptor.value, writable: descriptor.writable === true, configurable: descriptor.configurable === true
        })};
    }
    const {key: ignoredKey, ...descriptor} = descriptors[index];
    if ("value" in descriptor) {
      if ((key === "name" && typeof descriptor.value === "string") ||
          (key === "length" && typeof descriptor.value === "number")) {
        Object.defineProperty(properties, key, descriptor);
        metadata.set(key, descriptor);
      } else if (typeof descriptor.value === "function") {
        properties[key] = copyHostValueToSandbox(descriptor.value, stackFrames,
          {...options, capabilityPath: [...(options.capabilityPath ?? []), key]}, state, joinPath(path, key));
        state.allocation?.stage(1 + key.length);
      }
    }
    if (progress !== undefined) progress.index = index + 1;
  }
  return Reflect.ownKeys(properties).length > 0 ? properties : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function joinPath(path: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;
}

function readPathName(path: string): string {
  const segment = path.replace(/^.*\./u, "");
  return segment === "<root>" ? "host" : segment;
}

function describeValue(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (value === undefined) {
    return "undefined";
  }

  if (typeof value === "function") {
    return "function";
  }

  if (typeof value === "object") {
    const name = nativeConstructorName(value) ?? "Object";
    return name && name.length > 0 ? name : "object";
  }

  return typeof value;
}
