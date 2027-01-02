import {hostInputStates, type HostInputProgress} from "./host-input-state.js";
import {runCallTrampoline, type InvocationResult} from "./tail-call.js";
import {textEncoderInstances} from "./globals/text-encoder.js";
import {isCapturedException} from "./exceptions.js";
import {invokeBuiltinClosure} from "./builtin-call.js";
import {importGroupContext, promiseImportGroups} from "./import-group.js";
import { hostCallInvocations } from "./host-call-state.js";
import { createTrackedProxy } from "../platform/types.js";
import { runDataCopy, type DataCopyOperation } from "./data-copy.js";
import { createMeasurementSeen, withMeasurementSeen, type MeasurementSeen } from "./measurement-seen.js";
import { readNativeMap, readNativeSet } from "./native-collections.js";
import { nativeConstructorName } from "./native-constructor-name.js";
import { bindOtelSpan, getBoundOtelSpan } from "../observability/otel.js";
import { readNativeRegExp } from "./native-regexp.js";
import { getDeferredMaterializationRevision, readScopeAccountingRoot, type DeferredArgumentsData, type DeferredFunctionData } from "./scope-data-roots.js";
import { getGeneratorOrigin, getGeneratorSourceReference } from "./closure-origin.js";
import { intrinsicDataRoots } from "./intrinsic-data-roots.js";
import { guestProxyStates } from "./guest-proxy.js";
import { weakReferenceStates } from "./weak-reference.js";
import { finalizationRegistryStates } from "./finalization-registry-state.js";
import { weakCollectionStates } from "./weak-collection.js";
import { wellKnownSymbols } from "./symbols.js";
import { hostFunctionMetadata } from "./host-function-metadata.js";
import { NativeSuppressedError } from "../error/native-suppressed-error.js";
import { isSandboxModuleNamespace, moduleNamespaceRetainedValues } from "./module-namespace.js";
import { arrayBufferDataProperties, arrayBufferLength, arrayBufferOptions, copyArrayBufferStorage, isSandboxArrayBuffer } from "./array-buffer.js";
import { isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "./shared-array-buffer.js";
import { copyDataViewStorage, dataViewBuffer, dataViewDataProperties, dataViewGetters, isSandboxDataView } from "./data-view.js";
import { internalSymbols } from "./internal-symbols.js";
import { getIntrinsicIdentity, getRealmGlobalObject } from "./intrinsics.js";
import { activeFunctionRealmPrototypes, functionRealms, getFunctionRealm, inheritExecution, intrinsicRealmContexts, realmScopeIntrinsics } from "./function-realm.js";
import { createCoercionContext } from "./interpreter.js";
import { getGeneratorProperties } from "./generator-properties.js";
import { getRegexProperties, regexGuestProperties } from "./regexp-properties.js";
import { getCollectionProperties, collectionGuestProperties, copyCollectionPropertiesOperation } from "./collection-properties.js";
export { getCollectionProperties } from "./collection-properties.js";
export { getRegexProperties } from "./regexp-properties.js";
import { accessorAdapter, accessorClosure, retainedAccessorClosures, restrictedArgumentsAccessors } from "./accessors.js";
import { retainValues, runResources } from "./resources.js";
import { errorPrototypes } from "./error-prototypes.js";
import { isSandboxMap, isSandboxSet, sandboxMapBrand, sandboxSetBrand } from "./collection-brands.js";
import { collectionIteratorState, isSandboxCollectionIterator, restoreSandboxCollectionIterator, snapshotCollectionIterator, type SandboxCollectionIterator } from "./collection-iterator.js";
import { arrayIteratorState, isSandboxArrayIterator } from "./array-iterator.js";
import { isSandboxStringIterator, stringIteratorState } from "./string-iterator.js";
import { isSandboxSegmenter, isSandboxSegments, segmenterState, segmentState } from "./intl-segmenter.js";
import { iteratorWrapperStates } from "./iterator-wrapper.js";
import { disposableStackStates } from "./disposable-stack.js";
import { asyncDisposableStackStates } from "./async-disposable-stack.js";
import { iteratorHelperStates } from "./iterator-helper.js";
import { privateElements } from "./private-state.js";
import { regexpIteratorState, isSandboxRegExpIterator, restoreSandboxRegExpIterator, type SandboxRegExpIterator } from "./regexp-iterator.js";
import { copyNativeDate, dateDataProperties, exportDate, isSandboxDate } from "./date.js";
import { createHostTemporalInstant, createSandboxTemporalInstant, hostTemporalInstantEpoch, isSandboxTemporalInstant, temporalInstantEpoch } from "./temporal-instant.js";
import { createHostTemporalDuration, createSandboxTemporalDuration, hostTemporalDurationFields, isSandboxTemporalDuration, temporalDurationFieldNames, temporalDurationFields } from "./temporal-duration.js";
import { createHostTemporalPlainTime, createSandboxTemporalPlainTime, hostTemporalPlainTimeFields, isSandboxTemporalPlainTime, temporalPlainTimeFieldNames, temporalPlainTimeFields } from "./temporal-plain-time.js";
import { createHostTemporalPlainDateTime, createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields, isSandboxTemporalPlainDateTime, temporalPlainDateTimeNumericFields, temporalPlainDateTimeFields } from "./temporal-plain-date-time.js";
import { createHostTemporalPlainDate, createSandboxTemporalPlainDate, hostTemporalPlainDateFields, isSandboxTemporalPlainDate, temporalPlainDateNumericFields, temporalPlainDateFields } from "./temporal-plain-date.js";
import { createHostTemporalPlainMonthDay, createSandboxTemporalPlainMonthDay, hostTemporalPlainMonthDayFields, isSandboxTemporalPlainMonthDay, temporalPlainMonthDayFields } from "./temporal-plain-month-day.js";
import { createHostTemporalPlainYearMonth, createSandboxTemporalPlainYearMonth, hostTemporalPlainYearMonthFields, isSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields } from "./temporal-plain-year-month.js";
import { createHostTemporalZonedDateTime, createSandboxTemporalZonedDateTime, hostTemporalZonedDateTimeFields, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "./temporal-zoned-date-time.js";
import { isSandboxLocale, localeTag } from "./intl-locale.js";
import { isSandboxCollator, collatorState } from "./intl-collator.js";
import { isSandboxNumberFormat, numberFormatState } from "./intl-numberformat.js";
import { isSandboxDateTimeFormat, dateTimeFormatState } from "./intl-datetimeformat.js";
import { isSandboxListFormat, listFormatState } from "./intl-listformat.js";
import { isSandboxRelativeTimeFormat, relativeTimeFormatState } from "./intl-relativetimeformat.js";
import { isSandboxDisplayNames, displayNamesState } from "./intl-displaynames.js";
import { isSandboxPluralRules, pluralRulesState } from "./intl-pluralrules.js";
import { isSandboxDurationFormat, durationFormatState } from "./intl-durationformat.js";
import { createRawJson, isRawJson } from "./raw-json.js";
import { boxedDataProperties, boxedValue, createSandboxBox, isSandboxBox, nativeBoxedValue } from "./boxed.js";
import { hostObjectMethodRoots, hostObjectPrototypeRoot, hostObjectGuestRoot, getHostObjectSymbolKeys, getHostObjectKeys, getHostObjectMember, hasHostObjectMember, measureHostObjectData, isGuestHostObject, isLiveCapability } from "./host-capabilities.js";
import {Budget, type CompileOwner, type CompileTicket} from "./budget.js";
import { types as nodeTypes } from "#safe-js-platform";
import { nativePromiseDataProperties } from "./native-promise-properties.js";
import { CompileScope, RegexCompileGuard, regexCompiledData } from "./regex/compile-guard.js";
import {
  typedArraySymbolKeys,
  type NumericTypedArray,
  copyTypedArrayStorage,
  typedArrayDataProperties,
  typedArrayProperties,
  typedArrayStorage,
  isNumericTypedArray
} from "./typed-array.js";
import type { GeneratorChannel, GeneratorCompletion } from "./generator.js";
import { SandboxError } from "./budget.js";
import { observeSandboxPromise, trackSandboxPromise } from "./promise-tracker.js";
import { importedPromises, importedPromiseSnapshots, importedPromisePropertySnapshots, promiseStates } from "./promise-state.js";
import { promiseContinuations, promiseReactionResults, promiseProducers } from "./promise-continuations.js";
import { atomicWaitStates } from "./atomic-wait-state.js";
import { asyncGeneratorDrivers, asyncGeneratorRequestOwners } from "./async-generator-driver.js";
import { asyncFunctionResultOwners } from "./async-function-driver.js";
import { promiseReplayContext } from "./promise-replay.js";
import {
  invokeCancelableClosure,
  readPromiseCancellation,
  registerPromiseCancellation
} from "./cancel.js";
import { createRegexParseState, parseRegex, type RegexParseState, type RegexPattern } from "./regex/parse.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { sandboxErrorNames, sandboxErrorTypes, type SandboxErrorName } from "../error/shape.js";
import { readHostErrorDiagnostic } from "../error/host-diagnostics.js";
import { hasPropertyBrand, getGuestFunctionProperties, materializeFunctionProperties, getSandboxPropertyDescriptor, getSandboxPrototype, getArrayValuesIntrinsic, hasExplicitSandboxPrototype, hasGuestObjectState, hasManagedDescriptors, markDescriptorObject, hasNullObjectPrototype, intrinsicFunctionDataDescriptors, isIntrinsicFunction, isTrackedIntrinsicObject, registerGuestClosure, setSandboxPrototype, trackedPropertyDataDescriptors, trackedPropertyStringData, trackedPropertySymbols, trackedArrayElementData } from "./object-model.js";
import type { FunctionSource } from "../parse/function-source.js";
import { builtinSourceNames, dynamicSourceRecords, dynamicValueSources, type DynamicSource } from "../parse/function-source.js";
import {
  copySandboxArgumentPropertiesOperation,
  createSandboxArguments,
  getSandboxArgumentEntries,
  mappedArgumentStates,
  unrestrictedArgumentObjects,
  sandboxArgumentsBrand,
  isSandboxArguments
} from "./arguments.js";

export { createSandboxArguments, isSandboxArguments } from "./arguments.js";
export { isSandboxMap, isSandboxSet } from "./collection-brands.js";
import { readIndexedClosureCaptures, registerIndexedClosureCaptures } from "./indexed-closure-captures.js";

// SDK-created closure shapes are frozen. Snapshot their own symbol identities
// once; foreign frozen objects and mutable function property tables stay fresh.
type FrozenClosureData = {
  readonly symbols: readonly symbol[];
  readonly closure: boolean;
  readonly propertiesGetter: PropertyDescriptor["get"];
  readonly chargeIdentity: object | undefined;
  readonly propertiesRoot: SandboxObject | undefined;
};
const frozenClosureData = new WeakMap<object, FrozenClosureData>();
const readFrozenClosureData = WeakMap.prototype.get.bind(frozenClosureData);
const writeFrozenClosureData = WeakMap.prototype.set.bind(frozenClosureData);
const freezeValueShape = Object.freeze;
const captureValueSymbols = Object.getOwnPropertySymbols;
const sealValueShape = Object.seal;
const sealedValueSymbols = new WeakMap<object, readonly symbol[]>();
const readSealedValueSymbols = WeakMap.prototype.get.bind(sealedValueSymbols);
const writeSealedValueSymbols = WeakMap.prototype.set.bind(sealedValueSymbols);
const captureClosureDescriptor = Object.getOwnPropertyDescriptor;
const hasClosureDescriptorField = Object.hasOwn;
const invokeClosureGetter = Reflect.apply;
const closureGetterArguments = freezeValueShape([]);

// Explicit own fields prevent host prototype properties from replacing private
// accounting state. Reuse one layout through both deferred metadata updates.
function createFrozenClosureData(
  symbols: readonly symbol[],
  closure: boolean,
  propertiesGetter: PropertyDescriptor["get"],
  chargeIdentity?: object,
  propertiesRoot?: SandboxObject
): FrozenClosureData {
  return freezeValueShape({ symbols, closure, propertiesGetter, chargeIdentity, propertiesRoot });
}

// Only factory-owned, finalized carriers enter this registry. Their key sets
// cannot change; descriptors, payloads and separate guest property tables stay live.
function captureSealedValueSymbols<T extends object>(value: T): T {
  writeSealedValueSymbols(value, freezeValueShape(captureValueSymbols(value)));
  return value;
}

// The own accessor is immutable, but its returned table and native observations
// stay fresh. Calling it directly avoids polymorphic accessor loads for thousands
// of closures. Foreign receivers and missing/data descriptors keep normal reads.
function readClosureProperties(
  closure: SandboxClosure,
  data?: FrozenClosureData
): SandboxObject | undefined {
  if (data?.propertiesRoot !== undefined) return data.propertiesRoot;
  const getter = data?.propertiesGetter;
  return getter === undefined
    ? closure.properties
    : invokeClosureGetter(getter, closure, closureGetterArguments);
}

const sandboxClosureBrand = Symbol("SandboxClosure");
const sandboxGeneratorBrand = Symbol("SandboxGenerator");
const sandboxPromiseBrand = Symbol("SandboxPromise");
const sandboxRegexBrand = Symbol("SandboxRegex");
const sandboxRegexPattern = Symbol("SandboxRegexPattern");
const sandboxRetainedValues = Symbol("SandboxRetainedValues");
export const snapshotRuntimeGetters = new WeakSet<() => unknown>();
for (const marker of [sandboxClosureBrand, sandboxGeneratorBrand, sandboxPromiseBrand, sandboxRegexBrand, sandboxRegexPattern, sandboxRetainedValues]) internalSymbols.add(marker);

export type SandboxPrimitive = string | number | bigint | boolean | symbol | null | undefined;

export type SandboxValue =
  | SandboxPrimitive
  | Date
  | NumericTypedArray
  | ArrayBuffer
  | SharedArrayBuffer
  | DataView<ArrayBufferLike>
  | SandboxObject
  | SandboxArray
  | SandboxClosure
  | SandboxGenerator
  | SandboxCollectionIterator
  | SandboxRegExpIterator
  | SandboxMap
  | SandboxSet
  | SandboxPromise
  | SandboxRegex;

// Copied ordinary data can have null-backed storage without a semantic null prototype.
export const copiedPlainObjects = new WeakSet<object>();

export function assertNativeProxyCopyable(value: unknown): void {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return;
  if (nodeTypes.isProxy(value)) {
    if (isNumericTypedArray(value) || isTrackedIntrinsicObject(value) ||
        mappedArgumentStates.has(value as import("./arguments.js").SandboxArguments) || isSandboxModuleNamespace(value)) return;
    throw new TypeError("Unsupported proxy sandbox value.");
  }
  let prototype = Object.getPrototypeOf(value);
  for (let depth = 1; prototype !== null; depth++) {
    assertSandboxDataDepth(depth);
    if (nodeTypes.isProxy(prototype)) throw new TypeError("Unsupported proxy sandbox value.");
    prototype = Object.getPrototypeOf(prototype);
  }
}

export type SandboxObject = {
  [key: string]: SandboxValue;
  [key: symbol]: SandboxValue;
};

export type SandboxArray = SandboxValue[];

export type SandboxMap = {
  readonly kind: "map";
  readonly entries: Map<SandboxValue, SandboxValue>;
  readonly [sandboxMapBrand]: true;
};

export type SandboxSet = {
  readonly kind: "set";
  readonly values: Set<SandboxValue>;
  readonly [sandboxSetBrand]: true;
};

export type SandboxRegex = {
  readonly kind: "regex";
  readonly source: string;
  readonly flags: string;
  lastIndex: SandboxValue;
  readonly [sandboxRegexBrand]: true;
  readonly [sandboxRegexPattern]: RegexPattern;
};

export type SandboxCallContext = {
  readonly execution?: import("./async.js").AsyncEvaluationContext;
  readonly executeSyncFrame?: (frame: SandboxGenerator, completion?: GeneratorCompletion) => Promise<import("./tail-call.js").InvocationResult>;
  readonly shouldCheckpoint?: () => boolean;
  readonly iteratorConsumer?: SandboxValue;
  readonly promiseThenFrame?: import("./promise-then-frame.js").PromiseThenFrame;
  readonly iteratorHelperFrame?: import("./iterator-helper-frame.js").IteratorHelperFrame;
  readonly reflectionFrame?: import("./reflection-frame.js").ReflectionFrame;
  readonly nativeStringFrame?: import("./native-string-frame.js").NativeStringFrame;
  readonly restoredHostCall?: import("./host-call-state.js").HostCallInvocation;
  readonly sourceReference?: import("./async.js").AsyncEvaluationContext["sourceReference"];
  readonly evaluateEval?: (source: string, intrinsic?: SandboxClosure, sourceReference?: import("./async.js").AsyncEvaluationContext["sourceReference"]) => Promise<SandboxValue>;
  readonly createDynamicFunction?: (kind: import("../parse/parser.js").DynamicFunctionKind, parameters: string, body: string, intrinsic?: SandboxClosure, sourceReference?: import("./async.js").AsyncEvaluationContext["sourceReference"], progress?: import("../parse/parser.js").DynamicCompilationProgress) => SandboxClosure;
  readonly newTarget?: SandboxClosure;
  readonly compilation?: CompileScope;
  readonly span?: {
    readonly end: {
      readonly column: number;
      readonly line: number;
      readonly offset: number;
    };
    readonly start: {
      readonly column: number;
      readonly line: number;
      readonly offset: number;
    };
  };
  readonly stack: readonly string[];
  readonly thisValue: SandboxValue;
  readonly getProperty?: (value: SandboxValue, property: PropertyKey, sourceReference?: import("./async.js").AsyncEvaluationContext["sourceReference"], progress?: import("./property-operation-state.js").PropertyOperationState) => SandboxValue | Promise<SandboxValue>;
  readonly reconcileData?: (value: SandboxValue) => void;
  readonly invokeClosure?: (
    closure: SandboxClosure,
    args: readonly SandboxValue[],
    thisValue: SandboxValue,
    construct?: boolean,
    newTarget?: SandboxClosure
  ) => Promise<SandboxValue>;
};

export type SandboxClosure = {
  readonly sourceRange?: FunctionSource;
  readonly async?: true;
  readonly generator?: true;
  readonly sandbox?: true;
  readonly boundTarget?: SandboxClosure;
  readonly cancellationSignal?: AbortSignal;
  readonly kind: "fn";
  readonly length?: number;
  readonly name?: string;
  readonly properties?: SandboxObject;
  readonly call: (
    args: readonly SandboxValue[],
    context?: SandboxCallContext
  ) => SandboxValue | Promise<SandboxValue>;
  readonly construct?: (
    args: readonly SandboxValue[],
    context?: SandboxCallContext
  ) => SandboxValue | Promise<SandboxValue>;
  readonly [sandboxClosureBrand]: true;
  readonly [sandboxRetainedValues]?: () => Iterable<SandboxValue>;
};

export type SandboxPromise = {
  readonly kind: "promise";
  readonly synchronousPrefix?: Promise<void>;
  readonly promise: Promise<SandboxValue>;
  readonly hostCall?: import("./host-call.js").HostCallRecord;
  readonly hostCallJournal?: import("./host-call.js").HostCallJournal;
  readonly span?: SandboxCallContext["span"];
  readonly [sandboxPromiseBrand]: true;
};

export const promiseProperties = new WeakMap<SandboxPromise, SandboxObject>();

export function getPromiseProperties(value: SandboxPromise): SandboxObject {
  let properties = promiseProperties.get(value);
  if (properties === undefined) {
    properties = Object.create(null) as SandboxObject;
    promiseProperties.set(value, properties);
  }
  return properties;
}

export type SandboxGenerator = {
  readonly kind: "generator";
  readonly async?: boolean;
  state: "start" | "running" | "suspended" | "done";
  readonly channel: GeneratorChannel;
  readonly astNodeId?: number;
  readonly capturedScopeId?: number | string;
  readonly [sandboxGeneratorBrand]: true;
};

type CopyFromSandboxOptions = {
  promiseProperties?: ReadonlyMap<SandboxPromise, SandboxObject>;
  representedPromises?: boolean;
  wrapClosure?: (value: SandboxClosure) => unknown;
  unwrapHostObject?: (value: SandboxObject) => unknown;
  onSharedBuffer?: (value: SharedArrayBuffer) => void;
  compilation?: CompileScope;
};

type CopyState<TValue> = {
  promisePropertyCopies?: Map<SandboxPromise, SandboxObject>;
  retainedValues?: ReadonlySet<SandboxValue>;
  admitPromiseSettlement?: (value: SandboxValue) => SandboxValue;
  promiseReplacements?: WeakMap<SandboxPromise, SandboxPromise>;
  importedPropertyCopies?: Map<SandboxPromise, SandboxValue>;
  nativePromises?: WeakMap<object, SandboxPromise>;
  exportedPromises?: WeakMap<SandboxPromise, Promise<unknown>>;
  float32Buffers?: WeakMap<ArrayBufferLike, ArrayBufferLike>;
  sharedBufferSnapshots?: WeakMap<object, SharedArrayBuffer>;
  seen: WeakMap<object, TValue>;
  initializeIterators?: Array<() => void>;
  compilation?: CompileScope;
  resetRegexLastIndex?: boolean;
  structuredClone?: boolean;
};

export type ClosureOperation = (args: readonly SandboxValue[], context?: SandboxCallContext) => InvocationResult | Promise<InvocationResult>;
// Key by the exposed operation so copying a closure's call/construct methods
// during restoration keeps the same raw operation, without nesting drivers.
const rawClosureOperations = new WeakMap<ClosureOperation, ClosureOperation>();

export function invokeRawClosure(closure: SandboxClosure, args: readonly SandboxValue[], context?: SandboxCallContext, construct = false, budget?: Budget): InvocationResult | Promise<InvocationResult> {
  const operation = construct ? closure.construct : closure.call;
  if (operation === undefined) throw new TypeError("Value is not a constructor.");
  const intrinsic = closure.sandbox === true ? getIntrinsicIdentity(closure) : undefined;
  if (context?.execution === undefined && budget !== undefined) {
    const realm = getFunctionRealm(closure);
    const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
    if (owner !== undefined) {
      const executionBudget = owner.budget.forExecution(budget);
      // A direct native adapter already owns its realm and synchronous path.
      // Tail hops and calls borrowing another budget need execution services.
      if (context !== undefined || intrinsic === undefined || executionBudget !== owner.budget) {
        const callerRealm = activeFunctionRealmPrototypes.get(budget.realm);
        const caller = callerRealm === undefined ? undefined : intrinsicRealmContexts.get(callerRealm);
        const compilation = context?.compilation
          ?? (caller?.budget.forExecution(budget) === caller?.budget ? caller?.compilation : undefined)
          ?? (executionBudget === owner.budget ? owner.compilation : undefined);
        context = {stack: [], thisValue: undefined, ...context, compilation,
          execution: {...inheritExecution(owner, caller), budget: executionBudget, compilation,
            withJob: captureJobContext()}};
      }
    }
  }
  // Public calls can enter a tail intrinsic after its guest caller has unwound.
  // Recover interpreter services from the intrinsic's global realm, while
  // preserving supplied services (including direct eval) and caller budgets.
  if (intrinsic !== undefined && (context !== undefined || realmScopeIntrinsics.has(intrinsic)) &&
      (context?.evaluateEval === undefined || context.createDynamicFunction === undefined ||
      context.getProperty === undefined || context.invokeClosure === undefined)) {
    const realm = functionRealms.get(closure);
    const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
    if (owner !== undefined) {
      const services = createCoercionContext(inheritExecution(owner, context?.execution));
      context = {...services, ...context,
        evaluateEval: context?.evaluateEval ?? services.evaluateEval,
        createDynamicFunction: context?.createDynamicFunction ?? services.createDynamicFunction,
        getProperty: context?.getProperty ?? services.getProperty,
        invokeClosure: context?.invokeClosure ?? services.invokeClosure};
    }
  }
  const invoke = () => (rawClosureOperations.get(operation) ?? operation)(args, context);
  return context?.execution?.withJob === undefined ? invoke() : context.execution.withJob(invoke);
}

export function createSandboxClosure(input: {
  sourceRange?: FunctionSource;
  guest?: boolean;
  async?: boolean;
  generator?: boolean;
  sandbox?: boolean;
  boundTarget?: SandboxClosure;
  cancellationSignal?: AbortSignal;
  call: (
    args: readonly SandboxValue[],
    context?: SandboxCallContext
  ) => import("./tail-call.js").InvocationResult | Promise<import("./tail-call.js").InvocationResult>;
  construct?: (
    args: readonly SandboxValue[],
    context?: SandboxCallContext
  ) => import("./tail-call.js").InvocationResult | Promise<import("./tail-call.js").InvocationResult>;
  name?: string;
  length?: number;
  properties?: SandboxObject | ((closure: SandboxClosure) => SandboxObject);
  retainedValues?: () => Iterable<SandboxValue>;
}): SandboxClosure {
  const invoke = (args: readonly SandboxValue[], context?: SandboxCallContext, construct = false) => {
    try {
      const result = runCallTrampoline({callee: closure, args, thisValue: context?.thisValue}, (target, hop, executionBudget) => {
        const invocation = hop === 0 ? context : {...context, stack: context?.stack ?? [], thisValue: target.thisValue,
          newTarget: undefined, executeSyncFrame: undefined, sourceReference: target.sourceReference ?? context?.sourceReference};
        if (guestProxyStates.has(target.callee)) {
          const realm = getFunctionRealm(target.callee);
          const budget = executionBudget ?? (realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.budget) ?? new Budget();
          return invokeBuiltinClosure(target.callee, target.args, budget, invocation, target.thisValue, hop === 0 && construct, invocation?.newTarget);
        }
        return invokeRawClosure(target.callee, target.args, invocation, hop === 0 && construct, executionBudget);
      }, context?.execution?.budget);
      // Public callers receive the thrown value. Raw interpreter invocations
      // retain diagnostic records until their enclosing completion handles them.
      return result instanceof Promise
        ? result.catch(error => {throw isCapturedException(error) ? error.reason : error;}) : result;
    } catch (error) {
      throw isCapturedException(error) ? error.reason : error;
    }
  };
  const closure = {
    kind: "fn" as const,
    call: (args: readonly SandboxValue[], context?: SandboxCallContext) => invoke(args, context),
    name: input.name,
    ...(input.construct === undefined ? {} : {
      construct: (args: readonly SandboxValue[], context?: SandboxCallContext) => invoke(args, context, true)
    }),
    ...(input.async === true ? { async: true as const } : {})
  } as SandboxClosure;
  const call = rawClosureOperations.get(input.call) ?? input.call;
  rawClosureOperations.set(closure.call, (args, context) => invokeCancelableClosure(closure, call, args, context));
  if (input.construct !== undefined) {
    const construct = rawClosureOperations.get(input.construct) ?? input.construct;
    rawClosureOperations.set(closure.construct!, (args, context) => invokeCancelableClosure(closure, construct, args, context, true));
  }

  Object.defineProperty(closure, sandboxClosureBrand, {
    enumerable: false,
    value: true
  });

  if (input.sourceRange !== undefined) {
    Object.defineProperty(closure, "sourceRange", { value: input.sourceRange });
  }

  if (input.sandbox === true) {
    Object.defineProperty(closure, "sandbox", { value: true });
  }
  if (input.generator === true) Object.defineProperty(closure, "generator", { value: true });

  if (input.length !== undefined) {
    Object.defineProperty(closure, "length", { value: input.length });
  }

  if (input.boundTarget !== undefined) {
    Object.defineProperty(closure, "boundTarget", { value: input.boundTarget });
  }

  if (input.cancellationSignal !== undefined) {
    Object.defineProperty(closure, "cancellationSignal", {
      value: input.cancellationSignal
    });
  }

  if (input.guest === true) registerGuestClosure(closure);
  const readProperties = () => getGuestFunctionProperties(closure);
  snapshotRuntimeGetters.add(readProperties);
  Object.defineProperty(closure, "properties", { get: readProperties });
  if (input.guest !== true && input.properties !== undefined) {
    const properties = typeof input.properties === "function" ? input.properties(closure) : input.properties;
    const target = materializeFunctionProperties(closure, properties);
    if (!Object.isExtensible(properties)) Object.preventExtensions(target);
  }

  if (input.retainedValues !== undefined) {
    Object.defineProperty(closure, sandboxRetainedValues, {
      value: input.retainedValues
    });
  }

  freezeValueShape(closure);
  const properties = captureClosureDescriptor(closure, "properties");
  writeFrozenClosureData(
    closure,
    createFrozenClosureData(
      freezeValueShape(captureValueSymbols(closure)),
      captureClosureDescriptor(closure, sandboxClosureBrand) !== undefined,
      properties !== undefined && hasClosureDescriptorField(properties, "get")
        ? properties.get : undefined
    )
  );
  return closure;
}

export function registerDeferredClosureProperties(closure: SandboxClosure, root: SandboxObject): void {
  const data = readFrozenClosureData(closure);
  if (data?.closure !== true || data.propertiesRoot !== undefined)
    throw new TypeError("Deferred properties require a fresh SDK-created function.");
  writeFrozenClosureData(closure, createFrozenClosureData(
    data.symbols, data.closure, data.propertiesGetter, data.chargeIdentity, root
  ));
}

export function registerDeferredClosureChargeIdentity(closure: SandboxClosure, identity: object): void {
  const data = readFrozenClosureData(closure);
  if (data?.closure !== true || data.chargeIdentity !== undefined)
    throw new TypeError("Deferred initialization requires a fresh SDK-created function.");
  writeFrozenClosureData(closure, createFrozenClosureData(
    data.symbols, data.closure, data.propertiesGetter, identity, data.propertiesRoot
  ));
}

export function registerClosureCaptureCollector(
  closure: SandboxClosure,
  provider: () => Iterable<SandboxValue>,
  collect: (append: (value: SandboxValue) => void) => void
): void {
  // Construction hooks can replace the retained provider, including with an
  // accessor. Only the unchanged immutable native provider can use this path.
  if (readFrozenClosureData(closure)?.closure !== true) return;
  const descriptor = captureClosureDescriptor(closure, sandboxRetainedValues);
  if (descriptor !== undefined && hasClosureDescriptorField(descriptor, "value") && descriptor.value === provider)
    registerIndexedClosureCaptures(closure, collect);
}

export function ownEnumerableSandboxEntries(
  value: SandboxValue,
  excludedKeys?: ReadonlySet<string>
): Array<[string, SandboxValue]> {
  if (isGuestHostObject(value)) {
    const entries: Array<[string, SandboxValue]> = [];
    for (const key of getHostObjectKeys(value)) {
      if (excludedKeys?.has(key)) continue;
      if (hasHostObjectMember(value, key, true)) entries.push([key, getHostObjectMember(value, key)]);
    }
    return entries;
  }
  if (value === null || value === undefined) throw new TypeError("Cannot convert undefined or null to object.");
  let entries: Array<[string, SandboxValue]>;
  if (isSandboxClosure(value)) entries = Object.entries(value.properties ?? {});
  else if (isSandboxRegex(value)) entries = Object.entries(getRegexProperties(value));
  else if (isSandboxPromise(value)) entries = Object.entries(getPromiseProperties(value));
  else if (isSandboxGenerator(value)) entries = Object.entries(getGeneratorProperties(value));
  else if (isSandboxMap(value) || isSandboxSet(value)) entries = Object.entries(getCollectionProperties(value));
  else entries = Object.entries(Object(value)) as Array<[string, SandboxValue]>;
  return excludedKeys === undefined ? entries : entries.filter(([key]) => !excludedKeys.has(key));
}

export function ownSandboxSymbolKeys(value: SandboxValue): symbol[] {
  if (value === null || value === undefined) throw new TypeError("Cannot convert undefined or null to object.");
  if (isGuestHostObject(value)) return getHostObjectSymbolKeys(value);
  if (isSandboxClosure(value)) value = value.properties ?? {};
  else if (isSandboxRegex(value)) value = getRegexProperties(value);
  else if (isSandboxPromise(value)) value = getPromiseProperties(value);
  else if (isSandboxGenerator(value)) value = getGeneratorProperties(value);
  else if (isSandboxMap(value) || isSandboxSet(value)) value = getCollectionProperties(value);
  return (isNumericTypedArray(value) ? typedArraySymbolKeys(value) : Object.getOwnPropertySymbols(Object(value))).filter(key => !internalSymbols.has(key));
}

export function ownEnumerableSandboxKeys(value: SandboxValue): string[];
export function ownEnumerableSandboxKeys(value: SandboxValue, includeSymbols: true): PropertyKey[];
export function ownEnumerableSandboxKeys(value: SandboxValue, includeSymbols = false): PropertyKey[] {
  if (includeSymbols) {
    if (isGuestHostObject(value)) return [...ownEnumerableSandboxKeys(value), ...getHostObjectSymbolKeys(value).filter(key => hasHostObjectMember(value, key, true))];
    const properties = isSandboxClosure(value) ? value.properties ?? {} : isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxRegex(value) ? getRegexProperties(value)
      : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : Object(value);
    return [...ownEnumerableSandboxKeys(value), ...ownSandboxSymbolKeys(value).filter(key =>
      Object.getOwnPropertyDescriptor(properties, key)?.enumerable === true)];
  }
  if (isGuestHostObject(value)) return getHostObjectKeys(value);
  if (value === null || value === undefined) throw new TypeError("Cannot convert undefined or null to object.");
  if (isSandboxClosure(value)) return Object.keys(value.properties ?? {});
  if (isSandboxPromise(value)) return Object.keys(getPromiseProperties(value));
  if (isSandboxGenerator(value)) return Object.keys(getGeneratorProperties(value));
  if (isSandboxRegex(value)) return Object.keys(getRegexProperties(value));
  if (isSandboxMap(value) || isSandboxSet(value)) return Object.keys(getCollectionProperties(value));
  return Object.keys(Object(value));
}

export function createSandboxPromise(
  promise: Promise<SandboxValue>,
  metadata: {
    trackReplay?: boolean;
    importCompileOwner?: CompileOwner;
    synchronousPrefix?: Promise<void>;
    hostCall?: import("./host-call.js").HostCallRecord;
    hostCallJournal?: import("./host-call.js").HostCallJournal;
    replaySettlement?: (value:SandboxValue)=>SandboxValue;
    span?: SandboxCallContext["span"];
  } = {},
  context?: SandboxCallContext
): SandboxPromise {
  const original =
    metadata.trackReplay === false
      ? promise
      : (promiseReplayContext.getStore()?.track(promise,metadata.replaySettlement) ??
        (metadata.replaySettlement===undefined?promise:promise.then(metadata.replaySettlement,
          reason=>{throw metadata.replaySettlement!(reason);} )));
  const sandboxPromise = {
    kind: "promise" as const,
    get promise() {
      return readPromiseCancellation(sandboxPromise, original);
    }
  } as SandboxPromise;

  const importGroup = importGroupContext.getStore();
  if (importGroup !== undefined) promiseImportGroups.set(sandboxPromise, importGroup);

  snapshotRuntimeGetters.add(Object.getOwnPropertyDescriptor(sandboxPromise, "promise")!.get!);

  if (metadata.trackReplay !== false)
    promiseReplayContext.getStore()?.registerPromiseValue(sandboxPromise, original);

  Object.defineProperty(sandboxPromise, sandboxPromiseBrand, {
    enumerable: false,
    value: true
  });

  Object.defineProperty(sandboxPromise, Symbol.toStringTag, { value: "Promise" });

  if (metadata.span !== undefined) {
    Object.defineProperty(sandboxPromise, "span", {
      value: metadata.span
    });
  }

  if (metadata.synchronousPrefix !== undefined) {
    Object.defineProperty(sandboxPromise, "synchronousPrefix", {
      value: metadata.synchronousPrefix
    });
  }

  if (metadata.hostCall !== undefined) {
    Object.defineProperty(sandboxPromise, "hostCall", { value: metadata.hostCall });
  }
  if (metadata.hostCallJournal !== undefined) {
    Object.defineProperty(sandboxPromise, "hostCallJournal", {
      value: metadata.hostCallJournal
    });
  }

  promiseStates.set(sandboxPromise, {status: "pending"});
  const recordSettlement = (status: "fulfilled" | "rejected", value: SandboxValue) => {
    const invocation = hostCallInvocations.get(sandboxPromise);
    // The host has finished; only admitting its saved output remains retryable.
    if (status === "rejected" && value instanceof SandboxError && value.code === "budgetExceeded" &&
        invocation?.output !== undefined) return;
    if (invocation !== undefined) delete invocation.output;
    promiseStates.set(sandboxPromise, { status, value });
    hostCallInvocations.delete(sandboxPromise);
    if (metadata.hostCall !== undefined && metadata.hostCallJournal?.pendingPromises.get(metadata.hostCall.id) === sandboxPromise)
      metadata.hostCallJournal.pendingPromises.delete(metadata.hostCall.id);
    if (metadata.hostCall !== undefined) metadata.hostCallJournal?.releaseCompletedOutcome(metadata.hostCall);
    // Importers brand the wrapper synchronously, before this reaction runs.
    // Preserve the original data, not the mutable object exposed to the guest.
    if (importedPromises.has(sandboxPromise) && !importedPromiseSnapshots.has(sandboxPromise)) {
      const compilation = new CompileScope(metadata.importCompileOwner);
      let operation: ReturnType<Budget["acquireCompileOwner"]> | undefined;
      try {
        const budget = metadata.importCompileOwner?.budget;
        operation = budget?.acquireCompileOwner(false, metadata.importCompileOwner);
        const captured = cloneSandboxValue(value, { compilation, sharedBufferSnapshots: new WeakMap(), captureImportedProperties: true });
        if (budget !== undefined) {
          const size = measureSandboxData([captured]);
          let compiled = 0;
          for (const ticket of compilation.tickets) compiled += budget.compileTicketUsage(ticket);
          budget.checkDataUsage(budget.currentDataSize - compiled + size);
          const retained = budget.reconciliationDeferred ? compiled : 0;
          compilation.dispose();
          budget.chargeDataUsage(size - retained);
        }
        importedPromiseSnapshots.set(sandboxPromise, {
          ok: true, state: { status, value: captured }
        });
      } catch (error) {
        // A snapshot limitation must not turn a fulfilled host import into a
        // rejected execution, or create an unobserved tracking rejection.
        importedPromiseSnapshots.set(sandboxPromise, { ok: false, error });
      } finally {
        compilation.dispose();
        operation?.release();
      }
    }
  };
  original.then(
    value => { recordSettlement("fulfilled", value); },
    value => { recordSettlement("rejected", value); }
  );
  trackSandboxPromise(sandboxPromise, undefined, context);
  registerPromiseCancellation(sandboxPromise);
  if (metadata.synchronousPrefix !== undefined) SandboxJobQueue.trackSynchronousPrefix(metadata.synchronousPrefix);

  return captureSealedValueSymbols(freezeValueShape(sandboxPromise));
}

export function createSandboxGenerator(
  channel: GeneratorChannel,
  metadata: { astNodeId?: number; capturedScopeId?: number | string; async?: boolean } | undefined = undefined
): SandboxGenerator {
  const generator = {
    kind: "generator" as const,
    state: "start" as const,
    channel,
    ...metadata
  } as SandboxGenerator;

  Object.defineProperty(generator, sandboxGeneratorBrand, {
    enumerable: false,
    value: true
  });

  getGeneratorProperties(generator);

  return generator;
}

export function createSandboxMap(
  entries: Iterable<readonly [SandboxValue, SandboxValue]> = []
): SandboxMap {
  const map = {} as SandboxMap;
  collectionGuestProperties.set(map, Object.create(null) as SandboxObject);

  Object.defineProperties(map, {
    kind: {
      value: "map"
    },
    entries: {
      value: new Map(entries)
    }
  });

  Object.defineProperty(map, sandboxMapBrand, {
    enumerable: false,
    value: true
  });

  return captureSealedValueSymbols(freezeValueShape(map));
}

export function createSandboxSet(values: Iterable<SandboxValue> = []): SandboxSet {
  const set = {} as SandboxSet;
  collectionGuestProperties.set(set, Object.create(null) as SandboxObject);

  Object.defineProperties(set, {
    kind: {
      value: "set"
    },
    values: {
      value: new Set(values)
    }
  });

  Object.defineProperty(set, sandboxSetBrand, {
    enumerable: false,
    value: true
  });

  return captureSealedValueSymbols(freezeValueShape(set));
}

export function createSandboxRegex(
  source: string,
  flags = "",
  lastIndex: SandboxValue = 0,
  compilation?: CompileScope,
  parseState?: RegexParseState,
  admittedSource = false
): SandboxRegex {
  if (typeof source !== "string" || typeof flags !== "string") {
    throw new TypeError(
      "Invalid sandbox RegExp source or flags: expected own string data properties."
    );
  }
  const pattern = parseRegex(source, flags, compilation, 7 + source.length + flags.length, parseState, admittedSource);
  return createSandboxRegexFromPattern(source, flags, pattern, lastIndex);
}

export function createSandboxRegexFromPattern(
  source: string, flags: string, pattern: RegexPattern, lastIndex: SandboxValue = 0, compilation?: CompileScope
): SandboxRegex {
  if (compilation !== undefined) {
    const guard = new RegexCompileGuard(compilation, undefined, undefined, true);
    try {
      guard.checkLength(source.length);
      guard.checkLength(flags.length, true);
    } finally { guard.close(); }
  }
  const regex = { kind: "regex", source, flags, lastIndex } as SandboxRegex;
  const storage = Object.create(null) as SandboxObject;
  Object.defineProperty(storage, "lastIndex", { value: lastIndex, writable: true });
  const syncCursor = () => {
    const descriptor = Object.getOwnPropertyDescriptor(regex, "lastIndex")!;
    Object.defineProperty(storage, "lastIndex", { value: descriptor.value, writable: descriptor.writable });
  };
  const properties = createTrackedProxy(storage, {
    get: (target, key, receiver) => key === "lastIndex" ? regex.lastIndex : Reflect.get(target, key, receiver),
    set: (target, key, value, receiver) => key === "lastIndex"
      ? Reflect.set(regex, key, value) : Reflect.set(target, key, value, receiver),
    getOwnPropertyDescriptor(target, key) {
      if (key === "lastIndex") syncCursor();
      return Object.getOwnPropertyDescriptor(target, key);
    },
    defineProperty(target, key, descriptor) {
      if (key !== "lastIndex") return Reflect.defineProperty(target, key, descriptor);
      syncCursor();
      if (!Reflect.defineProperty(target, key, descriptor)) return false;
      const cursor = Object.getOwnPropertyDescriptor(target, key)!;
      return Reflect.defineProperty(regex, key, { value: cursor.value, writable: cursor.writable });
    }
  });
  regexGuestProperties.set(regex, properties);
  Object.defineProperties(regex, {
    [sandboxRegexBrand]: { value: true },
    [sandboxRegexPattern]: { value: pattern, writable: true }
  });
  return captureSealedValueSymbols(sealValueShape(regex));
}

export function getSandboxRegexPattern(regex: SandboxRegex): RegexPattern {
  return regex[sandboxRegexPattern];
}

export function recompileSandboxRegex(regex: SandboxRegex, source: string, flags: string, compilation: CompileScope, parseState?: RegexParseState): void {
  const pattern = parseRegex(source, flags, compilation, 7 + source.length + flags.length, parseState);
  Object.defineProperties(regex, {
    source: { value: source },
    flags: { value: flags },
    [sandboxRegexPattern]: { value: pattern }
  });
  // RegExpInitialize installs the new matcher before its throwing lastIndex Set.
  regex.lastIndex = 0;
}

export function isSandboxClosure(value: unknown): value is SandboxClosure {
  return typeof value === "object" && value !== null && hasPropertyBrand(value, sandboxClosureBrand);
}

export function isSandboxPromise(value: unknown): value is SandboxPromise {
  return typeof value === "object" && value !== null && hasPropertyBrand(value, sandboxPromiseBrand);
}

export function isSandboxGenerator(value: unknown): value is SandboxGenerator {
  return typeof value === "object" && value !== null && hasPropertyBrand(value, sandboxGeneratorBrand);
}

export function isSandboxRegex(value: unknown): value is SandboxRegex {
  return typeof value === "object" && value !== null && hasPropertyBrand(value, sandboxRegexBrand);
}

export function deepCopyToSandbox(value: unknown, options: { compilation?: CompileScope; nativePromises?: WeakMap<object, SandboxPromise> } = {}): SandboxValue {
  return copyToSandbox(value, {
    seen: new WeakMap(),
    ...options
  });
}

export function cloneSandboxValue(value: SandboxValue, options: { promisePropertyCopies?: Map<SandboxPromise, SandboxObject>; retainedValues?: ReadonlySet<SandboxValue>; admitPromiseSettlement?: (value: SandboxValue) => SandboxValue; promiseReplacements?: WeakMap<SandboxPromise, SandboxPromise>; compilation?: CompileScope; resetRegexLastIndex?: boolean; structuredClone?: boolean; float32Buffers?: WeakMap<ArrayBufferLike, ArrayBufferLike>; sharedBufferSnapshots?: WeakMap<object, SharedArrayBuffer>; captureImportedProperties?: boolean } = {}): SandboxValue {
  const initializeIterators: Array<() => void> = [];
  const importedPropertyCopies = options.captureImportedProperties ? new Map<SandboxPromise, SandboxValue>() : undefined;
  const copy = copyToSandbox(
    value,
    {
      seen: new WeakMap(),
      initializeIterators,
      importedPropertyCopies,
      ...options
    },
    "<root>",
    true
  );
  for (const initialize of initializeIterators) initialize();
  for (const [promise, properties] of importedPropertyCopies ?? []) importedPromisePropertySnapshots.set(promise, properties);
  return copy;
}

export function allocateProducedSandboxValue(value: SandboxValue, budget: Budget, retainedValues?: ReadonlySet<SandboxValue>): SandboxValue {
  if (budget.limits.stringLength === undefined && budget.limits.arrayLength === undefined) return value;
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (retainedValues?.has(current)) continue;
    if (typeof current === "string") {
      budget.allocateString(current);
      continue;
    }
    if (current === null || typeof current !== "object" || isSandboxClosure(current) || seen.has(current)) continue;
    seen.add(current);
    const children: SandboxValue[] = [];
    if (isSandboxRegex(current)) {
      children.push(current.source, current.flags);
      const properties = getRegexProperties(current);
      for (const key of Reflect.ownKeys(properties)) {
        if (typeof key === "string") {
          if (key !== "lastIndex") children.push(key);
        } else if (key.description !== undefined) children.push(key.description);
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        if ("value" in descriptor) children.push(descriptor.value);
      }
    } else if (isSandboxDataView(current) || isSandboxArrayBuffer(current) || isSandboxSharedArrayBuffer(current)) {
      if (isSandboxDataView(current)) children.push(dataViewBuffer(current));
      else budget.allocateArrayLength(isSandboxSharedArrayBuffer(current) ? sharedArrayBufferStorage(current).maxByteLength
        : arrayBufferOptions(current)?.maxByteLength ?? arrayBufferLength(current));
      for (const key of Reflect.ownKeys(current)) {
        if (typeof key === "string") children.push(key);
        else if (key.description !== undefined) children.push(key.description);
        const descriptor = Object.getOwnPropertyDescriptor(current, key)!;
        if ("value" in descriptor) children.push(descriptor.value);
      }
    } else if (isSandboxBox(current)) {
      const primitive = boxedValue(current);
      if (typeof primitive === "string") children.push(primitive);
      for (const [key, descriptor] of boxedDataProperties(current, true)) {
        if (typeof key === "string") children.push(key);
        else if (key.description !== undefined) children.push(key.description);
        if ("value" in descriptor) children.push(descriptor.value);
      }
    } else if (isNumericTypedArray(current)) {
      const storage = typedArrayStorage(current);
      budget.allocateArrayLength(Math.ceil(storage.byteLength / storage.elementSize));
      const capacity = arrayBufferOptions(storage.buffer)?.maxByteLength;
      if (capacity !== undefined) budget.allocateArrayLength(capacity);
      for (const [key, descriptor] of typedArrayProperties(current)) {
        if (typeof key === "string") children.push(key);
        else if (typeof key === "symbol" && key.description !== undefined) children.push(key.description);
        if ("value" in descriptor) children.push(descriptor.value);
      }
    } else if (isSandboxMap(current)) {
      budget.allocateCollectionEntries(current.entries.size);
      children.push(getCollectionProperties(current));
      for (const [key, entry] of current.entries) children.push(key, entry);
    } else if (isSandboxSet(current)) {
      budget.allocateCollectionEntries(current.values.size);
      children.push(getCollectionProperties(current));
      for (const entry of current.values) children.push(entry);
    } else if (isSandboxPromise(current)) {
      children.push(getPromiseProperties(current));
    } else if (isSandboxArguments(current)) {
      for (const [, entry] of getSandboxArgumentEntries(current)) children.push(entry);
    } else {
      if (Array.isArray(current)) budget.allocateArrayLength(current.length);
      for (const key of Reflect.ownKeys(current)) {
        if (typeof key === "symbol" && internalSymbols.has(key)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (descriptor !== undefined && "value" in descriptor) children.push(descriptor.value);
      }
    }
    // Preserve depth-first admission, including each property name before its value.
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  return value;
}

// Native Intl results contain only newly created ordinary records and arrays.
// Record their realm before they can be inspected by a different execution.
export function allocateIntrinsicData(value: SandboxValue, budget: Budget): SandboxValue {
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    setSandboxPrototype(current, getSandboxPrototype(current, budget), budget);
    for (const child of Object.values(current)) pending.push(child);
  }
  return allocateProducedSandboxValue(value, budget);
}

export type StructuredCloneRequest = { descriptor: PropertyDescriptor; receiver: SandboxValue } | { stringValue: SandboxValue };
const structuredCloneErrorNames = ["Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"] as const;

type StructuredCloneFrame = {
  value: SandboxValue; phase: string; index: number; copy?: SandboxValue;
  keys?: string[]; entries?: SandboxValue[]; current?: SandboxValue; key?: SandboxValue;
  getter?: SandboxClosure; parser?: RegexParseState;
  lookup?: {value?: SandboxValue; depth?: number};
};
export type StructuredCloneProgress = {
  frames: StructuredCloneFrame[];
  copies: Array<[object, SandboxValue]>;
  buffers: Array<[ArrayBufferLike, ArrayBufferLike]>;
};

/** Serialization pauses for guest reads/coercion; ordinary data stays synchronous. */
export function* cloneStructuredGraph(
  value: SandboxValue, state: CopyState<SandboxValue>, budget: Budget, depth = 0,
  progress: StructuredCloneProgress = {frames: [], copies: [], buffers: []}
): Generator<StructuredCloneRequest, SandboxValue, SandboxValue> {
  assertSandboxDataDepth(depth);
  const frame = progress.frames[depth] ??= {value, phase: "start", index: 0};
  const release = retainValues(budget, () => [value, frame as unknown as SandboxValue]);
  try {
    if (frame.phase === "start") {
      budget.visitNode();
      frame.phase = "create";
    }
    if (frame.phase === "create") {
      if (isSandboxTemporalInstant(value) || isSandboxTemporalDuration(value) || isSandboxTemporalPlainTime(value) || isSandboxTemporalPlainDateTime(value) || isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) || isSandboxTemporalZonedDateTime(value))
        throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
      if (typeof value === "object" && value !== null && guestProxyStates.has(value))
        throw new DOMException("Proxies cannot be structured cloned.", "DataCloneError");
      if (typeof value === "object" && value !== null && weakReferenceStates.has(value))
        throw new DOMException("Weak references cannot be structured cloned.", "DataCloneError");
      if (typeof value === "object" && value !== null && finalizationRegistryStates.has(value))
        throw new DOMException("Finalization registries cannot be structured cloned.", "DataCloneError");
      if (typeof value === "symbol" || isSandboxModuleNamespace(value) || isSandboxClosure(value) || isSandboxPromise(value) ||
          isSandboxGenerator(value) || isSandboxCollectionIterator(value) || isSandboxRegExpIterator(value) ||
          isSandboxArrayIterator(value) || isSandboxStringIterator(value) || isSandboxArguments(value) ||
          isSandboxSegmenter(value) || isSandboxSegments(value) || isSandboxLocale(value) ||
          isSandboxCollator(value) || isSandboxDateTimeFormat(value) || isSandboxDisplayNames(value) ||
          isSandboxDurationFormat(value) || isSandboxListFormat(value) || isSandboxNumberFormat(value) || isSandboxPluralRules(value) || isSandboxRelativeTimeFormat(value))
        throw new DOMException("Value cannot be structured cloned.", "DataCloneError");
      if (isLiveCapability(value)) throw new DOMException("Capabilities cannot be structured cloned.", "DataCloneError");

      if (typeof value !== "object" || value === null) {
        frame.copy = value;
        frame.phase = "admit";
      } else {
        if (weakCollectionStates.has(value))
          throw new DOMException("Weak collections cannot be structured cloned.", "DataCloneError");
        if (iteratorHelperStates.has(value) || iteratorWrapperStates.has(value))
          throw new DOMException("Iterator objects cannot be structured cloned.", "DataCloneError");
        if (disposableStackStates.has(value) || asyncDisposableStackStates.has(value))
          throw new DOMException("Disposable stacks cannot be structured cloned.", "DataCloneError");
        if (textEncoderInstances.has(value))
          throw new DOMException("TextEncoder instances cannot be structured cloned.", "DataCloneError");
        const existing = state.seen.get(value);
        if (existing !== undefined) { progress.frames.length = depth; return existing; }
        const map = isSandboxMap(value), set = isSandboxSet(value), array = isPlainArray(value);
        const plain = isPlainObject(value) && !isSandboxRegex(value) && !isRawJson(value) && nativeBoxedValue(value) === undefined;
        if (!map && !set && !array && !plain) {
          const originalBuffer = isNumericTypedArray(value) ? typedArrayStorage(value).buffer
            : isSandboxDataView(value) ? dataViewBuffer(value)
            : isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) ? value : undefined;
          const cachedBuffer = originalBuffer === undefined ? undefined : state.float32Buffers?.get(originalBuffer);
          frame.copy = state.structuredClone && isSandboxRegex(value)
            ? createSandboxRegex(value.source, value.flags, 0, state.compilation, frame.parser ??= createRegexParseState())
            : copyToSandbox(value, state, "<root>", true, depth);
          delete frame.parser;
          if (originalBuffer !== undefined && cachedBuffer === undefined) {
            const copiedBuffer = state.float32Buffers?.get(originalBuffer);
            if (copiedBuffer !== undefined) progress.buffers.push([originalBuffer, copiedBuffer]);
          }
          state.seen.set(value, frame.copy);
          progress.copies.push([value, frame.copy]);
          frame.phase = "leaf-prototype";
        } else {
          if (array) budget.allocateArrayLength(value.length);
          budget.provisionDataUsage(1)();
          frame.copy = map ? createSandboxMap() : set ? createSandboxSet() : array ? new Array(value.length) as SandboxArray
            : createPlainObject(Object.getPrototypeOf(value) === null);
          const prototype = getSandboxPrototype(frame.copy, budget);
          if (prototype !== null) setSandboxPrototype(frame.copy as object, prototype, budget);
          else if (plain) Object.setPrototypeOf(frame.copy as object, Object.prototype);
          state.seen.set(value, frame.copy);
          progress.copies.push([value, frame.copy]);
          frame.phase = sandboxErrorTypes.has(value) ? "name" : map ? "map-entries" : set ? "set-entries" : "keys";
        }
      }
    }
    for (;;) {
      const copy = frame.copy;
      switch (frame.phase) {
        case "leaf-prototype": {
          if (copy !== null && typeof copy === "object") {
            const prototype = getSandboxPrototype(copy, budget);
            if (prototype !== null) setSandboxPrototype(copy, prototype, budget);
            const buffer = isNumericTypedArray(copy) ? typedArrayStorage(copy).buffer : isSandboxDataView(copy) ? dataViewBuffer(copy) : undefined;
            if (buffer !== undefined) {
              const prototype = getSandboxPrototype(buffer, budget);
              if (prototype !== null) setSandboxPrototype(buffer, prototype, budget);
            }
          }
          frame.phase = "admit";
          break;
        }
        case "admit":
          allocateProducedSandboxValue(copy, budget);
          frame.phase = "done";
          break;
        case "name": {
          const descriptor = getSandboxPropertyDescriptor(value, "name", budget);
          frame.current = descriptor === undefined ? undefined : descriptor.value;
          frame.getter = descriptor === undefined || "value" in descriptor ? undefined : accessorClosure(descriptor.get);
          frame.phase = "name-read";
          break;
        }
        case "name-read": {
          if (frame.getter !== undefined) frame.current = yield {descriptor: {get: accessorAdapter(frame.getter, "get")}, receiver: value};
          delete frame.getter;
          const name = structuredCloneErrorNames.find(name => name === frame.current) ?? "Error";
          const prototype = errorPrototypes.get(budget.realm)?.get(name);
          if (prototype !== undefined) setSandboxPrototype(copy as object, prototype, budget, true, frame.lookup ??= {});
          delete frame.lookup;
          sandboxErrorTypes.set(copy as object, name);
          frame.phase = "message";
          break;
        }
        case "message": {
          const descriptor = Object.getOwnPropertyDescriptor(value, "message");
          if (descriptor !== undefined && "value" in descriptor) {
            frame.current = descriptor.value;
            frame.phase = "message-string";
          } else frame.phase = "stack";
          break;
        }
        case "message-string":
          frame.current = yield {stringValue: frame.current};
          Object.defineProperty(copy, "message", {value: frame.current, writable: true, configurable: true});
          frame.phase = "stack";
          break;
        case "stack": {
          const descriptor = Object.getOwnPropertyDescriptor(value, "stack");
          if (descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string")
            Object.defineProperty(copy, "stack", {value: budget.allocateString(descriptor.value), writable: true, configurable: true});
          frame.phase = "cause";
          break;
        }
        case "cause": {
          const descriptor = Object.getOwnPropertyDescriptor(value, "cause");
          if (descriptor !== undefined && "value" in descriptor) { frame.current = descriptor.value; frame.phase = "cause-copy"; }
          else frame.phase = "done";
          break;
        }
        case "cause-copy":
          Object.defineProperty(copy, "cause", {value: yield* cloneStructuredGraph(frame.current, state, budget, depth + 1, progress), writable: true, configurable: true});
          frame.phase = "done";
          break;
        case "map-entries":
          if (!isSandboxMap(value)) throw new TypeError("Invalid structured clone Map.");
          budget.allocateArrayLength(value.entries.size);
          budget.provisionDataUsage(value.entries.size * 3 + 1)();
          frame.entries = [...value.entries].flat();
          frame.phase = "map-key";
          break;
        case "map-key":
          if (frame.index === frame.entries!.length) { frame.phase = "done"; break; }
          frame.key = yield* cloneStructuredGraph(frame.entries![frame.index], state, budget, depth + 1, progress);
          frame.phase = "map-value";
          break;
        case "map-value": {
          const entry = yield* cloneStructuredGraph(frame.entries![frame.index + 1], state, budget, depth + 1, progress);
          if (!isSandboxMap(copy)) throw new TypeError("Invalid structured clone Map result.");
          copy.entries.set(frame.key, entry);
          frame.index += 2;
          frame.phase = "map-key";
          break;
        }
        case "set-entries":
          if (!isSandboxSet(value)) throw new TypeError("Invalid structured clone Set.");
          budget.allocateArrayLength(value.values.size);
          budget.provisionDataUsage(value.values.size + 1)();
          frame.entries = [...value.values];
          frame.phase = "set-value";
          break;
        case "set-value": {
          if (frame.index === frame.entries!.length) { frame.phase = "done"; break; }
          const entry = yield* cloneStructuredGraph(frame.entries![frame.index], state, budget, depth + 1, progress);
          if (!isSandboxSet(copy)) throw new TypeError("Invalid structured clone Set result.");
          copy.values.add(entry);
          frame.index++;
          break;
        }
        case "keys":
          frame.keys = Object.keys(value as object);
          frame.phase = "keys-admit";
          break;
        case "keys-admit":
          budget.allocateArrayLength(frame.keys!.length);
          budget.provisionDataUsage(frame.keys!.length + 1)();
          frame.phase = "property";
          break;
        case "property": {
          if (frame.index === frame.keys!.length) { frame.phase = "done"; break; }
          const key = frame.keys![frame.index];
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (descriptor === undefined) { frame.index++; break; }
          if (descriptor.get !== undefined && retainedAccessorClosures({get:descriptor.get}).length === 0)
            throw new TypeError(`Unsupported sandbox value at ${joinPath("<root>", key)}: accessor property`);
          frame.current = "value" in descriptor ? descriptor.value : undefined;
          frame.getter = "value" in descriptor ? undefined : accessorClosure(descriptor.get);
          frame.phase = "property-read";
          break;
        }
        case "property-read":
          if (frame.getter !== undefined) frame.current = yield {descriptor: {get: accessorAdapter(frame.getter, "get")}, receiver: value};
          delete frame.getter;
          frame.phase = "property-copy";
          break;
        case "property-copy":
          defineOwnDataProperty(copy as SandboxObject, frame.keys![frame.index], yield* cloneStructuredGraph(frame.current, state, budget, depth + 1, progress));
          frame.index++;
          frame.phase = "property";
          break;
        case "done":
          progress.frames.length = depth;
          return copy;
        default: throw new TypeError("Invalid structured clone phase.");
      }
    }
  } finally { release(); }
}

interface CaptureBuffer {
  values: SandboxValue[];
  length: number;
}
interface ObjectDataContinuation {
  value: object;
  arrayLength: number | undefined;
  arrayData: ReturnType<typeof trackedArrayElementData>;
  arrayDescriptors: Array<readonly [string, PropertyDescriptor]> | undefined;
  arrayElements: CaptureBuffer | undefined;
}
interface DataContinuation {
  values: readonly unknown[] | undefined;
  index: number;
  depth: number;
  capture: CaptureBuffer | undefined;
  proxy: { handler: SandboxValue } | undefined;
  host: SandboxObject | undefined;
  closure: SandboxClosure | undefined;
  collection: Generator<unknown, void> | undefined;
  object: ObjectDataContinuation | undefined;
}
const nativeDataArrayAppend = Function.prototype.call.bind(Array.prototype.push);
const nativeDataArraySetPrototype = Object.setPrototypeOf;
const dataGeneratorPrototype = Object.getPrototypeOf((function* () {})());
const nextDataCollection = Function.prototype.call.bind(dataGeneratorPrototype.next);
const closeDataCollection = Function.prototype.call.bind(dataGeneratorPrototype.return);
const MAX_REUSABLE_CAPTURE_LENGTH = 64;
// Shallow property walks avoid an extra continuation for each method table.
// Bound recursion well below the native stack limit, even before JIT warmup.
const MAX_RECURSIVE_PROPERTY_DEPTH = 32;
const NativeMeasurementSet = Set;
let retainedMeasurementCode: ((value: unknown, depth?: number) => void) | undefined;

// A provider can keep its append callback. Give it a separate lexical scope so
// detaching the target releases the entire completed walk, including deferred
// argument/projection state and options. Late appends are intentionally inert.
function createMeasurementCollector(target: ((value: SandboxValue) => void) | undefined) {
  return {
    append(value: SandboxValue): void { target?.(value); },
    close(): void { target = undefined; }
  };
}

// SDK-created options must not inherit exemptions or expose compile tickets to
// host prototype fields. Caller-supplied records retain their live getter reads.
export const defaultDataMeasurementOptions = freezeValueShape({
  ignoreClosures: false,
  ignoreClosureCaptures: false,
  ignoreHostObjectPrototypes: false,
  compileTickets: undefined as Set<CompileTicket> | undefined,
  excludedValues: undefined as {has(value: unknown): boolean} | undefined
});

export function measureSandboxData(
  values: Iterable<unknown>,
  options: {
    ignoreClosures?: boolean;
    ignoreClosureCaptures?: boolean;
    /** Host-result allocation only: linked prototypes are already realm-owned.
     * Primary reconciliation must always traverse the complete mutable graph.
     */
    ignoreHostObjectPrototypes?: boolean;
    compileTickets?: Set<CompileTicket>;
    /** Host-copy allocation excludes references already owned by its realm or journal. */
    excludedValues?: {has(value: unknown): boolean};
  } = defaultDataMeasurementOptions,
  // Check copied input roots before requesting the next value. The caller
  // commits the final charge only after the entire admission succeeds.
  onRootMeasured?: (usage: number) => void,
  onSymbolMeasured?: (symbol: symbol) => void,
  onPromiseMeasured?: (promise: SandboxPromise) => void
): number {
  // Keep one inert instance of the visitor alive so GC does not discard its
  // optimized code between walks. Touch only an undefined leaf to keep its code
  // current; real measurements still own fresh state and native callbacks.
  if (retainedMeasurementCode === undefined)
    withMeasurementSeen(seen => measureSandboxDataWithSeen([], defaultDataMeasurementOptions, seen, true));
  retainedMeasurementCode!(undefined);
  return withMeasurementSeen(seen => measureSandboxDataWithSeen(values, options, seen, false, onRootMeasured, onSymbolMeasured, onPromiseMeasured));
}

interface DataMeasurement {
  add(value: unknown): number;
  size(): number;
  dispose(): void;
}

export function createSandboxDataMeasurement(
  options: Parameters<typeof measureSandboxData>[1] = defaultDataMeasurementOptions,
  onSymbolMeasured?: (symbol: symbol) => void
): DataMeasurement {
  return initializeDataMeasurement(options, createMeasurementSeen(), false, onSymbolMeasured);
}

function measureSandboxDataWithSeen(
  values: Iterable<unknown>,
  options: {
    ignoreClosures?: boolean;
    ignoreClosureCaptures?: boolean;
    ignoreHostObjectPrototypes?: boolean;
    compileTickets?: Set<CompileTicket>;
    excludedValues?: {has(value: unknown): boolean};
  },
  seen: MeasurementSeen,
  retainCode = false,
  onRootMeasured?: (usage: number) => void,
  onSymbolMeasured?: (symbol: symbol) => void,
  onPromiseMeasured?: (promise: SandboxPromise) => void
): number {
  const measurement = initializeDataMeasurement(options, seen, retainCode, onSymbolMeasured, onPromiseMeasured);
  try {
    if (retainCode) return 0;
    for (const value of values) {
      const usage = measurement.add(value);
      onRootMeasured?.(usage);
    }
    return measurement.size();
  } finally { measurement.dispose(); }
}

function initializeDataMeasurement(
  options: {
    ignoreClosures?: boolean;
    ignoreClosureCaptures?: boolean;
    ignoreHostObjectPrototypes?: boolean;
    compileTickets?: Set<CompileTicket>;
    excludedValues?: {has(value: unknown): boolean};
  },
  seen: MeasurementSeen,
  retainCode: boolean,
  onSymbolMeasured?: (symbol: symbol) => void,
  onPromiseMeasured?: (promise: SandboxPromise) => void
): DataMeasurement {
  const seenSymbols = retainCode ? new NativeMeasurementSet<symbol>() : new Set<symbol>();
  let usage = 0;
  let projectedCharges: Map<object, number> | undefined;
  const markSeen = (value: object): void => {
    seen.add(value);
    const projected = projectedCharges?.get(value);
    if (projected !== undefined) {
      usage -= projected;
      projectedCharges!.delete(value);
    }
  };
  const projectedPrimitives: Array<{ target: object; values: readonly unknown[]; depth: number }> = [];
  let pendingArguments: Array<{ state: Pick<DeferredArgumentsData, "read">; units: number | undefined; depth: number }> | undefined;
  let pendingFunctions: Array<DeferredFunctionData | undefined> | undefined;
  let pendingFunctionDepths: number[] | undefined;
  type WeakContribution = { value: unknown; depth: number };
  let waiting: Map<object | symbol, WeakContribution[]> | undefined;
  let ready: WeakContribution[] | undefined;

  // Reuse private frames within this measurement. Recursive visits own only
  // the segment above their entry count; completed frames release guest roots.
  let pending: DataContinuation[] | undefined;
  let pendingCount = 0;
  const appendContinuation = (values: readonly unknown[] | undefined, depth: number, capture?: CaptureBuffer, proxy?: { handler: SandboxValue }, host?: SandboxObject, closure?: SandboxClosure, collection?: Generator<unknown, void>, object?: ObjectDataContinuation): void => {
    const frames = pending ??= nativeDataArraySetPrototype([], null) as DataContinuation[];
    let frame = frames[pendingCount];
    if (frame === undefined) {
      frame = { values, index: 1, depth, capture, proxy, host, closure, collection, object };
      nativeDataArrayAppend(frames, frame);
    } else {
      frame.values = values;
      frame.index = 1;
      frame.depth = depth;
      frame.capture = capture;
      frame.proxy = proxy;
      frame.host = host;
      frame.closure = closure;
      frame.collection = collection;
      frame.object = object;
    }
    pendingCount++;
  };

  // Suspend each live property/entry iterator while its descendant is walked.
  // Retained callbacks can change later descriptors or append collection entries.
  function* collectionReferences(value: SandboxMap | SandboxSet): Generator<unknown, void> {
    const properties = getCollectionProperties(value);
    for (const key of Reflect.ownKeys(properties)) {
      const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
      usage += 1 + (typeof key === "string" ? key.length : 0);
      if (typeof key === "symbol") yield key;
      if ("value" in descriptor) yield descriptor.value;
      else for (const closure of retainedAccessorClosures(descriptor)) yield closure;
    }
    if (isSandboxMap(value)) {
      usage += value.entries.size;
      for (const [key, entry] of value.entries) {
        yield key;
        yield entry;
      }
    } else {
      usage += value.values.size;
      for (const entry of value.values) yield entry;
    }
  }

  let captures: CaptureBuffer | undefined;
  let freeCaptures: Array<CaptureBuffer | undefined> | undefined;
  let freeCaptureCount = 0;
  const releaseCaptures = (buffer: CaptureBuffer): void => {
    // A wide leaf must not lend its backing storage to a small parent frame
    // that remains pending through deeper walks. Drop large buffers instead.
    if (buffer.values.length > MAX_REUSABLE_CAPTURE_LENGTH) return;
    // No guest roots survive in an available buffer. Pending continuation
    // frames keep exclusive ownership until all their captures are visited.
    // Keep backing storage while clearing every used slot. Truncating native
    // arrays to zero would allocate that storage again on the next append.
    while (buffer.length > 0) buffer.values[--buffer.length] = undefined;
    freeCaptures ??= nativeDataArraySetPrototype([], null) as Array<CaptureBuffer | undefined>;
    freeCaptures[freeCaptureCount++] = buffer;
  };
  const appendCapture = (buffer: CaptureBuffer | undefined, value: SandboxValue): CaptureBuffer => {
    if (buffer === undefined) {
      if (freeCaptureCount > 0) {
        buffer = freeCaptures![--freeCaptureCount]!;
        freeCaptures![freeCaptureCount] = undefined;
      } else buffer = { values: nativeDataArraySetPrototype([], null), length: 0 };
    }
    // Both vectors have null prototypes and are private: indexed writes cannot
    // invoke inherited setters or replaced native array methods.
    buffer.values[buffer.length++] = value;
    return buffer;
  };
  // Native scope collectors repeatedly append the same small set of ancestor
  // roots. Remember only confirmed positive membership in this walk; unvisited
  // captures must keep their ordering and exclusive pending snapshots.
  // Sixteen slots cover deeper module scope chains. Direct comparisons avoid
  // another visited-registry lookup when an ancestor is still in these slots.
  let firstSeenCapture: object | undefined;
  let secondSeenCapture: object | undefined;
  let thirdSeenCapture: object | undefined;
  let fourthSeenCapture: object | undefined;
  let fifthSeenCapture: object | undefined;
  let sixthSeenCapture: object | undefined;
  let seventhSeenCapture: object | undefined;
  let eighthSeenCapture: object | undefined;
  let ninthSeenCapture: object | undefined;
  let tenthSeenCapture: object | undefined;
  let eleventhSeenCapture: object | undefined;
  let twelfthSeenCapture: object | undefined;
  let thirteenthSeenCapture: object | undefined;
  let fourteenthSeenCapture: object | undefined;
  let fifteenthSeenCapture: object | undefined;
  let sixteenthSeenCapture: object | undefined;
  const appendNativeCapture = (value: SandboxValue): void => {
    // Omitting an already visited object is equivalent to visit's first check.
    // Primitive charges and all provider/metadata reads remain observable.
    if (value === undefined) return;
    if (typeof value === "object" && value !== null) {
      if (value === firstSeenCapture || value === secondSeenCapture ||
          value === thirdSeenCapture || value === fourthSeenCapture ||
          value === fifthSeenCapture || value === sixthSeenCapture ||
          value === seventhSeenCapture || value === eighthSeenCapture ||
          value === ninthSeenCapture || value === tenthSeenCapture ||
          value === eleventhSeenCapture || value === twelfthSeenCapture ||
          value === thirteenthSeenCapture || value === fourteenthSeenCapture ||
          value === fifteenthSeenCapture || value === sixteenthSeenCapture) return;
      if (seen.has(value)) {
        sixteenthSeenCapture = fifteenthSeenCapture;
        fifteenthSeenCapture = fourteenthSeenCapture;
        fourteenthSeenCapture = thirteenthSeenCapture;
        thirteenthSeenCapture = twelfthSeenCapture;
        twelfthSeenCapture = eleventhSeenCapture;
        eleventhSeenCapture = tenthSeenCapture;
        tenthSeenCapture = ninthSeenCapture;
        ninthSeenCapture = eighthSeenCapture;
        eighthSeenCapture = seventhSeenCapture;
        seventhSeenCapture = sixthSeenCapture;
        sixthSeenCapture = fifthSeenCapture;
        fifthSeenCapture = fourthSeenCapture;
        fourthSeenCapture = thirdSeenCapture;
        thirdSeenCapture = secondSeenCapture;
        secondSeenCapture = firstSeenCapture;
        firstSeenCapture = value;
        return;
      }
    }
    captures = appendCapture(captures, value);
  };
  const collector = createMeasurementCollector(appendNativeCapture);

  // Read the collector only after the closure's properties have been visited:
  // those descendants can replace it or change its retained values.
  const collectClosureCaptures = (closure: SandboxClosure, depth: number): CaptureBuffer | undefined => {
    if (options.ignoreClosureCaptures) return;
    const collect = readIndexedClosureCaptures(closure);
    const realm = realmScopeIntrinsics.has(getIntrinsicIdentity(closure) ?? "") ? functionRealms.get(closure) : undefined;
    const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
    if (collect !== undefined || owner !== undefined) {
      let roots: CaptureBuffer | undefined;
      try {
        collect?.(collector.append);
        if (owner !== undefined) {
          for (const root of owner.scope.retainedDataRoots()) collector.append(root);
          collector.append(getRealmGlobalObject(owner.budget));
        }
        roots = captures;
        return roots;
      } finally {
        if (roots === undefined && captures !== undefined) releaseCaptures(captures);
        captures = undefined;
      }
    }
    const roots = closure[sandboxRetainedValues]?.();
    if (roots !== undefined && roots !== null)
      for (const root of roots) visit(root, depth + 1);
  };

  // Keep this classification block small enough to optimize independently.
  // Every membership/state read remains fresh and in its original visit order.
  const visitTemporalIntl = (value: object, depth: number): void => {
    if (isSandboxTemporalInstant(value)) visit(temporalInstantEpoch(value), depth + 1);
    if (isSandboxTemporalDuration(value)) usage += temporalDurationFieldNames.length * 8;
    if (isSandboxTemporalPlainTime(value)) usage += temporalPlainTimeFieldNames.length * 8;
    if (isSandboxTemporalPlainDateTime(value)) usage += temporalPlainDateTimeNumericFields.length * 8 + temporalPlainDateTimeFields(value).calendar.length;
    if (isSandboxTemporalPlainDate(value)) usage += temporalPlainDateNumericFields.length * 8 + temporalPlainDateFields(value).calendar.length;
    if (isSandboxTemporalPlainMonthDay(value)) usage += temporalPlainDateNumericFields.length * 8 + temporalPlainMonthDayFields(value).calendar.length;
    if (isSandboxTemporalPlainYearMonth(value)) usage += temporalPlainDateNumericFields.length * 8 + temporalPlainYearMonthFields(value).calendar.length;
    if (isSandboxTemporalZonedDateTime(value)) {
      const fields = temporalZonedDateTimeFields(value);
      visit(fields.epochNanoseconds, depth + 1);
      usage += fields.timeZone.length + fields.calendar.length;
    }
    if (isSandboxLocale(value)) usage += localeTag(value).length;
    if (isSandboxListFormat(value)) visit(listFormatState(value).options, depth + 1);
    if (isSandboxRelativeTimeFormat(value)) visit(relativeTimeFormatState(value).options, depth + 1);
    if (isSandboxDisplayNames(value)) visit(displayNamesState(value).options, depth + 1);
    if (isSandboxPluralRules(value)) visit(pluralRulesState(value).options, depth + 1);
    if (isSandboxDurationFormat(value)) {
      const state = durationFormatState(value);
      visit(state.settings, depth + 1);
      visit(state.options, depth + 1);
    }
    if (isSandboxNumberFormat(value)) {
      const state = numberFormatState(value);
      visit(state.options, depth + 1);
      visit(state.format, depth + 1);
    }
    if (isSandboxDateTimeFormat(value)) {
      const state = dateTimeFormatState(value);
      visit(state.options, depth + 1);
      visit(state.requestedOptions, depth + 1);
      visit(state.format, depth + 1);
    }
    if (isSandboxCollator(value)) {
      const state = collatorState(value);
      visit(state.options, depth + 1);
      visit(state.compare, depth + 1);
    }
  };

  const captureObjectReferences = (value: object): readonly unknown[] | undefined => {
    // The caller owns `captures` until these references have been visited.
    // Capture values before any retained callback can mutate later properties.
    // Plain transport records do not charge hidden fields. Preserve proxy trap
    // ordering, including managed-state changes during descriptor capture.
    const tracked = trackedPropertySymbols(value) !== undefined;
    const proxyKeys = !tracked && nodeTypes.isProxy(value) ? Object.getOwnPropertyNames(value) : undefined;
    // Native map/species hooks must not expose or replace proxy snapshots.
    const proxyDescriptors: Array<PropertyDescriptor | undefined> | undefined = proxyKeys === undefined
      ? undefined : nativeDataArraySetPrototype([], null);
    if (proxyKeys !== undefined) {
      const length = proxyKeys.length;
      for (let index = 0; index < length; index++)
        nativeDataArrayAppend(proxyDescriptors!, index in proxyKeys
          ? Object.getOwnPropertyDescriptor(value, proxyKeys[index]!) : undefined);
    }
    const includeNonEnumerable = isSandboxDate(value) || isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) || isSandboxDataView(value) || sandboxErrorTypes.has(value) || hasManagedDescriptors(value);
    const metadata = hostFunctionMetadata.get(value);
    if (tracked && metadata === undefined) {
      const projection = trackedPropertyStringData(value, includeNonEnumerable);
      if (projection !== undefined) {
        usage += projection.units;
        return projection.references;
      }
    }
    const trackedDescriptors = tracked ? trackedPropertyDataDescriptors(value) : undefined;
    const keys = trackedDescriptors === undefined ? proxyKeys ?? (includeNonEnumerable ? Object.getOwnPropertyNames(value) : Object.keys(value)) : undefined;
    try {
      for (let index = 0; index < (trackedDescriptors?.length ?? keys!.length); index++) {
        const key = trackedDescriptors === undefined ? keys![index]! : trackedDescriptors[index]![0];
        // Metadata providers may edit later fields. Keep the captured key order,
        // but refresh descriptors when a provider invalidates the owned table.
        const descriptor = trackedDescriptors === undefined ||
          (metadata !== undefined && trackedPropertyDataDescriptors(value) !== trackedDescriptors) ? (proxyDescriptors === undefined
          ? Object.getOwnPropertyDescriptor(value,key) : proxyDescriptors[index]) : trackedDescriptors[index]![1];
        if (descriptor === undefined) continue;
        if (!descriptor.enumerable && !includeNonEnumerable) continue;
        const initial = metadata?.get(key);
        if (initial !== undefined && "value" in descriptor && Object.is(initial.value, descriptor.value) &&
            initial.enumerable === descriptor.enumerable && initial.configurable === descriptor.configurable &&
            initial.writable === descriptor.writable) continue;
        usage += 1 + key.length;
        if ("value" in descriptor) {
          const data = descriptor.value;
          // String leaves can be charged during capture. Inert primitives retain
          // no graph edges; only references and observable primitives need a visit.
          if (typeof data === "string") usage += data.length;
          else if (typeof data === "bigint" || typeof data === "symbol" ||
              (typeof data === "object" && data !== null)) appendNativeCapture(data);
        }
        else for (const closure of retainedAccessorClosures(descriptor)) appendNativeCapture(closure);
      }
      return captures?.values;
    } catch (error) {
      if (captures !== undefined) releaseCaptures(captures);
      captures = undefined;
      throw error;
    }
  };

  function* dataViewReferences(value: DataView): Generator<unknown, void> {
    // Buffer descendants can change the view's properties before capture.
    yield dataViewBuffer(value);
    const references = captureObjectReferences(value);
    const roots = captures;
    captures = undefined;
    try {
      for (let index = 0; index < (roots?.length ?? references?.length ?? 0); index++) yield references![index];
    } finally {
      if (roots !== undefined) releaseCaptures(roots);
    }
  }

  function* typedArrayReferences(value: NumericTypedArray): Generator<unknown, void> {
    yield typedArrayStorage(value).buffer;
    for (const [key, descriptor] of typedArrayProperties(value)) {
      // Symbol properties were captured by the common object traversal.
      if (typeof key !== "string") continue;
      usage += 1 + key.length;
      if ("value" in descriptor) yield descriptor.value;
      else for (const closure of retainedAccessorClosures(descriptor)) yield closure;
    }
  }

  function* boxedReferences(value: object): Generator<unknown, void> {
    const primitive = boxedValue(value);
    if (typeof primitive === "symbol") yield primitive;
    else usage += typeof primitive === "string" ? primitive.length : 8;
    const prototype = getSandboxPrototype(value);
    if (prototype !== null) yield prototype;
    for (const [key, descriptor] of boxedDataProperties(value)) {
      usage += key.length + 1;
      if ("value" in descriptor) yield descriptor.value;
      else for (const closure of retainedAccessorClosures(descriptor)) yield closure;
    }
  }

  function* promiseReferences(value: SandboxPromise): Generator<unknown, void> {
    const asyncOwner = asyncFunctionResultOwners.get(value);
    if (asyncOwner !== undefined) yield asyncOwner;
    const importGroup = promiseImportGroups.get(value);
    if (importGroup !== undefined) yield importGroup;
    const atomicWait = atomicWaitStates.get(value);
    if (atomicWait !== undefined) {
      usage += 4;
      yield atomicWait.view;
    }
    const generatorOwner = asyncGeneratorRequestOwners.get(value);
    if (generatorOwner !== undefined) yield generatorOwner;
    const invocation = hostCallInvocations.get(value);
    if (invocation !== undefined) {
      yield invocation.capability;
      yield invocation.output;
      yield invocation.args;
      yield invocation.promiseProperties;
      for (const frame of invocation.nested ?? []) {
        yield frame.source;
        yield "status" in frame ? frame.value : frame.execution;
      }
      for (const callback of invocation.callbacks)
        if (callback !== undefined) yield "pending" in callback ? callback.pending : callback.value;
    }
    const settlement = promiseStates.get(value);
    if (settlement !== undefined && settlement.status !== "pending" && settlement.value !== undefined) yield settlement.value;
    const importedSnapshot = importedPromiseSnapshots.get(value);
    if (importedSnapshot?.ok) yield importedSnapshot.state.value;
    const importedProperties = importedPromisePropertySnapshots.get(value);
    if (importedProperties !== undefined) yield importedProperties;
    const continuation = promiseContinuations.get(value);
    if (continuation?.kind === "capability" && continuation.resolution !== undefined) {
      yield continuation.resolution.value;
      yield continuation.resolution.frame as unknown as SandboxValue;
    }
    else if (continuation?.kind === "reaction") {
      yield continuation.settlement?.value;
      if (continuation.call !== undefined) {
        yield continuation.call.callee; yield continuation.call.thisValue;
        yield continuation.call.args; yield continuation.call.frame;
        yield continuation.call.consumer; yield continuation.call.property;
        yield continuation.call.proxyTarget; yield continuation.call.newTarget;
        yield continuation.call.constructThis; yield continuation.call.construction;
        yield continuation.call.sourceReference;
      }
      yield continuation.source;
      yield continuation.onFulfilled;
      yield continuation.onRejected;
      const close = continuation.iterator?.close;
      yield continuation.iterator?.lookup;
      if (close !== undefined) {
        if (!("kind" in close)) yield close.retainedValue;
        else {
          let iterator = close;
          while (iterator.kind === "async-from-sync") iterator = iterator.inner;
          if (iterator.kind !== "unsupported") yield iterator.value;
          if (iterator.kind === "guest") yield iterator.next;
        }
      }
      if (continuation.capability !== undefined) {
        yield continuation.capability.promise;
        yield continuation.capability.resolve;
        yield continuation.capability.reject;
      }
      if (continuation.aggregate !== undefined) yield continuation.aggregate;
    }
    for (const reaction of promiseReactionResults.get(value) ?? []) yield reaction;
    for (const producer of promiseProducers.get(value) ?? []) yield producer;
    for (const key of Reflect.ownKeys(getPromiseProperties(value))) {
      const descriptor = Object.getOwnPropertyDescriptor(getPromiseProperties(value), key)!;
      usage += typeof key === "string" ? key.length + 1 : 1;
      if (typeof key === "symbol") yield key;
      if ("value" in descriptor) yield descriptor.value;
      else for (const closure of retainedAccessorClosures(descriptor)) yield closure;
    }
  }

  function* regexReferences(value: SandboxRegex, lastIndex: SandboxValue): Generator<unknown, void> {
    yield lastIndex;
    for (const key of Reflect.ownKeys(getRegexProperties(value))) {
      if (key === "lastIndex") continue;
      const descriptor = Object.getOwnPropertyDescriptor(getRegexProperties(value), key)!;
      usage += 1 + (typeof key === "string" ? key.length : 0);
      if (typeof key === "symbol") yield key;
      if ("value" in descriptor) yield descriptor.value;
      else for (const closure of retainedAccessorClosures(descriptor)) yield closure;
    }
  }

  const visit = (value: unknown, depth = 0): void => {
    // Keep ordered record/array descendants off the native call stack.
    const floor = pendingCount;
    let resumed: ObjectDataContinuation | undefined;
    walk: while (true) {
      entry: {
        let arrayLength: number | undefined;
        let arrayData: ReturnType<typeof trackedArrayElementData>;
        let arrayDescriptors: Array<readonly [string, PropertyDescriptor]> | undefined;
        let arrayElements: CaptureBuffer | undefined;
        prepare: {
          if (resumed !== undefined) {
            ({value, arrayLength, arrayData, arrayDescriptors, arrayElements} = resumed);
            resumed = undefined;
            break prepare;
          }
          if (options.excludedValues?.has(value)) break entry;
          if (typeof value === "bigint") {
            usage += value.toString(16).length;
            break entry;
          }
          if (typeof value === "symbol") {
            if (!seenSymbols.has(value)) {
              seenSymbols.add(value);
              usage += 1 + (value.description?.length ?? 0);
              onSymbolMeasured?.(value);
              const unlocked = waiting?.get(value);
              if (unlocked !== undefined) {
                ready ??= [];
                for (const contribution of unlocked) ready.push(contribution);
                waiting!.delete(value);
              }
            }
            break entry;
          }
          if (typeof value === "string") {
            usage += value.length;
            break entry;
          }
          if (typeof value !== "object" || value === null) break entry;
          if (seen.has(value)) break entry;
          const hostInput = hostInputStates.get(value);
          if (hostInput !== undefined) {
            markSeen(value);
            const input = value as HostInputProgress;
            visit(input.copied, depth + 1);
            visit(input.previous, depth + 1);
            for (const guest of hostInput.seen.values()) visit(guest, depth + 1);
            for (const symbol of hostInput.symbols ?? []) visit(symbol, depth + 1);
            for (const [, guest] of input.copies) visit(guest, depth + 1);
            for (const frame of input.frames) {
              visit(frame.copy, depth + 1);
              visit(frame.scalar, depth + 1);
              visit(frame.result, depth + 1);
              visit(frame.regex, depth + 1);
              visit(frame.keys, depth + 1);
              for (const property of frame.properties ?? []) visit(property.key, depth + 1);
            }
            break entry;
          }
          const intrinsicRoot = intrinsicDataRoots.get(value);
          if (intrinsicRoot !== undefined) {
            markSeen(value);
            if (seen.has(intrinsicRoot.target)) break entry;
            projectedPrimitives.push({ ...intrinsicRoot, depth });
            // Traverse references now, so another projection can expose an owner
            // before its otherwise duplicated primitive property data is charged.
            for (const item of intrinsicRoot.values)
              if ((typeof item === "object" && item !== null) || typeof item === "symbol") visit(item, depth);
            break entry;
          }
          const bindingRoot = readScopeAccountingRoot(value);
          if (bindingRoot !== undefined) {
            markSeen(value);
            if (bindingRoot.arguments !== undefined) {
              const state = bindingRoot.arguments;
              const current = state.read();
              if (current !== undefined) { value = current; continue walk; }
              assertSandboxDataDepth(depth);
              const snapshot = state.capture()!;
              const includeIterator = !internalSymbols.has(snapshot.iterator);
              const includeBrand = !internalSymbols.has(sandboxArgumentsBrand);
              const units = snapshot.units + (includeIterator ? 1 : 0) + (includeBrand ? 1 : 0);
              usage += units;
              pendingArguments ??= nativeDataArraySetPrototype([], null);
              nativeDataArrayAppend(pendingArguments, { state, units, depth });
              if (includeIterator) {
                visit(snapshot.iterator, depth + 1);
                visit(snapshot.iteratorValue, depth + 1);
              }
              if (includeBrand) visit(sandboxArgumentsBrand, depth + 1);
              const references = snapshot.references;
              if (references.length === 0) break entry;
              if (references.length > 1) appendContinuation(references, depth + 1);
              value = references[0];
              depth++;
              continue walk;
            }
            if (bindingRoot.deferred !== undefined) {
              const deferred = bindingRoot.deferred;
              // An owned pending function uses its root as the charge identity.
              // This first root visit already marked it; charge before following
              // a materialized carrier, whose alias must not charge it again.
              const rootOwnsCharge = deferred.chargeIdentity === value;
              if (rootOwnsCharge) usage++;
              const current = deferred.read();
              if (current !== undefined) {
                value = current;
                continue walk;
              }
              assertSandboxDataDepth(depth);
              if (!rootOwnsCharge && !seen.has(deferred.chargeIdentity)) {
                markSeen(deferred.chargeIdentity);
                usage++;
              }
              // Private parallel vectors retain each original depth without
              // allocating a wrapper for every pending function on every walk.
              if (pendingFunctions === undefined) {
                pendingFunctions = nativeDataArraySetPrototype([], null);
                pendingFunctionDepths = nativeDataArraySetPrototype([], null);
              }
              const pendingIndex = pendingFunctions!.length;
              pendingFunctions![pendingIndex] = deferred;
              pendingFunctionDepths![pendingIndex] = depth;
              if (options.ignoreClosures || options.ignoreClosureCaptures) break entry;
              let roots: CaptureBuffer | undefined;
              try {
                deferred.collect(collector.append);
                roots = captures;
              } finally {
                if (roots === undefined && captures !== undefined) releaseCaptures(captures);
                captures = undefined;
              }
              // An earlier native scope provider can force this binding. Measure
              // the new carrier, including construction-hook state, immediately.
              const materialized = deferred.read();
              if (materialized !== undefined) {
                visit(materialized, depth);
              }
              if (roots !== undefined && roots.length > 0) {
                value = roots.values[0];
                if (roots.length > 1) appendContinuation(roots.values, depth + 1, roots);
                else releaseCaptures(roots);
                depth++;
                continue walk;
              }
              break entry;
            }
            if (bindingRoot.properties !== undefined) {
              const state = bindingRoot.properties;
              const current = state.read();
              // Preserve the existence check and fresh second table observation.
              if (current !== undefined) { value = state.read(); continue walk; }
              assertSandboxDataDepth(depth);
              const units = state.units;
              usage += units;
              pendingArguments ??= nativeDataArraySetPrototype([], null);
              nativeDataArrayAppend(pendingArguments, { state, units, depth });
              break entry;
            }
            if (bindingRoot.values === undefined) value = bindingRoot.value;
            else {
              const references = bindingRoot.values;
              if (references.length === 0) break entry;
              if (references.length > 1)
                appendContinuation(references, depth);
              value = references[0];
            }
            // Accounting projections add neither object units nor graph depth.
            continue walk;
          }
          const closureData = readFrozenClosureData(value);
          assertSandboxDataDepth(depth);
          markSeen(value);

          const unlocked = waiting?.get(value);
          if (unlocked !== undefined) {
            ready ??= [];
            for (const contribution of unlocked) ready.push(contribution);
            waiting!.delete(value);
          }

          const chargeIdentity = closureData?.chargeIdentity;
          if (chargeIdentity === undefined) usage++;
          else if (!seen.has(chargeIdentity)) {
            markSeen(chargeIdentity);
            usage++;
          }
          const moduleRoots = moduleNamespaceRetainedValues.get(value);
          if (moduleRoots !== undefined) {
            for (const key of Reflect.ownKeys(value)) { usage += 1; visit(key,depth + 1); }
            for (const root of moduleRoots()) visit(root,depth + 1);
            break entry;
          }
          const proxyState = guestProxyStates.get(value);
          const finalization = finalizationRegistryStates.get(value);
          if (finalization !== undefined) {
            visit(finalization.callback,depth + 1);
            usage += finalization.state.cells.size * 3;
            for (const cell of finalization.state.cells) visit(cell.heldValue,depth + 1);
          }
          if (proxyState !== undefined) {
            if (proxyState.target !== null) {
              value = proxyState.target;
              // Target callbacks can revoke the Proxy or replace its handler.
              // Delay both handler reads until the entire target has been visited.
              appendContinuation(undefined, depth + 1, undefined, proxyState);
              depth++;
              continue walk;
            }
            if (proxyState.handler !== null) {
              value = proxyState.handler;
              depth++;
              continue walk;
            }
            break entry;
          }
          if (dynamicSourceRecords.has(value)) {
            if (builtinSourceNames.has(value)) break entry;
            const source = value as DynamicSource;
            usage += source.body.length + source.nodes.size + (source.kind === "eval"
              ? 6 + source.context.privateNames.reduce((total, name) => total + name.length + 1, 0)
              : source.parameters.length);
            break entry;
          }
          const dynamicSource = dynamicValueSources.get(value);
          if (dynamicSource !== undefined) visit(dynamicSource, depth + 1);
          const weakState = weakCollectionStates.get(value);
          if (weakState !== undefined) {
            for (const reference of weakState.references) {
              const key = reference.deref();
              if (key === undefined) {
                weakState.references.delete(reference);
                continue;
              }
              const entry = weakState.entries.get(key);
              if (entry === undefined) continue;
              const contribution = { value: weakState.kind === "map" ? entry.value : undefined, depth: depth + 1 };
              if (typeof key === "symbol" ? seenSymbols.has(key) || Object.values(wellKnownSymbols).includes(key) : seen.has(key)) (ready ??= []).push(contribution);
              else {
                waiting ??= new Map();
                const pending = waiting.get(key);
                if (pending === undefined) waiting.set(key, [contribution]);
                else pending.push(contribution);
              }
            }
          }
          // Factory-created frozen closures cannot be arrays or host-object carriers.
          // Their closure branch never consumes stack snapshots; registered weak,
          // source, proxy and private roots are still reconciled normally.
          const knownClosure = closureData?.closure === true;
          const disposableState = knownClosure ? undefined : disposableStackStates.get(value);
          const disposableResources = disposableState === undefined ? undefined : [
            ...(disposableState.activeFrame === undefined ? [] : [[disposableState.activeFrame as unknown as SandboxValue]]),
            ...disposableState.resources.map(resource => [resource.method, resource.receiver, ...resource.args])];
          const asyncDisposableResources = !knownClosure
            ? asyncDisposableStackStates.get(value)?.resources.map(resource =>
                [resource.method, resource.receiver, ...resource.args])
            : undefined;
          arrayLength = !knownClosure && Array.isArray(value) ? value.length : undefined;
          const managedArray = arrayLength !== undefined && hasManagedDescriptors(value);
          arrayData = arrayLength !== undefined && !managedArray ? trackedArrayElementData(value) : undefined;
          if (arrayLength !== undefined && arrayData === undefined) {
            if (managedArray) arrayDescriptors = nativeDataArraySetPrototype([], null);
            const trackedDescriptors = trackedPropertyDataDescriptors(value);
            if (trackedDescriptors !== undefined) {
              for (let index = 0; index < trackedDescriptors.length; index++) {
                const entry = trackedDescriptors[index]!;
                const key = entry[0], descriptor = entry[1];
                if (key === "length") {
                  if (!managedArray) break;
                  continue;
                }
                if (arrayDescriptors !== undefined) nativeDataArrayAppend(arrayDescriptors, [key, descriptor]);
                else if ("value" in descriptor && typeof descriptor.value !== "number") arrayElements = appendCapture(arrayElements, descriptor.value);
              }
            } else if (!managedArray && nodeTypes.isProxy(value)) {
              // ownKeys traps can omit indices that descriptor lookup still exposes.
              for (let index = 0; index < arrayLength; index += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(value, index);
                if (descriptor !== undefined && "value" in descriptor) arrayElements = appendCapture(arrayElements, descriptor.value);
              }
            } else {
              let keys = managedArray ? Object.getOwnPropertyNames(value) : Object.keys(value);
              // Native index keys are unique and ascending. An index equal to
              // length - 1 at that ordinal proves every index is enumerable and own.
              const denseIndices = !managedArray &&
                (arrayLength === 0 || keys[arrayLength - 1] === String(arrayLength - 1));
              if (!managedArray && !denseIndices) keys = Object.getOwnPropertyNames(value);
              const keyCount = denseIndices ? arrayLength : keys.length;
              for (let index = 0; index < keyCount; index += 1) {
                const key = keys[index]!;
                // Native array indices precede length, its first non-index own key.
                // Proxy arrays use index lookup above; managed arrays retain all keys.
                if (key === "length") {
                  if (!managedArray) break;
                  continue;
                }
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (descriptor !== undefined) {
                  if (arrayDescriptors !== undefined) nativeDataArrayAppend(arrayDescriptors, [key, descriptor]);
                  else if ("value" in descriptor && typeof descriptor.value !== "number") arrayElements = appendCapture(arrayElements, descriptor.value);
                }
              }
            }
          }
          const privateSlots = privateElements.get(value);
          if (privateSlots !== undefined) {
            for (const [name, element] of privateSlots) {
              visit(name, depth + 1);
              if (element.kind === "accessor") {
                visit(element.get, depth + 1);
                visit(element.set, depth + 1);
              } else visit(element.value, depth + 1);
            }
          }
          if (knownClosure || !isGuestHostObject(value)) {
            const ownedSymbols: readonly symbol[] | undefined =
              closureData?.symbols ?? trackedPropertySymbols(value) ?? readSealedValueSymbols(value);
            let firstSymbol: symbol | undefined;
            let firstDescriptor: PropertyDescriptor | undefined;
            let descriptors: RetainedSymbolSnapshot | undefined;
            // Capture before visiting: retained callbacks can mutate later properties.
            // The common single-symbol case needs no snapshot vector. Keep its
            // descriptor in this visit's locals, including across recursive walks.
            if (ownedSymbols !== undefined) {
              for (let index = 0; index < ownedSymbols.length; index++) {
                const key = ownedSymbols[index]!;
                if (internalSymbols.has(key)) continue;
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (descriptor === undefined) continue;
                if (firstDescriptor === undefined) {
                  firstSymbol = key;
                  firstDescriptor = descriptor;
                } else {
                  descriptors ??= nativeDataArraySetPrototype([], null);
                  nativeDataArrayAppend(descriptors, key, descriptor);
                }
              }
            } else {
              const symbols = isNumericTypedArray(value)
                ? typedArraySymbolKeys(value)
                : Object.getOwnPropertySymbols(value);
              for (const key of symbols) {
                if (internalSymbols.has(key)) continue;
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (descriptor === undefined) continue;
                if (firstDescriptor === undefined) {
                  firstSymbol = key;
                  firstDescriptor = descriptor;
                } else {
                  descriptors ??= nativeDataArraySetPrototype([], null);
                  nativeDataArrayAppend(descriptors, key, descriptor);
                }
              }
            }
            if (firstDescriptor !== undefined) {
              usage += 1;
              visit(firstSymbol, depth + 1);
              if ("value" in firstDescriptor) visit(firstDescriptor.value, depth + 1);
              else for (const closure of retainedAccessorClosures(firstDescriptor)) visit(closure, depth + 1);
            }
            if (descriptors !== undefined)
              for (let index = 0; index < descriptors.length; index += 2) {
                const key = descriptors[index] as symbol;
                const descriptor = descriptors[index + 1] as PropertyDescriptor;
                usage += 1;
                visit(key, depth + 1);
                if ("value" in descriptor) visit(descriptor.value, depth + 1);
                else for (const closure of retainedAccessorClosures(descriptor)) visit(closure, depth + 1);
              }
          }
          if (knownClosure || isSandboxClosure(value)) {
            const closure = value as SandboxClosure;
            const prototype = getSandboxPrototype(closure);
            if (prototype !== null) visit(prototype, depth + 1);
            if (options.ignoreClosures) break entry;
            if (readClosureProperties(closure, closureData) !== undefined) {
              if (isIntrinsicFunction(closure)) {
                for (const [key, descriptor] of intrinsicFunctionDataDescriptors(readClosureProperties(closure, closureData)!)) {
                  usage += key.length + 1;
                  if ("value" in descriptor) visit(descriptor.value, depth + 1);
                  else for (const closure of retainedAccessorClosures(descriptor)) visit(closure, depth + 1);
                }
              } else if (depth < MAX_RECURSIVE_PROPERTY_DEPTH) {
                visit(readClosureProperties(closure, closureData), depth + 1);
              } else {
                appendContinuation(undefined, depth, undefined, undefined, undefined, closure);
                value = readClosureProperties(closure, closureData);
                depth++;
                continue walk;
              }
            }
            const roots = collectClosureCaptures(closure, depth);
            if (roots !== undefined && roots.length > 0) {
              value = roots.values[0];
              if (roots.length > 1) appendContinuation(roots.values, depth + 1, roots);
              else releaseCaptures(roots);
              depth++;
              continue walk;
            }
            break entry;
          }
          if (isSandboxBox(value)) {
            appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, boxedReferences(value));
            break entry;
          }
          const wrapperState = iteratorWrapperStates.get(value);
          if (disposableResources !== undefined) {
            usage += disposableResources.length;
            for (const resource of disposableResources) for (const retained of resource) visit(retained, depth + 1);
          }
          if (asyncDisposableResources !== undefined) {
            usage += asyncDisposableResources.length;
            for (const resource of asyncDisposableResources) for (const retained of resource) visit(retained, depth + 1);
          }
          if (wrapperState !== undefined) {
            visit(wrapperState.iterator, depth + 1);
            visit(wrapperState.next, depth + 1);
          }
          const helperState = iteratorHelperStates.get(value);
          if (helperState !== undefined) {
            visit(helperState.creator,depth+1);
            if(helperState.batch!==undefined){visit(helperState.batch.buffer,depth+1);visit(helperState.batch.creator,depth+1);}
            if (helperState.joint !== undefined) {
              for (const record of helperState.joint.cursors) {
                usage += 1;
                if (record !== null) {
                  visit(record.iterator, depth + 1);
                  visit(record.next, depth + 1);
                }
              }
              visit(helperState.joint.padding, depth + 1);
              visit(helperState.joint.arrayPrototype, depth + 1);
              if (helperState.joint.keys !== undefined) visit(helperState.joint.keys, depth + 1);
            }
            for (const input of helperState.iterables ?? []) {
              usage += 1;
              visit(input.iterable, depth + 1);
              visit(input.open, depth + 1);
            }
            for (const record of [helperState.outer, helperState.inner]) {
              if (record !== undefined) {
                visit(record.iterator, depth + 1);
                visit(record.next, depth + 1);
              }
            }
            visit(helperState.callback, depth + 1);
          }
          if (isSandboxDate(value)) usage += 8;
          visitTemporalIntl(value, depth);
          if (isGuestHostObject(value)) {
            usage += measureHostObjectData(value);
            appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, hostObjectMethodRoots(value));
            const root = hostObjectGuestRoot(value);
            if (root !== undefined) {
              // Read the link after every expando descendant: a collector can
              // install, replace or clear it, including when initially absent.
              if (!options.ignoreHostObjectPrototypes)
                appendContinuation(undefined, depth + 1, undefined, undefined, value);
              value = root;
              depth++;
              continue walk;
            }
            const prototype = options.ignoreHostObjectPrototypes ? undefined : hostObjectPrototypeRoot(value);
            if (prototype !== undefined) {
              value = prototype;
              depth++;
              continue walk;
            }
            break entry;
          }
          const prototype = getSandboxPrototype(value);
          if (prototype !== null) {
            if (depth < MAX_RECURSIVE_PROPERTY_DEPTH) visit(prototype, depth + 1);
            else {
              // Arrays keep their early element snapshot; ordinary properties
              // are captured only after all prototype descendants are visited.
              appendContinuation(undefined, depth, undefined, undefined, undefined, undefined, undefined,
                {value, arrayLength, arrayData, arrayDescriptors, arrayElements});
              value = prototype;
              depth++;
              continue walk;
            }
          }
        }
        if (typeof value !== "object" || value === null) break entry;
        if (isSandboxArrayBuffer(value)) {
          usage += arrayBufferLength(value);
        }
        if (isSandboxSharedArrayBuffer(value)) {
          const storage = sharedArrayBufferStorage(value);
          if (!seen.has(storage.block)) {
            markSeen(storage.block);
            usage += storage.byteLength;
          }
        }
        if (isSandboxDataView(value) || isNumericTypedArray(value)) {
          const references = isSandboxDataView(value) ? dataViewReferences(value) : typedArrayReferences(value);
          const first = nextDataCollection(references);
          appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, references);
          value = first.value;
          depth++;
          continue walk;
        }
        if (arrayLength !== undefined) {
          usage += arrayLength;
          if (arrayData !== undefined) {
            usage += arrayData.units;
            const references = arrayData.references;
            if (references.length === 0) break entry;
            if (references.length > 1) appendContinuation(references, depth + 1);
            value = references[0];
            depth++;
            continue walk;
          }
          let retained = arrayElements;
          if (arrayDescriptors !== undefined) {
            for (let index = 0; index < arrayDescriptors.length; index++) {
              const entry = arrayDescriptors[index]!;
              const key = entry[0], descriptor = entry[1];
              usage += key.length + 1;
              if ("value" in descriptor) retained = appendCapture(retained, descriptor.value);
              else for (const closure of retainedAccessorClosures(descriptor)) retained = appendCapture(retained, closure);
            }
          }
          // Early element snapshots remain exclusively owned while prototype,
          // symbol and private-slot callbacks collect their own captures.
          // Continuations release bounded buffers after the final array sibling.
          if (retained === undefined || retained.length === 0) break entry;
          value = retained.values[0];
          if (retained.length > 1)
            appendContinuation(retained.values, depth + 1, retained);
          else releaseCaptures(retained);
          depth++;
          continue walk;
        }
        if (isSandboxMap(value) || isSandboxSet(value)) {
          appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, collectionReferences(value));
          break entry;
        }
        if (isSandboxArrayIterator(value)) visit(arrayIteratorState(value).source, depth + 1);
        if (isSandboxStringIterator(value)) visit(stringIteratorState(value).input, depth + 1);
        if (isSandboxSegmenter(value)) visit(segmenterState(value).options, depth + 1);
        if (isSandboxSegments(value)) {
          const state = segmentState(value);
          visit(state.segmenter, depth + 1);
          visit(state.input, depth + 1);
        }
        if (isSandboxRegExpIterator(value)) {
          const state = regexpIteratorState(value);
          visit(state.matcher, depth + 1);
          visit(state.input, depth + 1);
          for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
            usage += key.length + 1;
            if ("value" in descriptor) visit(descriptor.value, depth + 1);
            else for (const closure of retainedAccessorClosures(descriptor)) visit(closure, depth + 1);
          }
          break entry;
        }
        if (isSandboxCollectionIterator(value)) {
          visit(collectionIteratorState(value).collection, depth + 1);
          for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
            usage += key.length + 1;
            if ("value" in descriptor) visit(descriptor.value, depth + 1);
            else for (const closure of retainedAccessorClosures(descriptor)) visit(closure, depth + 1);
          }
          break entry;
        }
        if (isSandboxGenerator(value)) {
          const origin = getGeneratorOrigin(value);
          visit(getGeneratorSourceReference(value), depth + 1);
          visit(origin?.resultPrototype, depth + 1);
          if (origin !== undefined) {
            if (origin.returnResolution !== undefined && "value" in origin.returnResolution) {
              visit(origin.returnResolution.value, depth + 1);
              visit(origin.returnResolution.lookup?.value, depth + 1);
            }
            else {
              visit(origin.returnResolution?.resolve, depth + 1);
              visit(origin.returnResolution?.frame, depth + 1);
            }
            visit(origin.syncFrame?.stack, depth + 1);
            visit(origin.syncFrame?.callee, depth + 1);
            visit(origin.syncFrame?.parameters?.args, depth + 1);
            visit(origin.syncFrame?.parameters?.rest, depth + 1);
            for (const root of (origin.suspendedScope ?? origin.scope).retainedDataRoots()) visit(root, depth + 1);
            for (const scope of origin.blockScopes?.values() ?? [])
              for (const root of scope.retainedDataRoots()) visit(root, depth + 1);
            if (value.state === "suspended") {
              for (const completion of origin.finallyCompletions?.values() ?? []) visit(completion.value, depth + 1);
              for (const completion of origin.statementCompletions?.values() ?? []) visit(completion.value, depth + 1);
              if (origin.completedNode !== undefined) {
                const {result, reference} = origin.completedNode;
                visit(result.value, depth + 1);
                visit(result.tailCall?.callee, depth + 1);
                visit(result.tailCall?.thisValue, depth + 1);
                visit(result.tailCall?.args, depth + 1);
                visit(result.tailCall?.constructThis, depth + 1);
                visit(result.tailCall?.construction, depth + 1);
                visit(result.tailCall?.sourceReference, depth + 1);
                if (reference?.kind === "object") visit(reference.object, depth + 1);
                const scope = reference?.kind === "binding" ? reference.scope : reference?.kind === "object" ? reference.globalEnvironment : undefined;
                for (const root of scope?.retainedDataRoots() ?? []) visit(root, depth + 1);
              }
              visit(origin.joinedAwait, depth + 1);
              for (const expression of origin.expressionStates?.values() ?? []) {
                if (expression.kind === "iterator-acquire" || expression.kind === "object") visit(expression.lookup?.value, depth + 1);
                if (expression.kind === "for-in") visit(expression.traversal, depth + 1);
                if (expression.kind === "regex-literal") visit(expression.parser, depth + 1);
                if ("conversion" in expression && expression.conversion !== undefined) {
                  visit(expression.conversion.hook, depth + 1);
                  visit(expression.conversion.property, depth + 1);
                }
                if ("unscopables" in expression) visit(expression.unscopables, depth + 1);
                if ("globalEnvironment" in expression) for (const root of expression.globalEnvironment?.retainedDataRoots() ?? []) visit(root, depth + 1);
                if ("left" in expression) visit(expression.left, depth + 1);
                if ("right" in expression) visit(expression.right, depth + 1);
                if ("parent" in expression) visit(expression.parent, depth + 1);
                if ("prototypeParent" in expression) visit(expression.prototypeParent, depth + 1);
                if ("classValue" in expression) visit(expression.classValue, depth + 1);
                if ("initializerScope" in expression) for (const root of expression.initializerScope?.retainedDataRoots() ?? []) visit(root, depth + 1);
                if ("privateScope" in expression) for (const root of expression.privateScope?.retainedDataRoots() ?? []) visit(root, depth + 1);
                if ("keys" in expression) for (const key of expression.keys) visit(key, depth + 1);
                if ("excludedKeys" in expression) for (const key of expression.excludedKeys) visit(key, depth + 1);
                if ("value" in expression) visit(expression.value, depth + 1);
                if ("values" in expression) visit(expression.values, depth + 1);
                if ("current" in expression) visit(expression.current, depth + 1);
                if ("source" in expression) visit(expression.source, depth + 1);
                if (expression.kind === "dynamic-import") {
                  visit(expression.options, depth + 1);
                  visit(expression.specifier, depth + 1);
                  visit(expression.attributes, depth + 1);
                  visit(expression.capability?.promise, depth + 1);
                  visit(expression.capability?.resolve, depth + 1);
                  visit(expression.capability?.reject, depth + 1);
                }
                if ("object" in expression) visit(expression.object, depth + 1);
                if ("property" in expression) visit(expression.property, depth + 1);
                if ("key" in expression) visit(expression.key, depth + 1);
                if ("referenceObject" in expression) visit(expression.referenceObject, depth + 1);
                if ("referenceKey" in expression) visit(expression.referenceKey, depth + 1);
                if ("superReceiver" in expression) visit(expression.superReceiver, depth + 1);
                if ("prefix" in expression) visit(expression.prefix, depth + 1);
                if ("factory" in expression) visit(expression.factory, depth + 1);
                if ("iteratorObject" in expression) visit(expression.iteratorObject, depth + 1);
                if ("closeProperty" in expression) visit(expression.closeProperty, depth + 1);
                if ("readProperty" in expression) visit(expression.readProperty, depth + 1);
                if ("iteration" in expression) visit(expression.iteration, depth + 1);
                if ("callee" in expression) visit(expression.callee, depth + 1);
                if ("thisValue" in expression) visit(expression.thisValue, depth + 1);
                if ("args" in expression) visit(expression.args, depth + 1);
                if ("frame" in expression) visit(expression.frame, depth + 1);
                if ("awaited" in expression) visit(expression.awaited, depth + 1);
                if ("consumer" in expression) visit(expression.consumer, depth + 1);
                if ("constructThis" in expression) visit(expression.constructThis, depth + 1);
                if ("construction" in expression) visit(expression.construction, depth + 1);
                if ("sourceReference" in expression) visit(expression.sourceReference, depth + 1);
                if ((expression.kind === "declaration" || expression.kind === "update" || expression.kind === "unary" || expression.kind === "template" || expression.kind === "identifier-assignment" || expression.kind === "member-assignment" || expression.kind === "binary" || expression.kind === "iterator-acquire" || expression.kind === "for-in" || expression.kind === "for-of-iterator" || expression.kind === "yield-delegate" || expression.kind === "spread" || expression.kind === "object-spread" || expression.kind === "object-rest" || expression.kind === "array-pattern" || expression.kind === "object-pattern" || expression.kind === "object") && expression.call !== undefined) {
                  visit(expression.call.callee, depth + 1);
                  visit(expression.call.thisValue, depth + 1);
                  visit(expression.call.args, depth + 1);
                  visit(expression.call.frame, depth + 1);
                  visit(expression.call.consumer, depth + 1);
                  if ("property" in expression.call) visit(expression.call.property, depth + 1);
                  if ("newTarget" in expression.call) visit(expression.call.newTarget, depth + 1);
                  if ("constructThis" in expression.call) visit(expression.call.constructThis, depth + 1);
                  if ("construction" in expression.call) visit(expression.call.construction, depth + 1);
                  if ("sourceReference" in expression.call) visit(expression.call.sourceReference, depth + 1);
                  if ("proxyTarget" in expression.call) visit(expression.call.proxyTarget, depth + 1);
                }
                if ("target" in expression) visit(expression.target, depth + 1);
                if ("completion" in expression) visit(expression.completion?.value, depth + 1);
                if ("closeCompletion" in expression) visit(expression.closeCompletion?.value, depth + 1);
                if ("scope" in expression) for (const root of expression.scope.retainedDataRoots()) visit(root, depth + 1);
                if ("referenceScope" in expression)
                  for (const root of expression.referenceScope?.retainedDataRoots() ?? []) visit(root, depth + 1);
                if ("loopScope" in expression) {
                  for (const root of expression.loopScope.retainedDataRoots()) visit(root, depth + 1);
                  for (const root of expression.activeScope.retainedDataRoots()) visit(root, depth + 1);
                }
                if ("iterator" in expression) {
                  let iterator = "kind" in expression.iterator ? expression.iterator : expression.iterator.snapshot?.();
                  if (!("kind" in expression.iterator)) visit(expression.iterator.retainedValue, depth + 1);
                  while (iterator?.kind === "async-from-sync") {
                    visit(iterator.operation?.lookup, depth + 1);
                    visit(iterator.read?.iteration, depth + 1);
                    visit(iterator.prepare?.value, depth + 1);
                    visit(iterator.read?.getter, depth + 1);
                    visit(iterator.read?.lookup, depth + 1);
                    visit(iterator.read?.proxyTarget, depth + 1);
                    visit(iterator.cleanup?.reason, depth + 1);
                    visit(iterator.cleanup?.callee, depth + 1);
                    iterator = iterator.inner;
                  }
                  if (iterator?.kind === "guest" || iterator?.kind === "builtin") visit(iterator.value, depth + 1);
                  if (iterator?.kind === "guest") visit(iterator.next, depth + 1);
                }
              }
            }
          }
          visit(asyncGeneratorDrivers.get(value), depth + 1);
          const descriptors = Object.getOwnPropertyDescriptors(getGeneratorProperties(value));
          for (const key of Reflect.ownKeys(descriptors)) {
            const descriptor = descriptors[key as keyof typeof descriptors]!;
            usage += typeof key === "string" ? key.length + 1 : 1;
            if (typeof key === "symbol") visit(key, depth + 1);
            if ("value" in descriptor) visit(descriptor.value, depth + 1);
            else for (const closure of retainedAccessorClosures(descriptor)) visit(closure, depth + 1);
          }
          const snapshot = value.channel.snapshot();
          usage += snapshot.sent.length;
          if (snapshot.keptTargets !== undefined) visit(snapshot.keptTargets, depth + 1);
          for (const completion of snapshot.sent) visit(completion.value, depth + 1);
          break entry;
        }
        if (isSandboxPromise(value)) {
          onPromiseMeasured?.(value);
          const settlement = promiseStates.get(value);
          const settledValue = settlement?.status === "pending" ? undefined : settlement?.value;
          // A scalar promise without retained owners or properties needs no walk.
          if ((settledValue == null || typeof settledValue === "number" || typeof settledValue === "boolean") &&
              !asyncFunctionResultOwners.has(value) && !promiseImportGroups.has(value) && !atomicWaitStates.has(value) &&
              !asyncGeneratorRequestOwners.has(value) && !hostCallInvocations.has(value) &&
              !importedPromiseSnapshots.has(value) && !importedPromisePropertySnapshots.has(value) &&
              !promiseContinuations.has(value) && !promiseReactionResults.has(value) && !promiseProducers.has(value) &&
              Reflect.ownKeys(getPromiseProperties(value)).length === 0) break entry;
          appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, promiseReferences(value));
          break entry;
        }
        if (isSandboxRegex(value)) {
          const {source, flags, lastIndex} = captureRegexData(value);
          const compiled = regexCompiledData(getSandboxRegexPattern(value));
          const staged = compiled.ticket === undefined ? 0 : compiled.ticket.owner.budget.compileTicketUsage(compiled.ticket);
          usage += Math.max(6 + source.length + flags.length + compiled.units, staged - 1);
          if (compiled.ticket !== undefined) options.compileTickets?.add(compiled.ticket);
          if (typeof lastIndex !== "number" || Reflect.ownKeys(getRegexProperties(value)).length > 1)
            appendContinuation(undefined, depth + 1, undefined, undefined, undefined, undefined, regexReferences(value, lastIndex));
          break entry;
        }

        if (isSandboxArguments(value)) {
          const mapped = mappedArgumentStates.get(value);
          if (mapped !== undefined) {
            for (const retained of mapped.scope.retainedDataRoots()) visit(retained, depth + 1);
          }
          let roots: CaptureBuffer | undefined;
          try {
            const keys = Object.getOwnPropertyNames(value);
            for (const key of keys) {
              const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
              if ("value" in descriptor) {
                usage += 1 + key.length;
                const data = descriptor.value;
                if (typeof data === "string") usage += data.length;
                else if (
                  typeof data === "bigint" ||
                  typeof data === "symbol" ||
                  (typeof data === "object" && data !== null)
                ) appendNativeCapture(data);
              } else {
                const closures = retainedAccessorClosures(descriptor);
                // The native restricted callee accessor retains no sandbox data.
                if (closures.length > 0) usage += 1 + key.length;
                for (let index = 0; index < closures.length; index++)
                  appendNativeCapture(closures[index]!);
              }
            }
            roots = captures;
          } finally {
            if (roots === undefined && captures !== undefined) releaseCaptures(captures);
            captures = undefined;
          }
          // Capture every descriptor before callbacks. Private null-prototype
          // vectors reuse bounded storage without hooks or inherited setters.
          // Continuations own pending snapshots, including later argument siblings.
          if (roots !== undefined && roots.length > 0) {
            value = roots.values[0];
            if (roots.length > 1)
              appendContinuation(roots.values, depth + 1, roots);
            else releaseCaptures(roots);
            depth++;
            continue walk;
          }
          break entry;
        }

        const references = captureObjectReferences(value);
        const roots = captures;
        captures = undefined;
        // Capture all descriptors before callbacks; pending frames own their
        // private snapshots until every remaining record reference is visited.
        if (references !== undefined && (roots?.length ?? references.length) > 0) {
          value = references[0];
          if ((roots?.length ?? references.length) > 1)
            appendContinuation(references, depth + 1, roots);
          else if (roots !== undefined) releaseCaptures(roots);
          depth++;
          continue walk;
        }
      }
      while (pendingCount > floor) {
        const frame = pending![pendingCount - 1]!;
        const references = frame.values;
        if (frame.object !== undefined) {
          resumed = frame.object;
          frame.object = undefined;
          depth = frame.depth;
          pendingCount--;
          continue walk;
        }
        if (frame.collection !== undefined) {
          const item: IteratorResult<unknown> = nextDataCollection(frame.collection);
          if (!item.done) {
            value = item.value;
            depth = frame.depth;
            continue walk;
          }
          frame.collection = undefined;
          pendingCount--;
          continue;
        }
        if (frame.closure !== undefined) {
          const closure = frame.closure;
          depth = frame.depth;
          frame.closure = undefined;
          pendingCount--;
          const roots = collectClosureCaptures(closure, depth);
          if (roots === undefined || roots.length === 0) continue;
          value = roots.values[0];
          if (roots.length > 1) appendContinuation(roots.values, depth + 1, roots);
          else releaseCaptures(roots);
          depth++;
          continue walk;
        }
        if (references === undefined) {
          const proxy = frame.proxy;
          const host = frame.host;
          const continuationDepth = frame.depth;
          frame.proxy = undefined;
          frame.host = undefined;
          pendingCount--;
          if (host !== undefined) {
            value = hostObjectPrototypeRoot(host);
            if (value === undefined) continue;
          } else {
            if (proxy!.handler === null) continue;
            value = proxy!.handler;
          }
          depth = continuationDepth;
          continue walk;
        }
        if (frame.index < (frame.capture?.length ?? references.length)) {
          value = references[frame.index++];
          depth = frame.depth;
          continue walk;
        }
        if (frame.capture !== undefined) releaseCaptures(frame.capture);
        frame.capture = undefined;
        frame.values = undefined;
        pendingCount--;
      }
      return;
    }
  };

  if (retainCode) retainedMeasurementCode = visit;
  let readyIndex = 0;
  let primitiveIndex = 0;
  const size = (): number => {
    // Weak values may expose further keys or collections. Newly unlocked entries
    // append to this worklist, so unrooted cycles never bootstrap themselves.
    let materialized: boolean;
    do {
      const revision = getDeferredMaterializationRevision();
      materialized = false;
      for (; readyIndex < (ready?.length ?? 0); readyIndex++) {
        const contribution = ready![readyIndex]!;
        usage += 1;
        visit(contribution.value, contribution.depth);
      }
      // A native retained callback can force an argument or function-property table.
      // Replace its initial scalar/layout charge with the real object's fresh
      // descriptors, without double-charging aliases or dropping new fields.
      for (let index = 0; index < (pendingArguments?.length ?? 0); index++) {
        const projection = pendingArguments![index]!;
        if (projection.units === undefined) continue;
        const current = projection.state.read();
        if (current === undefined) continue;
        usage -= projection.units;
        projection.units = undefined;
        if (!seen.has(current)) {
          visit(current, projection.depth);
          materialized = true;
        }
      }
      // An initializer's captured descendants or a later root can materialize
      // a function without returning it. Its pending projection still retains
      // the new carrier. Preserve its earlier identity charge, then visit the
      // fresh properties/captures and any weak keys they expose.
      for (let index = 0; index < (pendingFunctions?.length ?? 0); index++) {
        const state = pendingFunctions![index];
        if (state === undefined) continue;
        const current = state.read();
        if (current === undefined) continue;
        pendingFunctions![index] = undefined;
        materialized = true;
        if (!seen.has(current)) visit(current, pendingFunctionDepths![index]!);
      }
      const previousPrimitiveIndex = primitiveIndex;
      for (; primitiveIndex < projectedPrimitives.length; primitiveIndex++) {
        const projection = projectedPrimitives[primitiveIndex]!;
        if (seen.has(projection.target)) continue;
        const before = usage;
        for (const item of projection.values)
          if ((typeof item !== "object" || item === null) && typeof item !== "symbol") visit(item, projection.depth);
        // Convert each primitive once in this walk. If a later root or deferred
        // binding exposes the carrier, markSeen removes this provisional charge.
        const units = usage - before;
        if (units !== 0) {
          projectedCharges ??= new Map();
          projectedCharges.set(projection.target, (projectedCharges.get(projection.target) ?? 0) + units);
        }
      }
      // Primitive conversion hooks can also force an earlier pending binding.
      if ((pendingArguments !== undefined || pendingFunctions !== undefined) && primitiveIndex !== previousPrimitiveIndex)
        materialized = true;
      // A later reader may return undefined after materializing an earlier
      // projection. Nested measurements must not consume that notification.
      if (getDeferredMaterializationRevision() !== revision) materialized = true;
      // Visiting a materialized object may force an earlier binding or expose
      // another weak key. Drain those additions before returning the charge.
    } while ((pendingArguments !== undefined || pendingFunctions !== undefined) &&
      (materialized || readyIndex < (ready?.length ?? 0)));
    return usage;
  };
  const dispose = (): void => {
    collector.close();
    firstSeenCapture = undefined;
    secondSeenCapture = undefined;
    thirdSeenCapture = undefined;
    fourthSeenCapture = undefined;
    fifthSeenCapture = undefined;
    sixthSeenCapture = undefined;
    seventhSeenCapture = undefined;
    eighthSeenCapture = undefined;
    ninthSeenCapture = undefined;
    tenthSeenCapture = undefined;
    eleventhSeenCapture = undefined;
    twelfthSeenCapture = undefined;
    thirteenthSeenCapture = undefined;
    fourteenthSeenCapture = undefined;
    fifteenthSeenCapture = undefined;
    sixteenthSeenCapture = undefined;
    while (pendingCount > 0) {
      const frame = pending![--pendingCount]!;
      if (frame.capture !== undefined) releaseCaptures(frame.capture);
      frame.capture = undefined;
      frame.values = undefined;
      frame.proxy = undefined;
      frame.host = undefined;
      frame.closure = undefined;
      frame.object = undefined;
      if (frame.collection !== undefined) {
        try { closeDataCollection(frame.collection); }
        catch { /* Iterator cleanup must preserve the original measurement failure. */ }
        frame.collection = undefined;
      }
    }
  };
  return {add(value) { visit(value); return usage; }, size, dispose};
}

export function reconcileCompiledValues(
  budget: Budget,
  values: Iterable<unknown>,
  compilation?: CompileScope,
  parent?: CompileScope,
  escaping: Iterable<unknown> = []
): void {
  while (parent?.closed) parent = parent.parent;
  const included = new Set<CompileTicket>();
  const usage = measureSandboxData([...values, ...budget.retainedValues()], { ...defaultDataMeasurementOptions, compileTickets: included });
  const kept = new Set<CompileTicket>();
  // Always measure the primary graph, including while accounting is held.
  // Escaping ownership matters only when a staged charge can be transferred.
  if (parent !== undefined && !budget.reconciliationDeferred) {
    for (const ticket of included) {
      if (budget.compileTicketUsage(ticket) > 0) {
        measureSandboxData(escaping, { ...defaultDataMeasurementOptions, compileTickets: kept });
        break;
      }
    }
  }
  const transferred = new Set<CompileTicket>();
  for (const ticket of included) {
    if (!kept.has(ticket)) {
      transferred.add(ticket);
    }
  }
  const retained = budget.reconcileCompileData(
    usage,
    included,
    transferred,
    undefined,
    parent === undefined
  );
  for (const ticket of retained) compilation?.tickets.delete(ticket);
  if (compilation !== undefined && parent !== undefined) compilation.forward(included, parent);
}

// Alternating keys/descriptors preserve the private pre-callback snapshot
// without allocating an additional wrapper object for every symbol property.
type RetainedSymbolSnapshot = Array<symbol | PropertyDescriptor>;

function captureRegexData(value: object): { source: string; flags: string; lastIndex: SandboxValue } {
  const source = Object.getOwnPropertyDescriptor(value, "source");
  const flags = Object.getOwnPropertyDescriptor(value, "flags");
  if (
    source === undefined ||
    !("value" in source) ||
    typeof source.value !== "string" ||
    flags === undefined ||
    !("value" in flags) ||
    typeof flags.value !== "string"
  ) {
    throw new TypeError(
      "Invalid sandbox RegExp source or flags: expected own string data properties."
    );
  }
  const cursor = Object.getOwnPropertyDescriptor(regexGuestProperties.get(value) ?? value, "lastIndex");
  if (cursor === undefined || !("value" in cursor)) {
    throw new TypeError("Invalid sandbox RegExp lastIndex: expected an own data property.");
  }
  return { source: source.value, flags: flags.value, lastIndex: cursor.value as SandboxValue };
}

export function deepCopyFromSandbox(
  value: SandboxPromise,
  options?: CopyFromSandboxOptions
): Promise<unknown>;
export function deepCopyFromSandbox(value: SandboxValue, options?: CopyFromSandboxOptions): unknown;
export function deepCopyFromSandbox(
  value: SandboxValue,
  options: CopyFromSandboxOptions = {}
): unknown {
  return copyFromSandbox(
    value,
    {
      seen: new WeakMap()
    },
    "<root>",
    options
  );
}

function copyToSandbox(
  value: unknown,
  state: CopyState<SandboxValue>,
  path = "<root>",
  cloneSandboxCollections = false,
  depth = 0
): SandboxValue {
  return runDataCopy(copyToSandboxNode(value, state, path, cloneSandboxCollections, depth));
}

function* copyToSandboxNode(
  value: unknown,
  state: CopyState<SandboxValue>,
  path = "<root>",
  cloneSandboxCollections = false,
  depth = 0
): DataCopyOperation<SandboxValue> {
  assertSandboxDataDepth(depth);
  if (state.retainedValues?.has(value as SandboxValue)) return value as SandboxValue;
  assertNativeProxyCopyable(value);
  if (state.structuredClone && (isSandboxPromise(value) || nodeTypes.isPromise(value)))
    throw new DOMException("Promises cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && typeof value === "symbol")
    throw new DOMException("Symbols cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && (isSandboxClosure(value) || isSandboxGenerator(value)))
    throw new DOMException("Executable values cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && typeof value === "object" && value !== null &&
      (weakReferenceStates.has(value) || weakCollectionStates.has(value) || finalizationRegistryStates.has(value)))
    throw new DOMException("Weak state cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && typeof value === "object" && value !== null &&
      (isSandboxArguments(value) || iteratorHelperStates.has(value) || iteratorWrapperStates.has(value) ||
       disposableStackStates.has(value) || asyncDisposableStackStates.has(value) || textEncoderInstances.has(value)))
    throw new DOMException("Runtime state cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && (isSandboxArrayIterator(value) || isSandboxStringIterator(value) ||
      isSandboxCollectionIterator(value) || isSandboxRegExpIterator(value)))
    throw new DOMException("Iterators cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && (isSandboxSegmenter(value) || isSandboxSegments(value) || isSandboxLocale(value) ||
      isSandboxCollator(value) || isSandboxDateTimeFormat(value) || isSandboxDisplayNames(value) ||
      isSandboxDurationFormat(value) || isSandboxListFormat(value) || isSandboxNumberFormat(value) ||
      isSandboxPluralRules(value) || isSandboxRelativeTimeFormat(value)))
    throw new DOMException("Intl values cannot be structured cloned.", "DataCloneError");
  if (isSandboxPrimitive(value)) {
    return value;
  }

  if (state.structuredClone && typeof value === "object" && value !== null && guestProxyStates.has(value))
    throw new DOMException("Proxies cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && (isSandboxTemporalInstant(value) || isSandboxTemporalDuration(value) || isSandboxTemporalPlainTime(value) || isSandboxTemporalPlainDateTime(value) || isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) || isSandboxTemporalZonedDateTime(value)))
    throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
  if (state.structuredClone && nodeTypes.isSymbolObject(value))
    throw new DOMException("Cannot clone a boxed symbol.", "DataCloneError");
  if (state.structuredClone && isSandboxModuleNamespace(value))
    throw new DOMException("Cannot clone a module namespace.", "DataCloneError");

  if (isLiveCapability(value)) {
    if (state.structuredClone) throw new DOMException("Capabilities cannot be structured cloned.", "DataCloneError");
    // Internal invocation copies retain the owning realm's handle identity.
    // Portable snapshots still require recovery for that external resource.
    if (cloneSandboxCollections && isGuestHostObject(value)) return value;
    throw new TypeError("Live capabilities require their owning realm bridge.");
  }

  if (isRawJson(value)) {
    if (state.structuredClone) throw new DOMException("Raw JSON values cannot be structured cloned.", "DataCloneError");
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createRawJson(value.rawJSON);
    state.seen.set(value, copy);
    return copy;
  }

  if (isSandboxRegex(value) || nodeTypes.isRegExp(value)) {
    const sandbox = isSandboxRegex(value);
    if (sandbox && !cloneSandboxCollections) return value;
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const { source, flags } = sandbox ? value : readNativeRegExp(value);
    const copy = createSandboxRegex(source, flags, 0, state.compilation);
    state.seen.set(value, copy);
    if (!state.resetRegexLastIndex) copy.lastIndex = (yield copyToSandboxNode(value.lastIndex, state, `${path}.lastIndex`, true, depth + 1));
    if (!state.structuredClone) {
      const properties = sandbox ? getRegexProperties(value) : value;
      for (const key of Reflect.ownKeys(properties)) {
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        if (!("value" in descriptor)) throw new TypeError("RegExp accessor properties cannot be copied as data.");
        Object.defineProperty(getRegexProperties(copy), key, {
          ...descriptor,
          value: key === "lastIndex" && state.resetRegexLastIndex ? 0
            : (yield copyToSandboxNode(descriptor.value, state, `${path}.${String(key)}`, true, depth + 1))
        });
      }
      if (!Object.isExtensible(properties)) Object.preventExtensions(getRegexProperties(copy));
    }
    return copy;
  }

  if (
    isSandboxClosure(value) ||
    isSandboxGenerator(value) ||
    isSandboxPromise(value)
  ) {
    if (isSandboxPromise(value) && state.promisePropertyCopies !== undefined && !state.promisePropertyCopies.has(value)) {
      const original = getPromiseProperties(value);
      // This property projection also records whether the exported Promise had a null prototype.
      const properties: SandboxObject = Object.create(hasNullObjectPrototype(value) ? null : Object.prototype);
      markDescriptorObject(properties);
      state.promisePropertyCopies.set(value, properties);
      state.seen.set(original, properties);
      for (const key of Reflect.ownKeys(original)) {
        const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
        if (!("value" in descriptor)) throw new TypeError("Promise accessor properties cannot be copied as data.");
        Object.defineProperty(properties, key, {...descriptor,
          value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), true, depth + 1))});
      }
      if (!Object.isExtensible(original)) Object.preventExtensions(properties);
    }
    if (isSandboxPromise(value) && importedPromises.has(value) && state.admitPromiseSettlement !== undefined) {
      const replacements = state.promiseReplacements ??= new WeakMap();
      const existing = replacements.get(value);
      if (existing !== undefined) return existing;
      observeSandboxPromise(value);
      const admit = state.admitPromiseSettlement;
      const copy = createSandboxPromise(value.promise.then(admit, reason => {
        throw reason instanceof SandboxError ? reason : admit(reason);
      }), {importCompileOwner: state.compilation?.owner});
      importedPromises.add(copy);
      replacements.set(value, copy);
      state.seen.set(value, copy);
      const properties = getPromiseProperties(value);
      for (const key of Reflect.ownKeys(properties)) {
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        if (!("value" in descriptor)) throw new TypeError("Imported Promise properties cannot contain accessors.");
        Object.defineProperty(getPromiseProperties(copy), key, {...descriptor,
          value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), true, depth + 1))});
      }
      if (!Object.isExtensible(properties)) Object.preventExtensions(getPromiseProperties(copy));
      return copy;
    }
    if (isSandboxPromise(value) && importedPromises.has(value) && state.importedPropertyCopies !== undefined &&
        !importedPromisePropertySnapshots.has(value) && !state.importedPropertyCopies.has(value)) {
      const original = getPromiseProperties(value);
      const properties: SandboxObject = Object.create(null);
      state.importedPropertyCopies.set(value, properties);
      state.seen.set(original, properties);
      for (const key of Reflect.ownKeys(original)) {
        const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
        if (!("value" in descriptor)) throw new TypeError("Imported Promise property snapshots cannot contain accessors.");
        Object.defineProperty(properties, key, { ...descriptor,
          value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, String(key)), true, depth + 1)) });
      }
      if (!Object.isExtensible(original)) Object.preventExtensions(properties);
    }
    return value;
  }

  if (isSandboxArrayIterator(value) || isSandboxStringIterator(value)) {
    if (!cloneSandboxCollections) return value;
    throw new TypeError("Array iterators require a portable guest snapshot, not a data copy.");
  }
  if (isSandboxRegExpIterator(value)) {
    if (!cloneSandboxCollections) return value;
    if (hasGuestObjectState(value)) throw new TypeError("Guest prototype links and custom descriptors cannot be copied as data.");
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const snapshot = regexpIteratorState(value);
    const copy = restoreSandboxRegExpIterator({ matcher: undefined, input: undefined, exhausted: true });
    state.seen.set(value, copy);
    const matcher = (yield copyToSandboxNode(snapshot.matcher, state, `${path}.<matcher>`, true, depth + 1));
    if (matcher !== undefined && (snapshot.global === undefined ? !isSandboxRegex(matcher) : matcher === null || typeof matcher !== "object")) throw new TypeError("Invalid RegExp iterator matcher.");
    restoreSandboxRegExpIterator({ ...snapshot, matcher }, copy);
    for (const entry of getEnumerableObjectEntries(value, path)) {
      defineOwnDataProperty(copy, entry.key, (yield copyToSandboxNode(entry.value, state, joinPath(path, entry.key), true, depth + 1)));
    }
    return copy;
  }

  if (isSandboxCollectionIterator(value)) {
    if (!cloneSandboxCollections) return value;
    if (hasGuestObjectState(value)) throw new TypeError("Guest prototype links and custom descriptors cannot be copied as data.");
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const snapshot = snapshotCollectionIterator(value);
    const copy = restoreSandboxCollectionIterator({ ...snapshot, collection: undefined, index: 0, exhausted: true });
    state.seen.set(value, copy);
    const collection = (yield copyToSandboxNode(snapshot.collection, state, `${path}.<collection>`, true, depth + 1));
    if (collection !== undefined && !isSandboxMap(collection) && !isSandboxSet(collection)) throw new TypeError("Invalid cloned collection iterator source.");
    state.initializeIterators!.push(() => { restoreSandboxCollectionIterator({ ...snapshot, collection }, copy); });
    for (const entry of getEnumerableObjectEntries(value, path)) {
      defineOwnDataProperty(copy, entry.key, (yield copyToSandboxNode(entry.value, state, joinPath(path, entry.key), true, depth + 1)));
    }
    return copy;
  }

  if (!state.structuredClone && nodeTypes.isNativeError(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    let errorType: SandboxErrorName = "Error";
    let prototype: object | null = Object.getPrototypeOf(value);
    let prototypeDepth = 0;
    while (prototype !== null && !nodeTypes.isProxy(prototype)) {
      assertSandboxDataDepth(++prototypeDepth);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, "name");
      if (typeof descriptor?.value === "string") {
        const known = sandboxErrorNames.find(entry => entry === descriptor.value);
        if (known !== undefined) {errorType = known; break;}
      }
      prototype = Object.getPrototypeOf(prototype);
    }
    const copy: SandboxObject = {};
    state.seen.set(value, copy);
    sandboxErrorTypes.set(copy, errorType);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      // V8 can expose stack as a lazy accessor. Import diagnostics without
      // invoking host accessors or its prepareStackTrace hook.
      if (key === "stack" && !("value" in descriptor)) continue;
      if (!("value" in descriptor)) throw new TypeError("Error accessor properties cannot be copied as data.");
      if (typeof key === "string") state.compilation?.owner?.budget.allocateString(key);
      else if (key.description !== undefined) state.compilation?.owner?.budget.allocateString(key.description);
      Object.defineProperty(copy, key, {...descriptor,
        value: yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)});
    }
    const defaults = {enumerable: true, writable: !Object.isFrozen(value), configurable: !Object.isSealed(value)};
    const name = readHostErrorDiagnostic(value, "name", errorType);
    if (!Object.hasOwn(copy, "name")) {
      state.compilation?.owner?.budget.allocateString(name);
      Object.defineProperty(copy, "name", {...defaults, value: name});
    }
    if (!Object.hasOwn(copy, "message")) {
      const message = readHostErrorDiagnostic(value, "message", "");
      state.compilation?.owner?.budget.allocateString(message);
      Object.defineProperty(copy, "message", {...defaults, value: message});
    }
    if (!Object.hasOwn(copy, "stack")) {
      const diagnosticName = typeof copy.name === "string" ? copy.name : name;
      Object.defineProperty(copy, "stack", {...defaults,
        value: typeof copy.message === "string" && copy.message !== "" ? `${diagnosticName}: ${copy.message}` : diagnosticName});
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (cloneSandboxCollections && !state.structuredClone && typeof value === "object" && value !== null &&
      sandboxErrorTypes.has(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createPlainObject(Object.getPrototypeOf(value) === null);
    state.seen.set(value, copy);
    sandboxErrorTypes.set(copy, sandboxErrorTypes.get(value)!);
    if (hasExplicitSandboxPrototype(value)) setSandboxPrototype(copy, getSandboxPrototype(value));
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol" && internalSymbols.has(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor)) throw new TypeError("Error accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, {...descriptor,
        value: yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), true, depth + 1)});
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (typeof value === "object" && value !== null && hasGuestObjectState(value) &&
      !(state.structuredClone && (isPlainObject(value) || isPlainArray(value) || isSandboxDate(value) || isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) || isSandboxDataView(value) || isNumericTypedArray(value)))) {
    throw new TypeError("Guest prototype links and custom descriptors cannot be copied as data.");
  }

  const dateTimeFields = isSandboxTemporalPlainDateTime(value) ? temporalPlainDateTimeFields(value) : hostTemporalPlainDateTimeFields(value);
  const dateFields = isSandboxTemporalPlainDate(value) ? temporalPlainDateFields(value) : hostTemporalPlainDateFields(value);
  const monthDayFields = isSandboxTemporalPlainMonthDay(value) ? temporalPlainMonthDayFields(value) : hostTemporalPlainMonthDayFields(value);
  const yearMonthFields = isSandboxTemporalPlainYearMonth(value) ? temporalPlainYearMonthFields(value) : hostTemporalPlainYearMonthFields(value);
  const zonedFields = isSandboxTemporalZonedDateTime(value) ? temporalZonedDateTimeFields(value) : hostTemporalZonedDateTimeFields(value);
  if (dateTimeFields !== undefined || dateFields !== undefined || monthDayFields !== undefined || yearMonthFields !== undefined || zonedFields !== undefined) {
    if (state.structuredClone) throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = zonedFields !== undefined ? createSandboxTemporalZonedDateTime(zonedFields)
      : dateTimeFields !== undefined ? createSandboxTemporalPlainDateTime(dateTimeFields)
        : yearMonthFields !== undefined ? createSandboxTemporalPlainYearMonth(yearMonthFields)
          : monthDayFields !== undefined ? createSandboxTemporalPlainMonthDay(monthDayFields) : createSandboxTemporalPlainDate(dateFields!);
    state.seen.set(original, copy);
    if (hasNullObjectPrototype(original) || (!isSandboxTemporalPlainDateTime(value) && !isSandboxTemporalPlainDate(value) && !isSandboxTemporalPlainMonthDay(value) && !isSandboxTemporalPlainYearMonth(value) && !isSandboxTemporalZonedDateTime(value) && Object.getPrototypeOf(original) === null)) setSandboxPrototype(copy, null);
    for (const key of Reflect.ownKeys(original)) {
      const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
      if (!("value" in descriptor)) throw new TypeError("Temporal date accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  const timeFields = isSandboxTemporalPlainTime(value) ? temporalPlainTimeFields(value) : hostTemporalPlainTimeFields(value);
  if (timeFields !== undefined) {
    if (state.structuredClone) throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = createSandboxTemporalPlainTime(timeFields);
    state.seen.set(original, copy);
    if (hasNullObjectPrototype(original) || (!isSandboxTemporalPlainTime(value) && Object.getPrototypeOf(original) === null)) setSandboxPrototype(copy, null);
    for (const key of Reflect.ownKeys(original)) {
      const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
      if (!("value" in descriptor)) throw new TypeError("PlainTime accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  const durationFields = isSandboxTemporalDuration(value) ? temporalDurationFields(value) : hostTemporalDurationFields(value);
  if (durationFields !== undefined) {
    if (state.structuredClone) throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = createSandboxTemporalDuration(durationFields);
    state.seen.set(original, copy);
    if (hasNullObjectPrototype(original) || (!isSandboxTemporalDuration(value) && Object.getPrototypeOf(original) === null)) setSandboxPrototype(copy, null);
    for (const key of Reflect.ownKeys(original)) {
      const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
      if (!("value" in descriptor)) throw new TypeError("Duration accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  const instantEpoch = isSandboxTemporalInstant(value) ? temporalInstantEpoch(value) : hostTemporalInstantEpoch(value);
  if (instantEpoch !== undefined) {
    if (state.structuredClone) throw new DOMException("Temporal values cannot be structured cloned.", "DataCloneError");
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = createSandboxTemporalInstant(instantEpoch);
    state.seen.set(original, copy);
    if (hasNullObjectPrototype(original) || (!isSandboxTemporalInstant(value) && Object.getPrototypeOf(original) === null)) setSandboxPrototype(copy, null);
    for (const key of Reflect.ownKeys(original)) {
      const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
      if (!("value" in descriptor)) throw new TypeError("Instant accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  const primitive = nativeBoxedValue(value);
  if (primitive !== undefined) {
    const original = value as object;
    const existing = state.seen.get(original);
    if (existing !== undefined) return existing;
    const copy = createSandboxBox(primitive);
    state.seen.set(original, copy);
    if (!state.structuredClone) {
      for (const [key, descriptor] of boxedDataProperties(original, true)) {
        if (!("value" in descriptor)) throw new TypeError("Boxed data cannot contain accessors.");
        Object.defineProperty(copy, key, {
          ...descriptor,
          value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1))
        });
      }
    }
    if (!state.structuredClone && runResources.getStore()?.hostDataMetadata !== false && !Object.isExtensible(original)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxMap(value)) {
    if (!cloneSandboxCollections) return value;
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createSandboxMap();
    state.seen.set(value, copy);
    if (!state.structuredClone) (yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), entry => copyToSandboxNode(entry, state, `${path}.<property>`, true, depth + 1)));
    for (const [key, entry] of value.entries) {
      copy.entries.set(
        (yield copyToSandboxNode(key, state, `${path}.<key>`, true, depth + 1)),
        (yield copyToSandboxNode(entry, state, `${path}.<value>`, true, depth + 1))
      );
    }
    return copy;
  }

  if (isSandboxSet(value)) {
    if (!cloneSandboxCollections) return value;
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createSandboxSet();
    state.seen.set(value, copy);
    if (!state.structuredClone) (yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), entry => copyToSandboxNode(entry, state, `${path}.<property>`, true, depth + 1)));
    for (const entry of value.values) {
      copy.values.add((yield copyToSandboxNode(entry, state, `${path}.<value>`, true, depth + 1)));
    }
    return copy;
  }

  if (nodeTypes.isPromise(value)) {
    const nativePromises = state.nativePromises ??= new WeakMap<object, SandboxPromise>();
    const existing = state.seen.get(value) ?? nativePromises.get(value);
    if (existing !== undefined) return existing;
    const descriptors = nativePromiseDataProperties(value);
    const promise = Reflect.apply(Promise.prototype.then, value, [
      (resolved: unknown) => copyToSandbox(resolved, { seen: new WeakMap(), nativePromises, compilation: state.compilation }),
      (reason: unknown) => Promise.reject(copyToSandbox(reason, { seen: new WeakMap(), nativePromises, compilation: state.compilation }))
    ]) as Promise<SandboxValue>;
    const sandboxPromise = createSandboxPromise(promise, { importCompileOwner: state.compilation?.owner });
    importedPromises.add(sandboxPromise);
    state.seen.set(value, sandboxPromise);
    nativePromises.set(value, sandboxPromise);
    const properties = getPromiseProperties(sandboxPromise);
    for (const [key, descriptor] of descriptors) {
      if (typeof key === "symbol" && key.description !== undefined) state.compilation?.owner?.budget.allocateString(key.description);
      Object.defineProperty(properties, typeof key === "string" ? state.compilation?.owner?.budget.allocateString(key) ?? key : key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(properties);
    const span = getBoundOtelSpan(value);
    if (span !== undefined) {
      bindOtelSpan(promise, span);
      bindOtelSpan(sandboxPromise, span);
    }
    return sandboxPromise;
  }

  if (isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = copyArrayBufferStorage(value, state);
    state.seen.set(value, copy);
    if (state.structuredClone) return copy;
    for (const [key, descriptor] of arrayBufferDataProperties(value)) {
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (nodeTypes.isDate(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = copyNativeDate(value)!;
    state.seen.set(value, copy);
    if (state.structuredClone) return copy;
    if (!state.structuredClone && hasNullObjectPrototype(value)) setSandboxPrototype(copy, null);
    for (const [key, descriptor] of dateDataProperties(value)) {
      Object.defineProperty(copy, key, { ...descriptor, value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!state.structuredClone && !Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxDataView(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    if (state.structuredClone) {
      try { Reflect.apply(dataViewGetters.byteLength, value, []); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new DOMException("Cannot clone an out-of-bounds DataView.", "DataCloneError");
      }
    }
    const copy = copyDataViewStorage(value, state);
    state.seen.set(value, copy);
    if (state.structuredClone) return copy;
    (yield copyToSandboxNode(dataViewBuffer(value), state, `${path}.buffer`, cloneSandboxCollections, depth + 1));
    for (const [key, descriptor] of dataViewDataProperties(value)) {
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), cloneSandboxCollections, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isNumericTypedArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    if (state.structuredClone) {
      try {
        typedArrayStorage(value, true);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new DOMException("Cannot clone an out-of-bounds typed array.", "DataCloneError");
      }
    }
    const copy = copyTypedArrayStorage(value, state, true);
    state.seen.set(value, copy);
    if (state.structuredClone) return copy;
    (yield copyToSandboxNode(typedArrayStorage(value).buffer, state, `${path}.buffer`, cloneSandboxCollections, depth + 1));
    for (const [key, descriptor] of typedArrayDataProperties(value)) {
      Object.defineProperty(copy, key, {
        ...descriptor,
        value: (yield copyToSandboxNode(
          descriptor.value,
          state,
          joinPath(path, key),
          cloneSandboxCollections,
          depth + 1
        ))
      });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (value instanceof Map) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const native = readNativeMap(value, state.structuredClone);
    const copy = createSandboxMap();
    state.seen.set(value, copy);
    if (!state.structuredClone) (yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), entry => copyToSandboxNode(entry, state, `${path}.<property>`, cloneSandboxCollections, depth + 1)));
    for (const [key, entry] of native.entries) {
      copy.entries.set(
        (yield copyToSandboxNode(key, state, `${path}.<key>`, cloneSandboxCollections, depth + 1)),
        (yield copyToSandboxNode(entry, state, `${path}.<value>`, cloneSandboxCollections, depth + 1))
      );
    }
    return copy;
  }

  if (value instanceof Set) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const native = readNativeSet(value, state.structuredClone);
    const copy = createSandboxSet();
    state.seen.set(value, copy);
    if (!state.structuredClone) (yield copyCollectionPropertiesOperation(value, getCollectionProperties(copy), entry => copyToSandboxNode(entry, state, `${path}.<property>`, cloneSandboxCollections, depth + 1)));
    for (const entry of native.entries) {
      copy.values.add(
        (yield copyToSandboxNode(entry, state, `${path}.<value>`, cloneSandboxCollections, depth + 1))
      );
    }
    return copy;
  }

  if (state.admitPromiseSettlement !== undefined && (isPlainArray(value) || isPlainObject(value))) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = isPlainArray(value) ? new Array(value.length) as SandboxArray
      : createPlainObject(Object.getPrototypeOf(value) === null);
    if (hasNullObjectPrototype(value)) setSandboxPrototype(copy, null);
    state.seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol" && internalSymbols.has(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor)) throw new TypeError("Proof data cannot contain accessors.");
      Object.defineProperty(copy, key, {...descriptor,
        value: (yield copyToSandboxNode(descriptor.value, state, joinPath(path, key), true, depth + 1))});
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isPlainArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = new Array(value.length) as SandboxArray;
    if (hasManagedDescriptors(value)) markDescriptorObject(copy);
    state.seen.set(value, copy);

    for (const entry of getEnumerableArrayEntries(value, path, !state.structuredClone)) {
      if (!cloneSandboxCollections && !state.structuredClone) {
        if (typeof entry.key === "string") {
          if (!isArrayIndexKey(entry.key)) state.compilation?.owner?.budget.allocateString(entry.key);
        } else if (entry.key.description !== undefined) state.compilation?.owner?.budget.allocateString(entry.key.description);
      }
      defineOwnDataProperty(
        copy,
        entry.key,
        (yield copyToSandboxNode(
          entry.value,
          state,
          joinArrayPath(path, entry.key),
          cloneSandboxCollections,
          depth + 1
        ))
      );
      if (typeof entry.key === "string" && !isArrayIndexKey(entry.key)) markDescriptorObject(copy);
    }

    return copy;
  }

  if (isSandboxArguments(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const iterator = Object.getOwnPropertyDescriptor(value, Symbol.iterator)?.value;
    const budget = state.compilation?.owner?.budget;
    const originalIterator = typeof iterator === "object" && iterator !== null ? iterator : undefined;
    const realmIterator = budget === undefined ? undefined : getArrayValuesIntrinsic(budget);
    const originalRestricted = retainedAccessorClosures(Object.getOwnPropertyDescriptor(value, "callee") ?? {})[0];
    const realmRestricted = budget === undefined ? undefined : restrictedArgumentsAccessors.get(budget.realm);
    const copy = createSandboxArguments([], unrestrictedArgumentObjects.has(value) ? {callee: undefined} : undefined,
      cloneSandboxCollections ? originalIterator ?? realmIterator : realmIterator ?? originalIterator,
      cloneSandboxCollections ? originalRestricted ?? realmRestricted : realmRestricted ?? originalRestricted,
      cloneSandboxCollections && hasExplicitSandboxPrototype(value) ? getSandboxPrototype(value) :
        budget === undefined ? undefined : getSandboxPrototype({}, budget));
    state.seen.set(value, copy);
    (yield copySandboxArgumentPropertiesOperation(value, copy, (entry, key) =>
      copyToSandboxNode(entry, state, joinPath(path, key), cloneSandboxCollections, depth + 1)
    ));
    return copy;
  }

  if (isPlainObject(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = createPlainObject(
      !state.structuredClone && (!cloneSandboxCollections || Object.getPrototypeOf(value) === null)
    );
    if (!state.structuredClone && (hasNullObjectPrototype(value) ||
        (!cloneSandboxCollections && runResources.getStore()?.hostDataMetadata !== false && !copiedPlainObjects.has(value) && !hasExplicitSandboxPrototype(value) && Object.getPrototypeOf(value) === null)))
      setSandboxPrototype(copy, null);
    copiedPlainObjects.add(copy);
    state.seen.set(value, copy);
    const errorType = sandboxErrorTypes.get(value);
    if (errorType !== undefined) sandboxErrorTypes.set(copy, errorType);

    for (const entry of getEnumerableObjectEntries(value, path, !state.structuredClone)) {
      if (!cloneSandboxCollections && !state.structuredClone) {
        if (typeof entry.key === "string") state.compilation?.owner?.budget.allocateString(entry.key);
        else if (entry.key.description !== undefined) state.compilation?.owner?.budget.allocateString(entry.key.description);
      }
      defineOwnDataProperty(
        copy,
        entry.key,
        (yield copyToSandboxNode(
          entry.value,
          state,
          joinPath(path, entry.key),
          cloneSandboxCollections,
          depth + 1
        ))
      );
    }

    return copy;
  }

  throw new TypeError(`Unsupported sandbox value at ${path}: ${describeValue(value)}`);
}

function copyFromSandbox(
  value: SandboxValue,
  state: CopyState<unknown>,
  path = "<root>",
  options: CopyFromSandboxOptions,
  depth = 0
): unknown {
  return runDataCopy(copyFromSandboxNode(value, state, path, options, depth));
}

function* copyFromSandboxNode(
  value: SandboxValue,
  state: CopyState<unknown>,
  path = "<root>",
  options: CopyFromSandboxOptions,
  depth = 0
): DataCopyOperation<unknown> {
  assertSandboxDataDepth(depth);
  if (isSandboxPrimitive(value)) {
    return value;
  }

  if (guestProxyStates.has(value) && (!isSandboxClosure(value) || options.wrapClosure === undefined))
    throw new TypeError("Proxy values require their owning realm bridge; they cannot be copied as data.");

  if (isGuestHostObject(value)) {
    if (options.unwrapHostObject === undefined) throw new TypeError("Live capabilities require their owning realm bridge.");
    return options.unwrapHostObject(value);
  }

  assertNativeProxyCopyable(value);
  if (sandboxErrorTypes.has(value)) {
    const nativePrototypes: Record<string, object> = {
      Error: Error.prototype, TypeError: TypeError.prototype, RangeError: RangeError.prototype,
      ReferenceError: ReferenceError.prototype, SyntaxError: SyntaxError.prototype,
      URIError: URIError.prototype, EvalError: EvalError.prototype, AggregateError: AggregateError.prototype,
      SuppressedError: NativeSuppressedError.prototype
    };
    const prototype = hasExplicitSandboxPrototype(value) ? getSandboxPrototype(value) : undefined;
    let nativePrototype: object | null = prototype === null ? null : nativePrototypes[sandboxErrorTypes.get(value)!] ?? Error.prototype;
    if (prototype !== null && prototype !== undefined) {
      const identity = getIntrinsicIdentity(prototype);
      const path = identity === undefined ? [] : JSON.parse(identity) as unknown[];
      if (path.length !== 2 || typeof path[0] !== "string" || path[1] !== "prototype" || !Object.hasOwn(nativePrototypes, path[0]))
        throw new TypeError("Custom Error prototype links cannot be copied as data.");
      nativePrototype = nativePrototypes[path[0]];
      let current: object | null = prototype;
      let prototypeDepth = 0;
      while (current !== null) {
        assertSandboxDataDepth(++prototypeDepth);
        const objectPrototype = getIntrinsicIdentity(current) === '["Object","prototype"]';
        const owner = objectPrototype ? Object.getOwnPropertyDescriptor(current, "constructor")?.value : current;
        if (owner === null || typeof owner !== "object" ||
            (objectPrototype && getIntrinsicIdentity(owner) !== '["Object"]') || hasGuestObjectState(owner))
          throw new TypeError("Modified Error prototype links cannot be copied as data.");
        current = getSandboxPrototype(current);
      }
    }
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const descriptors = Reflect.ownKeys(value).filter(key => typeof key !== "symbol" || !internalSymbols.has(key))
      .map(key => [key, Object.getOwnPropertyDescriptor(value, key)!] as const);
    if (descriptors.some(([,descriptor]) => !("value" in descriptor)))
      throw new TypeError("Error accessor properties cannot be copied as data.");
    const copy = new Error();
    delete copy.stack;
    Object.setPrototypeOf(copy, nativePrototype);
    state.seen.set(value, copy);
    for (const [key, descriptor] of descriptors)
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1)) });
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }
  if (!isSandboxClosure(value) && !isSandboxModuleNamespace(value) && hasGuestObjectState(value)) {
    throw new TypeError("Guest prototype links and custom descriptors cannot be copied as data.");
  }

  if (isSandboxTemporalInstant(value) || isSandboxTemporalDuration(value) || isSandboxTemporalPlainTime(value) || isSandboxTemporalPlainDateTime(value) || isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) || isSandboxTemporalZonedDateTime(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = isSandboxTemporalInstant(value)
      ? createHostTemporalInstant(temporalInstantEpoch(value))
      : isSandboxTemporalDuration(value)
        ? createHostTemporalDuration(temporalDurationFields(value))
        : isSandboxTemporalPlainTime(value)
          ? createHostTemporalPlainTime(temporalPlainTimeFields(value))
          : isSandboxTemporalPlainDateTime(value)
            ? createHostTemporalPlainDateTime(temporalPlainDateTimeFields(value))
            : isSandboxTemporalPlainDate(value)
              ? createHostTemporalPlainDate(temporalPlainDateFields(value))
              : isSandboxTemporalPlainMonthDay(value)
                ? createHostTemporalPlainMonthDay(temporalPlainMonthDayFields(value))
                : isSandboxTemporalPlainYearMonth(value)
                  ? createHostTemporalPlainYearMonth(temporalPlainYearMonthFields(value))
                  : createHostTemporalZonedDateTime(temporalZonedDateTimeFields(value));
    if (hasNullObjectPrototype(value)) Object.setPrototypeOf(copy, null);
    state.seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor)) throw new TypeError("Temporal accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxBox(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = Object(boxedValue(value));
    state.seen.set(value, copy);
    for (const [key, descriptor] of boxedDataProperties(value, true)) {
      if (!("value" in descriptor)) throw new TypeError("Boxed data cannot contain accessors.");
      Object.defineProperty(copy, key, {
        ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1))
      });
    }
    return copy;
  }

  const regexBrand = Object.getOwnPropertyDescriptor(value, sandboxRegexBrand);
  if (regexBrand !== undefined) {
    if (!("value" in regexBrand) || regexBrand.value !== true) {
      throw new TypeError("Invalid sandbox RegExp brand.");
    }
    const { source, flags, lastIndex } = captureRegexData(value);
    const guard = new RegexCompileGuard(options.compilation);
    try {
      guard.preflight(source, flags);
      const existing = state.seen.get(value);
      if (existing !== undefined) return existing;
      guard.allocate(1 + source.length + flags.length);
      const regex = new RegExp(source, flags);
      state.seen.set(value, regex);
      Reflect.set(regex, "lastIndex", (yield copyFromSandboxNode(lastIndex, state, `${path}.lastIndex`, options, depth + 1)));
      const properties = regexGuestProperties.get(value);
      if (properties !== undefined) {
        for (const key of Reflect.ownKeys(properties)) {
          const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
          if (!("value" in descriptor)) throw new TypeError("RegExp accessor properties cannot be copied as data.");
          Object.defineProperty(regex, key, { ...descriptor,
            value: (yield copyFromSandboxNode(descriptor.value, state, `${path}.${String(key)}`, options, depth + 1)) });
        }
        if (!Object.isExtensible(properties)) Object.preventExtensions(regex);
      }
      guard.retainScratch();
      return regex;
    } finally {
      guard.close();
    }
  }

  if (isNumericTypedArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = copyTypedArrayStorage(value, state);
    state.seen.set(value, copy);
    (yield copyFromSandboxNode(typedArrayStorage(value).buffer, state, `${path}.buffer`, options, depth + 1));
    for (const [key, descriptor] of typedArrayDataProperties(value)) {
      Object.defineProperty(copy, key, {
        ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1))
      });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) || isSandboxDataView(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = isSandboxDataView(value) ? copyDataViewStorage(value, state) : copyArrayBufferStorage(value, state);
    state.seen.set(value, copy);
    if (isSandboxSharedArrayBuffer(copy)) options.onSharedBuffer?.(copy);
    if (isSandboxDataView(value)) (yield copyFromSandboxNode(dataViewBuffer(value), state, `${path}.buffer`, options, depth + 1));
    for (const [key, descriptor] of isSandboxDataView(value) ? dataViewDataProperties(value) : arrayBufferDataProperties(value)) {
      Object.defineProperty(copy, key, { ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxDate(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = exportDate(value);
    if (hasNullObjectPrototype(value)) Object.setPrototypeOf(copy, null);
    state.seen.set(value, copy);
    for (const [key, descriptor] of dateDataProperties(value)) {
      Object.defineProperty(copy, key, { ...descriptor, value: (yield copyFromSandboxNode(descriptor.value, state, joinPath(path, key), options, depth + 1)) });
    }
    if (!Object.isExtensible(value)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxClosure(value)) {
    if (options.wrapClosure === undefined) {
      throw new TypeError(
        "Sandbox closures cannot cross into host values without an explicit wrapper."
      );
    }

    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const wrapped = options.wrapClosure(value);
    state.seen.set(value, wrapped);
    return wrapped;
  }

  if (isSandboxPromise(value)) {
    // Settlement data is copied anew, but its promises share this export's wrappers.
    const promises = state.exportedPromises ??= new WeakMap<SandboxPromise, Promise<unknown>>();
    const existing = promises.get(value);
    if (existing !== undefined) return existing;
    observeSandboxPromise(value, options.representedPromises);
    const copySettlement = (settled: SandboxValue): unknown => {
      const owner = options.compilation?.owner;
      const operation = owner?.budget.acquireCompileOwner(false, owner);
      const compilation = new CompileScope(operation?.owner);
      try {
        return copyFromSandbox(settled, { seen: new WeakMap(), exportedPromises: promises }, "<root>", {
          ...options,
          compilation
        });
      } finally {
        compilation.dispose();
        operation?.release();
      }
    };
    const copy = value.promise.then(copySettlement, (reason: SandboxValue) =>
      Promise.reject(reason instanceof SandboxError ? reason : copySettlement(reason))
    );
    promises.set(value, copy);
    const projection = options.promiseProperties?.get(value);
    const properties = projection ?? getPromiseProperties(value);
    for (const key of Reflect.ownKeys(properties)) {
      const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
      if (!("value" in descriptor)) throw new TypeError("Promise accessor properties cannot be copied as data.");
      Object.defineProperty(copy, key, {
        ...descriptor,
        value: (yield copyFromSandboxNode(descriptor.value, state, `${path}.<property>`, options, depth + 1))
      });
    }
    if (projection === undefined ? hasNullObjectPrototype(value) : Object.getPrototypeOf(projection) === null) Object.setPrototypeOf(copy, null);
    if (!Object.isExtensible(properties)) Object.preventExtensions(copy);
    return copy;
  }

  if (isSandboxGenerator(value)) {
    throw new TypeError("Sandbox generators cannot cross into host values.");
  }
  if (isSandboxArrayIterator(value) || isSandboxStringIterator(value)) throw new TypeError("Sandbox iterators cannot cross into host values.");

  if (isSandboxCollectionIterator(value)) {
    throw new TypeError("Sandbox collection iterators cannot cross into host values.");
  }
  if (isSandboxRegExpIterator(value)) {
    throw new TypeError("Sandbox RegExp iterators cannot cross into host values.");
  }

  if (isSandboxRegex(value)) {
    throw new TypeError("Invalid sandbox RegExp brand.");
  }

  if (isSandboxMap(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = new Map<unknown, unknown>();
    state.seen.set(value, copy);
    (yield copyCollectionPropertiesOperation(value, copy, entry => copyFromSandboxNode(entry as SandboxValue, state, `${path}.<property>`, options, depth + 1)));
    for (const [key, entry] of value.entries) {
      copy.set(
        (yield copyFromSandboxNode(key, state, `${path}.<key>`, options, depth + 1)),
        (yield copyFromSandboxNode(entry, state, `${path}.<value>`, options, depth + 1))
      );
    }
    return copy;
  }

  if (isSandboxSet(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = new Set<unknown>();
    state.seen.set(value, copy);
    (yield copyCollectionPropertiesOperation(value, copy, entry => copyFromSandboxNode(entry as SandboxValue, state, `${path}.<property>`, options, depth + 1)));
    for (const entry of value.values) {
      copy.add((yield copyFromSandboxNode(entry, state, `${path}.<value>`, options, depth + 1)));
    }
    return copy;
  }

  if (isPlainArray(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = new Array(value.length);
    state.seen.set(value, copy);

    for (const entry of getEnumerableArrayEntries(value, path)) {
      defineOwnDataProperty(
        copy,
        entry.key,
        (yield copyFromSandboxNode(entry.value, state, joinArrayPath(path, entry.key), options, depth + 1))
      );
    }

    return copy;
  }

  if (isSandboxArguments(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) return existing;
    const copy = createSandboxArguments([], unrestrictedArgumentObjects.has(value) ? {callee: undefined} : undefined);
    state.seen.set(value, copy);
    (yield copySandboxArgumentPropertiesOperation(value, copy, (entry, key) =>
      copyFromSandboxNode(entry, state, joinPath(path, key), options, depth + 1)
    ));
    return copy;
  }

  if (isPlainObject(value) || isSandboxModuleNamespace(value)) {
    const existing = state.seen.get(value);
    if (existing !== undefined) {
      return existing;
    }

    const copy = createPlainObject(hasNullObjectPrototype(value) || Object.getPrototypeOf(value) === null) as Record<
      string,
      unknown
    >;
    state.seen.set(value, copy);

    for (const entry of getEnumerableObjectEntries(value, path)) {
      defineOwnDataProperty(
        copy,
        entry.key,
        (yield copyFromSandboxNode(entry.value, state, joinPath(path, entry.key), options, depth + 1))
      );
    }

    return copy;
  }

  throw new TypeError(`Unsupported sandbox value at ${path}: ${describeValue(value)}`);
}

function isSandboxPrimitive(value: unknown): value is SandboxPrimitive {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean" ||
    typeof value === "symbol"
  );
}


function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

function createPlainObject(useNullPrototype: boolean): SandboxObject {
  return (useNullPrototype ? Object.create(null) : {}) as SandboxObject;
}

export function defineOwnDataProperty(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    writable: true,
    value
  });
}

function getEnumerableObjectEntries<TValue>(
  value: Record<string, TValue>,
  path: string,
  includeSymbols = true
): Array<{ key: string | symbol; value: TValue }> {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const entries: Array<{ key: string | symbol; value: TValue }> = [];

  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key === "symbol" && (!includeSymbols || internalSymbols.has(key))) continue;
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
    if (!descriptor.enumerable) {
      continue;
    }

    if ("get" in descriptor || "set" in descriptor) {
      throw new TypeError(`Unsupported sandbox value at ${joinPath(path, key)}: accessor property`);
    }

    entries.push({
      key,
      value: descriptor.value as TValue
    });
  }

  return entries;
}

function getEnumerableArrayEntries<TValue>(
  value: TValue[],
  path: string,
  includeSymbols = true
): Array<{ key: string | symbol; value: TValue }> {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const entries: Array<{ key: string | symbol; value: TValue }> = [];

  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key === "symbol" && (!includeSymbols || internalSymbols.has(key))) continue;
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)!.value as PropertyDescriptor;
    if (key === "length" || !descriptor.enumerable) {
      continue;
    }

    if ("get" in descriptor || "set" in descriptor) {
      throw new TypeError(
        `Unsupported sandbox value at ${joinArrayPath(path, key)}: accessor property`
      );
    }

    entries.push({
      key,
      value: descriptor.value as TValue
    });
  }

  return entries;
}

export function isArrayIndexKey(value: string): boolean {
  if (value === "") {
    return false;
  }

  const index = Number(value);
  return Number.isInteger(index) && index >= 0 && index < 4_294_967_295 && String(index) === value;
}

function describeValue(value: unknown): string {
  if (typeof value === "function") {
    return "function";
  }

  if (typeof value === "bigint" || typeof value === "symbol") {
    return typeof value;
  }

  if (typeof value === "object" && value !== null) {
    return nativeConstructorName(value) ?? "Object";
  }

  return typeof value;
}

function joinPath(path: string, key: string | symbol): string {
  if (typeof key === "symbol") return `${path}[${String(key)}]`;
  return path === "<root>" ? `<root>.${key}` : `${path}.${key}`;
}

function joinArrayPath(path: string, key: string | symbol): string {
  if (typeof key === "symbol") return `${path}[${String(key)}]`;
  return isArrayIndexKey(key) ? `${path}[${key}]` : joinPath(path, key);
}
import { captureJobContext, SandboxJobQueue } from "./jobs.js";
