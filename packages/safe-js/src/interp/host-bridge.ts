import {reflectionMethods} from "./reflection-frame.js";
import { restrictedArgumentsAccessors, retainedAccessorClosures } from "./accessors.js";
import {SnapshotValidationError} from "../error/shape.js";
import {invokeRawClosure} from "./values.js";
import {runCallTrampoline} from "./tail-call.js";
import {internalSymbols} from "./internal-symbols.js";
import {getClosureOrigin} from "./closure-origin.js";
import {classOrigins} from "./classes.js";
import { captureJobContext, captureJobScheduler, SandboxJobQueue, suspendJob } from "./jobs.js";
import { resolveSandboxValue } from "./promise.js";
import { readNativeMap, readNativeSet } from "./native-collections.js";
import { copyCollectionPropertiesOperation, getCollectionProperties } from "./collection-properties.js";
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
import { hostCapabilityIdentities, hostCallInvocations } from "./host-call-state.js";
import { moduleFunctionOrigins } from "./module-function-origin.js";
import { hostFunctionMetadata } from "./host-function-metadata.js";
import { copyNativeDate } from "./date.js";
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
import { boxedDataProperties, createSandboxBox, nativeBoxedValue } from "./boxed.js";
import { exportHostCapability, importHostCapability, isGuestHostObject, isLiveCapability } from "./host-capabilities.js";
import { activeCancellation, awaitSandboxValue } from "./cancel.js";
import { ordinaryHasInstance } from "./instanceof.js";
import { attachErrorSpan, replaceErrorStack, type ErrorSourceSpan } from "../error/shape.js";
import { SandboxError, type Budget, type CompileOwner, type CompileTicket } from "./budget.js";
import { CompileScope, regexCompiledData } from "./regex/compile-guard.js";
import { arrayBufferDataProperties, arrayBufferLength, arrayBufferOptions, copyArrayBufferStorage, isSandboxArrayBuffer } from "./array-buffer.js";
import { isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "./shared-array-buffer.js";
import { copyDataViewStorage, dataViewBuffer, dataViewDataProperties, isSandboxDataView } from "./data-view.js";
import {
  copyTypedArrayStorage,
  typedArrayDataProperties,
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
import { hostErrorData, sandboxErrorTypes } from "../error/shape.js";
import { readHostErrorDiagnostic } from "../error/host-diagnostics.js";
import { encodeReplayData, type ReplayData } from "../snapshot/replay-data.js";
import type { RunLifecycle } from "../snapshot/dump.js";

const AsyncFunction = (async () => undefined).constructor;
const constructorPromiseThen = Promise.prototype.then;
const nativeHostConstructors = new WeakSet<SandboxClosure>();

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
  ) => unknown[]): { args: unknown[]; rollback(): void };
};

export type HostBridgeOptions = {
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
  options: HostBridgeOptions
): Record<string, SandboxValue> {
  const operation = options.budget.acquireCompileOwner(false, options.compileOwner);
  const allocation = new HostCopyAllocation(options.budget, operation.owner, true);
  options = { ...options, resources: options.resources ?? runResources.getStore(), registerCapabilities: true, compileOwner: operation.owner };
  try {
    const state: HostCopyState = { seen: new WeakMap<object, SandboxValue>(), allocation };
    const copied: Record<string, SandboxValue> = {};
    const proxyBindings = types.isProxy(bindings);
    for (const name of Object.getOwnPropertyNames(bindings)) {
      const descriptor = Object.getOwnPropertyDescriptor(bindings, name);
      if (proxyBindings && state.mutableReferences) allocation.refresh();
      if (!descriptor?.enumerable) continue;
      const value = bindings[name];
      if (state.mutableReferences && (proxyBindings || !("value" in descriptor))) allocation.refresh();
      const binding = typeof value === "function" && !isLiveCapability(value)
        ? wrapCallerInjectedFunction(name, value, { ...options, capabilityPath: [name] }, state)
        : copyHostValueToSandbox(value, [], { ...options, operation: name, capabilityPath: [name] }, state, "<root>");
      Object.defineProperty(copied, name, {value: binding, enumerable: true, configurable: true, writable: true});
      allocation.complete(binding);
    }
    allocation.commit(allocation.provisional ? measureSandboxData(Object.values(copied)) : allocation.measured);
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
  if (parent !== undefined && (!isSandboxClosure(parent) || !nativeHostConstructors.has(parent)))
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
  nativeHostConstructors.add(constructor);
  return constructor;
}

function wrapCallerInjectedFunction(
  name: string,
  value: CallerInjectedFunction,
  options: HostBridgeOptions,
  state: HostCopyState,
  validateResult?: (result: unknown) => unknown
): SandboxValue {
  const capabilities = options.hostCalls ?? options.realm?.hostCalls;
  const existing = state.seen.get(value) ?? capabilities?.nativeClosures.get(value);
  if (existing !== undefined) {
    if (!state.seen.has(value)) {
      state.mutableReferences = true;
      if (typeof existing === "object" && existing !== null) state.allocation?.reference(existing);
    }
    if (isSandboxClosure(existing) && options.moduleCapabilities !== undefined && options.moduleId !== undefined)
      options.moduleCapabilities.set(JSON.stringify([options.moduleId, ...(options.capabilityPath ?? [name])]), existing);
    return existing;
  }
  const nativeName = name === "default" ? Object.getOwnPropertyDescriptor(value, "name")?.value : undefined;
  const bindingName = typeof nativeName === "string" && nativeName.length > 0 ? nativeName : name;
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
      const options = context?.execution === undefined ? definingOptions : {...definingOptions,
        budget: context.execution.budget, compileOwner: context.compilation?.owner, signal: context.execution.signal};
      options.realm?.assertActive();
      const waiting = context?.reflectionFrame?.operation === "Host.await" ? context.reflectionFrame : undefined;
      if (waiting !== undefined && isSandboxPromise(waiting.state)) return waiting.state;
      const hostCalls = options.hostCalls?.disposed ? undefined : options.hostCalls;
      const operationLease = options.budget.acquireCompileOwner(false, options.compileOwner);
      const compilation = new CompileScope(operationLease.owner);
      let captured: ReturnType<RealmBridge["captureArguments"]> | undefined;
      try {
        if (options.signal?.aborted) throw readAbortReason(options.signal);
        if (context?.restoredHostCall !== undefined && hostCalls === undefined)
          throw new HostCallResumabilityError({id: context.restoredHostCall.id, lifecycle: "running"}, "external-reconciliation",
            "Restored host operation requires its recovery declaration.");
        const stackFrames = context?.stack ?? [];
        const callbacks: HostCallbacks = {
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
        captured = options.realm?.captureArguments(callable, args, copyArguments);
        const hostArgs = captured?.args ?? copyArguments(args);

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
                onSharedBuffer: callbacks.journal?.markSharedCallbackExport.bind(callbacks.journal),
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
                    const args = hostCalls.replayCallbackArguments(invocation, callbackCompilation);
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
        const invocationArgs = cloneSandboxValue([...args], {compilation}) as SandboxValue[];
        const result = executeHostCall(
          issued.record,
          context?.restoredHostCall === undefined ? issued.restored : "continuation",
          () => invokeHostCallback(callOperation, options),
          stackFrames,
          options,
          context?.span,
          callbacks,
          hostOperationReplayHandlers.get(value)?.bind(undefined, hostArgs),
          awaitResult && waiting === undefined
        );
        // The restored promise owns this internal reissue before the async bridge returns it.
        if (context?.restoredHostCall !== undefined && isSandboxPromise(result)) observeSandboxPromise(result, true);
        const closure = state.seen.get(value);
        const identity = isSandboxClosure(closure) ? hostCapabilityIdentities.get(closure) : undefined;
        const capability = identity === undefined ? undefined : hostCalls.resolveCapability(identity);
        if (capability !== undefined) {
          const invocation = {id: issued.record.id, capability, args: invocationArgs, callbacks: callbacks.outcomes, ...(nested === undefined ? {} : {nested})};
          if (isSandboxPromise(result)) {
            hostCallInvocations.set(result, invocation);
            if (context?.restoredHostCall === undefined) hostCalls.pendingPromises.set(issued.record.id, result);
          }
          if (callbacks.sourceFunctions.size > 0 || hostOperationReplayHandlers.has(value))
            hostCalls.reconnectableCalls.set(issued.record.id, invocation);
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
      if (awaitResult && options.hostCalls !== undefined) reflectionMethods.set(closure, "Host.await");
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
      return (
        copyFunctionProperties(callable, [], options, state, options.operation ?? bindingName) ?? {}
      );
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
  invoke: () => unknown,
  stackFrames: readonly string[],
  options: HostBridgeOptions,
  span?: ErrorSourceSpan,
  callbacks?: HostCallbacks,
  onReplay?: (outcome: HostCallOutcome) => void,
  awaitResult = false
): SandboxValue {
  const hostCalls = options.hostCalls as HostCallJournal;
  let replayed: HostCallOutcome | undefined;
  try {
    replayed = restored ? hostCalls.replayOutcome(record) : undefined;
  } catch (error) {
    if (!(error instanceof UnresolvedReplayCapabilityError) || !record.asynchronous) throw error;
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
    if (record.asynchronous) return createReplayedHostCallResult(replayed, record, hostCalls);
    if (replayed.status === "rejected") throw replayed.reason;
    return replayed.value;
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
    const value = copyHostValueToSandbox(result, stackFrames, {...options, registerCapabilities: false}, {seen: new WeakMap()}, "<root>");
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
    (value): HostCallOutcome => {
      try {
        return {
          status: "fulfilled",
          value: copyHostValueToSandbox(value, stackFrames, {...options, registerCapabilities: false}, {seen: new WeakMap()}, "<root>")
        };
      } catch (error) {
        if (isFatalBridgeError(error)) {
          throw error;
        }

        return {
          status: "rejected",
          reason: createHostErrorValue(error, stackFrames, options, span)
        };
      }
    },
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
  state: HostCopyState): DataCopyOperation<SandboxValue> {
  const existing = state.seen.get(reason);
  if (existing !== undefined) return existing;
  const {budget} = options;
  const error = createSubsetErrorValue(readHostErrorDiagnostic(reason, "name", "Error"),
    readHostErrorDiagnostic(reason, "message", ""), stackFrames, budget, {cause: reason, transport: true});
  state.seen.set(reason, error);
  copyHostErrorMetadata(error, reason, budget, true);
  state.allocation!.stage(measureSandboxData([error]));
  const data = readHostErrorData(reason);
  if (data === undefined) return error;
  assertNativeProxyCopyable(data);
  if (!isPlainObject(data)) throw new TypeError("Host error metadata requires a plain data object.");
  const descriptors = Object.getOwnPropertyDescriptors(data);
  const keys = runResources.getStore()?.hostDataMetadata === false ? Object.keys(descriptors) : Reflect.ownKeys(descriptors);
  const hasSymbols = keys.some(key => typeof key === "symbol");
  for (const [index, key] of keys.entries()) {
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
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
          identifyCapability: callbacks?.journal?.identifyCapability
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
    const onSharedBuffer = callbacks?.journal?.markSharedCallbackExport.bind(callbacks.journal);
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
  readonly references = new WeakSet<object>();
  readonly copiedPromises = new WeakSet<object>();
  // Completed roots and borrowed subgraphs share one identity walk. Slots of
  // the current unfinished copy stay separate until its root is complete.
  readonly roots: SandboxValue[] = [];
  readonly borrowed = new Set<unknown>();
  readonly pendingBorrowed: unknown[] = [];
  readonly symbols = new Set<symbol>();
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

  reference(value: object, returned: unknown = value): void {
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
  seen: WeakMap<object, SandboxValue>;
  mutableReferences?: boolean;
  float32Buffers?: WeakMap<ArrayBufferLike, ArrayBufferLike>;
  promiseIdentities?: WeakMap<object, SandboxValue>;
  sharedBufferSizes?: WeakMap<object, number>;
  allocation?: HostCopyAllocation;
};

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
  const { budget } = options;

  if (isLiveCapability(value)) {
    if (options.realm === undefined || options.errorData) throw new TypeError("Live capabilities are not portable replay or error data.");
    state.mutableReferences = true;
    const reference = importHostCapability(value as object, options.realm.owner);
    if (typeof reference === "object" && reference !== null) state.allocation!.reference(reference);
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

  if (typeof value === "object" && value !== null && sandboxErrorTypes.has(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy: SandboxObject = {};
    state.allocation!.stage(1);
    state.seen.set(value, copy);
    sandboxErrorTypes.set(copy, sandboxErrorTypes.get(value)!);
    if (hasExplicitSandboxPrototype(value)) {
      state.mutableReferences = true;
      const prototype = getSandboxPrototype(value);
      state.allocation!.borrow(prototype);
      setSandboxPrototype(copy, prototype);
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol" && internalSymbols.has(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor)) throw new TypeError("Error accessor properties cannot be copied as data.");
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      Object.defineProperty(copy, typeof key === "string" ? budget.allocateString(key) : key, {...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames, options, state, joinPath(path, String(key)))});
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (types.isNativeError(value) || value instanceof Error) {
    return yield copyHostErrorNode(value, stackFrames, options, state);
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
      const replacement = options.promiseReplacements?.get(value);
      if (replacement !== undefined) {
        if (state.seen.get(value) !== replacement) state.allocation!.borrow(replacement);
        return replacement;
      }
      if (options.promiseReplacements === undefined || !importedPromises.has(value)) {
        state.allocation!.borrow(value);
        return value;
      }
      const existing = state.seen.get(value) ?? state.promiseIdentities?.get(value);
      if (existing !== undefined) return existing;
      observeSandboxPromise(value);
      const copied = yield copyHostValueNode(value.promise, stackFrames, options, state, path);
      if (!isSandboxPromise(copied)) throw new TypeError("Invalid copied imported Promise.");
      options.promiseReplacements.set(value, copied);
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
    if (existing !== undefined) return existing;
    const sandbox = isSandboxRegex(value);
    const { source, flags } = sandbox ? value : readNativeRegExp(value);
    const compilation = new CompileScope(options.compileOwner);
    try {
      state.allocation!.beforeCompile();
      const copy = createSandboxRegex(source, flags, 0, compilation);
      const retained = regexCompiledData(getSandboxRegexPattern(copy)).units + 7 + source.length + flags.length;
      for (const ticket of compilation.tickets) {
        const usage = budget.compileTicketUsage(ticket);
        state.allocation!.compiled += usage;
        state.allocation!.scratch += Math.max(0, usage - retained);
      }
      compilation.forward(compilation.tickets, state.allocation!.compilation);
      state.seen.set(value, copy);
      const properties = sandbox ? getRegexProperties(value) : value;
      for (const key of Reflect.ownKeys(properties)) {
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        if (!("value" in descriptor)) throw new TypeError("Host RegExp accessors are not data.");
        if (typeof key !== "string") throw new TypeError("Host RegExp symbol properties require an explicit capability path.");
        if (key !== "lastIndex") state.allocation!.stage(1 + key.length);
        Object.defineProperty(getRegexProperties(copy), budget.allocateString(key), {
          ...descriptor,
          value: yield copyHostValueNode(descriptor.value, stackFrames,
            { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] }, state,
            joinPath(path, key))
        });
      }
      if (!Object.isExtensible(properties)) Object.preventExtensions(getRegexProperties(copy));
      return copy;
    } finally {
      compilation.dispose();
    }
  }

  if (typeof value === "function") {
    if (options.proofFunctions !== undefined) {
      const sourceClosure = options.proofFunctions.get(value);
      if (sourceClosure === undefined)
        throw new TypeError(`Unsupported proof value at ${path}: function`);
      state.mutableReferences = true;
      state.allocation!.reference(sourceClosure);
      return sourceClosure;
    }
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
      callable.name.length > 0 ? callable.name : readPathName(path),
      callable,
      {
        ...options,
        operation: path.startsWith("<root>")
          ? `${options.operation ?? "<root>"}${path.slice(6)}`
          : path
      },
      state
    );
  }

  const primitive = nativeBoxedValue(value);
  if (primitive !== undefined) {
    if (typeof primitive === "string") budget.allocateString(primitive);
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = createSandboxBox(primitive);
    state.seen.set(original, copy);
    state.allocation!.stage(1 + (typeof primitive === "symbol" ? 0 : typeof primitive === "string" ? primitive.length : 8));
    if (typeof primitive === "symbol") {
      if (primitive.description !== undefined) budget.allocateString(primitive.description);
      state.allocation!.stageSymbol(primitive);
    }
    const descriptors = runResources.getStore()?.hostDataMetadata === false
      ? boxedDataProperties(original) : boxedDataProperties(original, true);
    const hasSymbols = descriptors.some(([key]) => typeof key === "symbol");
    for (const [index, [key, descriptor]] of descriptors.entries()) {
      const segment = hasSymbols
        ? JSON.stringify(typeof key === "symbol" ? ["symbol", index] : ["property", key]) : key as string;
      if (!("value" in descriptor)) throw new TypeError(`Unsupported sandbox value at ${joinPath(path, segment)}: accessor property`);
      if (typeof key === "symbol") {
        if (key.description !== undefined) budget.allocateString(key.description);
        state.allocation!.stageSymbol(key);
      }
      state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
      Object.defineProperty(copy, typeof key === "string" ? budget.allocateString(key) : key, {
        ...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state, joinPath(path, segment))
      });
    }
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
  if (instantEpoch !== undefined || durationFields !== undefined || timeFields !== undefined || dateTimeFields !== undefined || dateFields !== undefined || monthDayFields !== undefined || yearMonthFields !== undefined || zonedFields !== undefined) {
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = instantEpoch !== undefined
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
    state.allocation!.stage(measureSandboxData([copy]));
    if (Object.getPrototypeOf(original) === null) setSandboxPrototype(copy, null);
    for (const key of Reflect.ownKeys(original)) {
      if (typeof key !== "string") throw new TypeError("Host Temporal symbol properties require an explicit capability path.");
      const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
      if (!("value" in descriptor)) throw new TypeError(`Unsupported sandbox value at ${joinPath(path, key)}: accessor property`);
      state.allocation!.stage(1 + key.length);
      Object.defineProperty(copy, budget.allocateString(key), { ...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] }, state, joinPath(path, key)) });
    }
    if (!Object.isExtensible(original)) Object.preventExtensions(copy);
    return copy;
  }

  const date = copyNativeDate(value);
  if (date !== undefined) {
    const existing = state.seen.get(value as object);
    if (existing !== undefined) return existing;
    state.allocation!.stage(9);
    state.seen.set(value as object, date);
    return date;
  }

  if (isSandboxDataView(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const buffer = dataViewBuffer(value);
    checkHostBufferAllocation(buffer, value, budget, state);
    const copy = copyDataViewStorage(value, state);
    state.seen.set(value, copy);
    yield copyHostValueNode(buffer, stackFrames,
      { ...options, capabilityPath: [...(options.capabilityPath ?? []), "buffer"] }, state, `${path}.buffer`);
    for (const [key, descriptor] of dataViewDataProperties(value)) {
      if (typeof key !== "string") throw new TypeError("Host DataView symbol properties require an explicit capability path.");
      state.allocation!.stage(1 + key.length);
      Object.defineProperty(copy, key, { ...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] }, state, joinPath(path, key)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    checkHostBufferAllocation(value, undefined, budget, state);
    const copy = copyArrayBufferStorage(value, state);
    state.seen.set(value, copy);
    if (isSandboxSharedArrayBuffer(copy)) {
      state.mutableReferences = true;
      options.hostCalls?.registerSharedStorage(copy);
    }
    for (const [key, descriptor] of arrayBufferDataProperties(value)) {
      if (typeof key === "symbol") throw new TypeError("Host ArrayBuffer symbol properties require an explicit capability path.");
      state.allocation!.stage(1 + key.length);
      Object.defineProperty(copy, key, { ...descriptor,
        value: yield copyHostValueNode(descriptor.value, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] }, state, joinPath(path, key)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isNumericTypedArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const storage = typedArrayStorage(value);
    checkHostBufferAllocation(storage.buffer, value, budget, state);
    const copy = copyTypedArrayStorage(value, state, true);
    state.seen.set(value, copy);
    yield copyHostValueNode(typedArrayStorage(value).buffer, stackFrames,
      { ...options, capabilityPath: [...(options.capabilityPath ?? []), "buffer"] }, state, `${path}.buffer`);
    for (const [key, descriptor] of typedArrayDataProperties(value)) {
      state.allocation!.stage(1 + key.length);
      Object.defineProperty(copy, key, {
        ...descriptor,
        value: yield copyHostValueNode(
          descriptor.value,
          stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] },
          state,
          joinPath(path, key)
        )
      });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (!options.errorData && isPromiseLike(value)) {
    if (options.proofFunctions !== undefined)
      throw new TypeError(`Unsupported proof value at ${path}: promise`);
    const promiseIdentities = state.promiseIdentities ??= options.registerCapabilities
      ? options.nativePromises ?? options.realm?.inputPromises ?? new WeakMap<object, SandboxValue>() : new WeakMap<object, SandboxValue>();
    const existing = state.seen.get(value) ?? promiseIdentities.get(value);
    if (existing !== undefined) {
      const owned = !state.seen.has(value);
      if (owned) state.mutableReferences = true;
      let returned: SandboxValue = existing;
      if (isSandboxPromise(existing) && existing.hostCall === undefined && options.registerCapabilities && options.realm?.prepareInputPromise !== undefined) {
        const path = options.moduleId === undefined
          ? ["bindings", ...(options.capabilityPath ?? [])]
          : ["moduleNamespaces", options.moduleId, ...(options.capabilityPath ?? [])];
        returned = options.realm.prepareInputPromise(() => existing, JSON.stringify(path));
        if (returned !== undefined) {
          state.seen.set(value, returned);
          promiseIdentities.set(value, returned);
        }
      } else if (isSandboxPromise(existing)) returned = options.promiseReplacements?.get(existing) ?? existing;
      if (owned && typeof existing === "object" && existing !== null) state.allocation!.reference(existing, returned);
      else if (returned !== existing) state.allocation!.borrow(returned);
      return returned;
    }
    let imported: SandboxPromise | undefined;
    let descriptors: ReturnType<typeof nativePromiseDataProperties> = [];
    const create = () => {
      descriptors = types.isPromise(value) ? nativePromiseDataProperties(value) : [];
      const observed = types.isPromise(value)
        ? Reflect.apply(Promise.prototype.then, value, [(settled: unknown) => settled]) as Promise<unknown>
        : Promise.resolve(value);
      const promise = wrapHostPromiseWithSignal(observed, options.signal).then(
        (resolved) => {
          try {
            return copyHostValueToSandbox(
              resolved,
              stackFrames,
              options,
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
            ? copyHostValueToSandbox(reason, stackFrames, options, {seen: new WeakMap(), promiseIdentities}, "<root>")
            : createHostErrorValue(reason, stackFrames, options));
        }
      );
      imported = createSandboxPromise(promise, { importCompileOwner: options.compileOwner });
      importedPromises.add(imported);
      return imported;
    };
    let sandboxPromise: SandboxPromise | undefined;
    if (options.registerCapabilities && options.realm?.prepareInputPromise !== undefined) {
      const path = options.moduleId === undefined
        ? ["bindings", ...(options.capabilityPath ?? [])]
        : ["moduleNamespaces", options.moduleId, ...(options.capabilityPath ?? [])];
      sandboxPromise = options.realm.prepareInputPromise(create, JSON.stringify(path));
    } else sandboxPromise = create();
    if (sandboxPromise === undefined) return undefined;
    state.seen.set(value, sandboxPromise);
    promiseIdentities.set(value, sandboxPromise);
    if (imported === undefined) {
      state.mutableReferences = true;
      state.allocation!.borrow(sandboxPromise);
      return sandboxPromise;
    }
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
      for (const [index, [key, descriptor]] of descriptors.entries()) {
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
      bindOtelSpan(imported.promise, span);
      bindOtelSpan(sandboxPromise, span);
    }
    return sandboxPromise;
  }

  if (Array.isArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    budget.allocateArrayLength(value.length);
    state.allocation!.stage(1 + value.length);
    const copy = new Array(value.length) as SandboxValue[];
    if (hasManagedDescriptors(value)) markDescriptorObject(copy);
    state.seen.set(value, copy);
    let descriptorUnits = 0;

    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = runResources.getStore()?.hostDataMetadata === false ? Object.keys(descriptors) : Reflect.ownKeys(descriptors);
    const hasSymbols = keys.some(key => typeof key === "symbol");
    for (const [index, key] of keys.entries()) {
      const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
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
    }

    return copy;
  }

  if (isSandboxMap(value) || value instanceof Map) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const native = isSandboxMap(value) ? undefined : readNativeMap(value);
    const entries = isSandboxMap(value) ? value.entries : native!.entries;
    const copy = createSandboxMap();
    state.allocation!.stage(1);
    state.seen.set(value, copy);
    budget.allocateCollectionEntries(isSandboxMap(value) ? value.entries.size : native!.size);
    if (runResources.getStore()?.hostDataMetadata !== false) {
      let propertyIndex = 0;
      yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), function* (entry, key): DataCopyOperation<SandboxValue> {
        if (typeof key === "string") budget.allocateString(key);
        else {
          if (key.description !== undefined) budget.allocateString(key.description);
          state.allocation!.stageSymbol(key);
        }
        const segment = JSON.stringify(["property", typeof key === "symbol" ? ["symbol", propertyIndex++] : ["string", key]]);
        state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
        const copied = yield copyHostValueNode(entry, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state, joinPath(path, segment));
        return copied;
      });
    }
    for (const [key, entry] of entries) {
      const ordinal = copy.entries.size;
      const copiedKey = yield copyHostValueNode(
        key, stackFrames, { ...options, capabilityPath: [...(options.capabilityPath ?? []), `key:${ordinal}`] },
        state, `${path}.<key>`
      );
      const previous = copy.entries.get(copiedKey);
      if (!copy.entries.has(copiedKey)) state.allocation!.stage(1);
      const copiedValue = yield copyHostValueNode(
        entry, stackFrames, { ...options, capabilityPath: [...(options.capabilityPath ?? []), `value:${ordinal}`] },
        state, `${path}.<value>`
      );
      copy.entries.set(copiedKey, copiedValue);
      if (typeof previous === "string") state.allocation!.stage(-previous.length);
      else if (typeof previous === "bigint") state.allocation!.stage(-previous.toString(16).length);
    }
    return copy;
  }

  if (isSandboxSet(value) || value instanceof Set) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const native = isSandboxSet(value) ? undefined : readNativeSet(value);
    const entries = isSandboxSet(value) ? value.values : native!.entries;
    const copy = createSandboxSet();
    state.allocation!.stage(1);
    state.seen.set(value, copy);
    budget.allocateCollectionEntries(isSandboxSet(value) ? value.values.size : native!.size);
    if (runResources.getStore()?.hostDataMetadata !== false) {
      let propertyIndex = 0;
      yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), function* (entry, key): DataCopyOperation<SandboxValue> {
        if (typeof key === "string") budget.allocateString(key);
        else {
          if (key.description !== undefined) budget.allocateString(key.description);
          state.allocation!.stageSymbol(key);
        }
        const segment = JSON.stringify(["property", typeof key === "symbol" ? ["symbol", propertyIndex++] : ["string", key]]);
        state.allocation!.stage(1 + (typeof key === "string" ? key.length : 0));
        const copied = yield copyHostValueNode(entry, stackFrames,
          { ...options, capabilityPath: [...(options.capabilityPath ?? []), segment] }, state, joinPath(path, segment));
        return copied;
      });
    }
    for (const entry of entries) {
      const size = copy.values.size;
      copy.values.add(
        yield copyHostValueNode(
          entry,
          stackFrames,
          {
            ...options,
            capabilityPath: [...(options.capabilityPath ?? []), String(copy.values.size)]
          },
          state,
          `${path}.<value>`
        )
      );
      state.allocation!.stage(copy.values.size - size);
    }
    return copy;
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
    if (existing !== undefined) {
      return existing;
    }

    state.allocation!.stage(1);
    const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    if (runResources.getStore()?.hostDataMetadata !== false &&
        (hasNullObjectPrototype(value) || (!copiedPlainObjects.has(value) && !hasExplicitSandboxPrototype(value) && Object.getPrototypeOf(value) === null)))
      setSandboxPrototype(copy, null);
    copiedPlainObjects.add(copy);
    state.seen.set(value, copy);

    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = runResources.getStore()?.hostDataMetadata === false ? Object.keys(descriptors) : Reflect.ownKeys(descriptors);
    const hasSymbols = keys.some(key => typeof key === "symbol");
    for (const [index, key] of keys.entries()) {
      const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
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
    }

    return copy;
  }

  throw new TypeError(`Unsupported sandbox value at ${path}: ${describeValue(value)}`);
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
  path: string
): SandboxObject | undefined {
  const properties = createIntrinsicObject({});
  const metadata = new Map<string, PropertyDescriptor>();

  for (const key of Object.getOwnPropertyNames(callable)) {
    const descriptor = Object.getOwnPropertyDescriptor(callable, key);
    if (descriptor === undefined) {
      continue;
    }
    if ("get" in descriptor || "set" in descriptor) {
      continue;
    }

    if ((key === "name" && typeof descriptor.value === "string") ||
        (key === "length" && typeof descriptor.value === "number")) {
      Object.defineProperty(properties, key, descriptor);
      metadata.set(key, descriptor);
      continue;
    }

    if (typeof descriptor.value !== "function") {
      continue;
    }

    properties[key] = copyHostValueToSandbox(
      descriptor.value,
      stackFrames,
      { ...options, capabilityPath: [...(options.capabilityPath ?? []), key] },
      state,
      joinPath(path, key)
    );
    state.allocation?.stage(1 + key.length);
  }

  if (metadata.size > 0) hostFunctionMetadata.set(properties, metadata);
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
