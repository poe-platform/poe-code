import {arrayBufferLength, arrayBufferDetached, arrayBufferOptions, isSandboxArrayBuffer} from "../interp/array-buffer.js";
import {projectHeapModuleInputs} from "./replay-inputs.js";
import { restrictedArgumentsAccessors } from "../interp/accessors.js";
import {dynamicCompilations, type DynamicCompilationProgress} from "../parse/dynamic-compilation.js";
import {hostInputStates, mapHostInputProgress, reconnectHostInput, resolveHostInputIdentity, type HostInputProgress} from "../interp/host-input-state.js";
import {buildDynamicCompilationSyntax} from "../parse/parser.js";
import {mapImportExpression, mapBindingExpression, mapBinaryConversionState, mapUpdateExpression} from "../interp/generator-expression-state.js";
import {reflectionFrames,reflectionMethods,mapReflectionFrame,type ReflectionFrame} from "../interp/reflection-frame.js";
import {iteratorHelperExecutions, iteratorHelperFrames, mapIteratorHelperFrame, type IteratorHelperFrame} from "../interp/iterator-helper-frame.js";
import {promiseThenFrames,mapPromiseThenFrame,type PromiseThenFrame} from "../interp/promise-then-frame.js";
import {mapSavedCall} from "../interp/iterator-consumer-state.js";
import {nativeStringFrames, mapNativeStringFrame, type NativeStringFrame} from "../interp/native-string-frame.js";
import {iteratorConsumerStates, mapIteratorConsumerState, type IteratorConsumerState} from "../interp/iterator-consumer-state.js";
import {classConstructorNode} from "../parse/class-constructor.js";
import {TailCallHandoff, tailCallPositions} from "../interp/tail-call.js";
import {importGroupContext, promiseImportGroups} from "../interp/import-group.js";
import {sourceModuleGraphSnapshots, type SourceModuleGraphSnapshot} from "../modules/source-graph.js";
import {enqueueThenableInvocation} from "../interp/promise.js";
import {parseSourceModule} from "../parse/source-module.js";
import {evaluateResourceScope,resourceSuspension} from "../interp/resource-management.js";
import { promiseCancellationOwners } from "../interp/cancel.js";
import { activeFunctionRealmPrototypes, intrinsicRealmContexts } from "../interp/function-realm.js";
import { prepareLegacyBlockFunctions, prepareLegacyEvalFunctions } from "../interp/legacy-block-functions.js";
import { createExecutionRoot, createEntryPointAwait } from "../parse/execution-root.js";
import { observeSandboxPromise, promiseRejectionOwners } from "../interp/promise-tracker.js";
import { hostCallInvocations } from "../interp/host-call-state.js";
import { isFatalHostError, HostCallResumabilityError, UnresolvedReplayCapabilityError, type HostCallJournal } from "../interp/host-call.js";
import { createWeakReferenceState, weakReferenceStates } from "../interp/weak-reference.js";
import { finalizationRegistryStates } from "../interp/finalization-registry-state.js";
import { createOwnedFinalizationRegistryState, type FinalizationActivation } from "../interp/owned-finalization-registry.js";
import { Budget, SandboxError, type CompileOwner } from "../interp/budget.js";
import { createBoundFunction } from "../interp/bound-function.js";
import { invokeBuiltinClosure } from "../interp/builtin-call.js";
import { getGeneratorProperties } from "../interp/generator-properties.js";
import { restoreRegexProperties } from "./regexp-properties.js";
import { classOrigins, createClassConstructor, createConstructionEnvironment, type Field } from "../interp/classes.js";
import { constructionStates, type ConstructionState } from "../interp/construction-state.js";
import { mapIteratorSnapshot } from "../interp/iteration.js";
import { atomicWaitStates, atomicWaitOrders } from "../interp/atomic-wait-state.js";
import { waitForAtomicValue } from "../interp/atomic-wait.js";
import { cloneSharedArrayBufferStorage, isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "../interp/shared-array-buffer.js";
import { runResources, withRunResources } from "../interp/resources.js";
import { prepareAsyncFunctionReturn, createGeneratorInstance, createClosureScope, createInterpretedClosure, executeAsyncFunction, type AsyncEvaluationContext } from "../interp/async.js";
import { createBuiltinBindings } from "../interp/globals.js";
import { listIntrinsicIdentities, resolveIntrinsicIdentity, getRealmGlobalObject } from "../interp/intrinsics.js";
import { allocateGuestScopes, hydrateGuestScopes } from "./scope-frames.js";
import { createMappedSandboxArguments, mappedArgumentStates, sandboxArgumentsBrand, unrestrictedArgumentObjects } from "../interp/arguments.js";
import { getArrayValuesIntrinsic, markDescriptorObject } from "../interp/object-model.js";
import type { DynamicSource } from "../parse/dynamic-source.js";
import { functionStrictness } from "../parse/function-source.js";
import { createModuleEnvironment, resolveModuleFunction, type ModuleEnvironment } from "../modules/registry.js";
import { moduleFunctionOrigins } from "../interp/module-function-origin.js";
import {hostConstructors, readGuestReference, importHostCapability, isGuestHostObject, hostObjectMethod, hostObjectMethods, restoreHostObject} from "../interp/host-capabilities.js";
import { hostFunctionMetadata } from "../interp/host-function-metadata.js";
import { assertResourceScopeState } from "../interp/resource-management.js";
import { asyncFunctionResultOwners, asyncFunctionSuspensionNotifications, asyncFunctionHandlers, asyncFunctionDrivers, bindAsyncFunctionSignal, createAsyncFunctionHandler, type AsyncFunctionDriver } from "../interp/async-function-driver.js";
import { asyncGeneratorDrivers, asyncGeneratorRequestOwners, bindAsyncGeneratorSignal, createAsyncGeneratorHandler, rejectGeneratorQueue, type AsyncGeneratorDriver } from "../interp/async-generator-driver.js";
import { registerTemplateObject } from "../interp/template-objects.js";
import type { SandboxArray } from "../interp/values.js";
import { restorePropertyDescriptors } from "./property-descriptors.js";
import { getCollectionProperties } from "../interp/collection-properties.js";
import { registerGeneratorOrigin, getGeneratorOrigin } from "../interp/closure-origin.js";
import {createThrowCompletion, type CompletionResult} from "../interp/exceptions.js";
import { toPropertyKey } from "../interp/property-key.js";
import { CompileScope } from "../interp/regex/compile-guard.js";
import { decodeTypedArrayStorage, restoreTypedArrayProperties } from "./typed-array.js";
import { nativeTypedArrayView } from "../interp/typed-array.js";
import { decodeArrayBufferStorage } from "./array-buffer.js";
import { decodeSharedArrayBufferStorage } from "./shared-array-buffer.js";
import { decodeDataViewStorage } from "./data-view.js";
import { restoreDateTime } from "../interp/date.js";
import { createRawJson } from "../interp/raw-json.js";
import { createModuleNamespace, moduleNamespaceBindings, moduleNamespaceScopes } from "../interp/module-namespace.js";
import { createSandboxBox } from "../interp/boxed.js";
import { createSandboxTemporalInstant } from "../interp/temporal-instant.js";
import { createSandboxTemporalZonedDateTime } from "../interp/temporal-zoned-date-time.js";
import { createSandboxTemporalDuration } from "../interp/temporal-duration.js";
import { createSandboxTemporalPlainTime } from "../interp/temporal-plain-time.js";
import { createSandboxTemporalPlainDateTime } from "../interp/temporal-plain-date-time.js";
import { createSandboxTemporalPlainDate } from "../interp/temporal-plain-date.js";
import { createSandboxTemporalPlainMonthDay } from "../interp/temporal-plain-month-day.js";
import { createSandboxTemporalPlainYearMonth } from "../interp/temporal-plain-year-month.js";
import { createSandboxDate } from "../interp/date.js";
import { createSandboxLocale } from "../interp/intl-locale.js";
import { createSandboxCollator, collatorState } from "../interp/intl-collator.js";
import { createSandboxListFormat } from "../interp/intl-listformat.js";
import { createSandboxRelativeTimeFormat } from "../interp/intl-relativetimeformat.js";
import { createGuestProxyCarrier, createGuestProxyRevoker, guestProxyStates, guestProxyRevokers } from "../interp/guest-proxy.js";
import { createSandboxDisplayNames } from "../interp/intl-displaynames.js";
import { createSandboxPluralRules } from "../interp/intl-pluralrules.js";
import { createSandboxDurationFormat } from "../interp/intl-durationformat.js";
import { createWeakCollection, setWeakEntry } from "../interp/weak-collection.js";
import { createSandboxSegmenter, createSandboxSegments, isSandboxSegmenter } from "../interp/intl-segmenter.js";
import { createSandboxNumberFormat, numberFormatState } from "../interp/intl-numberformat.js";
import { createSandboxDateTimeFormat, dateTimeFormatState } from "../interp/intl-datetimeformat.js";
import { restoreBoxedProperties } from "./boxed.js";
import { sandboxErrorNames, sandboxErrorTypes } from "../error/shape.js";
import { SnapshotMismatchError } from "../restore.js";
import { createCoercionContext, evaluateNode, invokeJobCall, Scope, setSandboxProperty } from "../interp/interpreter.js";
import { getGuestFunctionProperties, getGuestFunctionProperty, getSandboxDataProperty, materializeFunctionProperties, registerGuestClosure, releaseObjectPrototype, setSandboxPrototype, storePrototype } from "../interp/object-model.js";
import { functionSources } from "../parse/function-source.js";
import { reconnectHostInputFunction, wrapCallerInjectedBindings, type CallerInjectedBinding, type RealmBridge } from "../interp/host-bridge.js";
import { restoreSandboxCollectionIterator } from "../interp/collection-iterator.js";
import { restoreSandboxArrayIterator } from "../interp/array-iterator.js";
import { restoreSandboxStringIterator } from "../interp/string-iterator.js";
import { iteratorWrapperStates } from "../interp/iterator-wrapper.js";
import { disposableStackStates, type DisposableResource } from "../interp/disposable-stack.js";
import { textEncoderInstances } from "../interp/globals/text-encoder.js";
import { asyncDisposableStackStates, asyncCleanupStates, createAsyncCleanupHandler, type AsyncCleanupState, type AsyncDisposableResource } from "../interp/async-disposable-stack.js";
import { iteratorHelperStates } from "../interp/iterator-helper.js";
import { privateElements, type PrivateName, type PrivateElement } from "../interp/private-state.js";
import { importedPromiseOrigins, promiseStates } from "../interp/promise-state.js";
import { promiseResolvingFunctions } from "../interp/promise-resolvers.js";
import { createPendingPromiseCapability, pendingPromiseRejectors, attachPendingPromiseReaction, createPromiseAdoptionBridge, createPromiseAggregateHandler, createPromiseFinallyHandler } from "../interp/promise.js";
import { promiseAggregateStates, promiseAggregateEntries, linkPromiseAggregateProducer, type PromiseAggregateState } from "../interp/promise-continuations.js";
import { createPromiseCapabilityExecutor } from "../interp/promise.js";
import { createThenableBridge } from "../interp/promise.js";
import { thenableContinuations } from "../interp/promise-continuations.js";
import type { PromiseCapabilityExecutorState, PromiseFinallyHandler } from "../interp/promise-continuations.js";
import { promiseAdoptionBridges, promiseContinuations, trackPromiseContinuation, type PromiseContinuation } from "../interp/promise-continuations.js";
import { SandboxJobQueue, captureJobContext, runPromiseJob } from "../interp/jobs.js";
import { symbolRegistries, symbolRegistryOrigins } from "../interp/symbol-registry.js";
import { isSandboxPromise, isSandboxGenerator, getPromiseProperties } from "../interp/values.js";
import type { PrivateElementData } from "./guest-heap.js";
import type { AsyncResourceData } from "./guest-heap.js";

function restoreAsyncResources(resources: SerializedSnapshotValue | AsyncResourceData<SerializedSnapshotValue>[], state: RestoreState): AsyncDisposableResource[] {
  if (!Array.isArray(resources)) return deserializeValue(resources, state) as AsyncDisposableResource[];
  return (resources as AsyncResourceData<SerializedSnapshotValue>[]).map(resource => {
    const method = deserializeValue(resource.method, state);
    if (method !== undefined && !isSandboxClosure(method)) throw new TypeError("Invalid async disposer.");
    return {method, receiver: deserializeValue(resource.receiver, state) as SandboxValue,
      args: resource.args.map(arg => deserializeValue(arg, state) as SandboxValue), syncFallback: resource.syncFallback,
      ...(resource.synchronous === undefined ? {} : {synchronous: resource.synchronous})};
  });
}

function restorePrivateElements<T>(entries: PrivateElementData<T>[], decode: (entry: T) => SandboxValue): Map<PrivateName, PrivateElement> {
  const result = new Map<PrivateName, PrivateElement>();
  for (const entry of entries) {
    const name = decode(entry.name) as PrivateName;
    if (entry.kind === "accessor") {
      const get = decode(entry.get), set = decode(entry.set);
      if (get !== undefined && !isSandboxClosure(get) || set !== undefined && !isSandboxClosure(set)) throw new TypeError("Invalid private accessor.");
      result.set(name, { kind: "accessor", get, set });
    } else {
      const value = decode(entry.value);
      if (entry.kind === "method") {
        if (!isSandboxClosure(value)) throw new TypeError("Invalid private method.");
        result.set(name, { kind: "method", value });
      } else result.set(name, { kind: "field", value });
    }
  }
  return result;
}
import type { SandboxObject } from "../interp/values.js";
import { restoreSandboxRegExpIterator } from "../interp/regexp-iterator.js";
import { wellKnownSymbols } from "../interp/symbols.js";
import { restoreSymbolProperties } from "./symbols.js";
import { restoreDateProperties } from "./date-properties.js";
import { isArrayIndexKey, isSandboxClosure, isSandboxMap, isSandboxSet, isSandboxRegex, getRegexProperties } from "../interp/values.js";
import {
  createSandboxArguments,
  createSandboxClosure,
  createSandboxGenerator,
  createSandboxMap,
  createSandboxPromise,
  createSandboxRegex, createSandboxRegexFromPattern, getSandboxRegexPattern,
  createSandboxSet,
  reconcileCompiledValues,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxGenerator,
  type SandboxPromise,
  type SandboxValue
} from "../interp/values.js";
import {
  createGeneratorChannel,
  restoreGeneratorChannel,
  type GeneratorCompletion
} from "../interp/generator.js";
import { hashCompilationSource, hashParsedAst, hashSource } from "../parse/hash.js";
import { getFunctionLength } from "../parse/bindings.js";
import {
  parseExecutableModule,
  type ArrowFunctionExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Module,
  type ParseResult
} from "../parse/parser.js";
import {
  createUnknownModuleMessage,
  type ModuleExports,
  type ModuleEnvironmentOptions,
  type ModuleRegistry
} from "../modules/registry.js";
import { interpret } from "../interp/interpreter.js";
import { bindPattern } from "../interp/patterns.js";
import { resolvePendingHostCallResumePolicy } from "./policy.js";
import { validateInterpreterSnapshot, validateSnapshotSourceHash } from "./validation.js";
import type {
  RuntimeCallFrame,
  RuntimePendingPromise,
  RuntimeScopeFrame,
  SerializedClosureValue,
  SerializedGeneratorValue,
  SerializedHeapValue,
  SerializedPromiseValue,
  SerializedReferenceValue,
  RuntimeSnapshotValue,
  SerializedPendingPromise,
  SerializedScopeFrame,
  SerializedSnapshot,
  SerializedSnapshotValue
} from "./serialize.js";

type SnapshotId = RuntimeScopeFrame["id"];

export type RestoreOptions = {
  realm?: RealmBridge;
  hostBindings?: SerializedSnapshotValue;
  sharedStorage?: SerializedSnapshotValue;
  jobs?: SandboxJobQueue;
  globals?: Pick<Parameters<typeof createBuiltinBindings>[0], "sink" | "random" | "clock">;
  shouldCheckpoint?: () => boolean;
  onYield?: AsyncEvaluationContext["onYield"];
  hostCalls?: HostCallJournal;
  source: string;
  importSpecifiers?: readonly string[];
  modules?: ModuleRegistry;
  moduleOptions?: Pick<ModuleEnvironmentOptions, "nativePromises" | "promiseReplacements" | "prepareInputPromise" | "hostInputIdentity">;
  budget?: Budget;
  signal?: AbortSignal;
};

export type RestoredCallFrame = RuntimeCallFrame & {
  awaitingPromise?: RuntimePendingPromise;
  node: ParseResult;
  scope: Scope;
};

export type RestoredScopeFrame = RuntimeScopeFrame & {
  scope: Scope;
};

export type RestoredSnapshot = {
  builtinBindings?: ReturnType<typeof createBuiltinBindings>;
  rootScope?: Scope;
  activateAtomicWaits(): Promise<void>;
  ast: Module;
  budget: Budget;
  callStack: RestoredCallFrame[];
  currentAstNodeId: number;
  currentNode: ParseResult;
  currentScope: Scope;
  moduleBindings: Record<string, SandboxValue>;
  pendingPromises: RuntimePendingPromise[];
  scopeChain: RestoredScopeFrame[];
  signal?: AbortSignal;
  sourceHash: string;
};

type RestoreState = {
  resources?: import("../interp/resources.js").RunResources;
  jobs: SandboxJobQueue;
  realm?: RealmBridge;
  hostInputIdentity?: import("../interp/host-input-state.js").HostInputIdentity;
  hostBuffers: WeakSet<ArrayBufferLike>;
  builtinBindings?: ReturnType<typeof createBuiltinBindings>;
  assertActive?: () => void;
  globals?: RestoreOptions["globals"] & {hostCalls?: HostCallJournal};
  shouldCheckpoint?: () => boolean;
  onYield?: AsyncEvaluationContext["onYield"];
  onAwaitReady?: () => void;
  executionRoots: AsyncFunctionDriver[];
  hostCalls?: HostCallJournal;
  resumeHostCalls: Array<{resume: () => void; imported?: {call: number; node: number}}>;
  finalizationActivation: FinalizationActivation;
  atomicWaits: Array<{order: number; activate: () => Promise<() => void>}>;
  moduleFunctions: ModuleEnvironment;
  thenableBridges: Map<number, ReturnType<typeof createThenableBridge>>;
  constructionEnvironments: Map<number, NonNullable<NonNullable<AsyncEvaluationContext["functionEnvironment"]>["construction"]>>;
  promiseReactionRecords: Map<SandboxPromise, {settlement?: Extract<PromiseContinuation, {kind: "reaction"}>["settlement"]; queuedOrder?: number; source: SandboxPromise; capability: ReturnType<typeof createPendingPromiseCapability>; onFulfilled: SandboxValue; onRejected: SandboxValue;
    iterator?: Extract<PromiseContinuation, {kind: "reaction"}>["iterator"];
    call?: Extract<PromiseContinuation, {kind: "reaction"}>["call"];
    aggregate?: SandboxPromise;
    reactionCapability?: Extract<PromiseContinuation, {kind: "reaction"}>["capability"]}>;
  promiseReactionOrders: Map<SandboxPromise, SandboxPromise[]>;
  pendingCapabilities: WeakMap<SandboxPromise, ReturnType<typeof createPendingPromiseCapability>>;
  symbolRegistries: Map<number, Map<string, symbol>>;
  restoredSymbolRegistries: Map<number, ReturnType<typeof createSandboxMap>>;
  previousSymbolRegistries: Map<Budget, ReturnType<typeof symbolRegistries.get>>;
  guestScopes: Map<number, Scope>;
  rootNode: ParseResult;
  signal?: AbortSignal;
  intrinsicBudgets: Map<number, Budget>;
  initializeIterators: Array<() => void>;
  detachBuffers: Array<() => void>;
  budget: Budget;
  compilation: CompileScope;
  heap: Record<string, SerializedHeapValue>;
  heapValueById: Map<number, RuntimeSnapshotValue>;
  inputObjects: Map<string, object | symbol>;
  resolvingStorage: Set<number>;
  moduleBindings: Record<string, SandboxValue>;
  nodeById: Map<number, ParseResult>;
  dynamicSources: Map<number, DynamicSource>;
  pendingPromiseById: Map<SnapshotId, RuntimePendingPromise>;
  serializedScopeById: Map<SnapshotId, SerializedScopeFrame>;
  scopeById: Map<SnapshotId, Scope>;
  scopeFrameById: Map<SnapshotId, RuntimeScopeFrame>;
};

export function restore(
  snapshot: SerializedSnapshot,
  options: RestoreOptions,
  owner?: CompileOwner
): RestoredSnapshot {
  const budget = options.budget ?? new Budget();
  const operation = budget.acquireCompileOwner(false, owner);
  const finishData = budget.provisionDataUsage(0);
  const compilation = new CompileScope(operation.owner);
  const finalizationActivation: FinalizationActivation = {phase:"pending",pending:[],rollback:[]};
  let failure: {reason: unknown} | undefined;
  let restored!: RestoredSnapshot;
  const cleanupErrors: unknown[] = [];
  const intrinsicBudgets = new Map<number, Budget>();
  const previousSymbolRegistries = new Map<Budget, ReturnType<typeof symbolRegistries.get>>();
  const resumeStepCounting = budget.suspendStepCounting();
  try {
    validateSnapshotSourceHash(snapshot);
    const compiling = snapshot.sourceHash.startsWith("raw:");
    let currentSourceHash: string;
    try {
      currentSourceHash = compiling ? hashCompilationSource(options.source, snapshot.sourceType, options.importSpecifiers)
        : snapshot.sourceType === "module" ? hashSource(options.source, operation.owner, true, "module", true)
        : options.importSpecifiers === undefined ? hashSource(options.source, operation.owner, true, undefined, true)
        : hashParsedAst(parseExecutableModule(options.source, "<input>", operation.owner, options.importSpecifiers, undefined, true));
    } catch (error) {
      if (error instanceof SandboxError) throw error;
      throw new Error(
        `source changed since snapshot was taken (hash ${snapshot.sourceHash} expected, but current source could not be hashed); pass --reset to discard`
      );
    }

    if (snapshot.sourceHash !== currentSourceHash) {
      throw new SnapshotMismatchError(snapshot.sourceHash, currentSourceHash);
    }

    const ast = compiling ? parseExecutableModule("")
      : snapshot.sourceType === "module" ? parseSourceModule(options.source, "<input>", operation.owner, {admittedSource: true}).module
      : parseExecutableModule(options.source, "<input>", operation.owner, options.importSpecifiers, undefined, true);
    const nodeById = indexAstNodes(ast);
    const dynamicSources = new Map<number, DynamicSource>();
    validateInterpreterSnapshot(snapshot, nodeById, budget, dynamicSources, operation.owner);
    const currentNode = nodeById.get(snapshot.currentAstNodeId);

    if (currentNode === undefined) {
      throw new Error(`Snapshot references unknown AST node ${snapshot.currentAstNodeId}.`);
    }

    const suppliedModules = projectHeapModuleInputs(options.modules ?? {}, snapshot.heap);
    const inputObjects = new Map<string, object | symbol>();
    if (Object.values(snapshot.heap ?? {}).some(node => node.kind === "scope-frame" && node.moduleInput !== undefined)) {
      for (const frame of Object.values(snapshot.heap ?? {})) {
        if (frame.kind !== "host-input") continue;
        for (const [native, guest] of frame.copies) {
          const closure = typeof guest === "object" && guest !== null && "kind" in guest && guest.kind === "ref" ? snapshot.heap![String(guest.id)] : undefined;
          if (closure?.kind !== "host-function" && closure?.kind !== "module-function") continue;
          if (!("id" in native)) throw new TypeError("Missing host input function identity.");
          const value = resolveHostInputIdentity(native.id, options.moduleOptions?.hostInputIdentity, inputObjects);
          const capability = closure.kind === "host-function" ? closure.capability : `host:${JSON.stringify([closure.module, ...closure.path])}`;
          reconnectHostInputFunction(value, capability, {...options, budget, compileOwner: operation.owner});
        }
      }
    }
    const pendingYields: import("../interp/async.js").InterpreterYieldPoint[] = [];
    const executionRoots: AsyncFunctionDriver[] = [];
    const onAwaitReady = options.onYield === undefined ? undefined : () => {
      if (executionRoots.some(driver => driver.phase === "running")) return;
      for (const point of pendingYields.splice(0)) options.onYield!(point);
    };
    const state: RestoreState = {
      resources: runResources.getStore(), jobs: options.jobs ?? new SandboxJobQueue(),
      realm: options.realm, hostInputIdentity: options.moduleOptions?.hostInputIdentity,
      hostBuffers: new WeakSet(),
      assertActive: options.realm?.assertActive.bind(options.realm),
      globals: {...options.globals, hostCalls: options.hostCalls ?? options.realm?.hostCalls},
      onYield: options.onYield === undefined ? undefined : point => {
        if (point.kind === "await" || point.kind === "checkpoint") pendingYields.push(point);
        else options.onYield!(point);
      },
      onAwaitReady, executionRoots, shouldCheckpoint: options.shouldCheckpoint,
      hostCalls: options.hostCalls ?? options.realm?.hostCalls,
      resumeHostCalls: [],
      finalizationActivation,
      atomicWaits: [],
      moduleFunctions: createModuleEnvironment(suppliedModules, {...options.moduleOptions,budget,compileOwner:operation.owner,signal:options.signal,hostCalls:options.hostCalls,realm:options.realm}),
      promiseReactionRecords: new Map(),
      constructionEnvironments: new Map(),
      thenableBridges: new Map(),
      promiseReactionOrders: new Map(),
      pendingCapabilities: new WeakMap(),
      guestScopes: new Map(),
      rootNode: currentNode,
      signal: options.signal,
      intrinsicBudgets,
      previousSymbolRegistries,
      restoredSymbolRegistries: new Map(),
      symbolRegistries: new Map(),
      initializeIterators: [],
      detachBuffers: [],
      budget,
      compilation,
      heap: snapshot.heap ?? {},
      heapValueById: new Map(), inputObjects,
      resolvingStorage: new Set(),
      moduleBindings: restoreModuleBindings(snapshot.moduleBindings, options.modules, {
        ...options.moduleOptions,
        budget,
        compileOwner: operation.owner,
        signal: options.signal,
        realm: options.realm
      }),
      nodeById,
      dynamicSources,
      pendingPromiseById: new Map(),
      serializedScopeById: new Map(snapshot.scopeChain.map((frame) => [frame.id, frame])),
      scopeById: new Map(),
      scopeFrameById: new Map()
    };

    // Input Symbols cross the bridge unchanged. Reconnect them before any
    // property keys or saved values acquire a fresh heap identity.
    for (const frame of Object.values(state.heap)) {
      if (frame.kind !== "host-input") continue;
      for (const [native, guest] of frame.copies) {
        if (typeof guest !== "object" || guest === null || !("kind" in guest) || guest.kind !== "ref" || typeof guest.id !== "number") continue;
        const symbol = state.heap[String(guest.id)];
        if (symbol?.kind !== "symbol") continue;
        if (!("id" in native)) throw new TypeError("Missing host input symbol identity.");
        const value = resolveHostInputIdentity(native.id, options.moduleOptions?.hostInputIdentity, inputObjects);
        if (typeof value !== "symbol" || value.description !== symbol.description || symbol.wellKnown !== undefined)
          throw new TypeError("Host input resolver returned a different symbol.");
        const existing = state.heapValueById.get(guest.id);
        if (existing !== undefined && existing !== value) throw new TypeError("Conflicting host input symbol identities.");
        state.heapValueById.set(guest.id, value);
      }
    }

    for (const [id, node] of Object.entries(state.heap)) {
      if (node.kind !== "host-object") continue;
      if (options.realm === undefined) throw new TypeError("Live host object restoration requires a realm.");
      const native = resolveHostInputIdentity(node.identity, options.moduleOptions?.hostInputIdentity, inputObjects);
      if (typeof native !== "object" || native === null) throw new TypeError("Invalid restored host object.");
      const guest = importHostCapability(native, options.realm.owner);
      if (!isGuestHostObject(guest)) throw new TypeError("Resolver did not return a live host object.");
      state.heapValueById.set(Number(id), guest);
    }

    const constructors = new Set<SandboxClosure>();
    for (const [id, node] of Object.entries(state.heap)) {
      if (node.kind !== "host-constructor") continue;
      if (options.realm === undefined) throw new TypeError("Host constructor restoration requires a realm.");
      const reference = resolveHostInputIdentity(node.identity, options.moduleOptions?.hostInputIdentity, inputObjects);
      const constructor = readGuestReference(reference, options.realm.owner);
      if (!isSandboxClosure(constructor) || !hostConstructors.has(constructor)) throw new TypeError("Resolver did not return a host constructor.");
      if (constructors.has(constructor)) throw new TypeError("Distinct host constructor identities require distinct constructors.");
      constructors.add(constructor);
      const {check} = hostConstructors.get(constructor)!;
      if ((node.check === undefined) !== (check === undefined)) throw new TypeError("Changed host constructor instance check.");
      state.heapValueById.set(Number(id), constructor);
      if (node.check !== undefined) state.heapValueById.set((node.check as SerializedReferenceValue).id, check!);
    }
    for (const [id, node] of Object.entries(state.heap)) {
      if (node.kind !== "host-constructor" && node.kind !== "host-constructor-check") continue;
      const value = state.heapValueById.get(Number(id)) as SandboxClosure;
      state.initializeIterators.push(() => {
        if (node.state.prototype !== undefined)
          setSandboxPrototype(value, deserializeValue(node.state.prototype, state) as object | null, budget);
        restorePropertyDescriptors(materializeFunctionProperties(value), node.state.properties,
          entry => deserializeValue(entry as SerializedSnapshotValue, state));
        if (node.state.privateElements !== undefined) privateElements.set(value,
          restorePrivateElements(node.state.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      });
    }

    const guestFrames = new Map<number, Extract<SerializedHeapValue, { kind: "scope-frame" }>>();
    for (const [id, node] of Object.entries(state.heap)) {
      if (node.kind === "scope-frame") guestFrames.set(Number(id), node);
    }
    state.guestScopes = allocateGuestScopes(guestFrames, budget);
    hydrateGuestScopes(guestFrames, state.guestScopes,
      value => deserializeValue(value as SerializedSnapshotValue, state) as SandboxValue, budget);

    const pendingPromises = snapshot.pendingPromises.map((entry) =>
      restorePendingPromise(entry, state)
    );
    const scopeChain = snapshot.scopeChain.map((frame) => restoreScopeFrame(frame, state));
    const currentScopeId = snapshot.callStack.at(-1)?.scopeId ?? scopeChain.at(-1)?.id;

    if (currentScopeId === undefined) {
      throw new Error("Snapshot does not contain a scope to resume.");
    }

    const currentScope = state.scopeById.get(currentScopeId);
    if (currentScope === undefined) {
      throw new Error(`Snapshot references unknown scope ${String(currentScopeId)}.`);
    }
    const rootScope = snapshot.rootScope === undefined ? undefined : state.guestScopes.get(snapshot.rootScope.id);
    if (snapshot.rootScope !== undefined && rootScope === undefined) throw new TypeError("Invalid saved root scope.");

    const callStack = snapshot.callStack.map((frame) => restoreCallFrame(frame, state));
    const hostBindings = options.hostBindings === undefined ? [] : deserializeValue(options.hostBindings, state);
    const sharedStorage = options.sharedStorage === undefined ? [] : deserializeValue(options.sharedStorage, state);
    const hostObjects = Object.entries(state.heap).flatMap(([id, node]) => node.kind !== "host-object" ? [] : [{
      guest: state.heapValueById.get(Number(id)) as SandboxObject,
      prototype: node.prototype === undefined ? undefined : deserializeValue(node.prototype, state) as SandboxObject | null,
      expandos: node.expandos === undefined ? undefined : deserializeValue(node.expandos, state) as SandboxObject,
      methods: node.methods.map(([name, method]) => [name, deserializeValue(method, state) as SandboxClosure] as [string, SandboxClosure])
    }]);
    for (const initialize of state.initializeIterators) initialize();
    for (const object of hostObjects) restoreHostObject(object.guest, object.prototype, object.expandos, object.methods);
    for (const scope of state.guestScopes.values()) {
      if (scope.moduleEnvironment !== undefined) {
        for (let input = scope.moduleEnvironment.input; input !== undefined; input = input.previous as unknown as HostInputProgress | undefined) {
          hostInputStates.get(input)!.objects = inputObjects;
          reconnectHostInput(input, options.moduleOptions?.hostInputIdentity);
          for (const [native, guest] of hostInputStates.get(input)!.seen)
            if (isSandboxPromise(guest)) options.moduleOptions?.nativePromises?.set(native, guest);
        }
        scope.moduleEnvironment = createModuleEnvironment(suppliedModules,{
          ...options.moduleOptions, budget,compileOwner:operation.owner,signal:options.signal,hostCalls:options.hostCalls,realm:options.realm
        },scope.moduleEnvironment);
      }
    }
    // Patterns share normal heap hydration, but become immutable before guest execution.
    const patterns: object[] = [...state.heapValueById.values()].filter(isSandboxRegex).map(getSandboxRegexPattern);
    const frozenPatterns = new Set<object>();
    while (patterns.length > 0) {
      const value = patterns.pop()!;
      if (frozenPatterns.has(value)) continue;
      frozenPatterns.add(value);
      for (const child of Object.values(value)) if (child !== null && typeof child === "object") patterns.push(child);
      Object.freeze(value);
    }
    for (const scope of state.guestScopes.values()) {
      if (scope.resourceState !== undefined) assertResourceScopeState(scope.resourceState);
    }

    for (const detach of state.detachBuffers) detach();
    reconcileCompiledValues(
      budget,
      [
        ...currentScope.retainedDataRoots(),
        ...(rootScope?.retainedDataRoots() ?? []),
        ...pendingPromises.flatMap((pending) =>
          Object.values(pending).filter(isSandboxSnapshotValue)
        )
      ],
      compilation
    );

    const orders = new Set<number>();
    for (const wait of state.atomicWaits) {
      if (orders.has(wait.order)) throw new TypeError("Duplicate atomic wait order.");
      orders.add(wait.order);
    }
    const reactions = [...state.promiseReactionOrders].flatMap(([source, results]) => results.map(reaction => {
      const record = state.promiseReactionRecords.get(reaction);
      if (record === undefined || record.source !== source) throw new TypeError("Invalid restored promise reaction.");
      state.promiseReactionRecords.delete(reaction);
      return record;
    }));
    if (state.promiseReactionRecords.size !== 0) throw new TypeError("Unlisted restored promise reaction.");
    if (!Array.isArray(hostBindings)) throw new TypeError("Invalid restored host bindings.");
    if (!Array.isArray(sharedStorage) || !sharedStorage.every(isSandboxSharedArrayBuffer))
      throw new TypeError("Invalid restored shared storage.");
    if (sharedStorage.length > 0 && state.hostCalls === undefined)
      throw new TypeError("Restoring shared storage requires its host journal.");
    for (const entry of hostBindings) {
      const invocation = entry as unknown as import("../interp/host-call-state.js").HostCallInvocation;
      if (invocation.retainedRecovery !== undefined && invocation.retainedRecovery !== true) throw new TypeError("Invalid retained resource recovery declaration.");
      if (!isSandboxClosure(invocation.capability) || !Array.isArray(invocation.args) || !Array.isArray(invocation.callbacks))
        throw new TypeError("Invalid restored host binding.");
      if (invocation.promiseProperties !== undefined) {
        const promises = new Set<SandboxPromise>();
        if (!Array.isArray(invocation.promiseProperties)) throw new TypeError("Invalid host Promise properties.");
        for (const pair of invocation.promiseProperties) {
          if (!Array.isArray(pair) || pair.length !== 2 || !isSandboxPromise(pair[0]) ||
              pair[1] === null || typeof pair[1] !== "object" ||
              ![null, Object.prototype].includes(Object.getPrototypeOf(pair[1])))
            throw new TypeError("Invalid host Promise properties.");
          if (promises.has(pair[0])) throw new TypeError("Duplicate host Promise properties.");
          promises.add(pair[0]);
        }
      }
    }
    for (const buffer of sharedStorage) state.hostCalls!.registerSharedStorage(buffer);
    finalizationActivation.phase = "active";
    finalizationActivation.rollback.length = 0;
    for (const dispatch of finalizationActivation.pending.splice(0)) dispatch();

    if (state.atomicWaits.length > 0) for (const record of reactions) {
      trackPromiseContinuation(record.capability.promise, {kind: "reaction", phase: "waiting",
        source: record.source, onFulfilled: record.onFulfilled, onRejected: record.onRejected,
        ...(record.queuedOrder === undefined ? {} : {queuedOrder: record.queuedOrder}),
        ...(record.iterator === undefined ? {} : {iterator: record.iterator}),
        ...(record.call === undefined ? {} : {call: record.call}),
        ...(record.settlement === undefined ? {} : {settlement: record.settlement}),
        ...(record.reactionCapability === undefined ? {} : {capability: record.reactionCapability})});
      if (record.aggregate !== undefined) linkPromiseAggregateProducer(record.capability.promise, record.aggregate);
    }
    const resumeExecution = () => {
      resumeStepCounting();
      state.jobs.bind(() => {
        const withJob = captureJobContext();
        const callerFrames = new Set<object>();
        for (const reaction of reactions) {
          const frame = reaction.call?.frame;
          if (frame !== null && typeof frame === "object") callerFrames.add(frame);
        }
        for (const value of state.heapValueById.values()) {
          if (value !== null && typeof value === "object" && (iteratorConsumerStates.has(value) || nativeStringFrames.has(value) || promiseThenFrames.has(value) || iteratorHelperFrames.has(value) || reflectionFrames.has(value))) {
            const frame = (value as unknown as IteratorConsumerState).call?.frame;
            if (frame !== null && typeof frame === "object") callerFrames.add(frame);
          }
          if (!isSandboxGenerator(value)) continue;
          for (const expression of getGeneratorOrigin(value)?.expressionStates?.values() ?? []) {
            const frame = (expression.kind === "declaration" || expression.kind === "iterator-acquire" || expression.kind === "for-of-iterator" || expression.kind === "yield-delegate" || expression.kind === "spread" || expression.kind === "object-spread" || expression.kind === "object-rest" || expression.kind === "object-pattern" || expression.kind === "object") ? expression.call?.frame : "frame" in expression ? expression.frame : undefined;
            if (frame !== null && typeof frame === "object") callerFrames.add(frame);
          }
        }
        for (const value of state.heapValueById.values()) {
          const driver = value !== null && typeof value === "object" ? asyncFunctionDrivers.get(value) : undefined;
          if (driver !== undefined && driver.phase !== "waiting") bindAsyncFunctionSignal(driver, state.signal, budget);
          if (driver?.generator !== undefined && getGeneratorOrigin(driver.generator)?.checkpoint) {
            bindAsyncFunctionSignal(driver, state.signal, budget);
            const resume = () => runPromiseJob(() => {
              const aborted = state.signal?.aborted === true;
              return createAsyncFunctionHandler(driver, aborted ? "rejected" : "fulfilled", driver.generation, budget)
                .call(aborted ? [createThrowCompletion(state.signal!.reason, budget, []).value] : []);
            }).then(() => {
              if (driver.phase === "waiting") asyncFunctionSuspensionNotifications.get(driver)?.();
            }).catch(error => {
              driver.phase = "done";
              driver.generator!.state = "done";
              pendingPromiseRejectors.get(driver.capability.promise)!(error);
            });
            if (state.resources?.promiseTracker === undefined) void resume();
            else void state.resources.promiseTracker.withOperation(promiseRejectionOwners.get(driver.capability.promise), resume);
          }
          if (isSandboxGenerator(value) && value.async) {
            bindAsyncGeneratorSignal(value, state.signal, budget);
            const generatorDriver = asyncGeneratorDrivers.get(value);
            if (generatorDriver !== undefined && (getGeneratorOrigin(value)?.checkpoint || generatorDriver.frame !== undefined) && !callerFrames.has(value) && (generatorDriver.frame === undefined || !callerFrames.has(generatorDriver.frame))) {
              const resume = () => runPromiseJob(() => {
                const aborted = state.signal?.aborted === true;
                const handler = createAsyncGeneratorHandler(generatorDriver, aborted ? "rejected" : "fulfilled", generatorDriver.generation, budget);
                return invokeJobCall({phase: generatorDriver.frame === undefined ? "running" : "checkpoint", call: {
                  callee: handler, thisValue: undefined,
                  args: aborted ? [createThrowCompletion(state.signal!.reason, budget, []).value] : [],
                  ...(generatorDriver.frame === undefined ? {} : {frame: generatorDriver.frame as unknown as SandboxValue})
                }}, budget, {stack: [], thisValue: undefined, compilation: state.compilation}, state.signal);
              }).catch(error => rejectGeneratorQueue(generatorDriver, error));
              const request = generatorDriver.settling ?? generatorDriver.requests[0];
              if (state.resources?.promiseTracker === undefined) void resume();
              else void state.resources.promiseTracker.withOperation(request === undefined ? undefined : promiseRejectionOwners.get(request.capability.promise), resume);
            }
          }
        }

        const jobs: Array<{order: number; run: () => void}> = [...state.thenableBridges.values()].flatMap(bridge => {
          const pending=bridge.state.invocation ?? bridge.state.queued;
          if (pending===undefined) return [];
          const then=bridge.state.invocation?.call.callee ?? bridge.state.queued!.then;
          if (!isSandboxClosure(then)) throw new TypeError("Invalid thenable invocation.");
          return [{order:pending.order,run:()=>queueMicrotask(()=>withJob(()=>{
            const enqueue = () => importGroupContext.run(pending.importGroup,
              ()=>enqueueThenableInvocation(then,bridge,{budget,signal:state.signal,context:{stack:[],thisValue:undefined,compilation:state.compilation}}));
            if (state.resources?.promiseTracker === undefined) enqueue();
            else state.resources.promiseTracker.withOperation(bridge.state.rejectionOwner, enqueue);
          }))}];
        });
        for (const record of reactions) jobs.push({order: record.queuedOrder ?? Infinity, run: () => {
          const handler = isSandboxClosure(record.onRejected) ? asyncFunctionHandlers.get(record.onRejected) : undefined;
          if (handler !== undefined && handler.generation === handler.driver.generation) bindAsyncFunctionSignal(handler.driver, state.signal, budget, undefined, record.source);
          const attach = () => attachPendingPromiseReaction(record.source, record.capability, record.onFulfilled, record.onRejected, budget,
            {stack: [], thisValue: undefined, compilation: state.compilation}, record.reactionCapability, record.iterator, record.call, record.settlement);
          if (state.resources?.promiseTracker === undefined) attach();
          else state.resources.promiseTracker.withOperation(promiseRejectionOwners.get(record.capability.promise), attach);
          if (record.aggregate !== undefined) linkPromiseAggregateProducer(record.capability.promise, record.aggregate);
        }});
        jobs.sort((left, right) => left.order - right.order);
        for (const job of jobs) job.run();
      });
      for (const entry of hostBindings) {
        const invocation = entry as unknown as import("../interp/host-call-state.js").HostCallInvocation;
        const result = invocation.capability.call(invocation.args, {stack: [], thisValue: undefined, restoredHostCall: invocation});
        if (isSandboxPromise(result)) observeSandboxPromise(result, true);
      }
      // Imported inputs follow their declaration order even when heap traversal changes.
      const imported = state.resumeHostCalls.filter(entry => entry.imported !== undefined)
        .sort((left, right) => left.imported!.call - right.imported!.call || left.imported!.node - right.imported!.node);
      let nextImported = 0;
      for (const entry of state.resumeHostCalls)
        (entry.imported === undefined ? entry : imported[nextImported++]).resume();
    };
    if (state.atomicWaits.length === 0) resumeExecution();
    let activation: Promise<void> | undefined;
    let activationOwner: ReturnType<typeof runResources.getStore>;
    restored = {
      activateAtomicWaits() {
        if (state.atomicWaits.length > 0) {
          const owner = runResources.getStore();
          if (owner === undefined)
            return Promise.reject(new TypeError("Atomic wait activation requires a run resource owner."));
          if (activationOwner !== undefined && activationOwner !== owner)
            return Promise.reject(new TypeError("Atomic wait activation belongs to another run resource owner."));
          if (owner.signal.aborted) return Promise.reject(owner.signal.reason);
          activationOwner = owner;
        }
        return activation ??= state.atomicWaits.length === 0 ? Promise.resolve() : new Promise<void>((resolve, reject) => {
          // A failed registration must roll back this queue without cancelling
          // other waits owned by the caller. Keep its child lifetime open after
          // successful activation, until the caller disposes its resources.
          let release!: () => void;
          const lifetime = new Promise<void>(done => { release = done; });
          const task = withRunResources(activationOwner!.signal, async () => {
            const settlements: Array<() => void> = [];
            for (const wait of state.atomicWaits.sort((a, b) => a.order - b.order)) settlements.push(await wait.activate());
            runResources.run(activationOwner!, () => {
              for (const settle of settlements) settle();
              resumeExecution();
            });
            resolve();
            await lifetime;
          });
          const detach = activationOwner!.add(async () => { release(); await task; });
          void task.catch(error => {
            detach?.();
            reject(error);
          });
        });
      },
      ast,
      budget,
      builtinBindings: state.builtinBindings,
      callStack,
      currentAstNodeId: snapshot.currentAstNodeId,
      currentNode,
      currentScope,
      rootScope,
      moduleBindings: state.moduleBindings,
      pendingPromises,
      scopeChain: scopeChain.map((frame) => ({
        ...frame,
        scope: state.scopeById.get(frame.id) ?? currentScope
      })),
      signal: options.signal,
      sourceHash: snapshot.sourceHash
    };
  } catch (reason) {
    failure = {reason};
  } finally {
    let cleanups: Array<() => void> = [];
    if (finalizationActivation.phase === "pending") {
      finalizationActivation.phase = "cancelled";
      finalizationActivation.pending.length = 0;
      cleanups = finalizationActivation.rollback.splice(0).reverse();
    }
    cleanups.push(() => compilation.dispose(), () => operation.release(), resumeStepCounting);
    for (const cleanup of cleanups) {
      try { cleanup(); }
      catch (error) { cleanupErrors.push(error); }
    }
  }
  if (failure !== undefined || cleanupErrors.length > 0) {
    for (const view of intrinsicBudgets.values()) {
      try { releaseObjectPrototype(view); }
      catch (error) { cleanupErrors.push(error); }
    }
    for (const [view, previous] of previousSymbolRegistries) {
      if (previous === undefined) symbolRegistries.delete(view);
      else symbolRegistries.set(view, previous);
    }
  }
  finishData(failure === undefined && cleanupErrors.length === 0);
  if (cleanupErrors.length > 0) {
    throw new AggregateError(failure === undefined ? cleanupErrors : [failure.reason,...cleanupErrors],
      "SafeJS snapshot restoration cleanup failed.");
  }
  if (failure !== undefined) throw failure.reason;
  return restored;
}

function restoreSourceReference(reference: SerializedSnapshotValue | undefined, state: RestoreState): AsyncEvaluationContext["sourceReference"] {
  if (reference === undefined) return;
  const value = deserializeValue(reference, state) as NonNullable<AsyncEvaluationContext["sourceReference"]>;
  state.initializeIterators.push(() => Object.freeze(value));
  return value;
}

function isSandboxSnapshotValue(value: unknown): value is SandboxValue {
  return value !== undefined && !(value instanceof Promise);
}

function restoreCallFrame(frame: RuntimeCallFrame, state: RestoreState): RestoredCallFrame {
  const node = state.nodeById.get(frame.astNodeId);
  if (node === undefined) {
    throw new Error(`Snapshot references unknown AST node ${frame.astNodeId}.`);
  }

  const scope = state.scopeById.get(frame.scopeId);
  if (scope === undefined) {
    throw new Error(`Snapshot references unknown scope ${String(frame.scopeId)}.`);
  }

  const awaitingPromise =
    frame.awaitingPromiseId === undefined
      ? undefined
      : state.pendingPromiseById.get(frame.awaitingPromiseId);

  if (frame.awaitingPromiseId !== undefined && awaitingPromise === undefined) {
    throw new Error(
      `Snapshot references unknown pending promise ${String(frame.awaitingPromiseId)}.`
    );
  }

  return awaitingPromise === undefined
    ? {
        ...frame,
        node,
        scope
      }
    : {
        ...frame,
        awaitingPromise,
        node,
        scope
      };
}

function restorePendingPromise(
  entry: SerializedPendingPromise,
  state: RestoreState
): RuntimePendingPromise {
  const existing = state.pendingPromiseById.get(entry.id);
  if (existing !== undefined) {
    return existing;
  }

  const runtime = Object.assign(
    Object.create(createSandboxPromise(new Promise<SandboxValue>(() => undefined))),
    {
      id: entry.id
    }
  ) as RuntimePendingPromise;

  state.pendingPromiseById.set(entry.id, runtime);

  for (const [key, value] of Object.entries(entry)) {
    if (key === "id") {
      continue;
    }

    runtime[key] = deserializeValue(value as SerializedSnapshotValue, state);
  }

  runtime.resumePolicy = resolvePendingHostCallResumePolicy(runtime);

  return runtime;
}

function restoreScopeFrame(frame: SerializedScopeFrame, state: RestoreState): RuntimeScopeFrame {
  const existing = state.scopeFrameById.get(frame.id);
  if (existing !== undefined) {
    return existing;
  }

  const pending: SerializedScopeFrame[] = [];
  let current: SerializedScopeFrame | undefined = frame;
  while (current !== undefined && !state.scopeFrameById.has(current.id)) {
    pending.push(current);
    current =
      current.parentId === undefined ? undefined : state.serializedScopeById.get(current.parentId);
  }

  while (pending.length > 0) {
    createScopeFrame(pending.pop() as SerializedScopeFrame, state);
  }

  return state.scopeFrameById.get(frame.id) as RuntimeScopeFrame;
}

function createScopeFrame(frame: SerializedScopeFrame, state: RestoreState): void {
  const bindings = Object.create(null) as Record<string, RuntimeSnapshotValue>;

  const runtimeFrame =
    frame.parentId === undefined
      ? {
          id: frame.id,
          bindings
        }
      : {
          id: frame.id,
          parentId: frame.parentId,
          bindings
        };

  state.scopeFrameById.set(frame.id, runtimeFrame);

  for (const [name, value] of Object.entries(frame.bindings)) {
    bindings[name] = deserializeValue(value, state);
  }

  if (frame.parentId === undefined) {
    for (const [name, value] of Object.entries(state.moduleBindings)) {
      if (Object.hasOwn(bindings, name)) {
        throw new Error(`Snapshot tried to restore module binding '${name}' twice.`);
      }

      bindings[name] = value as RuntimeSnapshotValue;
    }
  }

  const parentScope =
    frame.parentId === undefined ? undefined : state.scopeById.get(frame.parentId);
  if (frame.parentId !== undefined && parentScope === undefined) {
    throw new Error(`Snapshot references unknown scope ${String(frame.parentId)}.`);
  }
  const scope =
    parentScope === undefined
      ? new Scope(bindings as Record<string, SandboxValue>)
      : parentScope.child(bindings as Record<string, SandboxValue>);

  state.scopeById.set(frame.id, scope);
}

function restoreParentScope(scopeId: SnapshotId, state: RestoreState): Scope {
  const existing = state.scopeById.get(scopeId);
  if (existing !== undefined) {
    return existing;
  }

  const frame = state.serializedScopeById.get(scopeId);
  if (frame !== undefined) {
    restoreScopeFrame(frame, state);
    const restored = state.scopeById.get(scopeId);
    if (restored !== undefined) {
      return restored;
    }
  }

  throw new Error(`Snapshot references unknown scope ${String(scopeId)}.`);
}

function restoreThenableBridge(value: SerializedSnapshotValue, state: RestoreState): ReturnType<typeof createThenableBridge> {
  const ref = value as SerializedReferenceValue;
  const serialized = ref?.kind === "ref" ? state.heap[String(ref.id)] : undefined;
  if (serialized?.kind !== "thenable-state") throw new TypeError("Invalid thenable state reference.");
  const existing = state.thenableBridges.get(ref.id);
  if (existing !== undefined) return existing;
  const bridge = createThenableBridge({source: undefined, owner: undefined, completed: serialized.completed,
    invocationPending: false, settlement: undefined}, {budget: state.budget});
  state.thenableBridges.set(ref.id, bridge);
  state.initializeIterators.push(() => {
    const source = deserializeValue(serialized.source, state) as SandboxValue;
    const owner = deserializeValue(serialized.owner, state);
    if (serialized.resolution !== undefined) bridge.state.resolution = deserializeValue(serialized.resolution, state) as unknown as import("../interp/reflection-frame.js").ReflectionFrame;
    if (serialized.call !== undefined) {
      bridge.state.invocation={phase:"checkpoint",call:mapSavedCall(serialized.call,(value, field)=>restoreContinuationValue(value,state,field)),order:serialized.order!,
        importGroup:serialized.importGroup===undefined?undefined:deserializeValue(serialized.importGroup,state) as SandboxObject};
      bridge.state.invocationPending=true;
    }
    if (serialized.queued !== undefined) {
      const then = deserializeValue(serialized.queued.then, state);
      if (!isSandboxClosure(then)) throw new TypeError("Invalid queued thenable method.");
      bridge.state.queued = {then, order: serialized.queued.order,
        importGroup: serialized.queued.importGroup === undefined ? undefined : deserializeValue(serialized.queued.importGroup, state) as SandboxObject};
      bridge.state.invocationPending = true;
    }
    if (owner !== undefined && !isSandboxPromise(owner)) throw new TypeError("Invalid thenable owner.");
    if (serialized.resolutionTarget !== undefined) {
      const target = deserializeValue(serialized.resolutionTarget, state);
      if (!isSandboxPromise(target)) throw new TypeError("Invalid thenable resolution target.");
      bridge.state.resolutionTarget = target;
    }
    bridge.state.rejectionOwner = serialized.rejectionOwner === undefined ? undefined : deserializeValue(serialized.rejectionOwner, state) as object;
    Object.assign(bridge.state, {source, owner, settlement: serialized.settlement === undefined ? undefined : {
      state: serialized.settlement.state, value: deserializeValue(serialized.settlement.value, state)
    }});
    if (owner !== undefined && !bridge.state.completed) {
      const capability = state.pendingCapabilities.get(owner);
      const continuation = promiseContinuations.get(owner);
      if (capability === undefined || continuation?.kind !== "capability") throw new TypeError("Invalid thenable owner capability.");
      thenableContinuations.set(owner, bridge.state);
      continuation.state.settled = true;
      continuation.resolution = {status: "fulfilled", value: source};
      capability.fulfill(bridge.promise);
    }
  });
  return bridge;
}

function restoreContinuationValue(value: SerializedSnapshotValue, state: RestoreState, field?: "construction"): SandboxValue {
  return field === "construction" ? restoreConstructionEnvironment(value, state) as unknown as SandboxValue
    : deserializeValue(value, state) as SandboxValue;
}

function restoreConstructionEnvironment(value: SerializedSnapshotValue, state: RestoreState): NonNullable<NonNullable<AsyncEvaluationContext["functionEnvironment"]>["construction"]> {
  const reference = value as SerializedReferenceValue;
  if (reference?.kind !== "ref") throw new TypeError("Invalid construction environment reference.");
  const serialized = state.heap[String(reference.id)];
  if (serialized?.kind !== "construction-environment") throw new TypeError("Invalid construction environment record.");
  const existing = state.constructionEnvironments.get(reference.id);
  if (existing !== undefined) return existing;
  const environment = {} as NonNullable<NonNullable<AsyncEvaluationContext["functionEnvironment"]>["construction"]>;
  const construction = {} as ConstructionState;
  state.constructionEnvironments.set(reference.id, environment);
  constructionStates.set(environment, construction);
  state.initializeIterators.push(() => {
    const constructor = deserializeValue(serialized.constructor, state);
    const newTarget = deserializeValue(serialized.newTarget, state);
    const prototype = deserializeValue(serialized.prototype, state);
    const scopeRef = serialized.thisScope as SerializedReferenceValue;
    const scope = state.guestScopes.get(scopeRef.id);
    const origin = constructor !== null && typeof constructor === "object" ? classOrigins.get(constructor) : undefined;
    if (!isSandboxClosure(constructor) || origin === undefined || !isSandboxClosure(newTarget) || newTarget.construct === undefined ||
        prototype === null || typeof prototype !== "object" || scope === undefined)
      throw new TypeError("Invalid restored construction state.");
    Object.assign(construction, {constructor, newTarget, prototype, thisScope: scope,
      thisValue: deserializeValue(serialized.thisValue, state), initialized: serialized.initialized, activeCalls: 0,
      ...(serialized.fields === undefined ? {} : {fields: {index: serialized.fields.index, scope: state.guestScopes.get((serialized.fields.scope as SerializedReferenceValue).id)!}})});
    Object.assign(environment, createConstructionEnvironment(construction, {
      scope: origin.scope, budget: state.budget, compilation: state.compilation, rootNode: state.rootNode, assertActive: state.assertActive,
      signal: state.signal, callStack: [], activeLoopIterations: new Map(), restoredLoopIterations: new Map(),
      stats: {currentDataSize: 0, nodeVisits: 0, peakDataSize: 0}
    }, evaluateNode));
  });
  return environment;
}

function deserializeValue(
  value: SerializedSnapshotValue,
  state: RestoreState
): RuntimeSnapshotValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => deserializeValue(entry, state));
  }

  if (value.kind === "bigint" && typeof value.value === "string") return BigInt(value.value);

  if (isSerializedUndefinedValue(value)) {
    return undefined;
  }

  if (isSerializedNonFiniteNumberValue(value)) {
    switch (value.value) {
      case "-0":
        return -0;
      case "NaN":
        return Number.NaN;
      case "Infinity":
        return Number.POSITIVE_INFINITY;
      case "-Infinity":
        return Number.NEGATIVE_INFINITY;
    }
  }

  if (isSerializedReferenceValue(value)) {
    return restoreHeapValue(value.id, state);
  }

  if (isSerializedPromiseValue(value)) {
    return restorePromiseValue(value.id, state);
  }

  if (isSerializedClosureValue(value)) {
    return restoreClosureValue(value.astNodeId, value.capturedScopeId, state);
  }

  if (isSerializedGeneratorValue(value)) {
    return restoreGeneratorValue(value, state);
  }

  if (isSerializedRegexValue(value)) {
    return createSandboxRegex(value.source, value.flags, value.lastIndex, state.compilation, undefined, true);
  }

  const object = Object.create(null) as Record<string, RuntimeSnapshotValue>;
  for (const [key, entry] of Object.entries(value)) {
    object[key] = deserializeValue(entry, state);
  }

  return object;
}

function restoreGeneratorValue(
  value: SerializedGeneratorValue,
  state: RestoreState
): SandboxGenerator {
  if (value.state === "done") {
    const generator = createSandboxGenerator(createGeneratorChannel(async () => undefined), { async: value.async });
    generator.state = "done";
    return generator;
  }

  const node = state.nodeById.get(value.astNodeId);
  if (node?.type !== "FunctionDeclaration" && node?.type !== "FunctionExpression") {
    throw new Error(`Snapshot references unknown generator AST node ${value.astNodeId}.`);
  }
  if (!node.generator) {
    throw new Error(`Snapshot references non-generator AST node ${value.astNodeId}.`);
  }

  const createBody: Parameters<typeof createGeneratorChannel>[0] = async (generatorYield) => {
    const capturedScope =
      state.scopeById.get(value.capturedScopeId) ??
      restoreParentScope(value.capturedScopeId, state);
    const result = await interpret(node.body, {
      budget: state.budget,
      compileOwner: state.compilation.owner,
      ...(value.state === "suspended"
        ? {
            generatorResume: {
              sent: deserializeGeneratorCompletions(value.sent, state),
              yieldNodeId: value.yieldNodeId
            }
          }
        : {}),
      generatorYield,
      asyncGenerator: node.async,
      scope: capturedScope,
      useScopeDirectly: true
    });
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    return result.returnValue;
  };
  const channel =
    value.state === "suspended"
      ? restoreGeneratorChannel(createBody, {
          yieldNodeId: value.yieldNodeId,
          sent: deserializeGeneratorCompletions(value.sent, state)
        })
      : createGeneratorChannel(createBody);

  const generator = createSandboxGenerator(channel, {
    astNodeId: value.astNodeId,
    capturedScopeId: value.capturedScopeId,
    async: node.async
  });
  generator.state = value.state;
  return generator;
}

function deserializeGeneratorCompletions(
  value: SerializedSnapshotValue,
  state: RestoreState
): GeneratorCompletion[] {
  const sent = deserializeValue(value, state);
  if (!Array.isArray(sent)) {
    throw new TypeError("Snapshot generator sent state must be an array.");
  }
  return sent.map((completion) => {
    const candidate = completion as { type?: unknown; value?: unknown };
    if (
      typeof completion !== "object" ||
      completion === null ||
      Array.isArray(completion) ||
      !Object.hasOwn(completion, "type") ||
      !["normal", "return", "throw"].includes(String(candidate.type)) ||
      !Object.hasOwn(completion, "value")
    ) {
      throw new TypeError("Snapshot generator sent state contains an invalid completion.");
    }
    return candidate as GeneratorCompletion;
  });
}

function isSerializedRegexValue(
  value: SerializedSnapshotValue
): value is { kind: "regex"; source: string; flags: string; lastIndex: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "kind") &&
    value.kind === "regex" &&
    typeof value.source === "string" &&
    typeof value.flags === "string" &&
    typeof value.lastIndex === "number"
  );
}

function initializeIntrinsicRealm(state: RestoreState, realm = 0): Budget {
  const installed = state.intrinsicBudgets.get(realm);
  if (installed !== undefined) return installed;
  const budget = realm === 0 ? state.budget : state.budget.forkRealm();
  if (listIntrinsicIdentities(budget).length !== 0)
    throw new TypeError("Snapshot restoration requires a fresh intrinsic realm budget.");
  state.intrinsicBudgets.set(realm, budget);
  state.previousSymbolRegistries.set(budget.realm, symbolRegistries.get(budget.realm));
  const nodes = Object.values(state.heap).filter(node => node.kind === "intrinsic" && (node.realm ?? 0) === realm);
  const registries = nodes.flatMap(node => node.kind === "intrinsic" && node.symbolRegistry !== undefined ? [node.symbolRegistry] : []);
  const reference = registries.find(registry => !Array.isArray(registry));
  if (reference !== undefined) {
    if (registries.some(registry => Array.isArray(registry) || (registry as SerializedReferenceValue).id !== (reference as SerializedReferenceValue).id))
      throw new TypeError("Conflicting symbol registries.");
    const id = (reference as SerializedReferenceValue).id;
    let registry = state.restoredSymbolRegistries.get(id);
    if (registry === undefined) {
      const record = state.heap[String(id)];
      if (record?.kind !== "symbol-registry") throw new TypeError("Invalid symbol registry.");
      registry = createSandboxMap(record.entries.map(([key, symbol]) => [key, deserializeValue(symbol, state) as symbol]));
      state.restoredSymbolRegistries.set(id, registry);
    }
    symbolRegistries.set(budget.realm, {map: registry});
  } else {
    // Legacy snapshots stored entries separately for each originating realm.
    symbolRegistries.set(budget.realm, {});
  }
  const prototype = nodes.find(node => node.kind === "intrinsic" && node.id === '["%FunctionPrototype%"]');
  // Older heaps could omit this property or contain a guest-defined hook.
  // Do not preinstall a nonconfigurable property over their captured state.
  const functionHasInstance = prototype?.kind !== "intrinsic" || prototype.state === undefined ||
    prototype.state.properties.properties.some(([key, descriptor]) => {
      if (key === null || typeof key !== "object" || !("kind" in key) || key.kind !== "ref") return false;
      const symbol = state.heap[String(key.id)];
      if (symbol?.kind !== "symbol" || symbol.wellKnown !== "hasInstance" || descriptor.kind !== "data" ||
          descriptor.writable || descriptor.enumerable || descriptor.configurable) return false;
      const value = descriptor.value;
      if (value === null || typeof value !== "object" || !("kind" in value) || value.kind !== "ref") return false;
      const method = state.heap[String(value.id)];
      return method?.kind === "intrinsic" && method.id === '["%FunctionPrototype%",{"symbol":"hasInstance"}]';
    });
  const errorConstructors = nodes.filter(node =>
    node.kind === "intrinsic" && sandboxErrorNames.some(name => node.id === JSON.stringify([name])));
  const errorPrototypes = errorConstructors.every(node => node.kind === "intrinsic" &&
    node.state?.properties.properties.some(([key, descriptor]) => {
      if (key !== "prototype" || descriptor.kind !== "data" || descriptor.writable ||
          descriptor.enumerable || descriptor.configurable) return false;
      const value = descriptor.value;
      if (value === null || typeof value !== "object" || !("kind" in value) || value.kind !== "ref") return false;
      const prototype = state.heap[String(value.id)];
      return prototype?.kind === "intrinsic" &&
        prototype.id === JSON.stringify([...JSON.parse(node.id) as string[], "prototype"]);
    }));
  const float32 = nodes.find(node => node.kind === "intrinsic" && node.id === '["Float32Array"]');
  const typedArrayPrototypes = float32?.kind !== "intrinsic" ||
    float32.state?.properties.properties.some(([key, descriptor]) => key === "prototype" && descriptor.kind === "data" &&
      !descriptor.writable && !descriptor.enumerable && !descriptor.configurable) === true;
  const bindings = createBuiltinBindings({ ...state.globals, budget, compileOwner: state.compilation.owner, functionHasInstance, errorPrototypes, typedArrayPrototypes });
  if (realm === 0) state.builtinBindings = bindings;
  return budget;
}

function restoreHeapValue(id: number, state: RestoreState): RuntimeSnapshotValue {
  const existing = state.heapValueById.get(id);
  if (existing !== undefined) {
    return existing;
  }

  const serialized = state.heap[String(id)];
  if (serialized === undefined) {
    throw new Error(`Snapshot references unknown heap value ${id}.`);
  }
  if (serialized.kind === "sandbox-error") {
    const error = serialized.code === "budgetExceeded"
      ? new SandboxError({budget: serialized.budget, current: deserializeValue(serialized.current, state) as number,
        limit: deserializeValue(serialized.limit, state) as number})
      : serialized.code === "aborted" ? new SandboxError("aborted") : new SandboxError("reentry");
    if (serialized.stack !== undefined) error.stack = serialized.stack;
    state.heapValueById.set(id, error);
    return error;
  }
  if (serialized.kind === "symbol-registry") throw new TypeError("Internal symbol registries cannot be guest data.");

  if (serialized.kind === "bound-function" && isSerializedReferenceValue(serialized.target) &&
      !state.heapValueById.has(serialized.target.id)) {
    // Restore the deepest target first, so forward binds use constant call depth.
    const targets: number[] = [];
    let targetId = serialized.target.id;
    while (!state.heapValueById.has(targetId)) {
      targets.push(targetId);
      const target = state.heap[String(targetId)];
      if (target?.kind !== "bound-function" || !isSerializedReferenceValue(target.target)) break;
      targetId = target.target.id;
    }
    for (let index = targets.length - 1; index >= 0; index--) restoreHeapValue(targets[index]!, state);
  }

  if (serialized.kind === "guest-proxy") {
    const value = createGuestProxyCarrier(serialized.callable, serialized.constructible);
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => {
      const target = deserializeValue(serialized.target, state);
      const handler = deserializeValue(serialized.handler, state);
      if ((target === null) !== (handler === null)) throw new TypeError("Invalid revoked Proxy state.");
      if (target !== null && (typeof target !== "object" || typeof handler !== "object" || handler === null))
        throw new TypeError("Invalid Proxy target or handler.");
      if (target !== null && (isSandboxClosure(target) !== serialized.callable ||
          (isSandboxClosure(target) && target.construct !== undefined) !== serialized.constructible))
        throw new TypeError("Invalid Proxy callable identity.");
      const slots = guestProxyStates.get(value)!;
      slots.target = target as typeof slots.target;
      slots.handler = handler as typeof slots.handler;
      if (serialized.privateElements !== undefined) privateElements.set(value,
        restorePrivateElements(serialized.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return value;
  }
  if (serialized.kind === "guest-proxy-revoker") {
    const value = createGuestProxyRevoker(null);
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => {
      const proxy = deserializeValue(serialized.proxy, state);
      if (proxy !== null && (typeof proxy !== "object" || !guestProxyStates.has(proxy)))
        throw new TypeError("Invalid Proxy revoker target.");
      guestProxyRevokers.get(value)!.proxy = proxy as SandboxObject | SandboxClosure | null;
      const objectState = serialized.state;
      if (objectState.prototype !== undefined)
        setSandboxPrototype(value, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(value), objectState.properties,
        entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(value,
        restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return value;
  }
  if (serialized.kind === "symbol") {
    const value = serialized.wellKnown === undefined ? Symbol(serialized.description) : wellKnownSymbols[serialized.wellKnown]!;
    state.heapValueById.set(id, value);
    return value;
  }
  if (serialized.kind === "boxed") {
    const value = createSandboxBox(deserializeValue(serialized.value, state));
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => restoreBoxedProperties(value, serialized, entry => deserializeValue(entry, state)));
    return value;
  }
  if (serialized.kind === "date") {
    const value = restoreDateTime(serialized.time);
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => restoreDateProperties(value, serialized, entry => deserializeValue(entry, state)));
    return value;
  }
  if (serialized.kind === "source-module-graph") {
    const graph = {} as SourceModuleGraphSnapshot;
    state.heapValueById.set(id, graph as unknown as RuntimeSnapshotValue);
    sourceModuleGraphSnapshots.add(graph);
    graph.entry = serialized.entry;
    graph.groups = serialized.groups?.map(group => deserializeValue(group, state));
    graph.entryGroup = serialized.entryGroup;
    graph.loading = serialized.loading;
    graph.preparing = serialized.preparing?.map(({compilation, ...progress}) => ({...progress,
      ...(compilation === undefined ? {} : {compilation: deserializeValue(compilation, state)})}));
    graph.linking = serialized.linking;
    graph.resolutions = serialized.resolutions?.map(([key, progress]) => [key, {...progress,
      frames: progress.frames.map(({candidate, ...frame}) => ({...frame, ...(candidate === undefined ? {} : {candidate:
        "namespace" in candidate ? {...candidate, namespace: deserializeValue(candidate.namespace, state)} : candidate})}))
    }]);
    graph.namespaces = serialized.namespaces?.map(([id, progress]) => [id, {...progress,
      bindings: progress.bindings.map(([name, binding]) => [name,
        "namespace" in binding ? {...binding, namespace: deserializeValue(binding.namespace, state)} : binding])
    }]);
    graph.evaluationStack = serialized.evaluationStack;
    graph.scope = state.guestScopes.get((serialized.scope as SerializedReferenceValue).id)!;
    graph.records = serialized.records.map(record => ({...record,
      ...(record.type === "json" ? {json: deserializeValue(record.json!, state)} : {}), scope: state.guestScopes.get((record.scope as SerializedReferenceValue).id)!,
      ...(record.namespace === undefined ? {} : {namespace: deserializeValue(record.namespace, state)}),
      ...(record.execution === undefined ? {} : {execution: deserializeValue(record.execution, state)}),
      ...(record.rejectionOwner === undefined ? {} : {rejectionOwner: deserializeValue(record.rejectionOwner, state)}),
      ...(record.failure === undefined ? {} : {failure: {reason: deserializeValue(record.failure.reason, state)}}),
      dependencies: record.dependencies.map(([request, dependency]) => [request,
        "id" in dependency ? dependency : {namespace: deserializeValue(dependency.namespace, state)}])}));
    graph.imports = serialized.imports.map(entry => ({specifier: entry.specifier, referrer: entry.referrer,
      ...(entry.attributes === undefined ? {} : {attributes: entry.attributes}),
      ...(entry.group === undefined ? {} : {group: entry.group}),
      capability: {promise: deserializeValue(entry.capability.promise, state), resolve: deserializeValue(entry.capability.resolve, state),
        reject: deserializeValue(entry.capability.reject, state)}}));
    graph.requests = serialized.requests.map(([key, result]) => [key,
      "id" in result || "source" in result ? result : {failure: deserializeValue(result.failure, state)}]);
    return graph as unknown as RuntimeSnapshotValue;
  }
  if (serialized.kind === "module-namespace") {
    const scope = serialized.scope === undefined ? undefined : state.guestScopes.get((serialized.scope as SerializedReferenceValue).id);
    if (serialized.scope !== undefined && scope === undefined) throw new TypeError("Missing module namespace scope.");
    const links = new Map<string, {scope: Scope; name: string}>();
    for (const [key, link] of Object.entries(serialized.bindings ?? {})) {
      const scope = state.guestScopes.get((link.scope as SerializedReferenceValue).id);
      if (scope === undefined) throw new TypeError("Missing module export scope.");
      links.set(key, {scope, name: link.name});
    }
    const entries: Record<string, SandboxValue> = Object.create(null);
    const namespace = createModuleNamespace(namespace => {
      state.heapValueById.set(id, namespace as RuntimeSnapshotValue);
      for (const [key, entry] of serialized.entries) entries[key] = deserializeValue(entry, state) as SandboxValue;
      for (const key of links.keys()) entries[key] = undefined;
      return entries;
    }, key => {
      const link = links.get(key);
      if (link === undefined) return entries[key];
      const value = link.scope.lookup(link.name);
      if (!value.found) throw new ReferenceError(`Uninitialized module export '${key}'.`);
      return value.value;
    }, () => [...Object.values(entries), ...[...new Set([
      ...(scope === undefined ? [] : [scope]), ...[...links.values()].map(link => link.scope)
    ])].flatMap(scope => scope.retainedDataRoots())]);
    moduleNamespaceBindings.set(namespace, links);
    if (scope !== undefined) moduleNamespaceScopes.set(namespace, scope);
    return namespace as RuntimeSnapshotValue;
  }
  if (serialized.kind === "raw-json") {
    const value = createRawJson(serialized.text);
    state.heapValueById.set(id, value);
    return value;
  }
  if (serialized.kind === "regex-object") {
    const value = serialized.pattern === undefined ? createSandboxRegex(serialized.source, serialized.flags, 0, state.compilation, undefined, true)
      : createSandboxRegexFromPattern(serialized.source, serialized.flags, deserializeValue(serialized.pattern, state) as unknown as import("../interp/regex/parse.js").RegexPattern, 0, state.compilation);
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => {
      value.lastIndex = deserializeValue(serialized.lastIndex, state) as SandboxValue;
      restoreRegexProperties(value, serialized, entry => deserializeValue(entry, state));
    });
    return value;
  }
  if (serialized.kind === "arraybuffer" || serialized.kind === "sharedarraybuffer" || serialized.kind === "dataview") {
    initializeIntrinsicRealm(state);
    const resolve = (reference: unknown) => {
      if (state.resolvingStorage.has(id)) throw new TypeError("Cyclic backing storage reference.");
      state.resolvingStorage.add(id);
      try { return deserializeValue(reference as SerializedSnapshotValue, state); }
      finally { state.resolvingStorage.delete(id); }
    };
    let value;
    if ((serialized.kind === "arraybuffer" || serialized.kind === "sharedarraybuffer") &&
        ("identity" in serialized || "blockIdentity" in serialized)) {
      if (state.realm === undefined) throw new TypeError("Live buffer restoration requires a realm.");
      const reference = resolveHostInputIdentity("identity" in serialized ? serialized.identity : serialized.blockIdentity, state.hostInputIdentity, state.inputObjects);
      value = readGuestReference(reference, state.realm.owner);
      if (serialized.kind === "sharedarraybuffer") {
        if (!isSandboxSharedArrayBuffer(value)) throw new TypeError("Changed restored live shared buffer storage.");
        const storage = sharedArrayBufferStorage(value);
        if (storage.growable !== (serialized.maxByteLength !== undefined) ||
            storage.maxByteLength !== (serialized.maxByteLength ?? serialized.byteLength) ||
            storage.byteLength < serialized.byteLength)
          throw new TypeError("Changed restored live shared buffer capacity.");
        if ("blockIdentity" in serialized) value = cloneSharedArrayBufferStorage(value);
      } else if (!isSandboxArrayBuffer(value) || arrayBufferOptions(value) !== undefined ||
          arrayBufferLength(value) !== serialized.byteLength || arrayBufferDetached(value))
        throw new TypeError("Changed restored live buffer storage.");
      if (state.hostBuffers.has(value as ArrayBufferLike)) throw new TypeError("Distinct live buffer identities require distinct storage.");
      state.hostBuffers.add(value as ArrayBufferLike);
      if (serialized.kind === "arraybuffer" && serialized.detached === true) {
        const buffer = value;
        state.detachBuffers.push(() => {
          state.budget.visitNode();
          structuredClone(buffer, {transfer: [buffer]});
          if (!arrayBufferDetached(buffer)) throw new TypeError("Restored live buffer could not be detached.");
        });
      }
    } else value = serialized.kind === "dataview" ? decodeDataViewStorage(serialized, resolve, state.budget)
      : serialized.kind === "sharedarraybuffer" ? decodeSharedArrayBufferStorage(serialized,resolve,state.budget!)
      : decodeArrayBufferStorage(serialized, resolve, state.budget, state.detachBuffers);
    state.heapValueById.set(id, value);
    state.initializeIterators.push(() => {
      if (serialized.state.prototype !== undefined)
        setSandboxPrototype(value, deserializeValue(serialized.state.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(value, serialized.state.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (serialized.state.privateElements !== undefined) privateElements.set(value,
        restorePrivateElements(serialized.state.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return value;
  }
  if (serialized.kind === "float32array" || serialized.kind === "typedarray") {
    if (serialized.state !== undefined) initializeIntrinsicRealm(state);
    const value = decodeTypedArrayStorage(serialized, (reference) =>
      deserializeValue(reference as SerializedSnapshotValue, state), state.budget);
    state.heapValueById.set(id, value);
    if (serialized.state !== undefined) {
      const objectState = serialized.state;
      state.initializeIterators.push(() => {
        if (objectState.prototype !== undefined)
          setSandboxPrototype(value, deserializeValue(objectState.prototype, state) as object | null, state.budget);
        restoreTypedArrayProperties(value, objectState, entry => deserializeValue(entry, state));
        if (objectState.privateElements !== undefined) privateElements.set(value,
          restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      });
      return value;
    }
    for (const [key, entry] of Object.entries(serialized.entries)) {
      Object.defineProperty(value, key, {
        value: deserializeValue(entry, state),
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    return value;
  }

  if (serialized.kind === "array") {
    const array = new Array<RuntimeSnapshotValue>(
      "items" in serialized ? serialized.items.length : serialized.length
    );
    state.heapValueById.set(id, array);

    state.initializeIterators.push(() => {
      const entries =
        "items" in serialized ? Object.entries(serialized.items) : Object.entries(serialized.entries);
      for (const [key, entry] of entries) {
        Object.defineProperty(array, key, {
          value: deserializeValue(entry, state),
          configurable: true,
          enumerable: true,
          writable: true
        });
        if (!isArrayIndexKey(key)) markDescriptorObject(array);
      }

      restoreSymbolProperties(array, serialized.symbolEntries, entry => deserializeValue(entry, state));
    });
    return array;
  }

  if (serialized.kind === "mapped-arguments") {
    const scope = state.guestScopes.get((serialized.scope as SerializedReferenceValue).id);
    if (scope === undefined) throw new TypeError("Missing mapped arguments scope.");
    const args = createMappedSandboxArguments([], [], scope, undefined);
    state.heapValueById.set(id, args as RuntimeSnapshotValue);
    state.initializeIterators.push(() => {
      const nativeIterator = {};
      const properties = serialized.state.properties.properties.map(([key, descriptor]) =>
        serialized.nativeIterator && deserializeValue(key, state) === Symbol.iterator
          ? [key, {...descriptor, value: nativeIterator}] : [key, descriptor]);
      restorePropertyDescriptors(args, {...serialized.state.properties, properties}, entry =>
        entry === nativeIterator ? getArrayValuesIntrinsic(state.budget) ?? Array.prototype.values : deserializeValue(entry as SerializedSnapshotValue, state));
      if (serialized.state.prototype !== undefined) {
        const reference = serialized.state.prototype;
        const prototypeNode = isSerializedReferenceValue(reference) ? state.heap[String(reference.id)] : undefined;
        const budget = prototypeNode?.kind === "intrinsic" ? initializeIntrinsicRealm(state, prototypeNode.realm ?? 0) : state.budget;
        setSandboxPrototype(args, deserializeValue(reference, state) as object | null, budget);
      }
      if (serialized.state.privateElements !== undefined)
        privateElements.set(args, restorePrivateElements(serialized.state.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      const mapping = mappedArgumentStates.get(args)!;
      for (const [key, name] of serialized.parameters) mapping.parameters.set(key, name);
    });
    return args as RuntimeSnapshotValue;
  }

  if (serialized.kind === "guest-arguments") {
    const args = Object.defineProperty({}, sandboxArgumentsBrand, {value: true});
    state.heapValueById.set(id, args as RuntimeSnapshotValue);
    if (!serialized.restrictedCallee) unrestrictedArgumentObjects.add(args);
    state.initializeIterators.push(() => {
      const properties = Object.create(null);
      restorePropertyDescriptors(properties, serialized.state.properties, (entry: SerializedSnapshotValue) => deserializeValue(entry, state));
      const descriptors: Record<PropertyKey, PropertyDescriptor> = Object.getOwnPropertyDescriptors(properties);
      if (serialized.nativeIterator) descriptors[Symbol.iterator] = {...descriptors[Symbol.iterator], value: getArrayValuesIntrinsic(state.budget) ?? Array.prototype.values};
      if (serialized.restrictedCallee && "value" in descriptors.callee)
        descriptors.callee = Object.getOwnPropertyDescriptor(createSandboxArguments([], undefined, undefined,
          restrictedArgumentsAccessors.get(state.budget.realm)), "callee")!;
      Object.defineProperties(args, descriptors);
      markDescriptorObject(args);
      if (serialized.state.prototype !== undefined) {
        const reference = serialized.state.prototype;
        const prototypeNode = isSerializedReferenceValue(reference) ? state.heap[String(reference.id)] : undefined;
        const budget = prototypeNode?.kind === "intrinsic" ? initializeIntrinsicRealm(state, prototypeNode.realm ?? 0) : state.budget;
        setSandboxPrototype(args, deserializeValue(reference, state) as object | null, budget);
      }
      if (serialized.state.privateElements !== undefined)
        privateElements.set(args, restorePrivateElements(serialized.state.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      if (!serialized.state.properties.extensible) Object.preventExtensions(args);
    });
    return args as RuntimeSnapshotValue;
  }

  if (serialized.kind === "arguments") {
    const args = Object.defineProperty({}, sandboxArgumentsBrand, {value: true});
    state.heapValueById.set(id, args as RuntimeSnapshotValue);
    const properties = Object.fromEntries(Object.entries(serialized.properties).map(([key, descriptor]) =>
      [key, {...descriptor, value: deserializeValue(descriptor.value, state)}]));
    state.initializeIterators.push(() => {
      const defaults = createSandboxArguments([], undefined, undefined, restrictedArgumentsAccessors.get(state.budget.realm));
      if (!serialized.lengthBeforeCallee) delete defaults.length;
      Object.defineProperties(args, Object.getOwnPropertyDescriptors(defaults));
      Object.defineProperties(args, properties);
      if (serialized.iterator === null) {
        Reflect.deleteProperty(args, Symbol.iterator);
      } else {
        Object.defineProperty(args, Symbol.iterator, {
          ...serialized.iterator,
          value: getArrayValuesIntrinsic(state.budget) ?? Array.prototype.values
        });
      }
      if (!serialized.extensible) Object.preventExtensions(args);
    });
    return args as RuntimeSnapshotValue;
  }

  if (serialized.kind === "regexp-iterator" || serialized.kind === "guest-regexp-iterator") {
    const iterator = restoreSandboxRegExpIterator({ matcher: undefined, input: undefined, exhausted: true });
    state.heapValueById.set(id, iterator);
    const matcher = deserializeValue(serialized.matcher, state);
    const input = deserializeValue(serialized.input, state);
    if (matcher !== undefined && (serialized.global === undefined ? !isSandboxRegex(matcher) : matcher === null || typeof matcher !== "object")) throw new TypeError("Invalid RegExp iterator matcher.");
    if (input !== undefined && typeof input !== "string") throw new TypeError("Invalid RegExp iterator input.");
    restoreSandboxRegExpIterator({ matcher: matcher as SandboxValue, input, exhausted: serialized.exhausted,
      ...(serialized.global === undefined ? {} : { global: serialized.global, unicode: serialized.unicode }) }, iterator);
    if (serialized.kind === "guest-regexp-iterator") {
      const objectState = serialized.state;
      state.initializeIterators.push(() => {
        if (objectState.prototype !== undefined)
          setSandboxPrototype(iterator, deserializeValue(objectState.prototype, state) as object | null, state.budget);
        restorePropertyDescriptors(iterator, objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      });
    } else {
      for (const [key, entry] of Object.entries(serialized.entries)) Object.defineProperty(iterator, key, { value: deserializeValue(entry, state), enumerable: true, configurable: true, writable: true });
      restoreSymbolProperties(iterator, serialized.symbolEntries, entry => deserializeValue(entry, state));
    }
    return iterator;
  }

  if (serialized.kind === "collection-iterator" || serialized.kind === "guest-collection-iterator") {
    const iterator = restoreSandboxCollectionIterator({ collection: undefined, collectionKind: serialized.collectionKind, method: serialized.method, index: 0, exhausted: true });
    state.heapValueById.set(id, iterator);
    const collection = deserializeValue(serialized.collection, state);
    if (collection !== undefined && !isSandboxMap(collection) && !isSandboxSet(collection)) throw new TypeError("Invalid collection iterator source.");
    state.initializeIterators.push(() => { restoreSandboxCollectionIterator({ ...serialized, collection }, iterator); });
    if (serialized.kind === "guest-collection-iterator") {
      const objectState = serialized.state;
      state.initializeIterators.push(() => {
        if (objectState.prototype !== undefined)
          setSandboxPrototype(iterator, deserializeValue(objectState.prototype, state) as object | null, state.budget);
        restorePropertyDescriptors(iterator, objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      });
    } else for (const [key, entry] of Object.entries(serialized.entries)) Object.defineProperty(iterator, key, { value: deserializeValue(entry, state), enumerable: true, configurable: true, writable: true });
    return iterator;
  }

  if (serialized.kind === "map") {
    const map = createSandboxMap();
    state.heapValueById.set(id, map);
    state.initializeIterators.push(() => {
      if (serialized.privateElements !== undefined) privateElements.set(map,
        restorePrivateElements(serialized.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      if (Object.hasOwn(serialized, "prototype")) setSandboxPrototype(map, deserializeValue(serialized.prototype!, state) as object | null, state.budget);
      if (serialized.propertyState !== undefined) restorePropertyDescriptors(getCollectionProperties(map), serialized.propertyState, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      for (const [key, entry] of serialized.entries) {
        map.entries.set(
          deserializeValue(key, state) as SandboxValue,
          deserializeValue(entry, state) as SandboxValue
        );
      }
    });
    return map;
  }

  if (serialized.kind === "set") {
    const set = createSandboxSet();
    state.heapValueById.set(id, set);
    state.initializeIterators.push(() => {
      if (serialized.privateElements !== undefined) privateElements.set(set,
        restorePrivateElements(serialized.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      if (Object.hasOwn(serialized, "prototype")) setSandboxPrototype(set, deserializeValue(serialized.prototype!, state) as object | null, state.budget);
      if (serialized.propertyState !== undefined) restorePropertyDescriptors(getCollectionProperties(set), serialized.propertyState, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      for (const entry of serialized.values) {
        set.values.add(deserializeValue(entry, state) as SandboxValue);
      }
    });
    return set;
  }

  if (serialized.kind === "host-input") {
    const progress = {} as HostInputProgress;
    hostInputStates.set(progress, {seen: new Map(), restored: true, objects: state.inputObjects});
    state.heapValueById.set(id, progress as unknown as SandboxValue);
    state.initializeIterators.push(() => {
      const {kind: ignoredKind, ...saved} = serialized;
      Object.assign(progress, mapHostInputProgress(saved,
        value => deserializeValue(value, state) as SandboxValue,
        value => "id" in value ? value : {value: deserializeValue(value.value, state) as SandboxValue}));
    });
    return progress as unknown as SandboxValue;
  }

  if (serialized.kind === "dynamic-compilation") {
    const {kind: ignoredKind, parser: savedParser, syntax, ...progress} = serialized;
    const cursor: DynamicCompilationProgress = {...progress,
      ...(syntax === undefined ? {} : {syntax: syntax.kind === "eval"
        ? {...syntax, context: {...syntax.context, privateNames: [...syntax.context.privateNames]}}
        : syntax.kind === "executable" && syntax.importSpecifiers !== undefined
          ? {...syntax, importSpecifiers: [...syntax.importSpecifiers]} : {...syntax}}),
      ...(progress.guard === undefined ? {} : {guard: {...progress.guard}})};
    dynamicCompilations.add(cursor);
    state.heapValueById.set(id, cursor as unknown as SandboxValue);
    if (cursor.syntax !== undefined && (cursor.syntax.kind !== "module" || cursor.index === cursor.syntax.body.length)) buildDynamicCompilationSyntax(cursor);
    if (savedParser !== undefined) state.initializeIterators.push(() => {
      cursor.parser = deserializeValue(savedParser, state) as unknown as DynamicCompilationProgress["parser"];
    });
    return cursor as unknown as SandboxValue;
  }

  if (serialized.kind === "reflection-frame") {
    const frame={} as ReflectionFrame;reflectionFrames.add(frame);
    state.heapValueById.set(id,frame as unknown as SandboxValue);
    state.initializeIterators.push(()=>Object.assign(frame,mapReflectionFrame(serialized,(value, field)=>restoreContinuationValue(value,state,field))));
    return frame as unknown as SandboxValue;
  }

  if (serialized.kind === "iterator-helper-frame") {
    const frame={} as IteratorHelperFrame;iteratorHelperFrames.add(frame);
    state.heapValueById.set(id,frame as unknown as SandboxValue);
    state.initializeIterators.push(()=>{
      Object.assign(frame,mapIteratorHelperFrame(serialized,(value, field)=>restoreContinuationValue(value,state,field)));
      if(frame.operation==="next" || frame.operation==="return")iteratorHelperExecutions.set(frame.receiver as object,frame);
    });
    return frame as unknown as SandboxValue;
  }

  if (serialized.kind === "promise-then-frame") {
    const frame={} as PromiseThenFrame;promiseThenFrames.add(frame);
    state.heapValueById.set(id,frame as unknown as SandboxValue);
    state.initializeIterators.push(()=>Object.assign(frame,mapPromiseThenFrame(serialized,(value, field)=>restoreContinuationValue(value,state,field))));
    return frame as unknown as SandboxValue;
  }

  if (serialized.kind === "native-string-frame") {
    const frame = {} as NativeStringFrame;
    nativeStringFrames.add(frame);
    state.heapValueById.set(id, frame as unknown as SandboxValue);
    state.initializeIterators.push(() => Object.assign(frame, mapNativeStringFrame(serialized, (entry, field) => restoreContinuationValue(entry, state, field))));
    return frame as unknown as SandboxValue;
  }

  if (serialized.kind === "iterator-consumer") {
    const consumer = {} as IteratorConsumerState;
    iteratorConsumerStates.add(consumer);
    state.heapValueById.set(id, consumer as unknown as SandboxValue);
    state.initializeIterators.push(() => Object.assign(consumer, mapIteratorConsumerState(serialized, (entry, field) => restoreContinuationValue(entry, state, field))));
    return consumer as unknown as SandboxValue;
  }

  if (serialized.kind === "scope-frame") throw new TypeError("Internal scopes cannot be guest data.");
  if (serialized.kind === "guest-source" || serialized.kind === "guest-script" || serialized.kind === "builtin-source") throw new TypeError("Internal source records cannot be guest data.");
  if (serialized.kind === "construction-environment") throw new TypeError("Internal construction environments cannot be guest data.");
  if (serialized.kind === "thenable-state") throw new TypeError("Internal thenable states cannot be guest data.");
  if (serialized.kind === "guest-generator") {
    const generator = restoreGuestGenerator(serialized, state);
    state.heapValueById.set(id, generator);
    const objectState = serialized.objectState;
    if (objectState !== undefined) state.initializeIterators.push(() => {
      if (objectState.prototype !== undefined)
        setSandboxPrototype(generator, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(getGeneratorProperties(generator), objectState.properties,
        entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(generator,
        restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return generator;
  }
  if (serialized.kind === "async-generator-driver") {
    const driver = {} as AsyncGeneratorDriver;
    state.heapValueById.set(id, driver);
    asyncGeneratorDrivers.set(driver, driver);
    state.initializeIterators.push(() => {
      const generator = deserializeValue(serialized.generator, state);
      if (!isSandboxGenerator(generator) || generator.async !== true) throw new TypeError("Invalid async generator frame.");
      const restoreRequest = (request: typeof serialized.requests[number]) => {
        const promise = deserializeValue(request.capability.promise, state);
        const resolve = deserializeValue(request.capability.resolve, state);
        const reject = deserializeValue(request.capability.reject, state);
        if (!isSandboxPromise(promise) || !isSandboxClosure(resolve) || !isSandboxClosure(reject)) throw new TypeError("Invalid async generator capability.");
        asyncGeneratorRequestOwners.set(promise, driver);
        return {method: request.method, value: deserializeValue(request.value, state) as SandboxValue,
          ...(request.resultPrototype === undefined ? {} : {resultPrototype: deserializeValue(request.resultPrototype, state) as SandboxValue & (object | null)}),
          capability: {promise, resolve, reject}};
      };
      const requests = serialized.requests.map(restoreRequest);
      Object.assign(driver, {generator, requests, phase: serialized.phase, suspension: serialized.suspension, awaitKind: serialized.awaitKind, generation: serialized.generation});
      if (serialized.settlement !== undefined) driver.settlement = deserializeValue(serialized.settlement, state) as SandboxValue;
      if (serialized.preparation !== undefined) driver.preparation = deserializeValue(serialized.preparation, state) as unknown as AsyncGeneratorDriver["preparation"];
      if (serialized.settling !== undefined) driver.settling = restoreRequest(serialized.settling);
      if (serialized.frame !== undefined) driver.frame = deserializeValue(serialized.frame, state) as unknown as import("../interp/reflection-frame.js").ReflectionFrame;
      asyncGeneratorDrivers.set(generator, driver);
    });
    return driver;
  }
  if (serialized.kind === "async-generator-handler") {
    const value = deserializeValue(serialized.driver, state);
    const driver = value !== null && typeof value === "object" ? asyncGeneratorDrivers.get(value) : undefined;
    const owner = deserializeValue(serialized.owner, state);
    if (driver === undefined || !isSandboxPromise(owner)) throw new TypeError("Invalid async generator handler.");
    const handler = createAsyncGeneratorHandler(driver, serialized.action, serialized.generation, state.budget, undefined, owner);
    state.heapValueById.set(id, handler);
    state.initializeIterators.push(() => {
      const objectState = serialized.state;
      if (objectState.prototype !== undefined) setSandboxPrototype(handler, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(handler), objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(handler,
        restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return handler;
  }
  if (serialized.kind === "async-function-driver") {
    const driver = {} as AsyncFunctionDriver;
    state.heapValueById.set(id, driver);
    asyncFunctionDrivers.set(driver, driver);
    state.initializeIterators.push(() => {
      const generator = deserializeValue(serialized.generator, state);
      const promise = deserializeValue(serialized.capability.promise, state);
      const resolve = deserializeValue(serialized.capability.resolve, state);
      const reject = deserializeValue(serialized.capability.reject, state);
      if (!isSandboxGenerator(generator) || !isSandboxPromise(promise) || !isSandboxClosure(resolve) || !isSandboxClosure(reject)) throw new TypeError("Invalid async function capability.");
      Object.assign(driver, {generator, capability: {promise, resolve, reject}, phase: serialized.phase, generation: serialized.generation});
      asyncFunctionResultOwners.set(promise, driver);
      promiseCancellationOwners.add(promise);
      if (getGeneratorOrigin(generator)?.executionRoot !== undefined) state.executionRoots.push(driver);
      if (state.onAwaitReady !== undefined) asyncFunctionSuspensionNotifications.set(driver, state.onAwaitReady);
      const release = () => {
        if (getGeneratorOrigin(generator)?.executionRoot === undefined) asyncFunctionResultOwners.delete(promise);
        state.onAwaitReady?.();
      };
      void promise.promise.then(release, release);
    });
    return driver;
  }
  if (serialized.kind === "async-function-handler") {
    const value = deserializeValue(serialized.driver, state);
    const driver = value !== null && typeof value === "object" ? asyncFunctionDrivers.get(value) : undefined;
    if (driver === undefined) throw new TypeError("Invalid async function handler.");
    const handler = createAsyncFunctionHandler(driver, serialized.action, serialized.generation, state.budget);
    state.heapValueById.set(id, handler);
    state.initializeIterators.push(() => {
      const objectState = serialized.state;
      if (objectState.prototype !== undefined) setSandboxPrototype(handler, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(handler), objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(handler,
        restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return handler;
  }
  if (serialized.kind === "async-cleanup") {
    const cleanup = {} as AsyncCleanupState;
    state.heapValueById.set(id, cleanup as unknown as RuntimeSnapshotValue);
    asyncCleanupStates.set(cleanup, cleanup);
    state.initializeIterators.push(() => {
      const promise = deserializeValue(serialized.capability.promise, state);
      const resolve = deserializeValue(serialized.capability.resolve, state);
      const reject = deserializeValue(serialized.capability.reject, state);
      if (!isSandboxPromise(promise) || !isSandboxClosure(resolve) || !isSandboxClosure(reject)) throw new TypeError("Invalid async cleanup capability.");
      Object.assign(cleanup, {resources: restoreAsyncResources(serialized.resources, state), capability: {promise, resolve, reject},
        phase: serialized.phase, failed: serialized.failed, failure: deserializeValue(serialized.failure, state),
        needsAwait: serialized.needsAwait, hasAwaited: serialized.hasAwaited, generation: serialized.generation,
        ...(serialized.checkpoint ? {checkpoint: true} : {}),
        ...(serialized.current === undefined ? {} : {current: deserializeValue(serialized.current, state)}),
        ...(serialized.preparation === undefined ? {} : {preparation: deserializeValue(serialized.preparation, state)}),
        ...(serialized.frame === undefined ? {} : {frame: deserializeValue(serialized.frame, state)})});
    });
    return cleanup as unknown as RuntimeSnapshotValue;
  }
  if (serialized.kind === "async-cleanup-handler") {
    const value = deserializeValue(serialized.cleanup, state);
    const cleanup = value !== null && typeof value === "object" ? asyncCleanupStates.get(value) : undefined;
    if (cleanup === undefined) throw new TypeError("Invalid async cleanup handler.");
    const handler = createAsyncCleanupHandler(cleanup, serialized.action, state.budget, undefined, serialized.generation);
    state.heapValueById.set(id, handler);
    state.initializeIterators.push(() => {
      const objectState = serialized.state;
      if (objectState.prototype !== undefined) setSandboxPrototype(handler, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(handler), objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(handler,
        restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
    });
    return handler;
  }
  if (serialized.kind === "promise-aggregate") {
    const aggregate = {} as PromiseAggregateState;
    state.heapValueById.set(id, aggregate as unknown as RuntimeSnapshotValue);
    promiseAggregateStates.set(aggregate, aggregate);
    state.initializeIterators.push(() => {
      const promise = deserializeValue(serialized.capability.promise, state) as SandboxValue;
      const resolve = deserializeValue(serialized.capability.resolve, state);
      const reject = deserializeValue(serialized.capability.reject, state);
      const values = deserializeValue(serialized.values, state);
      if (!isSandboxClosure(resolve) || !isSandboxClosure(reject) || !Array.isArray(values)) throw new TypeError("Invalid promise aggregate state.");
      Object.assign(aggregate, {method: serialized.method, remaining: serialized.remaining, size: serialized.size, iteration: serialized.iteration,
        values, capability: {promise, resolve, reject}});
    });
    return aggregate as unknown as RuntimeSnapshotValue;
  }
  if (serialized.kind === "aggregate-entry") {
    const value = deserializeValue(serialized.aggregate, state);
    const aggregate = value !== null && typeof value === "object" ? promiseAggregateStates.get(value) : undefined;
    if (aggregate === undefined) throw new TypeError("Invalid promise aggregate owner.");
    const entry = {aggregate, index: serialized.index, called: serialized.called};
    promiseAggregateEntries.set(entry, entry);
    state.heapValueById.set(id, entry as unknown as RuntimeSnapshotValue);
    return entry as unknown as RuntimeSnapshotValue;
  }
  if (serialized.kind === "aggregate-handler") {
    const value = deserializeValue(serialized.entry, state);
    const entry = value !== null && typeof value === "object" ? promiseAggregateEntries.get(value) : undefined;
    if (entry === undefined) throw new TypeError("Invalid promise aggregate handler entry.");
    const handler = createPromiseAggregateHandler(entry, serialized.action, state.budget);
    state.heapValueById.set(id, handler);
    state.initializeIterators.push(() => {
      const objectState = serialized.state;
      if (objectState.prototype !== undefined)
        setSandboxPrototype(handler, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(handler), objectState.properties,
        value => deserializeValue(value as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(handler,
        restorePrivateElements(objectState.privateElements, value => deserializeValue(value, state) as SandboxValue));
    });
    return handler;
  }
  if (serialized.kind === "finally-handler") {
    const captured = {kind: serialized.handler.kind, action: serialized.action} as PromiseFinallyHandler;
    const handler = createPromiseFinallyHandler(captured, state.budget);
    state.heapValueById.set(id, handler);
    state.initializeIterators.push(() => {
      if (serialized.handler.kind === "value") {
        Object.assign(captured, {value: deserializeValue(serialized.handler.value, state)});
      } else {
        const callback = deserializeValue(serialized.handler.callback, state);
        const constructor = deserializeValue(serialized.handler.constructor, state);
        const prototype = deserializeValue(serialized.handler.prototype, state);
        if (!isSandboxClosure(callback) || !isSandboxClosure(constructor) || constructor.construct === undefined ||
            prototype === null || typeof prototype !== "object") throw new TypeError("Invalid finally callback state.");
        Object.assign(captured, {callback, constructor, prototype});
      }
      const objectState = serialized.state;
      if (objectState.prototype !== undefined)
        setSandboxPrototype(handler, deserializeValue(objectState.prototype, state) as object | null, state.budget);
      restorePropertyDescriptors(materializeFunctionProperties(handler), objectState.properties,
        value => deserializeValue(value as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined) privateElements.set(handler,
        restorePrivateElements(objectState.privateElements, value => deserializeValue(value, state) as SandboxValue));
    });
    return handler;
  }
  if (serialized.kind === "promise-adoption") {
    const owner = deserializeValue(serialized.owner, state);
    const source = deserializeValue(serialized.source, state);
    if (!isSandboxPromise(owner) || !isSandboxPromise(source)) throw new TypeError("Invalid promise adoption.");
    const {token, bridge} = createPromiseAdoptionBridge(source, state.budget, owner);
    state.heapValueById.set(id, token);
    const capability = state.pendingCapabilities.get(owner);
    const continuation = promiseContinuations.get(owner);
    if (capability === undefined || continuation?.kind !== "capability") throw new TypeError("Invalid promise adoption capability.");
    continuation.state.settled = true;
    continuation.resolution = {status: "fulfilled", value: source};
    capability.fulfill(bridge.promise);
    return token;
  }
  if (serialized.kind === "adoption-resolver") {
    const token = deserializeValue(serialized.bridge, state);
    const bridge = token !== null && typeof token === "object" ? promiseAdoptionBridges.get(token) : undefined;
    if (bridge === undefined) throw new TypeError("Invalid promise adoption bridge.");
    const resolver = serialized.action === "fulfilled" ? bridge.resolve : bridge.reject;
    state.heapValueById.set(id, resolver);
    return resolver;
  }
  if (serialized.kind === "guest-temporal-plain-year-month" || serialized.kind === "guest-temporal-plain-month-day" || serialized.kind === "guest-temporal-zoned-date-time" || serialized.kind === "guest-temporal-plain-date" || serialized.kind === "guest-temporal-plain-date-time" || serialized.kind === "guest-temporal-plain-time" || serialized.kind === "guest-temporal-duration" || serialized.kind === "guest-temporal-instant" || serialized.kind === "guest-finalization-registry" || serialized.kind === "guest-weakref" || serialized.kind === "guest-weakcollection" || serialized.kind === "guest-durationformat" || serialized.kind === "guest-segmenter" || serialized.kind === "guest-segments" || serialized.kind === "host-function" || serialized.kind === "host-method" || serialized.kind === "module-function" || serialized.kind === "thenable-resolver" || serialized.kind === "capability-executor" || serialized.kind === "intrinsic" || serialized.kind === "bound-function" || serialized.kind === "promise-resolver" || serialized.kind === "pending-promise" || serialized.kind === "promise-reaction" || serialized.kind === "guest-function" || serialized.kind === "guest-class" || serialized.kind === "guest-object" || serialized.kind === "guest-array" || serialized.kind === "guest-boxed" || serialized.kind === "guest-pluralrules" || serialized.kind === "guest-displaynames" || serialized.kind === "guest-relativetimeformat" || serialized.kind === "guest-listformat" || serialized.kind === "guest-datetimeformat" || serialized.kind === "guest-numberformat" || serialized.kind === "guest-collator" || serialized.kind === "guest-locale" || serialized.kind === "guest-date" || serialized.kind === "guest-regex" || serialized.kind === "guest-promise" || serialized.kind === "array-iterator" || serialized.kind === "string-iterator" || serialized.kind === "async-disposable-stack" || serialized.kind === "disposable-stack" || serialized.kind === "iterator-wrapper" || serialized.kind === "iterator-helper") {
    let value: RuntimeSnapshotValue;
    let valueBudget = state.budget;
    if (serialized.kind === "thenable-resolver") {
      const bridge = restoreThenableBridge(serialized.continuation, state);
      value = bridge.resolvers[serialized.action === "fulfilled" ? 0 : 1];
    } else if (serialized.kind === "capability-executor") {
      const executorState: PromiseCapabilityExecutorState = {resolve: undefined, reject: undefined};
      value = createPromiseCapabilityExecutor(executorState);
      state.initializeIterators.push(() => {
        executorState.resolve = deserializeValue(serialized.resolve, state) as SandboxValue;
        executorState.reject = deserializeValue(serialized.reject, state) as SandboxValue;
      });
    } else if (serialized.kind === "promise-resolver") {
      const promise = deserializeValue(serialized.promise, state);
      if (!isSandboxPromise(promise)) throw new TypeError("Invalid promise resolver target.");
      const capability = state.pendingCapabilities.get(promise);
      if (capability !== undefined) {
        if (serialized.action !== "fulfilled" && serialized.action !== "rejected") throw new TypeError("Invalid promise resolver action.");
        value = serialized.action === "fulfilled" ? capability.resolve : capability.reject;
      } else {
        const resolver = createSandboxClosure({
          guest: true, sandbox: true, name: "", length: 1,
          retainedValues: () => [promise], call: () => undefined
        });
        value = resolver;
        promiseResolvingFunctions.set(resolver, {promise, settled: true});
      }
    } else if (serialized.kind === "pending-promise" || serialized.kind === "promise-reaction") {
      initializeIntrinsicRealm(state);
      const record = serialized.kind !== "pending-promise" || serialized.hostCall === undefined ? undefined
        : state.hostCalls?.records.find(record => record.id === serialized.hostCall!.id);
      const capability = createPendingPromiseCapability(state.budget, undefined, undefined,
        record === undefined ? undefined : {hostCall: record, hostCallJournal: state.hostCalls});
      value = capability.promise;
      if (serialized.handled) observeSandboxPromise(capability.promise, true);
      if (serialized.cancellationOwned) promiseCancellationOwners.add(capability.promise);
      state.pendingCapabilities.set(capability.promise, capability);
      state.initializeIterators.push(() => {
        if (serialized.kind === "pending-promise" && serialized.imported !== undefined) {
          const journal = state.hostCalls;
          if (journal === undefined) throw new TypeError("Imported Promise restoration requires a host journal.");
          const {callId, node} = serialized.imported;
          let entries = journal.importedPromiseMemo.get(callId);
          if (entries === undefined) journal.importedPromiseMemo.set(callId, entries = new Map());
          if (entries.has(node)) throw new TypeError("Duplicate imported Promise identity.");
          entries.set(node, capability.promise);
          importedPromiseOrigins.set(capability.promise, {callId, node});
          state.resumeHostCalls.push({imported: {call: journal.records.findIndex(record => record.id === callId), node}, resume: () => {
            void journal.reconcileImportedPromise(callId, node).then(
              value => capability.resolve.call([value]),
              error => {
                if (isFatalHostError(error)) throw error;
                return capability.reject.call([error]);
              }
            ).catch(capability.rejectNative);
          }});
        }
        if (serialized.kind === "pending-promise" && serialized.hostCall !== undefined) {
          const journal = state.hostCalls;
          if (journal === undefined) throw new TypeError("Host call restoration requires a host journal.");
          const saved = serialized.hostCall;
          const target = deserializeValue(saved.capability, state);
          if (!isSandboxClosure(target)) throw new TypeError("Invalid host invocation capability.");
          const args = saved.args.map(entry => deserializeValue(entry, state) as SandboxValue);
          const invocation = {id: saved.id, ...(saved.retainedRecovery ? {retainedRecovery: true as const} : {}), ...(saved.retainedFrom === undefined ? {} : {retainedFrom: saved.retainedFrom}), ...(saved.output === undefined ? {} : {output: deserializeValue(saved.output, state) as unknown as HostInputProgress}), ...(saved.nested === undefined ? {} : {nested: saved.nested.map(frame => {
            if ("queued" in frame) return {source: frame.source, queued: frame.queued};
            if ("compilation" in frame) {
              const compilation = deserializeValue(frame.compilation, state) as unknown as DynamicCompilationProgress;
              if (!dynamicCompilations.has(compilation)) throw new TypeError("Invalid nested compiler cursor.");
              return {source: frame.source, compilation};
            }
            if ("status" in frame) return {source: frame.source, status: frame.status, value: deserializeValue(frame.value, state) as SandboxValue};
            const execution = deserializeValue(frame.execution, state);
            if (!isSandboxPromise(execution)) throw new TypeError("Invalid nested execution.");
            return {source: frame.source, execution};
          })}), capability: target, args,
            ...(saved.promiseProperties === undefined ? {} : {promiseProperties: saved.promiseProperties.map(([promise, properties]) =>
              [deserializeValue(promise, state), deserializeValue(properties, state)] as [SandboxPromise, SandboxObject])}),
            callbacks: saved.callbacks.map(callback => {
            if ("pending" in callback) {
              const pending = deserializeValue(callback.pending, state);
              if (!isSandboxPromise(pending)) throw new TypeError("Invalid pending host callback.");
              return {pending, ...(callback.callbackIds === undefined ? {} : {callbackIds: [...callback.callbackIds]})};
            }
            return {status: callback.status, value: deserializeValue(callback.value, state) as SandboxValue,
              ...(callback.callbackIds === undefined ? {} : {callbackIds: [...callback.callbackIds]})};
          })};
          hostCallInvocations.set(capability.promise, invocation);
          const record = journal.records.find(record => record.id === saved.id);
          if (record?.moduleId === "<inputs>") {
            journal.registerInputPromise(capability.promise);
          }
          journal.pendingPromises.set(saved.id, capability.promise);
          void capability.promise.promise.then(
            () => journal.pendingPromises.delete(saved.id), () => journal.pendingPromises.delete(saved.id));
          state.resumeHostCalls.push({resume: () => {
            void invokeBuiltinClosure(target, args, state.budget,
              {stack: [], thisValue: undefined, restoredHostCall: invocation}, undefined).then(async result => {
                if (isSandboxPromise(result)) observeSandboxPromise(result, true);
                let value;
                try { value = isSandboxPromise(result) ? await result.promise : result; }
                finally { if (isSandboxPromise(result) && result.hostCall?.lifecycle === "settled") journal.consume(result.hostCall); }
                await capability.resolve.call([value], {stack: [], thisValue: undefined});
              }, error => {
                if (isFatalHostError(error)) throw error;
                return capability.reject.call([error], {stack: [], thisValue: undefined});
              }).catch(capability.rejectNative);
          }});
        }
        if (serialized.kind === "pending-promise" && serialized.atomicWait !== undefined) {
          const saved = {...serialized.atomicWait};
          const view = deserializeValue(saved.view, state);
          if (!(view instanceof Int32Array || view instanceof BigInt64Array) ||
              !isSandboxSharedArrayBuffer(view.buffer) || saved.index >= view.length)
            throw new TypeError("Invalid atomic wait view.");
          const waitState = {view, index: saved.index, order: saved.order, timeout: saved.remaining ?? Infinity,
            startedAt: undefined as number | undefined};
          atomicWaitStates.set(capability.promise, waitState);
          state.atomicWaits.push({ order: saved.order, activate: async () => {
            state.signal?.throwIfAborted();
            const timeout = saved.remaining ?? Infinity;
            // This resumes an already queued wait, not its original comparison.
            const expected = Reflect.apply(Atomics.load, Atomics, [nativeTypedArrayView(view), saved.index]) as number | bigint;
            const pending = await waitForAtomicValue(view, saved.index,
              expected, timeout, state.budget);
            if (!pending.async && pending.value === "not-equal")
              throw new TypeError("Concurrent shared mutation prevents atomic wait restoration.");
            atomicWaitOrders.set(state.budget, Math.max(atomicWaitOrders.get(state.budget) ?? 0, saved.order));
            waitState.startedAt = pending.async ? pending.startedAt ?? performance.now() : performance.now();
            const signal = runResources.getStore()?.signal;
            const settlement = Promise.resolve(pending.value);
            void settlement.catch(() => undefined);
            return () => {
              void settlement.then(
                result => { if (!signal?.aborted) { atomicWaitStates.delete(capability.promise); return capability.resolve.call([result]); } },
                error => { if (!signal?.aborted) { atomicWaitStates.delete(capability.promise); return capability.reject.call([error]); } }
              ).catch(error => { if (!signal?.aborted) capability.rejectNative(error); });
            };
          }});
        }
        if (serialized.kind === "pending-promise" && serialized.resolution !== undefined) {
          const frame = deserializeValue(serialized.resolution, state) as unknown as import("../interp/reflection-frame.js").ReflectionFrame;
          const savedFrame = state.heap[String((serialized.resolution as SerializedReferenceValue).id)];
          if (savedFrame?.kind !== "reflection-frame") throw new TypeError("Invalid promise resolution frame.");
          const progress = deserializeValue(savedFrame.state!, state) as {value: SandboxValue};
          state.initializeIterators.push(() => {
            const continuation = promiseContinuations.get(capability.promise);
            if (continuation?.kind !== "capability") throw new TypeError("Invalid promise resolution continuation.");
            continuation.state.settled = true;
            continuation.resolution = {status: "fulfilled", value: progress.value, frame};
          });
        }
        if (serialized.kind === "pending-promise" && serialized.asyncOwner !== undefined)
          deserializeValue(serialized.asyncOwner, state);
        if (serialized.kind === "pending-promise" && serialized.generatorOwner !== undefined)
          deserializeValue(serialized.generatorOwner, state);
        if (serialized.kind === "pending-promise" && serialized.adoption !== undefined)
          deserializeValue(serialized.adoption, state);
        if (serialized.kind === "pending-promise" && serialized.thenable !== undefined)
          restoreThenableBridge(serialized.thenable, state);
        if (serialized.kind === "promise-reaction") {
          const source = deserializeValue(serialized.source, state);
          if (!isSandboxPromise(source)) throw new TypeError("Invalid promise reaction source.");
          let reactionCapability: Extract<PromiseContinuation, {kind: "reaction"}>["capability"];
          if (serialized.capability !== undefined) {
            const promise = deserializeValue(serialized.capability.promise, state);
            const resolve = deserializeValue(serialized.capability.resolve, state);
            const reject = deserializeValue(serialized.capability.reject, state);
            if (!isSandboxPromise(promise) || !isSandboxClosure(resolve) || !isSandboxClosure(reject))
              throw new TypeError("Invalid promise reaction capability.");
            reactionCapability = {promise, resolve, reject};
          }
          const aggregate = serialized.aggregate === undefined ? undefined : deserializeValue(serialized.aggregate, state);
          if (aggregate !== undefined && !isSandboxPromise(aggregate)) throw new TypeError("Invalid promise aggregate result.");
          state.promiseReactionRecords.set(capability.promise, {source, capability,
            ...(serialized.settlement === undefined ? {} : {settlement: {status: serialized.settlement.status, value: deserializeValue(serialized.settlement.value, state) as SandboxValue}}),
            ...(serialized.call === undefined ? {} : {call: mapSavedCall(serialized.call, (value, field) => restoreContinuationValue(value, state, field))}),
            ...(serialized.queuedOrder === undefined ? {} : {queuedOrder: serialized.queuedOrder}),
            ...(serialized.iterator === undefined ? {} : {iterator: {done: serialized.iterator.done,
              ...(serialized.iterator.lookup === undefined ? {} : {lookup: deserializeValue(serialized.iterator.lookup, state) as SandboxValue}),
              ...(serialized.iterator.close === undefined ? {} : {close: mapIteratorSnapshot(serialized.iterator.close,
                entry => deserializeValue(entry, state) as SandboxValue)})}}),
            ...(aggregate === undefined ? {} : {aggregate}),
            ...(reactionCapability === undefined ? {} : {reactionCapability}),
            onFulfilled: deserializeValue(serialized.onFulfilled, state) as SandboxValue,
            onRejected: deserializeValue(serialized.onRejected, state) as SandboxValue});
        }
      });
    } else if (serialized.kind === "guest-promise") {
      const record = serialized.hostCallId === undefined ? undefined : state.hostCalls?.records.find(record => record.id === serialized.hostCallId);
      let fulfill!: (value: SandboxValue) => void;
      let reject!: (value: SandboxValue) => void;
      const restored = createSandboxPromise(new Promise<SandboxValue>((resolve, rejectPromise) => {
        fulfill = resolve;
        reject = rejectPromise;
      }), {trackReplay: false, ...(record === undefined ? {} : {hostCall: record, hostCallJournal: state.hostCalls})});
      value = restored;
      if (record?.moduleId === "<inputs>") state.hostCalls!.registerInputPromise(restored);
      if (serialized.handled) observeSandboxPromise(restored, true);
      if (serialized.cancellationOwned) promiseCancellationOwners.add(restored);
      state.initializeIterators.push(() => {
        if (serialized.generatorOwner !== undefined) deserializeValue(serialized.generatorOwner, state);
        if (serialized.asyncOwner !== undefined) deserializeValue(serialized.asyncOwner, state);
        const outcome = deserializeValue(serialized.value, state) as SandboxValue;
        promiseStates.set(restored, {status: serialized.status, value: outcome});
        if (serialized.status === "fulfilled") fulfill(outcome);
        else reject(outcome);
      });
    } else if (serialized.kind === "guest-regex") {
      value = serialized.pattern === undefined ? createSandboxRegex(serialized.source, serialized.flags, 0, state.compilation, undefined, true)
      : createSandboxRegexFromPattern(serialized.source, serialized.flags, deserializeValue(serialized.pattern, state) as unknown as import("../interp/regex/parse.js").RegexPattern, 0, state.compilation);
    } else if (serialized.kind === "guest-boxed") {
      value = createSandboxBox(deserializeValue(serialized.value, state));
    } else if (serialized.kind === "guest-temporal-instant") {
      value = createSandboxTemporalInstant(BigInt(serialized.epochNanoseconds));
    } else if (serialized.kind === "guest-temporal-zoned-date-time") {
      value = createSandboxTemporalZonedDateTime({ ...serialized.slots, epochNanoseconds: BigInt(serialized.slots.epochNanoseconds) });
    } else if (serialized.kind === "guest-temporal-duration") {
      value = createSandboxTemporalDuration(serialized.slots);
    } else if (serialized.kind === "guest-temporal-plain-date-time") {
      value = createSandboxTemporalPlainDateTime(serialized.slots);
    } else if (serialized.kind === "guest-temporal-plain-date") {
      value = createSandboxTemporalPlainDate(serialized.slots);
    } else if (serialized.kind === "guest-temporal-plain-year-month") {
      value = createSandboxTemporalPlainYearMonth(serialized.slots);
    } else if (serialized.kind === "guest-temporal-plain-month-day") {
      value = createSandboxTemporalPlainMonthDay(serialized.slots);
    } else if (serialized.kind === "guest-temporal-plain-time") {
      value = createSandboxTemporalPlainTime(serialized.slots);
    } else if (serialized.kind === "guest-datetimeformat") {
      value = createSandboxDateTimeFormat(serialized.options.locale as string, serialized.options, true, serialized.requestedOptions);
      if (serialized.format !== undefined) state.initializeIterators.push(() => {
        const format = deserializeValue(serialized.format!, state);
        if (!isSandboxClosure(format)) throw new TypeError("Invalid cached DateTimeFormat function.");
        dateTimeFormatState(value).format = format;
      });
    } else if (serialized.kind === "guest-numberformat") {
      value = createSandboxNumberFormat(serialized.options.locale as string, serialized.options);
      if (serialized.format !== undefined) state.initializeIterators.push(() => {
        const format = deserializeValue(serialized.format!, state);
        if (!isSandboxClosure(format)) throw new TypeError("Invalid cached NumberFormat function.");
        numberFormatState(value).format = format;
      });
    } else if (serialized.kind === "guest-pluralrules") {
      value = createSandboxPluralRules(serialized.options.locale as string, serialized.options);
    } else if (serialized.kind === "guest-durationformat") {
      value = createSandboxDurationFormat(serialized.settings);
    } else if (serialized.kind === "guest-finalization-registry") {
      value = Object.create(null);
      state.initializeIterators.push(() => {
        const callback = deserializeValue(serialized.callback,state);
        if (!isSandboxClosure(callback)) throw new TypeError("Invalid finalization cleanup callback.");
        const registry = createOwnedFinalizationRegistryState(callback,state.budget,undefined,state.finalizationActivation);
        finalizationRegistryStates.set(value as object,{state:registry,callback});
        for (const cell of serialized.cells) {
          const target = deserializeValue(cell.target,state);
          const token = deserializeValue(cell.token,state);
          const heldValue = deserializeValue(cell.heldValue,state) as SandboxValue;
          if (target !== undefined && (target === null || typeof target !== "object" && typeof target !== "symbol") ||
              token !== undefined && (token === null || typeof token !== "object" && typeof token !== "symbol"))
            throw new TypeError("Invalid restored finalization weak edge.");
          if (target !== undefined && Object.is(target,heldValue)) throw new TypeError("Invalid restored finalization held value.");
          state.budget.allocateCollectionEntries(registry.cells.size + 1);
          registry.register(target as Extract<SandboxValue,object | symbol> | undefined,heldValue,
            token as Extract<SandboxValue,object | symbol> | undefined);
        }
      });
    } else if (serialized.kind === "guest-weakref") {
      value = Object.create(null);
      state.initializeIterators.push(() => {
        const target = deserializeValue(serialized.target, state);
        if (target === undefined) weakReferenceStates.set(value as object, { deref: () => undefined });
        else {
          if (target === null || typeof target !== "object" && typeof target !== "symbol")
            throw new TypeError("Invalid WeakRef target.");
          weakReferenceStates.set(value as object, createWeakReferenceState(target as Extract<SandboxValue, object | symbol>));
        }
      });
    } else if (serialized.kind === "guest-weakcollection") {
      value = createWeakCollection(serialized.collectionKind);
      state.initializeIterators.push(() => {
        for (const [keyReference, entryReference] of serialized.entries) {
          const key = deserializeValue(keyReference, state);
          if (key === null || typeof key !== "object" && typeof key !== "symbol") throw new TypeError("Invalid weak collection key.");
          setWeakEntry(value as object, key, deserializeValue(entryReference, state) as SandboxValue);
        }
      });
    } else if (serialized.kind === "guest-segmenter") {
      value = createSandboxSegmenter(serialized.options.locale, serialized.options);
    } else if (serialized.kind === "guest-segments") {
      const segmenter = deserializeValue(serialized.segmenter, state);
      if (!isSandboxSegmenter(segmenter)) throw new TypeError("Invalid segments segmenter.");
      value = createSandboxSegments({ segmenter, input: serialized.input, ...(serialized.index === undefined ? {} : { index: serialized.index }) });
    } else if (serialized.kind === "guest-displaynames") {
      value = createSandboxDisplayNames(serialized.options.locale, serialized.options);
    } else if (serialized.kind === "guest-relativetimeformat") {
      value = createSandboxRelativeTimeFormat(serialized.options.locale, serialized.options);
    } else if (serialized.kind === "guest-listformat") {
      value = createSandboxListFormat(serialized.options.locale, serialized.options);
    } else if (serialized.kind === "guest-collator") {
      value = createSandboxCollator(serialized.options.locale, serialized.options);
      if (serialized.compare !== undefined) state.initializeIterators.push(() => {
        const compare = deserializeValue(serialized.compare!, state);
        if (!isSandboxClosure(compare)) throw new TypeError("Invalid cached Collator comparison.");
        collatorState(value).compare = compare;
      });
    } else if (serialized.kind === "guest-locale") {
      value = createSandboxLocale(serialized.tag);
    } else if (serialized.kind === "guest-date") {
      const time = deserializeValue(serialized.value, state);
      if (typeof time !== "number") throw new TypeError("Invalid guest date time.");
      value = createSandboxDate(time);
    } else if (serialized.kind === "bound-function") {
      initializeIntrinsicRealm(state);
      const target = deserializeValue(serialized.target, state);
      if (!isSandboxClosure(target)) throw new TypeError("Invalid bound function target.");
      const boundState = { target, thisValue: undefined as SandboxValue, args: [] as SandboxValue[] };
      const length = deserializeValue(serialized.length, state);
      if (length !== undefined && typeof length !== "number") throw new TypeError("Invalid bound function length.");
      value = createBoundFunction(boundState, serialized.name, length,
        (callee, args, stack, thisValue, construct, newTarget, context) =>
          invokeBuiltinClosure(callee, args, state.budget, { ...context, stack, thisValue, newTarget }, thisValue, construct, newTarget));
      // An explicit restored prototype is initialized without consulting the bound target's realm.
      if (serialized.state?.prototype !== undefined) storePrototype(value as object, null);
      // Allocate every bound identity before decoding arguments and receivers:
      // either may point back to this function, including through another bind.
      state.initializeIterators.push(() => {
        boundState.thisValue = deserializeValue(serialized.thisValue, state) as SandboxValue;
        boundState.args = serialized.args.map(entry => deserializeValue(entry, state) as SandboxValue);
      });
    } else if (serialized.kind === "module-function" || serialized.kind === "host-function" || serialized.kind === "host-method") {
      let capability: SandboxClosure | undefined;
      try {
        capability = serialized.kind === "host-method"
          ? hostObjectMethod(deserializeValue(serialized.object, state) as SandboxObject, serialized.method)
          : serialized.kind === "module-function"
          ? resolveModuleFunction(state.moduleFunctions, serialized)
          : state.hostCalls?.resolveCapability(serialized.capability);
      } catch (error) {
        if (serialized.kind !== "module-function" || !(error instanceof UnresolvedReplayCapabilityError)) throw error;
        // A retained namespace can include operations the continuation never
        // calls. Preserve their identity and report missing recovery on use.
        capability = createSandboxClosure({call: () => {
          throw new HostCallResumabilityError({id: error.id, lifecycle: "created"}, "external-reconciliation",
            `Missing restored module operation '${serialized.module}:${serialized.path.join(".")}'.`);
        }});
      }
      if (capability === undefined) throw new TypeError("Host function restoration requires a host journal.");
      value = createSandboxClosure({
        ...capability, name: serialized.name,
        properties: closure => {
          state.heapValueById.set(id, closure);
          const properties: Record<string, SandboxValue> = {};
          restorePropertyDescriptors(properties, serialized.state.properties,
            entry => deserializeValue(entry as SerializedSnapshotValue, state));
          const metadata = capability.properties === undefined ? undefined : hostFunctionMetadata.get(capability.properties);
          if (metadata !== undefined) hostFunctionMetadata.set(properties, metadata);
          return properties;
        }
      });
      const reflection = reflectionMethods.get(capability);
      if (reflection !== undefined) reflectionMethods.set(value as SandboxClosure, reflection);
      if (serialized.kind === "module-function")
        moduleFunctionOrigins.set(value as SandboxClosure, { module: serialized.module, path: [...serialized.path] });
      else if (serialized.kind === "host-method")
        hostObjectMethods.set(value as SandboxClosure, {object: deserializeValue(serialized.object, state) as SandboxObject, name: serialized.method});
      else {
        state.hostCalls!.rebindHostCapability(capability, value as SandboxClosure);
      }
    } else if (serialized.kind === "intrinsic") {
      valueBudget = initializeIntrinsicRealm(state, serialized.realm ?? 0);
      value = resolveIntrinsicIdentity(valueBudget, serialized.id) as RuntimeSnapshotValue;
      if (serialized.globalScope !== undefined) state.initializeIterators.push(() => {
        const scope = state.guestScopes.get((serialized.globalScope as SerializedReferenceValue).id);
        const realm = activeFunctionRealmPrototypes.get(valueBudget.realm);
        if (scope === undefined || realm === undefined || scope.globalScope() !== scope)
          throw new TypeError("Invalid intrinsic global scope.");
        const frame = scope.captureFrame();
        const globalObject = getRealmGlobalObject(valueBudget);
        if ((frame.objectEnvironment !== undefined && frame.objectEnvironment !== globalObject) || (frame.globalEnvironment === true &&
            frame.parent?.captureFrame().objectEnvironment !== globalObject))
          throw new TypeError("Invalid intrinsic global scope.");
        if (frame.globalEnvironment !== true) {
          for (const candidate of state.guestScopes.values()) {
            const global = candidate.captureFrame();
            if ((global.globalEnvironment === true && global.parent?.captureFrame().objectEnvironment === globalObject) ||
                (frame.objectEnvironment === undefined && global.objectEnvironment === globalObject))
              throw new TypeError("Invalid intrinsic global scope.");
          }
        }
        const current = intrinsicRealmContexts.get(realm);
        if (current !== undefined && current.scope !== scope) throw new TypeError("Conflicting intrinsic global scopes.");
        intrinsicRealmContexts.set(realm, {
          resources: state.resources, jobs: state.jobs,
          scope, budget: valueBudget, compilation: state.compilation, rootNode: state.rootNode, assertActive: state.assertActive,
          onYield: state.onYield, onAwaitReady: state.onAwaitReady, shouldCheckpoint: state.shouldCheckpoint, signal: state.signal,
          callStack: [], activeLoopIterations: new Map(), restoredLoopIterations: new Map(),
          stats: {currentDataSize: 0, nodeVisits: 0, peakDataSize: 0}
        });
      });
      if (Array.isArray(serialized.symbolRegistry)) state.initializeIterators.push(() => {
        const registry = isSandboxClosure(value) ? symbolRegistryOrigins.get(value) : undefined;
        if (registry === undefined) throw new TypeError("Invalid symbol registry owner.");
        const entries = new Map<string, symbol>();
        for (const [key, reference] of serialized.symbolRegistry as Array<[string, SerializedSnapshotValue]>) {
          const symbol = deserializeValue(reference, state);
          if (typeof symbol !== "symbol") throw new TypeError("Invalid registered symbol.");
          entries.set(key, symbol);
        }
        const existing = state.symbolRegistries.get(serialized.realm ?? 0);
        if (existing !== undefined && (entries.size !== existing.size ||
          [...entries].some(([key, symbol]) => existing.get(key) !== symbol)))
          throw new TypeError("Conflicting symbol registries.");
        state.symbolRegistries.set(serialized.realm ?? 0, entries);
        registry.entries.clear();
        for (const [key, symbol] of entries) registry.entries.set(key, symbol);
      });
    } else if (serialized.kind === "guest-class") {
      valueBudget = initializeIntrinsicRealm(state, serialized.realm ?? 0);
      const nodes = serialized.dynamicSource === undefined ? state.nodeById
        : state.dynamicSources.get((serialized.dynamicSource as SerializedReferenceValue).id)!.nodes;
      const node = nodes.get(serialized.astNodeId);
      if (node?.type !== "ClassDeclaration" && node?.type !== "ClassExpression") throw new TypeError("Invalid class origin.");
      const scope = state.guestScopes.get((serialized.scope as SerializedReferenceValue).id);
      if (scope === undefined) throw new TypeError("Missing class scope.");
      const fields: Field[] = [];
      const constructor = createClassConstructor(node, {
        resources: state.resources, jobs: state.jobs,
        scope, budget: valueBudget, compilation: state.compilation, rootNode: state.rootNode, assertActive: state.assertActive,
        sourceReference: restoreSourceReference(serialized.sourceReference, state),
        onYield: state.onYield, onAwaitReady: state.onAwaitReady,
        signal: state.signal, inferredName: serialized.name,
        callStack: [], activeLoopIterations: new Map(), restoredLoopIterations: new Map(),
        stats: { currentDataSize: 0, nodeVisits: 0, peakDataSize: 0 }
      }, evaluateNode, fields);
      value = constructor;
      state.initializeIterators.push(() => {
        for (const field of serialized.fields) {
          const element = node.body.body[field.index];
          const key = deserializeValue(field.key, state);
          if (element?.type !== "PropertyDefinition" || element.static || (typeof key !== "string" && typeof key !== "symbol"))
            throw new TypeError("Invalid restored class field.");
          fields.push({ element, key, ...(field.privateName === undefined ? {} : { privateName: deserializeValue(field.privateName, state) as PrivateName }) });
        }
        if (serialized.privateMethods !== undefined)
          classOrigins.get(constructor)!.privateMethods = restorePrivateElements(serialized.privateMethods, entry => deserializeValue(entry, state) as SandboxValue);
      });
    } else if (serialized.kind === "guest-function") {
      valueBudget = initializeIntrinsicRealm(state, serialized.realm ?? 0);
      const nodes = serialized.dynamicSource === undefined ? state.nodeById
        : state.dynamicSources.get((serialized.dynamicSource as SerializedReferenceValue).id)!.nodes;
      const node = nodes.get(serialized.astNodeId);
      if (node?.type !== "ArrowFunctionExpression" && node?.type !== "FunctionDeclaration" && node?.type !== "FunctionExpression")
        throw new TypeError("Invalid guest function origin.");
      const scopeRef = serialized.scope as SerializedReferenceValue;
      const scope = state.guestScopes.get(scopeRef.id);
      if (scope === undefined) throw new TypeError("Missing guest function scope.");
      const environment: AsyncEvaluationContext["functionEnvironment"] = serialized.environment === undefined ? undefined : {
        classInitializer: serialized.environment.classInitializer,
        homeObject: serialized.environment.homeObject === undefined ? undefined : deserializeValue(serialized.environment.homeObject, state) as NonNullable<AsyncEvaluationContext["functionEnvironment"]>["homeObject"],
        newTarget: serialized.environment.newTarget === undefined ? undefined : deserializeValue(serialized.environment.newTarget, state) as SandboxClosure,
        construction: serialized.environment.construction === undefined ? undefined : restoreConstructionEnvironment(serialized.environment.construction, state)
      };
      // Current generator functions need their realm before creation, not only
      // when a later prototype reference is decoded. Earlier heaps can lack the
      // native nonconfigurable prototype property and retain that legacy shape.
      const initializeGeneratorPrototype = node.type !== "ArrowFunctionExpression" && node.generator &&
        serialized.state.properties.properties.some(([key, descriptor]) =>
          key === "prototype" && descriptor.kind === "data" && !descriptor.configurable);
      value = createInterpretedClosure(node, {
        resources: state.resources, jobs: state.jobs,
        scope, budget: valueBudget, compilation: state.compilation, rootNode: state.rootNode, assertActive: state.assertActive,
        sourceReference: restoreSourceReference(serialized.sourceReference, state),
        onYield: state.onYield, onAwaitReady: state.onAwaitReady,
        signal: state.signal, inferredName: serialized.name, functionEnvironment: environment,
        callStack: [], activeLoopIterations: new Map(), restoredLoopIterations: new Map(),
        stats: { currentDataSize: 0, nodeVisits: 0, peakDataSize: 0 }
      }, evaluateNode, environment?.homeObject, initializeGeneratorPrototype);
    } else value = serialized.kind === "guest-array" ? []
      : Object.create(serialized.kind === "guest-object" && serialized.nullPrototype === false ? Object.prototype : null) as Record<string, RuntimeSnapshotValue>;
    state.heapValueById.set(id, value);
    if ((serialized.kind === "pending-promise" || serialized.kind === "promise-reaction" || serialized.kind === "guest-promise") && serialized.rejectionOwner !== undefined)
      promiseRejectionOwners.set(value as SandboxPromise, deserializeValue(serialized.rejectionOwner, state) as object);
    if ((serialized.kind === "pending-promise" || serialized.kind === "promise-reaction" || serialized.kind === "guest-promise") && serialized.importGroup !== undefined)
      promiseImportGroups.set(value as SandboxPromise, deserializeValue(serialized.importGroup, state) as SandboxObject);
    if (serialized.kind === "iterator-helper") {
      const cursor = (record: { iterator: SerializedSnapshotValue; next: SerializedSnapshotValue }) => ({
        iterator: deserializeValue(record.iterator, state) as SandboxValue,
        next: deserializeValue(record.next, state) as SandboxValue
      });
      iteratorHelperStates.set(value as object, {
        method: serialized.method, status: serialized.status,
        ...(serialized.creator===undefined?{}:{creator:deserializeValue(serialized.creator,state) as SandboxClosure}),
        ...(serialized.batch===undefined?{}:{batch:{...serialized.batch,buffer:serialized.batch.buffer.map(value=>deserializeValue(value,state) as SandboxValue),creator:deserializeValue(serialized.batch.creator,state) as SandboxClosure}}),
        outer: serialized.outer === undefined ? undefined : cursor(serialized.outer),
        inner: serialized.inner === undefined ? undefined : cursor(serialized.inner),
        joint: serialized.joint === undefined ? undefined : {
          mode: serialized.joint.mode,
          cursors: serialized.joint.cursors.map(input=>input === null ? null : cursor(input)),
          padding: serialized.joint.padding.map(input=>deserializeValue(input,state) as SandboxValue),
          ...(serialized.joint.arrayPrototype === undefined ? {} : {arrayPrototype:deserializeValue(serialized.joint.arrayPrototype,state) as SandboxValue}),
          ...(serialized.joint.keys === undefined ? {} : {keys:serialized.joint.keys.map(input=>{
            const key=deserializeValue(input,state);
            if (typeof key !== "string" && typeof key !== "symbol") throw new TypeError("Invalid joint iteration key.");
            return key;
          })})
        },
        iterables: serialized.iterables?.map(input=>{
          const open=deserializeValue(input.open,state);
          if (!isSandboxClosure(open)) throw new TypeError("Invalid concat open method.");
          return {iterable:deserializeValue(input.iterable,state) as SandboxValue,open};
        }),
        callback: deserializeValue(serialized.callback, state) as SandboxValue,
        remaining: serialized.remaining === "Infinity" ? Infinity : serialized.remaining,
        index: serialized.index
      });
    }
    if (serialized.kind === "iterator-wrapper") {
      const iterator=deserializeValue(serialized.iterator,state);
      if (iterator === null || typeof iterator !== "object") throw new TypeError("Invalid wrapped iterator.");
      iteratorWrapperStates.set(value as object,{iterator:iterator as SandboxValue,next:deserializeValue(serialized.next,state) as SandboxValue});
    }
    if (serialized.kind === "disposable-stack") {
      const resources = !Array.isArray(serialized.resources) ? deserializeValue(serialized.resources, state) as DisposableResource[]
        : (serialized.resources as Array<{method: SerializedSnapshotValue; receiver: SerializedSnapshotValue; args: SerializedSnapshotValue[]}>).map(resource => {
        const method = deserializeValue(resource.method, state);
        if (!isSandboxClosure(method)) throw new TypeError("Invalid disposer.");
        return {method, receiver: deserializeValue(resource.receiver, state) as SandboxValue,
          args: resource.args.map(arg => deserializeValue(arg, state) as SandboxValue)};
      });
      disposableStackStates.set(value as object, {disposed: serialized.disposed, active: serialized.cleanup !== undefined, resources,
        ...(serialized.cleanup === undefined ? {} : {activeFrame: deserializeValue(serialized.cleanup, state) as unknown as ReflectionFrame})});
    }
    if (serialized.kind === "async-disposable-stack") {
      asyncDisposableStackStates.set(value as object, {disposed: serialized.disposed, resources: restoreAsyncResources(serialized.resources, state)});
    }
    if (serialized.kind === "string-iterator") {
      const input = deserializeValue(serialized.input, state);
      if (input !== undefined && typeof input !== "string") throw new TypeError("Invalid String iterator input.");
      restoreSandboxStringIterator({ input, index: serialized.index }, value as SandboxObject);
    }
    if (serialized.kind === "array-iterator") {
      const source = deserializeValue(serialized.source, state);
      if (source !== undefined && (typeof source !== "object" || source === null)) throw new TypeError("Invalid Array iterator source.");
      restoreSandboxArrayIterator({ source: source as SandboxValue & object | undefined, index: serialized.index, method: serialized.method }, value as SandboxObject);
    }
    const objectState = serialized.state;
    if ("producers" in serialized && serialized.producers !== undefined) state.initializeIterators.push(() => {
      for (const producer of serialized.producers!) deserializeValue(producer, state);
    });
    if ("reactions" in serialized && serialized.reactions !== undefined) state.initializeIterators.push(() => {
      if (!isSandboxPromise(value)) throw new TypeError("Invalid promise reaction owner.");
      const reactions = serialized.reactions!.map(reference => {
        const reaction = deserializeValue(reference, state);
        if (!isSandboxPromise(reaction)) throw new TypeError("Invalid promise reaction result.");
        return reaction;
      });
      state.promiseReactionOrders.set(value, reactions);
    });
    if (serialized.kind === "guest-array" && serialized.templateOwner !== undefined)
      deserializeValue(serialized.templateOwner, state);
    if (objectState !== undefined) state.initializeIterators.push(() => {
      const target = isSandboxClosure(value)
        ? materializeFunctionProperties(value)
        : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : value as object;
      if (objectState.prototype !== undefined)
        setSandboxPrototype(value as object, deserializeValue(objectState.prototype, state) as object | null, valueBudget);
      if (serialized.kind === "guest-object" && serialized.errorType !== undefined)
        sandboxErrorTypes.set(value as object, serialized.errorType);
      if (serialized.kind === "guest-object" && serialized.textEncoder === true)
        textEncoderInstances.add(value as object);
      if (serialized.kind !== "module-function" && serialized.kind !== "host-function" && serialized.kind !== "host-method")
        restorePropertyDescriptors(target, objectState.properties, entry => deserializeValue(entry as SerializedSnapshotValue, state));
      if (objectState.privateElements !== undefined)
        privateElements.set(value as object, restorePrivateElements(objectState.privateElements, entry => deserializeValue(entry, state) as SandboxValue));
      if (serialized.kind === "guest-array" && serialized.templateNodeId !== undefined) {
        const nodes = serialized.dynamicSource === undefined ? state.nodeById
          : state.dynamicSources.get((serialized.dynamicSource as SerializedReferenceValue).id)!.nodes;
        const node = nodes.get(serialized.templateNodeId);
        if (node?.type !== "TemplateLiteral") throw new TypeError("Invalid template source identity.");
        const templateBudget = serialized.realm === undefined ? state.budget : initializeIntrinsicRealm(state, serialized.realm);
        state.initializeIterators.push(() => registerTemplateObject(node, value as SandboxArray, templateBudget));
      }
    });
    return value;
  }

  if (serialized.kind === "host-object" || serialized.kind === "host-constructor" || serialized.kind === "host-constructor-check")
    throw new TypeError("Live host capability was not reconnected.");
  const object = Object.create(serialized.nullPrototype === false ? Object.prototype : null) as Record<string, RuntimeSnapshotValue>;
  state.heapValueById.set(id, object);
  if (Object.hasOwn(serialized, "sandboxNullPrototype")) {
    if (serialized.sandboxNullPrototype !== true) throw new TypeError("Invalid object prototype.");
    setSandboxPrototype(object, null);
  }
  if (serialized.errorType !== undefined) sandboxErrorTypes.set(object, serialized.errorType);

  state.initializeIterators.push(() => {
    for (const [key, entry] of Object.entries(serialized.entries)) {
      Object.defineProperty(object, key, { value: deserializeValue(entry, state), writable: true, enumerable: true, configurable: true });
    }
    restoreSymbolProperties(object, serialized.symbolEntries, entry => deserializeValue(entry, state));
  });

  return object;
}

function restoreGuestGenerator(
  serialized: Extract<SerializedHeapValue, { kind: "guest-generator" }>,
  state: RestoreState
): SandboxGenerator {
  const nodes = serialized.dynamicSource === undefined ? state.nodeById
    : state.dynamicSources.get((serialized.dynamicSource as SerializedReferenceValue).id)!.nodes;
  const sourceNode = nodes.get(serialized.astNodeId);
  const node = sourceNode !== undefined && serialized.executionRoot?.entryPointArgs !== undefined
    ? createEntryPointAwait(serialized.executionRoot.entryPointArgs, sourceNode.span)
    : serialized.syncFrame !== undefined && (sourceNode?.type === "ClassDeclaration" || sourceNode?.type === "ClassExpression")
      ? classConstructorNode(sourceNode) : sourceNode;
  const functionNode = node?.type === "FunctionDeclaration" || node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression" ? node : undefined;
  if (node === undefined || (!serialized.executionRoot && (functionNode === undefined ||
      (serialized.syncFrame ? (("generator" in functionNode && functionNode.generator)
          ? serialized.asyncFunction !== undefined || serialized.syncFrame.callee === undefined || serialized.syncFrame.parameters === undefined
          : (functionNode.async === true) !== (serialized.asyncFunction === true) || serialized.syncFrame.callee !== undefined)
        : serialized.asyncFunction ? !functionNode.async || ("generator" in functionNode && functionNode.generator) || serialized.async
        : !("generator" in functionNode) || !functionNode.generator || functionNode.async !== serialized.async))))
    throw new TypeError("Invalid generator AST identity.");
  const body = serialized.executionRoot ? node : functionNode!.body;
  if (serialized.state === "running") throw new TypeError("Cannot restore an actively running generator.");
  const scope = state.guestScopes.get((serialized.scope as SerializedReferenceValue).id);
  const closureScope = state.guestScopes.get((serialized.closureScope as SerializedReferenceValue).id);
  const suspendedScope = serialized.suspendedScope === undefined ? undefined
    : state.guestScopes.get((serialized.suspendedScope as SerializedReferenceValue).id);
  if (scope === undefined || closureScope === undefined) throw new TypeError("Missing generator scope.");
  const context: AsyncEvaluationContext = {
    resources: state.resources, jobs: state.jobs,
    scope: closureScope, budget: serialized.realm === undefined ? state.budget : initializeIntrinsicRealm(state, serialized.realm), compilation: state.compilation,
    assertActive: state.assertActive,
    sourceReference: restoreSourceReference(serialized.sourceReference, state),
    strict: serialized.executionRoot?.strict ?? (functionNode === undefined ? true : functionStrictness.get(functionNode) ?? true),
    evalCompletion: serialized.executionRoot?.script,
    scriptScope: serialized.executionRoot?.script && serialized.syncFrame === undefined ? scope : undefined,
    moduleInstantiated: serialized.executionRoot?.moduleInstantiated,
    onYield: state.onYield, onAwaitReady: state.onAwaitReady,
    signal: state.signal, rootNode: serialized.executionRoot ? node : body,
    callStack: serialized.syncFrame === undefined ? [] : [...serialized.syncFrame.stack], activeLoopIterations: new Map(), restoredLoopIterations: new Map(),
    stats: { currentDataSize: 0, nodeVisits: 0, peakDataSize: 0 }
  };
  const blockScopes = new Map<number, Scope>();
  for (const [id, ref] of Object.entries(serialized.blockScopes ?? {})) {
    const blockScope = state.guestScopes.get((ref as SerializedReferenceValue).id);
    const scopeNode: { type: string } | undefined = Number(id) === body.nodeId ? body : nodes.get(Number(id));
    if (blockScope === undefined || !["BlockStatement", "CatchClause", "WithStatement"].includes(scopeNode?.type ?? ""))
      throw new TypeError("Invalid generator block scope.");
    blockScopes.set(Number(id), blockScope);
  }
  // Environment and history may point back to this generator. Decode them only
  // after the enclosing restorer has published its identity.
  const sent: GeneratorCompletion[] = [];
  const createBody: Parameters<typeof createGeneratorChannel>[0] = generatorYield => {
    const execute = async () => {
      const evaluationContext: AsyncEvaluationContext = {
        ...context, withJob: captureJobContext(), checkpointRoot: serialized.executionRoot ? node : body, shouldCheckpoint: state.shouldCheckpoint, scope: suspendedScope ?? scope, functionBody: !serialized.executionRoot && body.type === "BlockStatement" ? body : undefined,
        asyncGenerator: serialized.async && !serialized.asyncFunction, asyncFunction: serialized.asyncFunction,
        asyncGeneratorFrame: serialized.async ? generator : undefined,
        restoredGeneratorBlockScopes: blockScopes, generatorBlockScopes: new Map(),
        generatorExpressionStates: new Map(),
        ...(serialized.state === "suspended" ? { generatorResume: { sent, yieldNodeId: serialized.yieldNodeId!, checkpoint: serialized.syncFrame !== undefined || serialized.checkpoint || serialized.executionRoot?.checkpoint } } : {}),
        captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
          origin.completedNode = completed;
          origin.suspendedScope = current; origin.blockScopes = blocks; origin.finallyCompletions = completions;
          origin.expressionStates = expressions; origin.statementCompletions = statements;
        },
        generatorYield: (value, yieldNodeId, yieldedResult) => {
          generator.state = "suspended";
          const completion = generatorYield(value, yieldNodeId, yieldedResult);
          return serialized.asyncFunction || serialized.syncFrame ? completion : completion.then(value => {
            generator.state = "running";
            return value;
          });
        }
      };
      if (origin.syncFrame?.parameters !== undefined) {
        evaluationContext.scope = await createClosureScope(functionNode!, origin.syncFrame.parameters.args, undefined,
          {...evaluationContext, scope: closureScope}, evaluateNode, origin);
        if (functionNode !== undefined && functionNode.type !== "ArrowFunctionExpression" && functionNode.generator)
          return createGeneratorInstance(functionNode,
            origin.syncFrame.callee!, evaluationContext.scope, context, evaluateNode);
      }
      if (functionNode !== undefined) evaluationContext.tailCalls = tailCallPositions(functionNode);
      if (origin.returnResolution !== undefined)
        return prepareAsyncFunctionReturn(undefined, body, {...evaluationContext, scope}, origin);
      const result = serialized.executionRoot && body.type === "VariableDeclaration" && body.disposal !== undefined
        ? await evaluateResourceScope(scope, state.budget, {...createCoercionContext(evaluationContext), ...resourceSuspension(evaluationContext, body), signal: state.signal}, () => evaluateNode(body, evaluationContext))
        : await evaluateNode(body, evaluationContext);
      if (serialized.executionRoot && serialized.syncFrame === undefined) return result;
      if (result.kind === "error") throw result.error;
      if (result.kind === "throw") throw result.value;
      if (result.tailCall !== undefined) return result.tailCall;
      const value = result.hasValue ? result.value : undefined;
      return serialized.asyncFunction && !serialized.executionRoot
        ? prepareAsyncFunctionReturn(value, body, {...evaluationContext, scope}, origin) : value;
    };
    return execute();
  };
  const channel = createGeneratorChannel(createBody);
  const generator = createSandboxGenerator(channel, { async: serialized.async });
  generator.state = serialized.state;
  const origin = registerGeneratorOrigin(generator, node, scope, context);
  if (serialized.resultPrototype !== undefined)
    origin.resultPrototype = deserializeValue(serialized.resultPrototype, state) as object | null;
  origin.asyncFunction = serialized.asyncFunction;
  origin.syncFrame = serialized.syncFrame === undefined ? undefined : {stack: [...serialized.syncFrame.stack]};
  origin.checkpoint = serialized.checkpoint ?? serialized.executionRoot?.checkpoint;
  if (serialized.joinedAwait !== undefined) origin.joinedAwait = deserializeValue(serialized.joinedAwait, state) as SandboxPromise;
  if (serialized.executionRoot !== undefined) {
    const {checkpoint: ignoredCheckpoint, ...root} = serialized.executionRoot;
    origin.executionRoot = root;
  }
  origin.awaitPhase = serialized.awaitPhase;
  origin.suspendedScope = suspendedScope;
  origin.blockScopes = blockScopes;
  if (serialized.state === "done") void channel.return();
  state.initializeIterators.push(() => {
    if (serialized.returnResolution !== undefined) origin.returnResolution = "value" in serialized.returnResolution
      ? {value: deserializeValue(serialized.returnResolution.value, state) as SandboxValue,
        ...(serialized.returnResolution.lookup === undefined ? {} : {lookup: deserializeValue(serialized.returnResolution.lookup, state) as {value?: SandboxValue; depth?: number}})} : {
      resolve: deserializeValue(serialized.returnResolution.resolve, state) as SandboxClosure,
      frame: deserializeValue(serialized.returnResolution.frame, state) as unknown as import("../interp/reflection-frame.js").ReflectionFrame
    };
    const realm = activeFunctionRealmPrototypes.get(context.budget.realm);
    if (realm !== undefined && !intrinsicRealmContexts.has(realm))
      intrinsicRealmContexts.set(realm, {...context, scope: scope.globalScope()});
    if (serialized.syncFrame !== undefined && serialized.executionRoot?.script && !serialized.executionRoot.strict && node.type === "BlockStatement")
      prepareLegacyEvalFunctions(node.body, scope, {deletable: true, restored: true});
    if (functionNode !== undefined && serialized.syncFrame?.parameters === undefined) prepareLegacyBlockFunctions(functionNode, scope);
    if (serialized.syncFrame?.callee !== undefined) origin.syncFrame!.callee = deserializeValue(serialized.syncFrame.callee, state) as SandboxClosure;
    if (serialized.syncFrame?.parameters !== undefined) origin.syncFrame!.parameters = {
      index: serialized.syncFrame.parameters.index,
      ...(serialized.syncFrame.parameters.initialize ? {initialize: true as const} : {}),
      args: deserializeValue(serialized.syncFrame.parameters.args, state) as SandboxValue[],
      ...(serialized.syncFrame.parameters.rest === undefined ? {} : {rest: deserializeValue(serialized.syncFrame.parameters.rest, state) as SandboxValue[]})
    };
    if (serialized.driver !== undefined) deserializeValue(serialized.driver, state);
    for (const completion of serialized.sent) sent.push({ type: completion.type, value: deserializeValue(completion.value, state) });
    const completions = new Map<number, CompletionResult>();
    for (const [id, completion] of Object.entries(serialized.finallyCompletions ?? {})) {
      const { nodeId, value, ...metadata } = completion;
      const node = nodeId === undefined ? undefined : nodes.get(nodeId);
      if (nodeId !== undefined && node?.type !== "BreakStatement" && node?.type !== "ContinueStatement")
        throw new TypeError("Invalid completion node identity.");
      completions.set(Number(id), { ...metadata, value: deserializeValue(value, state) as SandboxValue,
        ...(node?.type === "BreakStatement" || node?.type === "ContinueStatement" ? { node } : {}) });
    }
    if (serialized.completedNode !== undefined) {
      const {nodeId, value, tailCall, ...metadata} = serialized.completedNode.result;
      const completionNode = nodeId === undefined ? undefined : nodes.get(nodeId);
      if (nodeId !== undefined && completionNode?.type !== "BreakStatement" && completionNode?.type !== "ContinueStatement")
        throw new TypeError("Invalid completed node identity.");
      const result: CompletionResult = {...metadata, value: deserializeValue(value, state) as SandboxValue,
        ...(completionNode?.type === "BreakStatement" || completionNode?.type === "ContinueStatement" ? {node: completionNode} : {})};
      if (tailCall !== undefined) {
        const callNode = tailCall.nodeId === undefined ? undefined : nodes.get(tailCall.nodeId);
        if (callNode !== undefined && callNode.type !== "CallExpression" && callNode.type !== "TaggedTemplateExpression")
          throw new TypeError("Invalid completed tail call identity.");
        result.tailCall = new TailCallHandoff(deserializeValue(tailCall.callee, state) as SandboxClosure,
          deserializeValue(tailCall.thisValue, state) as SandboxValue, tailCall.args.map(arg => deserializeValue(arg, state) as SandboxValue),
          callNode, restoreSourceReference(tailCall.sourceReference, state));
        if (tailCall.constructThis !== undefined) result.tailCall.constructThis = deserializeValue(tailCall.constructThis, state) as SandboxValue;
        if (tailCall.construction !== undefined) result.tailCall.construction = deserializeValue(tailCall.construction, state) as SandboxValue;
      }
      const ref = serialized.completedNode.reference;
      const reference: import("../interp/scope.js").BindingReference | undefined = ref === undefined ? undefined
        : ref.kind === "binding" ? {...ref, scope: state.guestScopes.get((ref.scope as SerializedReferenceValue).id)!}
        : ref.kind === "object" ? {kind: ref.kind, name: ref.name, withEnvironment: ref.withEnvironment, object: deserializeValue(ref.object, state) as SandboxObject,
          ...(ref.globalEnvironment === undefined ? {} : {globalEnvironment: state.guestScopes.get((ref.globalEnvironment as SerializedReferenceValue).id)!})} : ref;
      origin.completedNode = context.restoredCompletedNode = {result, ...(reference === undefined ? {} : {reference})};
    }
    const statements = new Map<number, import("../interp/statement-completion.js").StatementCompletionState>();
    for (const [id, completion] of Object.entries(serialized.statementCompletions ?? {}))
      statements.set(Number(id), {...completion, value: deserializeValue(completion.value, state) as SandboxValue});
    context.restoredStatementCompletions = statements;
    origin.statementCompletions = statements;
    context.restoredFinallyCompletions = completions;
    origin.finallyCompletions = completions;
    const expressions = new Map<number, import("../interp/generator-expression-state.js").GeneratorExpressionState>();
    for (const [id, expression] of Object.entries(serialized.expressionStates ?? {})) {
      if (expression.kind === "field") {
        expressions.set(Number(id), {kind: "field", value: deserializeValue(expression.value, state) as SandboxValue, frame: deserializeValue(expression.frame, state) as SandboxValue});
        continue;
      }
      if (expression.kind === "class") {
        const parent = deserializeValue(expression.parent, state) as SandboxValue;
        if (parent !== undefined && parent !== null && (!isSandboxClosure(parent) || parent.construct === undefined))
          throw new TypeError("Invalid non-constructible class heritage.");
        expressions.set(Number(id), {kind: "class", phase: expression.phase, index: expression.index, scope: state.guestScopes.get((expression.scope as SerializedReferenceValue).id)!,
          parent, prototypeParent: deserializeValue(expression.prototypeParent, state) as SandboxValue,
          keys: expression.keys.map(key => deserializeValue(key, state) as SandboxValue),
          ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue}),
          ...(expression.classValue === undefined ? {} : {classValue: deserializeValue(expression.classValue, state) as SandboxValue}),
          ...(expression.initializerScope === undefined ? {} : {initializerScope: state.guestScopes.get((expression.initializerScope as SerializedReferenceValue).id)!}),
          ...(expression.privateScope === undefined ? {} : {privateScope: state.guestScopes.get((expression.privateScope as SerializedReferenceValue).id)!}) });
        continue;
      }
      expressions.set(Number(id), expression.kind === "regex-literal" ? {...expression, parser: deserializeValue(expression.parser, state) as SandboxValue} : expression.kind === "bigint-literal" ? {...expression} : expression.kind === "binding"
        ? mapBindingExpression(expression, (value, field) => restoreContinuationValue(value, state, field),
          value => state.guestScopes.get((value as SerializedReferenceValue).id)!)
        : expression.kind === "update"
        ? mapUpdateExpression(expression, (value, field) => restoreContinuationValue(value, state, field),
          value => state.guestScopes.get((value as SerializedReferenceValue).id)!)
        : expression.kind === "binary"
        ? { kind: "binary", left: deserializeValue(expression.left, state) as SandboxValue,
          ...(expression.frame === undefined ? {} : {right: deserializeValue(expression.right!, state) as SandboxValue, frame: deserializeValue(expression.frame, state) as SandboxValue}),
          ...mapBinaryConversionState(expression, (value, field) => restoreContinuationValue(value, state, field)) }
        : expression.kind === "await" ? {...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          frame: deserializeValue(expression.frame, state) as SandboxValue}
        : expression.kind === "unary" ? {kind: "unary", value: deserializeValue(expression.value, state) as SandboxValue,
          ...(expression.phase === undefined ? {} : {phase: expression.phase, index: expression.index}),
          ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: deserializeValue(expression.conversion.hook, state) as SandboxValue, property: expression.conversion.property === undefined ? undefined : deserializeValue(expression.conversion.property, state) as SandboxValue}}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, (value, field) => restoreContinuationValue(value, state, field))})}
        : expression.kind === "dynamic-import" ? mapImportExpression(expression,value=>deserializeValue(value,state) as SandboxValue)
        : expression.kind === "declaration" ? {kind: expression.kind, index: expression.index,
          ...(expression.phase === undefined ? {} : {phase: expression.phase, value: deserializeValue(expression.value!, state) as SandboxValue}),
          ...(expression.property === undefined ? {} : {property: deserializeValue(expression.property, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, (value, field) => restoreContinuationValue(value, state, field))})}
        : expression.kind === "switch" ? { ...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          scope: state.guestScopes.get((expression.scope as SerializedReferenceValue).id)! }
        : expression.kind === "iterator-acquire" ? {...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          factory: deserializeValue(expression.factory!, state) as SandboxValue,
          ...(expression.property === undefined ? {} : {property: deserializeValue(expression.property, state) as SandboxValue}),
          ...(expression.lookup === undefined ? {} : {lookup: {...expression.lookup, value: deserializeValue(expression.lookup.value!, state) as SandboxValue}}),
          ...(expression.iteratorObject === undefined ? {} : {iteratorObject: deserializeValue(expression.iteratorObject, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: {
            callee: deserializeValue(expression.call.callee, state) as SandboxValue, thisValue: deserializeValue(expression.call.thisValue, state) as SandboxValue,
            args: deserializeValue(expression.call.args, state) as SandboxValue,
            ...(expression.call.property === undefined ? {} : {property: deserializeValue(expression.call.property, state) as SandboxValue}),
            ...(expression.call.sourceReference === undefined ? {} : {sourceReference: deserializeValue(expression.call.sourceReference, state) as SandboxValue}),
            ...(expression.call.enter ? {enter: true as const} : {}),
            ...(expression.call.tail ? {tail: true as const} : {}),
            ...(expression.call.consumer === undefined ? {} : {consumer: deserializeValue(expression.call.consumer, state) as SandboxValue}),
              ...(expression.call.frame === undefined ? {} : {frame: deserializeValue(expression.call.frame, state) as SandboxValue})}})}
        : expression.kind === "object-spread" || expression.kind === "object-rest" ? {...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          keys: expression.keys.map(key => deserializeValue(key, state) as SandboxValue),
          ...(expression.kind === "object-rest" ? {target: deserializeValue(expression.target, state) as SandboxValue} : {}),
          ...(expression.property === undefined ? {} : {property: deserializeValue(expression.property, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, (value, field) => restoreContinuationValue(value, state, field))})}
        : expression.kind === "spread" ? {...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          ...(expression.phase === undefined ? {} : {current: deserializeValue(expression.current!, state) as SandboxValue}),
          values: deserializeValue(expression.values, state) as SandboxValue,
          ...(expression.iteration === undefined ? {} : {iteration: deserializeValue(expression.iteration, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: {
            callee: deserializeValue(expression.call.callee, state) as SandboxValue, thisValue: deserializeValue(expression.call.thisValue, state) as SandboxValue,
            args: deserializeValue(expression.call.args, state) as SandboxValue,
            ...(expression.call.sourceReference === undefined ? {} : {sourceReference: deserializeValue(expression.call.sourceReference, state) as SandboxValue}),
            ...(expression.call.enter ? {enter: true as const} : {}),
            ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
            ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: deserializeValue(expression.call.proxyTarget, state) as SandboxValue}),
            ...(expression.call.consumer === undefined ? {} : {consumer: deserializeValue(expression.call.consumer, state) as SandboxValue}),
              ...(expression.call.frame === undefined ? {} : {frame: deserializeValue(expression.call.frame, state) as SandboxValue})}}),
          iterator: mapIteratorSnapshot(expression.iterator, value => deserializeValue(value, state) as SandboxValue)}
        : expression.kind === "yield-delegate" ? { ...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          ...(expression.property === undefined ? {} : {property: deserializeValue(expression.property, state) as SandboxValue}),
          ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue, awaited: deserializeValue(expression.awaited!, state) as SandboxValue}),
          ...(expression.iteration === undefined ? {} : {iteration: deserializeValue(expression.iteration, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: {
            callee: deserializeValue(expression.call.callee, state) as SandboxValue,
            thisValue: deserializeValue(expression.call.thisValue, state) as SandboxValue,
            args: deserializeValue(expression.call.args, state) as SandboxValue,
            ...(expression.call.sourceReference === undefined ? {} : {sourceReference: deserializeValue(expression.call.sourceReference, state) as SandboxValue}),
            ...(expression.call.enter ? {enter: true as const} : {}),
            ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
            ...(expression.call.property === undefined ? {} : {property: deserializeValue(expression.call.property, state) as SandboxValue}),
                ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: deserializeValue(expression.call.proxyTarget, state) as SandboxValue}),
            ...(expression.call.consumer === undefined ? {} : {consumer: deserializeValue(expression.call.consumer, state) as SandboxValue}),
              ...(expression.call.frame === undefined ? {} : {frame: deserializeValue(expression.call.frame, state) as SandboxValue})}}),
          current: deserializeValue(expression.current, state) as SandboxValue,
          ...(expression.completion === undefined ? {} : {completion: {...expression.completion, value: deserializeValue(expression.completion.value, state) as SandboxValue}}),
          iterator: mapIteratorSnapshot(expression.iterator, value => deserializeValue(value, state) as SandboxValue) }
        : expression.kind === "pattern-source" ? { kind: "pattern-source", value: deserializeValue(expression.value, state) as SandboxValue }
        : expression.kind === "object-pattern" ? { kind: "object-pattern", phase: expression.phase, index: expression.index,
          ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: deserializeValue(expression.conversion.hook, state) as SandboxValue,
            property: expression.conversion.property === undefined ? undefined : deserializeValue(expression.conversion.property, state) as SandboxValue}}),
          ...(expression.property === undefined ? {} : {property: deserializeValue(expression.property, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, value => deserializeValue(value, state) as SandboxValue)}),
          ...(expression.referenceScope === undefined ? {} : {referenceScope: state.guestScopes.get((expression.referenceScope as SerializedReferenceValue).id)!}),
          ...(expression.referenceUnresolvable === undefined ? {} : {referenceUnresolvable: true as const}),
          ...(Object.hasOwn(expression, "superReceiver") ? {superReceiver: deserializeValue(expression.superReceiver!, state) as SandboxValue} : {}),
          ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
          excludedKeys: expression.excludedKeys.map(value => deserializeValue(value, state) as SandboxValue),
          key: deserializeValue(expression.key, state) as SandboxValue, current: deserializeValue(expression.current, state) as SandboxValue,
          ...(Object.hasOwn(expression, "referenceObject") ? { referenceObject: deserializeValue(expression.referenceObject!, state) as SandboxValue,
            referenceKey: deserializeValue(expression.referenceKey!, state) as SandboxValue } : {}) }
        : expression.kind === "array-pattern" ? { kind: "array-pattern", phase: expression.phase, index: expression.index, done: expression.done, current: deserializeValue(expression.current, state) as SandboxValue,
          ...(expression.iteration === undefined ? {} : {iteration: deserializeValue(expression.iteration, state) as SandboxValue, read: expression.read}),
          ...(expression.values === undefined ? {} : {values: deserializeValue(expression.values, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, value => deserializeValue(value, state) as SandboxValue)}),
          ...(expression.closeProperty === undefined ? {} : {closeProperty: deserializeValue(expression.closeProperty, state) as SandboxValue}),
          ...(expression.readProperty === undefined ? {} : {readProperty: deserializeValue(expression.readProperty, state) as SandboxValue}),
          ...(expression.closeCompletion === undefined ? {} : {closeCompletion: {...expression.closeCompletion, value: deserializeValue(expression.closeCompletion.value, state) as SandboxValue}}),
          ...(expression.referenceScope === undefined ? {} : {referenceScope: state.guestScopes.get((expression.referenceScope as SerializedReferenceValue).id)!}),
          ...(expression.referenceUnresolvable === undefined ? {} : {referenceUnresolvable: true as const}),
          ...(Object.hasOwn(expression, "superReceiver") ? {superReceiver: deserializeValue(expression.superReceiver!, state) as SandboxValue} : {}),
          ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
          iterator: mapIteratorSnapshot(expression.iterator, value => deserializeValue(value, state) as SandboxValue),
          ...(Object.hasOwn(expression, "referenceObject") ? { referenceObject: deserializeValue(expression.referenceObject!, state) as SandboxValue,
            referenceKey: deserializeValue(expression.referenceKey!, state) as SandboxValue } : {}) }
        : expression.kind === "for-of-array" ? { ...expression, values: deserializeValue(expression.values, state) as SandboxValue,
          current: deserializeValue(expression.current, state) as SandboxValue, scope: state.guestScopes.get((expression.scope as SerializedReferenceValue).id)! }
        : expression.kind === "for-of-iterator" ? { ...expression, value: deserializeValue(expression.value, state) as SandboxValue,
          ...(expression.closeProperty === undefined ? {} : {closeProperty: deserializeValue(expression.closeProperty, state) as SandboxValue}),
          ...(expression.readProperty === undefined ? {} : {readProperty: deserializeValue(expression.readProperty, state) as SandboxValue}),
          ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue, awaited: deserializeValue(expression.awaited!, state) as SandboxValue}),
          ...(expression.iteration === undefined ? {} : {iteration: deserializeValue(expression.iteration, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: {
            callee: deserializeValue(expression.call.callee, state) as SandboxValue,
            thisValue: deserializeValue(expression.call.thisValue, state) as SandboxValue,
            args: deserializeValue(expression.call.args, state) as SandboxValue,
            ...(expression.call.sourceReference === undefined ? {} : {sourceReference: deserializeValue(expression.call.sourceReference, state) as SandboxValue}),
            ...(expression.call.enter ? {enter: true as const} : {}),
            ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
            ...(expression.call.property === undefined ? {} : {property: deserializeValue(expression.call.property, state) as SandboxValue}),
            ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: deserializeValue(expression.call.proxyTarget, state) as SandboxValue}),
            ...(expression.call.consumer === undefined ? {} : {consumer: deserializeValue(expression.call.consumer, state) as SandboxValue}),
              ...(expression.call.frame === undefined ? {} : {frame: deserializeValue(expression.call.frame, state) as SandboxValue})}}),
          ...(expression.closeCompletion === undefined ? {} : {closeCompletion: {...expression.closeCompletion, value: deserializeValue(expression.closeCompletion.value, state) as SandboxValue}}),
          current: deserializeValue(expression.current, state) as SandboxValue, scope: state.guestScopes.get((expression.scope as SerializedReferenceValue).id)!,
          iterator: mapIteratorSnapshot(expression.iterator, value => deserializeValue(value, state) as SandboxValue) }
        : expression.kind === "for-in" ? { ...expression, keys: [...expression.keys], object: deserializeValue(expression.object, state) as SandboxValue,
          scope: state.guestScopes.get((expression.scope as SerializedReferenceValue).id)!,
          ...(expression.traversal === undefined ? {} : {traversal: deserializeValue(expression.traversal, state) as SandboxValue}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, (value, field) => restoreContinuationValue(value, state, field))}) }
        : expression.kind === "for" ? { kind: "for", phase: expression.phase,
          loopScope: state.guestScopes.get((expression.loopScope as SerializedReferenceValue).id)!,
          activeScope: state.guestScopes.get((expression.activeScope as SerializedReferenceValue).id)! }
        : expression.kind === "identifier-assignment" ? { kind: "identifier-assignment", current: deserializeValue(expression.current, state) as SandboxValue,
          ...mapBinaryConversionState(expression, (value, field) => restoreContinuationValue(value, state, field)),
          ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue, value: deserializeValue(expression.value!, state) as SandboxValue}),
          ...(expression.referenceKind === undefined ? {} : {referenceKind: expression.referenceKind}),
          ...(expression.referenceScope === undefined ? {} : {referenceScope: state.guestScopes.get((expression.referenceScope as SerializedReferenceValue).id)!}),
          ...(expression.referenceKind !== "object" ? {} : {referenceObject: deserializeValue(expression.referenceObject!, state) as SandboxValue}) }
        : expression.kind === "member-assignment" ? { kind: "member-assignment", object: deserializeValue(expression.object, state) as SandboxValue,
          ...mapBinaryConversionState(expression, (value, field) => restoreContinuationValue(value, state, field)),
          ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue, value: deserializeValue(expression.value!, state) as SandboxValue}),
          ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
          property: deserializeValue(expression.property, state) as SandboxValue, current: deserializeValue(expression.current, state) as SandboxValue,
          ...(Object.hasOwn(expression, "key") ? { key: deserializeValue(expression.key!, state) as SandboxValue } : {}),
          ...(Object.hasOwn(expression, "superReceiver") ? { superReceiver: deserializeValue(expression.superReceiver!, state) as SandboxValue } : {}) }
        : expression.kind === "member" ? { kind: "member", object: deserializeValue(expression.object, state) as SandboxValue,
          ...(expression.frame === undefined ? {} : {frame:deserializeValue(expression.frame,state) as SandboxValue,property:deserializeValue(expression.property!,state) as SandboxValue}),
          ...(Object.hasOwn(expression, "superReceiver") ? { superReceiver: deserializeValue(expression.superReceiver!, state) as SandboxValue } : {}) }
        : expression.kind === "template" ? {kind: "template", prefix: expression.prefix, index: expression.index,
              ...(expression.phase === undefined ? {} : {phase: expression.phase, value: deserializeValue(expression.value!, state) as SandboxValue}),
              ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: deserializeValue(expression.conversion.hook, state) as SandboxValue, property: expression.conversion.property === undefined ? undefined : deserializeValue(expression.conversion.property, state) as SandboxValue}}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, (value, field) => restoreContinuationValue(value, state, field))})}
        : expression.kind === "object" ? { kind: "object", value: deserializeValue(expression.value, state) as SandboxValue, index: expression.index,
          ...(expression.phase === undefined ? {} : {phase: expression.phase}),
          ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: deserializeValue(expression.conversion.hook, state) as SandboxValue, property: expression.conversion.property === undefined ? undefined : deserializeValue(expression.conversion.property, state) as SandboxValue}}),
          ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, value => deserializeValue(value, state) as SandboxValue)}),
          ...(expression.lookup === undefined ? {} : {lookup: {
            ...(expression.lookup.depth === undefined ? {} : {depth: expression.lookup.depth}),
            ...(Object.hasOwn(expression.lookup, "value") ? {value: deserializeValue(expression.lookup.value!, state) as SandboxValue} : {})}}),
          ...(Object.hasOwn(expression, "current") ? { current: deserializeValue(expression.current!, state) as SandboxValue } : {}),
          ...(Object.hasOwn(expression, "key") ? { key: deserializeValue(expression.key!, state) as SandboxValue } : {}) }
        : expression.kind === "array" ? { kind: "array", values: deserializeValue(expression.values, state) as SandboxValue, index: expression.index, ...(expression.phase === undefined ? {} : {phase: expression.phase, current: deserializeValue(expression.current!, state) as SandboxValue}) }
        : expression.kind === "array-call" ? { ...(expression.phase === undefined ? {} : {phase: expression.phase, current: deserializeValue(expression.current!, state) as SandboxValue}), ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue}), kind: "array-call", target: deserializeValue(expression.target, state) as SandboxValue,
          method: expression.method, args: deserializeValue(expression.args, state) as SandboxValue, index: expression.index }
        : { ...(expression.phase === undefined ? {} : {phase: expression.phase, current: deserializeValue(expression.current!, state) as SandboxValue}),
            ...(expression.fieldYield === undefined ? {} : {fieldYield: expression.fieldYield}), ...(expression.sourceReference === undefined ? {} : {sourceReference: deserializeValue(expression.sourceReference, state) as SandboxValue}),
            ...(expression.enter ? {enter: true as const} : {}),
            ...(expression.tail ? {tail: true as const} : {}),
            ...(expression.constructThis === undefined ? {} : {constructThis: deserializeValue(expression.constructThis, state) as SandboxValue}),
            ...(expression.construction === undefined ? {} : {construction: restoreConstructionEnvironment(expression.construction, state) as unknown as SandboxValue}),
            ...(expression.consumer === undefined ? {} : {consumer: deserializeValue(expression.consumer, state) as SandboxValue}),
            ...(expression.frame === undefined ? {} : {frame: deserializeValue(expression.frame, state) as SandboxValue}),
          kind: expression.kind, callee: deserializeValue(expression.callee, state) as SandboxValue,
          thisValue: deserializeValue(expression.thisValue, state) as SandboxValue,
          args: deserializeValue(expression.args, state) as SandboxValue, index: expression.index });
    }
    context.restoredGeneratorExpressionStates = expressions;
    origin.expressionStates = expressions;
    if (serialized.state === "suspended")
      Object.defineProperty(generator, "channel", { value: restoreGeneratorChannel(createBody, { sent, yieldNodeId: serialized.yieldNodeId,
        ...(serialized.keptTargets === undefined ? {} : {keptTargets: deserializeValue(serialized.keptTargets, state) as Array<object | symbol>}) }, state.budget) });
    if (serialized.environment !== undefined) {
      context.functionEnvironment = {
        classInitializer: serialized.environment.classInitializer,
        homeObject: serialized.environment.homeObject === undefined ? undefined : deserializeValue(serialized.environment.homeObject, state) as NonNullable<AsyncEvaluationContext["functionEnvironment"]>["homeObject"],
        newTarget: serialized.environment.newTarget === undefined ? undefined : deserializeValue(serialized.environment.newTarget, state) as SandboxClosure,
        construction: serialized.environment.construction === undefined ? undefined : restoreConstructionEnvironment(serialized.environment.construction, state)
      };
      origin.environment = context.functionEnvironment;
    }
  });
  return generator;
}

function restoreClosureValue(
  astNodeId: number,
  capturedScopeId: SnapshotId,
  state: RestoreState
): SandboxClosure & {
  astNodeId: number;
  capturedScopeId: SnapshotId;
} {
  const node = state.nodeById.get(astNodeId);
  if (
    node?.type !== "ArrowFunctionExpression" &&
    node?.type !== "FunctionDeclaration" &&
    node?.type !== "FunctionExpression"
  ) {
    throw new Error(`Snapshot references unknown closure AST node ${astNodeId}.`);
  }

  const baseClosure = createSandboxClosure({
    sourceRange: functionSources.get(node),
    async: node.async,
    sandbox: true,
    length: getFunctionLength(node.params),
    ...(node.type === "ArrowFunctionExpression" || node.id === undefined ? {} : { name: node.id.name }),
    ...(node.type !== "ArrowFunctionExpression" &&
    !(node.type === "FunctionExpression" && node.method === true) &&
    !node.generator &&
    !node.async
      ? {
          construct: async (args: readonly SandboxValue[], callContext?: SandboxCallContext) => {
            const thisValue = {};
            const prototype = getGuestFunctionProperty(restoredClosure, "prototype");
            if (typeof prototype === "object" && prototype !== null) {
              setSandboxPrototype(thisValue, prototype, state.budget);
            }
            const result = await executeRestoredClosure(
              node,
              capturedScopeId,
              restoredClosure,
              args,
              thisValue,
              state,
              callContext
            );
            return typeof result === "object" && result !== null ? result : thisValue;
          }
        }
      : {}),
    call: (args, callContext) => {
      if (node.async) {
        return executeAsyncFunction(
          (onSuspend) =>
            executeRestoredClosure(
              node,
              capturedScopeId,
              restoredClosure,
              args,
              callContext?.thisValue,
              state,
              callContext,
              onSuspend
            ),
          state.budget.forExecution(callContext?.execution?.budget ?? state.budget),
          callContext?.execution?.signal ?? state.signal,
          callContext
        );
      }
      return executeRestoredClosure(
        node,
        capturedScopeId,
        restoredClosure,
        args,
        callContext?.thisValue,
        state,
        callContext
      );
    }
  });

  const restoredClosure: SandboxClosure & {
    astNodeId: number;
    capturedScopeId: SnapshotId;
  } = Object.defineProperties(Object.create(baseClosure), {
    astNodeId: {
      enumerable: true,
      value: astNodeId
    },
    capturedScopeId: {
      enumerable: true,
      value: capturedScopeId
    },
    kind: {
      enumerable: true,
      value: "fn"
    }
  }) as SandboxClosure & {
    astNodeId: number;
    capturedScopeId: SnapshotId;
  };
  registerGuestClosure(restoredClosure);
  Object.defineProperty(restoredClosure, "properties", { get: () => getGuestFunctionProperties(restoredClosure) });
  return restoredClosure;
}

async function executeRestoredClosure(
  node: ArrowFunctionExpression | FunctionDeclaration | FunctionExpression,
  capturedScopeId: SnapshotId,
  closure: SandboxClosure,
  args: readonly SandboxValue[],
  thisValue: SandboxValue,
  state: RestoreState,
  callContext?: SandboxCallContext,
  onSuspend?: () => void
): Promise<SandboxValue> {
  const parent = callContext?.compilation ?? state.compilation;
  const operation = state.budget.acquireCompileOwner(false, parent.owner);
  const compilation = new CompileScope(operation.owner, parent);
  state = { ...state, compilation };
  try {
    const capturedScope =
      state.scopeById.get(capturedScopeId) ?? restoreParentScope(capturedScopeId, state);
    const wrapperScope =
      node.type === "FunctionExpression" && node.id !== undefined
        ? capturedScope.child()
        : capturedScope;
    const scope = wrapperScope.child();

    if (node.type === "FunctionExpression" && node.id !== undefined) {
      wrapperScope.declare(node.id.name, "const", closure);
    }
    if (node.type !== "ArrowFunctionExpression") {
      scope.declare("this", "const", thisValue);
      state.budget.allocateArrayLength(args.length);
      scope.declare("arguments", "let", createSandboxArguments(args, undefined, getArrayValuesIntrinsic(state.budget),
        restrictedArgumentsAccessors.get(state.budget.realm)));
    }

    for (let index = 0; index < node.params.length; index += 1) {
      const param = node.params[index];
      if (param.type === "RestElement") {
        const rest = args.slice(index);
        state.budget.allocateArrayLength(rest.length);
        const binding = await bindPattern(param, rest, { kind: "let" }, scope, {
          toPropertyKey: value => toPropertyKey(value, state.budget, { ...callContext, stack: callContext?.stack ?? [], thisValue, compilation }),
          getProperty: (value, key) => getSandboxDataProperty(value, key, state.budget),
          setProperty: (target, key, value) => setSandboxProperty(target, key, value, state.budget),
          evaluate: async (defaultNode) => {
            const result = await interpret(defaultNode, {
              budget: state.budget,
              compilation,
              scope,
              nested: true,
              useScopeDirectly: true
            });
            return result.ok
              ? {
                  kind: "normal",
                  hasValue: "returnValue" in result,
                  value: result.returnValue
                }
              : { kind: "error", error: result.error };
          }
        });
        if (!binding.ok) {
          if (binding.result.kind === "error") {
            throw binding.result.error;
          }
          if (binding.result.kind === "throw") {
            throw binding.result.value;
          }
        }
        break;
      }
      const binding = await bindPattern(param, args[index], { kind: "let" }, scope, {
        toPropertyKey: value => toPropertyKey(value, state.budget, { ...callContext, stack: callContext?.stack ?? [], thisValue, compilation }),
        getProperty: (value, key) => getSandboxDataProperty(value, key, state.budget),
        setProperty: (target, key, value) => setSandboxProperty(target, key, value, state.budget),
        evaluate: async (defaultNode) => {
          const result = await interpret(defaultNode, {
            budget: state.budget,
            compilation,
            scope,
            nested: true,
            useScopeDirectly: true
          });
          return result.ok
            ? {
                kind: "normal",
                hasValue: "returnValue" in result,
                value: result.returnValue
              }
            : { kind: "error", error: result.error };
        }
      });
      if (!binding.ok) {
        if (binding.result.kind === "error") {
          throw binding.result.error;
        }
        if (binding.result.kind === "throw") {
          throw binding.result.value;
        }
      }
    }

    const result = await interpret(node.body, {
      budget: state.budget,
      compilation,
      nested: true,
      onSuspend,
      scope
    });

    if (!result.ok) {
      throw new Error(result.error.message);
    }

    reconcileCompiledValues(
      state.budget,
      [...scope.retainedDataRoots(), result.returnValue],
      compilation,
      parent,
      [result.returnValue]
    );
    return result.returnValue;
  } finally {
    compilation.dispose();
    operation.release();
  }
}

function restorePromiseValue(
  id: SnapshotId,
  state: RestoreState
): RuntimePendingPromise & SandboxPromise {
  return (state.pendingPromiseById.get(id) ??
    restorePendingPromise({ id }, state)) as RuntimePendingPromise & SandboxPromise;
}

function restoreModuleBindings(
  moduleBindings: SerializedSnapshot["moduleBindings"],
  modules: ModuleRegistry | undefined,
  options: { budget: Budget; compileOwner?: CompileOwner; signal?: AbortSignal; realm?: RealmBridge }
): Record<string, SandboxValue> {
  const bindings = Object.create(null) as Record<string, SandboxValue>;
  const registry = normalizeModuleRegistry(modules);

  for (const [localName, moduleName] of Object.entries(moduleBindings)) {
    const moduleExports = registry.get(moduleName);
    if (moduleExports === undefined) {
      throw new Error(createUnknownModuleMessage(moduleName, [...registry.keys()]));
    }

    bindings[localName] = createModuleNamespace(
      wrapCallerInjectedBindings(Object.fromEntries(moduleExports), options)
    );
  }

  return bindings;
}

function normalizeModuleRegistry(
  modules: ModuleRegistry | undefined
): Map<string, Map<string, CallerInjectedBinding>> {
  if (modules === undefined) {
    return new Map();
  }

  const entries = modules instanceof Map ? [...modules.entries()] : Object.entries(modules);
  return new Map(
    entries
      .map(
        ([moduleName, moduleExports]) =>
          [moduleName, normalizeModuleExports(moduleExports)] as const
      )
      .sort(([left], [right]) => left.localeCompare(right))
  );
}

function normalizeModuleExports(moduleExports: ModuleExports): Map<string, CallerInjectedBinding> {
  const entries =
    moduleExports instanceof Map ? [...moduleExports.entries()] : Object.entries(moduleExports);

  return new Map(
    entries.sort(([left], [right]) => left.localeCompare(right))
  );
}

function indexAstNodes(root: Module): Map<number, ParseResult> {
  const nodeById = new Map<number, ParseResult>([[0, createExecutionRoot(root)]]);
  visit(root);
  return nodeById;

  function visit(value: unknown): void {
    if (typeof value !== "object" || value === null) {
      return;
    }

    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry);
      }

      return;
    }

    if (
      hasOwnProperty(value, "type") &&
      typeof value.type === "string" &&
      value.type !== "Module" &&
      hasOwnProperty(value, "nodeId") &&
      typeof value.nodeId === "number"
    ) {
      nodeById.set(value.nodeId, value as ParseResult);
    }

    for (const entry of Object.values(value)) {
      visit(entry);
    }
  }
}

function isSerializedUndefinedValue(
  value: SerializedSnapshotValue
): value is { kind: "undefined" } {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "undefined"
  );
}

function isSerializedNonFiniteNumberValue(
  value: SerializedSnapshotValue
): value is { kind: "number"; value: "-Infinity" | "Infinity" | "NaN" | "-0" } {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "number" &&
    hasOwnProperty(value, "value")
  );
}

function isSerializedReferenceValue(
  value: SerializedSnapshotValue
): value is SerializedReferenceValue {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "ref" &&
    hasOwnProperty(value, "id")
  );
}

function isSerializedPromiseValue(value: SerializedSnapshotValue): value is SerializedPromiseValue {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "promise" &&
    hasOwnProperty(value, "id")
  );
}

function isSerializedClosureValue(value: SerializedSnapshotValue): value is SerializedClosureValue {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "fn" &&
    hasOwnProperty(value, "astNodeId") &&
    hasOwnProperty(value, "capturedScopeId")
  );
}

function isSerializedGeneratorValue(
  value: SerializedSnapshotValue
): value is SerializedGeneratorValue {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "kind") &&
    value.kind === "generator" &&
    hasOwnProperty(value, "state") &&
    (value.state === "done" ||
      (value.state === "start" &&
        hasOwnProperty(value, "astNodeId") &&
        typeof value.astNodeId === "number" &&
        hasOwnProperty(value, "capturedScopeId") &&
        (typeof value.capturedScopeId === "number" || typeof value.capturedScopeId === "string")) ||
      (value.state === "suspended" &&
        hasOwnProperty(value, "astNodeId") &&
        typeof value.astNodeId === "number" &&
        hasOwnProperty(value, "capturedScopeId") &&
        (typeof value.capturedScopeId === "number" || typeof value.capturedScopeId === "string") &&
        hasOwnProperty(value, "yieldNodeId") &&
        typeof value.yieldNodeId === "number" &&
        hasOwnProperty(value, "sent")))
  );
}

function hasOwnProperty<Name extends PropertyKey>(
  value: object,
  name: Name
): value is Record<Name, unknown> {
  return Object.prototype.hasOwnProperty.call(value, name);
}
