import {hostConstructors, hostConstructorChecks} from "../interp/host-capabilities.js";
import {SandboxError, type BudgetName} from "../interp/budget.js";
import {hostInputStates, captureHostInput, type HostInputProgress, type HostInputReference} from "../interp/host-input-state.js";
import {dynamicCompilations, type DynamicCompilationProgress} from "../parse/dynamic-compilation.js";
import {mapImportExpression, mapBindingExpression, mapBinaryConversionState, mapUpdateExpression} from "../interp/generator-expression-state.js";
import {reflectionFrames,mapReflectionFrame,type ReflectionFrame} from "../interp/reflection-frame.js";
import {iteratorHelperExecutions, iteratorHelperFrames, mapIteratorHelperFrame, type IteratorHelperFrame} from "../interp/iterator-helper-frame.js";
import {promiseThenFrames,mapPromiseThenFrame,type PromiseThenFrame} from "../interp/promise-then-frame.js";
import {mapSavedCall,type SavedCall} from "../interp/iterator-consumer-state.js";
import {nativeStringFrames, mapNativeStringFrame, type NativeStringFrame} from "../interp/native-string-frame.js";
import {iteratorConsumerStates, mapIteratorConsumerState, type IteratorConsumerState} from "../interp/iterator-consumer-state.js";
import {promiseImportGroups} from "../interp/import-group.js";
import {sourceModuleGraphSnapshots, type SourceModuleGraphSnapshot} from "../modules/source-graph.js";
import { getClosureOrigin, getGeneratorOrigin, getGeneratorSourceReference } from "../interp/closure-origin.js";
import { hasPromiseCancellation } from "../interp/cancel.js";
import { atomicWaitStates } from "../interp/atomic-wait-state.js";
import { weakReferenceStates } from "../interp/weak-reference.js";
import { finalizationRegistryStates } from "../interp/finalization-registry-state.js";
import { guestProxyStates, guestProxyRevokers } from "../interp/guest-proxy.js";
import { mappedArgumentStates, unrestrictedArgumentObjects } from "../interp/arguments.js";
import { ownSerializableSymbolKeys } from "./symbols.js";
import { builtinSourceNames, dynamicNodeSources, dynamicSourceRecords, functionSources, templateSources, type DynamicSource, type EvalSourceContext } from "../parse/function-source.js";
import { hostCapabilityIdentities, hostCallInvocations } from "../interp/host-call-state.js";
import { getFunctionRealmPrototype, functionRealms, intrinsicRealmContexts, realmScopeIntrinsics } from "../interp/function-realm.js";
import { runResources } from "../interp/resources.js";
import { moduleFunctionOrigins } from "../interp/module-function-origin.js";
import { isSandboxModuleNamespace, moduleNamespaceBindings, moduleNamespaceScopes } from "../interp/module-namespace.js";
import { boundFunctionStates } from "../interp/bound-function-state.js";
import { sandboxErrorTypes, type SandboxErrorName } from "../error/shape.js";
import { getGeneratorProperties } from "../interp/generator-properties.js";
import { getIntrinsicIdentity, getIntrinsicRealmIdentity } from "../interp/intrinsics.js";
import { getSandboxPrototype, hasExplicitSandboxPrototype, hasGuestObjectState, hasManagedDescriptors, isGuestClosure, materializeFunctionProperties } from "../interp/object-model.js";
import {captureHostObject, hostObjectMethods, isGuestHostObject, isLiveCapability} from "../interp/host-capabilities.js";
import { retainedAccessorClosures } from "../interp/accessors.js";
import { templateOrigins, templateCookedArrays, templateRealmIdentities } from "../interp/template-objects.js";
import { isSandboxBox, boxedValue } from "../interp/boxed.js";
import { isRawJson } from "../interp/raw-json.js";
import { isSandboxDate, dateTime } from "../interp/date.js";
import { isSandboxTemporalInstant, temporalInstantEpoch } from "../interp/temporal-instant.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../interp/temporal-zoned-date-time.js";
import { isSandboxTemporalDuration, temporalDurationFields, type TemporalDurationFields } from "../interp/temporal-duration.js";
import { isSandboxTemporalPlainTime, temporalPlainTimeFields, type TemporalPlainTimeFields } from "../interp/temporal-plain-time.js";
import { isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields, type TemporalPlainDateTimeFields } from "../interp/temporal-plain-date-time.js";
import { isSandboxTemporalPlainDate, temporalPlainDateFields, type TemporalPlainDateFields } from "../interp/temporal-plain-date.js";
import { isSandboxTemporalPlainMonthDay, temporalPlainMonthDayFields, type TemporalPlainMonthDayFields } from "../interp/temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields, type TemporalPlainYearMonthFields } from "../interp/temporal-plain-year-month.js";
import { isSandboxLocale, localeTag } from "../interp/intl-locale.js";
import { isSandboxCollator, collatorState, type ResolvedCollatorOptions } from "../interp/intl-collator.js";
import { isSandboxListFormat, listFormatState, type ResolvedListFormatOptions } from "../interp/intl-listformat.js";
import { isSandboxRelativeTimeFormat, relativeTimeFormatState, type ResolvedRelativeTimeFormatOptions } from "../interp/intl-relativetimeformat.js";
import { isSandboxDisplayNames, displayNamesState, type ResolvedDisplayNamesOptions } from "../interp/intl-displaynames.js";
import { isSandboxPluralRules, pluralRulesState, type ResolvedPluralRulesOptions } from "../interp/intl-pluralrules.js";
import { isSandboxDurationFormat, durationFormatState, type DurationSettings } from "../interp/intl-durationformat.js";
import { weakCollectionStates } from "../interp/weak-collection.js";
import { isSandboxSegmenter, isSandboxSegments, segmenterState, segmentState, type SegmenterOptions } from "../interp/intl-segmenter.js";
import { isSandboxNumberFormat, numberFormatState, type NumberFormatOptions } from "../interp/intl-numberformat.js";
import { isSandboxDateTimeFormat, dateTimeFormatState, type DateTimeFormatOptions } from "../interp/intl-datetimeformat.js";
import { isSandboxCollectionIterator, snapshotCollectionIterator, type CollectionIterationMethod } from "../interp/collection-iterator.js";
import { isSandboxRegExpIterator, regexpIteratorState } from "../interp/regexp-iterator.js";
import { arrayIteratorState, isSandboxArrayIterator } from "../interp/array-iterator.js";
import { isSandboxStringIterator, stringIteratorState } from "../interp/string-iterator.js";
import { iteratorWrapperStates } from "../interp/iterator-wrapper.js";
import { disposableStackStates } from "../interp/disposable-stack.js";
import { textEncoderInstances } from "../interp/globals/text-encoder.js";
import { asyncDisposableStackStates, asyncCleanupStates, asyncCleanupHandlers } from "../interp/async-disposable-stack.js";
import { iteratorHelperStates, type IteratorHelperState } from "../interp/iterator-helper.js";
import { Scope, type ScopeFrame } from "../interp/scope.js";
import { asyncFunctionDrivers, asyncFunctionHandlers, asyncFunctionResultOwners } from "../interp/async-function-driver.js";
import { asyncGeneratorDrivers, asyncGeneratorHandlers, asyncGeneratorRequestOwners, type AsyncGeneratorRequest } from "../interp/async-generator-driver.js";
import { isSandboxClosure, isSandboxRegex, getSandboxRegexPattern, isSandboxMap, isSandboxSet, isSandboxPromise, isSandboxGenerator, isSandboxArguments, getRegexProperties, getPromiseProperties } from "../interp/values.js";
import { importedPromiseOrigins, promiseStates } from "../interp/promise-state.js";
import { promiseResolvingFunctions, promiseResolverActions } from "../interp/promise-resolvers.js";
import { promiseContinuations, promiseReactionResults, promiseProducers, promiseAdoptions, promiseAdoptionBridges, promiseAdoptionResolvers } from "../interp/promise-continuations.js";
import { promiseRejectionOwners, observedSandboxPromises, unrepresentedPromiseContinuations } from "../interp/promise-tracker.js";
import { thenableStates, thenableResolvers, thenableContinuations } from "../interp/promise-continuations.js";
import { SnapshotNotReadyError } from "./not-ready.js";
import { promiseFinallyHandlers, promiseCapabilityExecutors } from "../interp/promise-continuations.js";
import { promiseAggregateStates, promiseAggregateEntries, promiseAggregateHandlers, type PromiseAggregateState } from "../interp/promise-continuations.js";
import { symbolRegistryMaps, symbolRegistryOrigins } from "../interp/symbol-registry.js";
import { serializePropertyDescriptors, type PropertyDescriptorData } from "./property-descriptors.js";
import { serializeCollectionProperties } from "./collection-properties.js";
import { classOrigins } from "../interp/classes.js";
import { constructionFrames, constructionStates } from "../interp/construction-state.js";
import { privateElements, type PrivateName, type PrivateElement } from "../interp/private-state.js";
import type { CompletionResult } from "../interp/exceptions.js";
import type { GeneratorExpressionState } from "../interp/generator-expression-state.js";
import { mapIteratorSnapshot, type IteratorSnapshot } from "../interp/iteration.js";

export type GeneratorFinallyCompletion<T> = Omit<CompletionResult, "value" | "node" | "stackFrames" | "tailCall"> & { value: T; nodeId?: number; stackFrames?: string[] };
export type CompletedNode<T> = {
  result: GeneratorFinallyCompletion<T> & {tailCall?: {callee: T; thisValue: T; args: T[]; nodeId?: number; sourceReference?: T; constructThis?: T; construction?: T}};
  reference?: {kind: "unresolvable"; name: string} | {kind: "binding"; name: string; scope: T} |
    {kind: "object"; name: string; object: T; withEnvironment: boolean; globalEnvironment?: T};
};

export type AsyncResourceData<T> = {method: T; receiver: T; args: T[]; syncFallback: boolean; synchronous?: boolean};

export type GuestObjectState<T> = {
  properties: PropertyDescriptorData<T>;
  prototype?: T;
  privateElements?: PrivateElementData<T>[];
};

export type PrivateElementData<T> = { name: T } & (
  { kind: "field" | "method"; value: T } | { kind: "accessor"; get: T; set: T }
);

type AsyncGeneratorRequestData<T> = {method:"next"|"return"|"throw";value:T;resultPrototype?:T;capability:{promise:T;resolve:T;reject:T}};

export type GuestHeapNode<T> =
  | {kind: "host-constructor"; identity: string; check?: T; state: GuestObjectState<T>}
  | {kind: "host-constructor-check"; constructor: T; state: GuestObjectState<T>}
  | {kind: "host-object"; identity: string; prototype?: T; expandos?: T; methods: Array<[string, T]>}
  | {kind: "host-method"; object: T; method: string; name?: string; state: GuestObjectState<T>}
  | ({kind: "host-input"} & HostInputProgress<T, HostInputReference<T>>)
  | {kind: "sandbox-error"; code: "aborted" | "reentry"; stack?: string}
  | {kind: "sandbox-error"; code: "budgetExceeded"; budget: BudgetName; current: T; limit: T; stack?: string}
  | ({kind:"promise-then-frame"} & PromiseThenFrame<T>)
  | ({kind: "dynamic-compilation"} & Omit<DynamicCompilationProgress, "parser"> & {parser?: T})
  | ({kind: "reflection-frame"} & ReflectionFrame<T>)
  | ({kind: "iterator-helper-frame"} & IteratorHelperFrame<T>)
  | ({kind: "native-string-frame"} & NativeStringFrame<T>)
  | ({kind: "iterator-consumer"} & IteratorConsumerState<T>)
  | ({kind: "source-module-graph"} & SourceModuleGraphSnapshot<T>)
  | {kind: "guest-proxy"; target: T; handler: T; callable: boolean; constructible: boolean; privateElements?: PrivateElementData<T>[]}
  | {kind: "guest-proxy-revoker"; proxy: T; state: GuestObjectState<T>}
  | {kind: "guest-source"; functionKind: Exclude<DynamicSource["kind"], "eval">; parameters: string; body: string}
  | {kind: "builtin-source"; name: string}
  | {kind: "guest-script"; context: EvalSourceContext; body: string}
  | {kind: "mapped-arguments"; scope: T; parameters: Array<[string, string]>; state: GuestObjectState<T>; nativeIterator: boolean}
  | {kind: "guest-arguments"; state: GuestObjectState<T>; nativeIterator: boolean; restrictedCallee: boolean}
  | {kind: "async-generator-driver"; generator: T; requests: AsyncGeneratorRequestData<T>[];
      phase:"idle"|"waiting";suspension:"await"|"yield";awaitKind:"body"|"return";generation:number;settlement?:T;settling?:AsyncGeneratorRequestData<T>;frame?:T;preparation?:T}
  | {kind: "async-generator-handler"; driver:T;owner:T;action:"fulfilled"|"rejected";generation:number;state:GuestObjectState<T>}
  | {kind: "async-function-driver"; generator: T; capability: {promise:T;resolve:T;reject:T}; phase:"waiting"|"done";generation:number}
  | {kind: "async-function-handler"; driver:T;action:"fulfilled"|"rejected";generation:number;state:GuestObjectState<T>}
  | {kind: "async-disposable-stack"; disposed: boolean; resources: T | AsyncResourceData<T>[]; state: GuestObjectState<T>}
  | {kind: "async-cleanup"; resources: T | AsyncResourceData<T>[]; capability: {promise: T; resolve: T; reject: T}; phase: "running" | "waiting" | "done"; failed: boolean; failure: T; needsAwait: boolean; hasAwaited: boolean; generation: number; current?: T; preparation?: T; frame?: T; checkpoint?: true}
  | {kind: "async-cleanup-handler"; cleanup: T; action: "fulfilled" | "rejected"; generation: number; state: GuestObjectState<T>}
  | { kind: "disposable-stack"; disposed: boolean; cleanup?: T; resources: T | Array<{method: T; receiver: T; args: T[]}>; state: GuestObjectState<T> }
  | {kind: "thenable-state"; rejectionOwner?: T; resolution?: T; call?:SavedCall<T>; order?:number; importGroup?:T; queued?: {then: T; order: number; importGroup?: T}; source: T; owner: T; resolutionTarget?: T; completed: boolean; settlement?: {state: "fulfilled" | "rejected"; value: T}}
  | {kind: "thenable-resolver"; continuation: T; action: "fulfilled" | "rejected"; state: GuestObjectState<T>}
  | { kind: "construction-environment"; constructor: T; newTarget: T; prototype: T; thisValue: T; thisScope: T; initialized: boolean; fields?: {index: number; scope: T} }
  | { kind: "capability-executor"; resolve: T; reject: T; state: GuestObjectState<T> }
  | { kind: "promise-aggregate"; method: PromiseAggregateState["method"]; capability: {promise: T; resolve: T; reject: T}; values: T; remaining: number; size: number; iteration: PromiseAggregateState["iteration"] }
  | { kind: "aggregate-entry"; aggregate: T; index: number; called: boolean }
  | { kind: "aggregate-handler"; entry: T; action: "fulfilled" | "rejected"; state: GuestObjectState<T> }
  | { kind: "finally-handler"; action: "fulfilled" | "rejected"; handler:
      {kind: "callback"; callback: T; constructor: T; prototype: T} | {kind: "value"; value: T}; state: GuestObjectState<T> }
  | { kind: "guest-regex"; source: string; flags: string; pattern?: T; state: GuestObjectState<T> }
  | { kind: "guest-promise"; rejectionOwner?: T; importGroup?: T; cancellationOwned?: true; handled?: true; asyncOwner?: T; hostCallId?: string; status: "fulfilled" | "rejected"; value: T; reactions?: T[]; producers?: T[]; generatorOwner?: T; state: GuestObjectState<T> }
  | { kind: "promise-resolver"; promise: T; action?: "fulfilled" | "rejected"; state: GuestObjectState<T> }
  | { kind: "pending-promise"; rejectionOwner?: T; importGroup?: T; handled?: true; asyncOwner?: T; cancellationOwned?: true; imported?: {callId: string; node: number}; hostCall?: {id: string; retainedFrom?: number; retainedRecovery?: true; output?: T; capability: T; args: T[]; promiseProperties?: Array<[T, T]>; nested?: Array<{source: string} & ({execution: T} | {compilation: T} | {queued: true} | {status: "rejected"; value: T})>; callbacks: Array<({status: "fulfilled" | "rejected"; value: T} | {pending: T}) & {callbackIds?: number[]}>}; atomicWait?: {view: T; index: number; remaining: number | null; order: number}; adoption?: T; thenable?: T; resolution?: T; reactions: T[]; producers?: T[]; generatorOwner?: T; state: GuestObjectState<T> }
  | { kind: "promise-adoption"; owner: T; source: T }
  | { kind: "adoption-resolver"; bridge: T; action: "fulfilled" | "rejected" }
  | { kind: "promise-reaction"; rejectionOwner?: T; importGroup?: T; handled?: true; queuedOrder?: number; cancellationOwned?: true; source: T; onFulfilled: T; onRejected: T; reactions: T[]; producers?: T[];
      iterator?: {done: boolean; close?: IteratorSnapshot<T>; lookup?: T}; call?: SavedCall<T>;
      settlement?: {status: "fulfilled" | "rejected"; value: T};
      aggregate?: T;
      capability?: {promise: T; resolve: T; reject: T}; state: GuestObjectState<T> }
  | { kind: "guest-boxed"; value: T; state: GuestObjectState<T> }
  | { kind: "guest-date"; value: T; state: GuestObjectState<T> }
  | { kind: "guest-temporal-instant"; epochNanoseconds: string; state: GuestObjectState<T> }
  | { kind: "guest-temporal-zoned-date-time"; slots: { epochNanoseconds: string; timeZone: string; calendar: string }; state: GuestObjectState<T> }
  | { kind: "guest-temporal-duration"; slots: TemporalDurationFields; state: GuestObjectState<T> }
  | { kind: "guest-temporal-plain-time"; slots: TemporalPlainTimeFields; state: GuestObjectState<T> }
  | { kind: "guest-temporal-plain-date-time"; slots: TemporalPlainDateTimeFields; state: GuestObjectState<T> }
  | { kind: "guest-temporal-plain-date"; slots: TemporalPlainDateFields; state: GuestObjectState<T> }
  | { kind: "guest-temporal-plain-month-day"; slots: TemporalPlainMonthDayFields; state: GuestObjectState<T> }
  | { kind: "guest-temporal-plain-year-month"; slots: TemporalPlainYearMonthFields; state: GuestObjectState<T> }
  | { kind: "guest-locale"; tag: string; state: GuestObjectState<T> }
  | { kind: "guest-collator"; options: ResolvedCollatorOptions; compare?: T; state: GuestObjectState<T> }
  | { kind: "guest-numberformat"; options: NumberFormatOptions; format?: T; state: GuestObjectState<T> }
  | { kind: "guest-datetimeformat"; options: DateTimeFormatOptions; requestedOptions?: DateTimeFormatOptions; format?: T; state: GuestObjectState<T> }
  | { kind: "guest-listformat"; options: ResolvedListFormatOptions; state: GuestObjectState<T> }
  | { kind: "guest-relativetimeformat"; options: ResolvedRelativeTimeFormatOptions; state: GuestObjectState<T> }
  | { kind: "guest-displaynames"; options: ResolvedDisplayNamesOptions; state: GuestObjectState<T> }
  | { kind: "guest-pluralrules"; options: ResolvedPluralRulesOptions; state: GuestObjectState<T> }
  | { kind: "guest-durationformat"; settings: DurationSettings; state: GuestObjectState<T> }
  | { kind: "guest-weakcollection"; collectionKind: "map" | "set"; entries: Array<[T, T]>; state: GuestObjectState<T> }
  | { kind: "guest-weakref"; target: T; state: GuestObjectState<T> }
  | { kind: "guest-finalization-registry"; callback: T; cells: Array<{target:T;token:T;heldValue:T}>; state: GuestObjectState<T> }
  | { kind: "guest-segmenter"; options: SegmenterOptions; state: GuestObjectState<T> }
  | { kind: "guest-segments"; segmenter: T; input: string; index?: number; state: GuestObjectState<T> }
  | { kind: "iterator-helper"; method: IteratorHelperState["method"]; status: IteratorHelperState["status"];
      outer?: { iterator: T; next: T }; inner?: { iterator: T; next: T }; creator?:T; callback: T;
      batch?: {size:number;partial:boolean;buffer:T[];exhausted:boolean;creator:T};
      iterables?: Array<{ iterable: T; open: T }>;
      joint?: { mode: "shortest" | "longest" | "strict"; cursors: Array<{ iterator: T; next: T } | null>; padding: T[]; keys?: T[]; arrayPrototype?: T };
      remaining: number | "Infinity"; index: number; state: GuestObjectState<T> }
  | { kind: "iterator-wrapper"; iterator: T; next: T; state: GuestObjectState<T> }
  | { kind: "module-namespace"; entries: Array<[string,T]>; scope?: T; bindings?: Record<string, {scope: T; name: string}> }
  | { kind: "string-iterator"; input: T; index: number; state: GuestObjectState<T> }
  | { kind: "guest-collection-iterator"; collectionKind: "map" | "set"; method: CollectionIterationMethod;
      collection: T; index: number; exhausted: boolean; state: GuestObjectState<T> }
  | { kind: "guest-regexp-iterator"; matcher: T; input: T; exhausted: boolean; global?: boolean; unicode?: boolean; state: GuestObjectState<T> }
  | { kind: "bound-function"; target: T; thisValue: T; args: T[]; name?: string; length: T; state: GuestObjectState<T> }
  | { kind: "array-iterator"; source: T; index: number; method: "keys" | "values" | "entries"; state: GuestObjectState<T> }
  | { kind: "guest-class"; astNodeId: number; scope: T; name?: string; realm?: number; fields: Array<{ index: number; key: T; privateName?: T }>; privateMethods?: PrivateElementData<T>[]; state: GuestObjectState<T>; dynamicSource?: T; sourceReference?: T }
  | { kind: "map"; entries: Array<[T,T]>; propertyState?: PropertyDescriptorData<T>; prototype?: T; privateElements?: PrivateElementData<T>[] }
  | { kind: "set"; values: T[]; propertyState?: PropertyDescriptorData<T>; prototype?: T; privateElements?: PrivateElementData<T>[] }
  | { kind: "raw-json"; text: string }
  | { kind: "guest-generator"; state: "start" | "running" | "suspended" | "done"; astNodeId: number;
      sourceReference?: T;
      realm?: number;
      dynamicSource?: T;
      asyncFunction?: true;
      returnResolution?: {value:T;lookup?:T} | {resolve:T;frame:T};
      syncFrame?: {stack: string[]; callee?: T; parameters?: {args: T; index: number; rest?: T; initialize?: true}};
      checkpoint?: true;
      keptTargets?: T;
      joinedAwait?: T;
      executionRoot?: {checkpoint?: true; strict?: boolean; script?: true; moduleInstantiated?: boolean; entryPointArgs?: number};
      resultPrototype?: T;
      driver?: T;
      awaitPhase?: "await" | "yield" | "return" | "resume-return";
      async: boolean; scope: T; closureScope: T; suspendedScope?: T; yieldNodeId?: number;
      blockScopes?: Record<string, T>;
      completedNode?: CompletedNode<T>;
      statementCompletions?: Record<string, import("../interp/statement-completion.js").StatementCompletionState<T>>;
      finallyCompletions?: Record<string, GeneratorFinallyCompletion<T>>;
      expressionStates?: Record<string, GeneratorExpressionState<T, T, IteratorSnapshot<T>>>;
      sent: Array<{ type: "normal" | "return" | "throw"; value: T }>;
      environment?: { homeObject?: T; newTarget?: T; construction?: T; classInitializer?: true }; objectState?: GuestObjectState<T> }
  | { kind: "guest-object"; state: GuestObjectState<T>; nullPrototype?: false; errorType?: SandboxErrorName; textEncoder?: true }
  | { kind: "guest-array"; state: GuestObjectState<T>; templateNodeId?: number; templateOwner?: T; dynamicSource?: T; realm?: number }
  | { kind: "symbol-registry"; entries: Array<[string, T]> }
  | { kind: "intrinsic"; id: string; realm?: number; globalScope?: T; state?: GuestObjectState<T>; symbolRegistry?: T | Array<[string, T]> }
  | { kind: "host-function"; capability: string; name?: string; state: GuestObjectState<T> }
  | { kind: "module-function"; module: string; path: string[]; name?: string; state: GuestObjectState<T> }
  | { kind: "guest-function"; astNodeId: number; scope: T; name?: string; realm?: number; state: GuestObjectState<T>; dynamicSource?: T;
      sourceReference?: T;
      environment?: { homeObject?: T; newTarget?: T; construction?: T; classInitializer?: true } }
  | { kind: "scope-frame"; parent: T; importMeta: T; functionBoundary: boolean; chargeData: boolean;
      moduleId?: string;
      simpleCatchParameter?: string;
      globalEnvironment?: boolean;
      globalVarNames?: string[];
      moduleEnvironment?: {available: string[]; namespaces: T};
      moduleInput?: T;
      objectEnvironment?: T;
      withObject?: T;
      resourceState?: T;
      privateNames?: Array<[string, T]>;
      bindings: Array<[string, number]>;
      cells: Array<{ kind: ScopeFrame["cells"][number]["kind"]; silentImmutable?: true; deletable?: true; importTarget?: {scope: T; name: string} } & (
        { initialized: false } | { initialized: true; value: T }
      )>;
      restoredBindings?: Array<[string, T]> };

export function captureGuestModuleSource(node: GuestHeapNode<unknown>, value: object, currentSource: string | undefined,
  heapIds: Map<object | symbol, number>, sources: Map<string, number>, heap: Record<string, unknown>): void {
  if ((node.kind === "guest-function" || node.kind === "guest-class" || node.kind === "guest-generator" || node.kind === "guest-array") && node.dynamicSource === undefined) {
    const origin = getClosureOrigin(value) ?? classOrigins.get(value) ?? getGeneratorOrigin(value);
    const template = Array.isArray(value) ? templateOrigins.get(value) : undefined;
    const body = template === undefined
      ? origin === undefined || !(origin.node.type === "ClassDeclaration" || origin.node.type === "ClassExpression" || origin.node.type === "FunctionDeclaration" || origin.node.type === "FunctionExpression" || origin.node.type === "ArrowFunctionExpression") ? undefined : functionSources.get(origin.node)?.text
      : templateSources.get(template);
    if (body !== undefined && body !== currentSource) {
      let sourceId = sources.get(body);
      if (sourceId === undefined) {
        const source = { kind: "guest-source" as const, functionKind: "module" as const, parameters: "", body };
        sourceId = heapIds.size + 1;
        heapIds.set(source, sourceId);
        sources.set(body, sourceId);
        heap[String(sourceId)] = source;
      }
      node.dynamicSource = { kind: "ref", id: sourceId };
    }
  }
}

export function captureGuestHeapRealm(node: GuestHeapNode<unknown>, value: object, realms: Map<object, number>): void {
  if (node.kind === "intrinsic" || node.kind === "guest-function" || node.kind === "guest-class" || node.kind === "guest-generator" || node.kind === "guest-array") {
    const realmValue = node.kind === "intrinsic" ? value
      : isSandboxClosure(value) ? getFunctionRealmPrototype(value, "Object", undefined) : undefined;
    const origin = node.kind === "guest-array" ? templateRealmIdentities.get(value)
      : node.kind === "guest-generator" ? getGeneratorOrigin(value)?.realmIdentity
      : realmValue === undefined ? undefined : getIntrinsicRealmIdentity(realmValue);
    if (origin === undefined && node.kind === "intrinsic") throw new TypeError("Missing intrinsic realm identity.");
    if (origin !== undefined) {
      let realm = realms.get(origin);
      if (realm === undefined) realms.set(origin, realm = realms.size + 1);
      node.realm = realm;
    }
  }
}

// The enclosing graph serializer allocates the reference before calling this
// function, so self-referential properties and captured environments can cycle.
export function captureGuestHeapNode<T>(value: object, encode: (value: unknown) => T, weakEntries: ReadonlyArray<readonly [unknown, unknown]> = [], weakTarget?: object | symbol,
  finalizationTargets: ReadonlyArray<{target?:object | symbol;token?:object | symbol}> = []): GuestHeapNode<T> | undefined {
  if (value instanceof SandboxError) return value.code === "budgetExceeded"
    ? {kind: "sandbox-error", code: value.code, budget: value.budget!, current: encode(value.current), limit: encode(value.limit),
      ...(value.stack === undefined ? {} : {stack: value.stack})}
    : {kind: "sandbox-error", code: value.code, ...(value.stack === undefined ? {} : {stack: value.stack})};
  if (isGuestHostObject(value)) {
    const object = captureHostObject(value);
    return {kind: "host-object", identity: object.identity,
      ...(object.prototype === undefined ? {} : {prototype: encode(object.prototype)}),
      ...(object.expandos === undefined ? {} : {expandos: encode(object.expandos)}),
      methods: object.methods.map(([name, method]) => [name, encode(method)])};
  }
  if (isSandboxClosure(value) && hostConstructors.has(value)) {
    const identity = runResources.getStore()?.identifyHostReference?.(value);
    if (identity === undefined) throw new TypeError("Host constructors require a stable hostInputIdentity.");
    const {check} = hostConstructors.get(value)!;
    return {kind: "host-constructor", identity, ...(check === undefined ? {} : {check: encode(check)}), state: captureObjectState(value, encode)!};
  }
  const constructor = isSandboxClosure(value) ? hostConstructorChecks.get(value) : undefined;
  if (constructor !== undefined) return {kind: "host-constructor-check", constructor: encode(constructor), state: captureObjectState(value, encode)!};
  const registry = symbolRegistryMaps.get(value);
  if (hostInputStates.has(value)) return {kind: "host-input", ...captureHostInput(value as HostInputProgress, encode)};
  if (registry !== undefined) return {kind: "symbol-registry", entries: [...registry].map(([key, symbol]) => [key, encode(symbol)])};
  if (sourceModuleGraphSnapshots.has(value)) {
    const graph = value as SourceModuleGraphSnapshot;
    return {kind: "source-module-graph", ...(graph.entry === undefined ? {} : {entry: graph.entry}), scope: encode(graph.scope),
      ...(graph.evaluationStack === undefined ? {} : {evaluationStack: graph.evaluationStack}),
      ...(graph.groups === undefined ? {} : {groups: graph.groups.map(encode)}),
      ...(graph.entryGroup === undefined ? {} : {entryGroup: graph.entryGroup}),
      ...(graph.resolutions === undefined ? {} : {resolutions: graph.resolutions.map(([key, progress]) => [key, {...progress,
        frames: progress.frames.map(({candidate, ...frame}) => ({...frame, ...(candidate === undefined ? {} : {candidate:
          "namespace" in candidate ? {...candidate, namespace: encode(candidate.namespace)} : candidate})}))
      }])}),
      ...(graph.loading === undefined ? {} : {loading: graph.loading}),
      ...(graph.preparing === undefined ? {} : {preparing: graph.preparing.map(({compilation, ...progress}) => ({...progress,
        ...(compilation === undefined ? {} : {compilation: encode(compilation)})}))}),
      ...(graph.linking === undefined ? {} : {linking: graph.linking}),
      ...(graph.namespaces === undefined ? {} : {namespaces: graph.namespaces.map(([id, progress]) => [id, {...progress,
        bindings: progress.bindings.map(([name, binding]) => [name, "namespace" in binding ? {...binding, namespace: encode(binding.namespace)} : binding])
      }])}),
      records: graph.records.map(({scope, namespace, execution, rejectionOwner, failure, dependencies, json, ...record}) => ({...record, scope: encode(scope),
        ...(record.type === "json" ? {json: encode(json)} : {}),
        ...(namespace === undefined ? {} : {namespace: encode(namespace)}),
        ...(execution === undefined ? {} : {execution: encode(execution)}),
        ...(rejectionOwner === undefined ? {} : {rejectionOwner: encode(rejectionOwner)}),
        ...(failure === undefined ? {} : {failure: {reason: encode(failure.reason)}}),
        dependencies: dependencies.map(([request, dependency]) => [request,
          "id" in dependency ? dependency : {namespace: encode(dependency.namespace)}])})),
      requests: graph.requests.map(([key, result]) => [key, "id" in result || "source" in result ? result : {failure: encode(result.failure)}]),
      imports: graph.imports.map(entry => ({specifier: entry.specifier, referrer: entry.referrer,
        ...(entry.attributes === undefined ? {} : {attributes: entry.attributes}),
        ...(entry.group === undefined ? {} : {group: entry.group}),
        capability: {promise: encode(entry.capability.promise), resolve: encode(entry.capability.resolve), reject: encode(entry.capability.reject)}}))};
  }

  const finalization = finalizationRegistryStates.get(value);
  if (finalization !== undefined) return {
    kind:"guest-finalization-registry", callback:encode(finalization.callback),
    cells:[...finalization.state.cells].map((cell,index) => ({
      target:encode(finalizationTargets[index]?.target),token:encode(finalizationTargets[index]?.token),heldValue:encode(cell.heldValue)
    })),state:captureObjectState(value,encode)!
  };
  if (weakReferenceStates.has(value)) return {
    kind: "guest-weakref", target: encode(weakTarget), state: captureObjectState(value, encode)!
  };
  const proxy = guestProxyStates.get(value);
  if (proxy !== undefined) return {
    kind: "guest-proxy", target: encode(proxy.target), handler: encode(proxy.handler),
    callable: isSandboxClosure(value), constructible: isSandboxClosure(value) && value.construct !== undefined,
    ...(privateElements.has(value) ? {privateElements: capturePrivateElements(privateElements.get(value)!, encode)} : {})
  };
  const revoker = guestProxyRevokers.get(value);
  if (revoker !== undefined) return {kind: "guest-proxy-revoker", proxy: encode(revoker.proxy), state: captureObjectState(value, encode)!};
  if (dynamicCompilations.has(value)) {
    const progress = value as DynamicCompilationProgress;
    const {parser, syntax, ...cursor} = progress;
    return {kind: "dynamic-compilation", ...cursor,
      ...(syntax === undefined ? {} : {syntax: syntax.kind === "eval"
        ? {...syntax, context: {...syntax.context, privateNames: [...syntax.context.privateNames]}}
        : syntax.kind === "executable" && syntax.importSpecifiers !== undefined
          ? {...syntax, importSpecifiers: [...syntax.importSpecifiers]} : {...syntax}}),
      ...(cursor.guard === undefined ? {} : {guard: {...cursor.guard}}),
      ...(parser === undefined ? {} : {parser: encode(parser)})};
  }
  if (dynamicSourceRecords.has(value)) {
    const name = builtinSourceNames.get(value);
    if (name !== undefined) return {kind: "builtin-source", name};
    const source = value as DynamicSource;
    if (source.kind === "eval") return {kind: "guest-script", body: source.body,
      context: {...source.context, privateNames: [...source.context.privateNames]}};
    return {kind: "guest-source", functionKind: source.kind, parameters: source.parameters, body: source.body};
  }
  const mapped = isSandboxArguments(value) ? mappedArgumentStates.get(value) : undefined;
  if (mapped !== undefined) return {kind: "mapped-arguments", scope: encode(mapped.scope),
    parameters: [...mapped.parameters], nativeIterator: Object.getOwnPropertyDescriptor(value, Symbol.iterator)?.value === Array.prototype.values,
    state: captureObjectState(value, entry => encode(entry === Array.prototype.values ? undefined : entry))!};
  if (isSandboxArguments(value) && (hasGuestObjectState(value) || hasExplicitSandboxPrototype(value) || privateElements.has(value)
      || retainedAccessorClosures(Object.getOwnPropertyDescriptor(value, "callee") ?? {}).length > 0
      || ownSerializableSymbolKeys(value).some(key => key !== Symbol.iterator)
      || Object.getOwnPropertyDescriptor(value, Symbol.iterator)?.value !== Array.prototype.values)) {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const nativeIterator = Object.getOwnPropertyDescriptor(value, Symbol.iterator)?.value === Array.prototype.values;
    const restrictedCallee = !unrestrictedArgumentObjects.has(value);
    // Native arguments intrinsics have explicit wire markers. All guest
    // descriptors, including their order and accessor closures, stay intact.
    if (nativeIterator) descriptors[Symbol.iterator] = {...descriptors[Symbol.iterator], value: undefined};
    if (restrictedCallee && retainedAccessorClosures(descriptors.callee).length === 0)
      descriptors.callee = {value: undefined, configurable: false, enumerable: false, writable: false};
    const properties = Object.defineProperties(Object.create(null), descriptors);
    if (!Object.isExtensible(value)) Object.preventExtensions(properties);
    return {kind: "guest-arguments", nativeIterator, restrictedCallee, state: {
      properties: serializePropertyDescriptors(properties, encode),
      ...(hasExplicitSandboxPrototype(value) ? {prototype: encode(getSandboxPrototype(value))} : {}),
      ...(privateElements.has(value) ? {privateElements: capturePrivateElements(privateElements.get(value)!, encode)} : {})
    }};
  }
  const weakState = weakCollectionStates.get(value);
  if (weakState !== undefined) return {
    kind: "guest-weakcollection", collectionKind: weakState.kind,
    entries: weakEntries.map(([key, entry]) => [encode(key), encode(entry)]),
    state: captureObjectState(value, encode)!
  };
  const generatorDriver = asyncGeneratorDrivers.get(value);
  if (generatorDriver === value) {
    if (generatorDriver.phase === "running") throw new SnapshotNotReadyError("Cannot snapshot an active async generator request.");
    const request = (request: AsyncGeneratorRequest) => ({method: request.method, value: encode(request.value),
      ...(request.resultPrototype === undefined ? {} : {resultPrototype: encode(request.resultPrototype)}),
      capability: {promise: encode(request.capability.promise), resolve: encode(request.capability.resolve), reject: encode(request.capability.reject)}});
    return {kind: "async-generator-driver", generator: encode(generatorDriver.generator), phase: generatorDriver.phase,
      ...(generatorDriver.settlement === undefined ? {} : {settlement: encode(generatorDriver.settlement)}),
      ...(generatorDriver.settling === undefined ? {} : {settling: request(generatorDriver.settling)}),
      ...(generatorDriver.frame === undefined ? {} : {frame: encode(generatorDriver.frame)}),
      ...(generatorDriver.preparation === undefined ? {} : {preparation: encode(generatorDriver.preparation)}),
      suspension: generatorDriver.suspension, awaitKind: generatorDriver.awaitKind, generation: generatorDriver.generation,
      requests: generatorDriver.requests.map(request)};
  }
  const generatorHandler = isSandboxClosure(value) ? asyncGeneratorHandlers.get(value) : undefined;
  if (generatorHandler !== undefined) return {kind: "async-generator-handler", driver: encode(generatorHandler.driver),
    owner: encode(generatorHandler.owner), action: generatorHandler.action, generation: generatorHandler.generation, state: captureObjectState(value, encode)!};
  const driver = asyncFunctionDrivers.get(value);
  if (driver !== undefined) {
    if (driver.phase === "running" || driver.generator === undefined) throw new SnapshotNotReadyError("Cannot snapshot an active async function.");
    return {kind: "async-function-driver", generator: encode(driver.generator), phase: driver.phase, generation: driver.generation,
      capability: {promise: encode(driver.capability.promise), resolve: encode(driver.capability.resolve), reject: encode(driver.capability.reject)}};
  }
  const asyncHandler = isSandboxClosure(value) ? asyncFunctionHandlers.get(value) : undefined;
  if (asyncHandler !== undefined) return {kind: "async-function-handler", driver: encode(asyncHandler.driver),
    action: asyncHandler.action, generation: asyncHandler.generation, state: captureObjectState(value, encode)!};
  const asyncStack = asyncDisposableStackStates.get(value);
  if (asyncStack !== undefined) return {kind: "async-disposable-stack", disposed: asyncStack.disposed,
    resources: encode(asyncStack.resources), state: captureObjectState(value, encode)!};
  const cleanup = asyncCleanupStates.get(value);
  if (cleanup !== undefined) {
    if ((cleanup.phase === "running" || cleanup.preparation !== undefined) && cleanup.frame?.call === undefined && !cleanup.checkpoint) throw new SnapshotNotReadyError("Cannot snapshot an active async cleanup invocation.");
    return {kind: "async-cleanup", resources: encode(cleanup.resources),
      capability: {promise: encode(cleanup.capability.promise), resolve: encode(cleanup.capability.resolve), reject: encode(cleanup.capability.reject)},
      phase: cleanup.phase, failed: cleanup.failed, failure: encode(cleanup.failure), needsAwait: cleanup.needsAwait,
      hasAwaited: cleanup.hasAwaited, generation: cleanup.generation,
      ...(cleanup.checkpoint ? {checkpoint: true} : {}),
      ...(cleanup.current === undefined ? {} : {current: encode(cleanup.current)}),
      ...(cleanup.preparation === undefined ? {} : {preparation: encode(cleanup.preparation)}),
      ...(cleanup.frame === undefined ? {} : {frame: encode(cleanup.frame)})};
  }
  const cleanupHandler = isSandboxClosure(value) ? asyncCleanupHandlers.get(value) : undefined;
  if (cleanupHandler !== undefined) return {kind: "async-cleanup-handler", cleanup: encode(cleanupHandler.cleanup),
    action: cleanupHandler.action, generation: cleanupHandler.generation, state: captureObjectState(value, encode)!};
  const disposable = disposableStackStates.get(value);
  if (disposable !== undefined) {
    if (disposable.active && disposable.activeFrame?.call === undefined) throw new SnapshotNotReadyError("Cannot snapshot active synchronous resource cleanup.");
    return {kind: "disposable-stack", disposed: disposable.disposed,
      ...(disposable.activeFrame === undefined ? {} : {cleanup: encode(disposable.activeFrame)}),
      resources: encode(disposable.resources),
      state: captureObjectState(value, encode)!};
  }
  if (reflectionFrames.has(value)) return {kind:"reflection-frame",...mapReflectionFrame(value as ReflectionFrame,encode)};
  if (iteratorHelperFrames.has(value)) return {kind:"iterator-helper-frame",...mapIteratorHelperFrame(value as IteratorHelperFrame,encode)};
  if (promiseThenFrames.has(value)) return {kind:"promise-then-frame",...mapPromiseThenFrame(value as PromiseThenFrame,encode)};
  if (nativeStringFrames.has(value)) return {kind: "native-string-frame", ...mapNativeStringFrame(value as NativeStringFrame, encode)};
  if (iteratorConsumerStates.has(value)) return {kind: "iterator-consumer", ...mapIteratorConsumerState(value as IteratorConsumerState, encode)};
  const construction = constructionStates.get(value);
  if (construction !== undefined) {
    if ((construction.activeCalls !== 0 && (construction.activeCalls !== 1 || constructionFrames.get(construction)?.state !== "suspended")) || construction.thisScope === undefined)
      throw new TypeError("Active class construction environments cannot yet be serialized.");
    return {kind: "construction-environment", constructor: encode(construction.constructor),
      newTarget: encode(construction.newTarget), prototype: encode(construction.prototype),
      thisValue: encode(construction.thisValue), thisScope: encode(construction.thisScope), initialized: construction.initialized,
      ...(construction.fields === undefined ? {} : {fields: {index: construction.fields.index, scope: encode(construction.fields.scope!)}})};
  }
  const executor = isSandboxClosure(value) ? promiseCapabilityExecutors.get(value) : undefined;
  if (executor !== undefined)
    return {kind: "capability-executor", resolve: encode(executor.resolve), reject: encode(executor.reject), state: captureObjectState(value, encode)!};
  const aggregate = promiseAggregateStates.get(value);
  if (aggregate !== undefined) {
    return {kind: "promise-aggregate", method: aggregate.method, remaining: aggregate.remaining,
      size: aggregate.size, iteration: aggregate.iteration,
      values: encode(aggregate.values), capability: {promise: encode(aggregate.capability.promise),
        resolve: encode(aggregate.capability.resolve), reject: encode(aggregate.capability.reject)}};
  }
  const aggregateEntry = promiseAggregateEntries.get(value);
  if (aggregateEntry !== undefined)
    return {kind: "aggregate-entry", aggregate: encode(aggregateEntry.aggregate), index: aggregateEntry.index, called: aggregateEntry.called};
  const aggregateHandler = isSandboxClosure(value) ? promiseAggregateHandlers.get(value) : undefined;
  if (aggregateHandler !== undefined)
    return {kind: "aggregate-handler", entry: encode(aggregateHandler.entry), action: aggregateHandler.action, state: captureObjectState(value, encode)!};
  const finallyHandler = isSandboxClosure(value) ? promiseFinallyHandlers.get(value) : undefined;
  if (finallyHandler !== undefined)
    return {kind: "finally-handler", action: finallyHandler.action, handler: finallyHandler.kind === "value"
      ? {kind: "value", value: encode(finallyHandler.value)}
      : {kind: "callback", callback: encode(finallyHandler.callback), constructor: encode(finallyHandler.constructor), prototype: encode(finallyHandler.prototype)},
      state: captureObjectState(value, encode)!};
  const thenable = thenableStates.get(value);
  if (thenable !== undefined) {
    if (thenable.resolution === undefined && thenable.invocation?.phase !== "checkpoint" && ((thenable.invocationPending && thenable.queued === undefined) || (!thenable.completed && thenable.settlement !== undefined)))
      throw new SnapshotNotReadyError("Cannot serialize an active thenable invocation or settlement.");
    return {kind: "thenable-state", ...(thenable.rejectionOwner === undefined ? {} : {rejectionOwner: encode(thenable.rejectionOwner)}), ...(thenable.resolution === undefined ? {} : {resolution: encode(thenable.resolution)}), ...(thenable.invocation === undefined ? {} : {call:mapSavedCall(thenable.invocation.call,encode),order:thenable.invocation.order,
      ...(thenable.invocation.importGroup === undefined ? {}:{importGroup:encode(thenable.invocation.importGroup)})}), ...(thenable.queued === undefined ? {} : {queued: {then: encode(thenable.queued.then), order: thenable.queued.order,
      ...(thenable.queued.importGroup === undefined ? {} : {importGroup: encode(thenable.queued.importGroup)})}}), source: encode(thenable.source), owner: encode(thenable.owner), completed: thenable.completed,
      ...(thenable.resolutionTarget === undefined ? {} : {resolutionTarget: encode(thenable.resolutionTarget)}),
      ...(thenable.settlement === undefined ? {} : {settlement: {state: thenable.settlement.state, value: encode(thenable.settlement.value)}})};
  }
  const thenableResolver = isSandboxClosure(value) ? thenableResolvers.get(value) : undefined;
  if (thenableResolver !== undefined) return {kind: "thenable-resolver", continuation: encode(thenableResolver.continuation),
    action: thenableResolver.action, state: captureObjectState(value, encode)!};
  const bridge = promiseAdoptionBridges.get(value);
  if (bridge !== undefined) {
    if (bridge.settled || bridge.owner === undefined) return undefined;
    if (promiseStates.get(bridge.source)?.status !== "pending")
      throw new SnapshotNotReadyError("Cannot snapshot a promise adoption awaiting settlement delivery.");
    const attached = [...(promiseReactionResults.get(bridge.source) ?? [])].some(result => {
      const reaction = promiseContinuations.get(result);
      return reaction?.kind === "reaction" && reaction.onFulfilled === bridge.resolve && reaction.onRejected === bridge.reject;
    });
    if (!attached) throw new SnapshotNotReadyError("Cannot snapshot a promise adoption before its reaction is attached.");
    return {kind: "promise-adoption", owner: encode(bridge.owner), source: encode(bridge.source)};
  }
  const adoptionResolver = isSandboxClosure(value) ? promiseAdoptionResolvers.get(value) : undefined;
  if (adoptionResolver !== undefined)
    return {kind: "adoption-resolver", bridge: encode(adoptionResolver.bridge), action: adoptionResolver.action};
  const resolver = isSandboxClosure(value) ? promiseResolvingFunctions.get(value) : undefined;
  if (resolver !== undefined) {
    const settlement = promiseStates.get(resolver.promise);
    if (settlement?.status === "pending") {
      const action = isSandboxClosure(value) ? promiseResolverActions.get(value) : undefined;
      if (action === undefined) return undefined;
      return {kind: "promise-resolver", promise: encode(resolver.promise), action, state: captureObjectState(value, encode)!};
    }
    if (!resolver.settled || settlement === undefined) return undefined;
    return {kind: "promise-resolver", promise: encode(resolver.promise), state: captureObjectState(value, encode)!};
  }
  if (isSandboxPromise(value)) {
    const generatorOwner = asyncGeneratorRequestOwners.get(value);
    const importGroup = promiseImportGroups.get(value);
    const rejectionOwner = promiseRejectionOwners.get(value);
    const ownerState = {...(rejectionOwner === undefined ? {} : {rejectionOwner: encode(rejectionOwner)}), ...(generatorOwner === undefined ? {} : {generatorOwner: encode(generatorOwner)}),
      ...(importGroup === undefined ? {} : {importGroup: encode(importGroup)})};
    const observationState = observedSandboxPromises.has(value) ? {handled: true as const} : {};
    const cancellationState = hasPromiseCancellation(value) ? {cancellationOwned: true as const} : {};
    const producerState = promiseProducers.has(value) ? {producers: [...promiseProducers.get(value)!].filter(retainedReaction).map(encode)} : {};
    const continuation = promiseContinuations.get(value);
    const resolution = continuation?.kind === "capability" && continuation.state.settled ? continuation.resolution : undefined;
    const recorded = promiseStates.get(value);
    // Primitive resolution is already determined even before the native bookkeeping reaction runs.
    const settlement = continuation?.kind === "reaction" && continuation.phase === "completed"
      ? {status: "fulfilled" as const, value: undefined}
      : recorded?.status === "pending" && resolution !== undefined &&
      (resolution.status === "rejected" || resolution.value === null || typeof resolution.value !== "object")
      ? resolution : recorded;
    if (settlement !== undefined && settlement.status !== "pending")
      return {kind: "guest-promise", status: settlement.status, value: encode(settlement.value),
        ...observationState,
        ...(value.hostCall === undefined ? {} : {hostCallId: value.hostCall.id}),
        ...(asyncFunctionResultOwners.has(value) ? {asyncOwner: encode(asyncFunctionResultOwners.get(value))} : {}),
        ...ownerState,
        ...producerState, ...cancellationState,
        ...(promiseReactionResults.has(value) ? {reactions: [...promiseReactionResults.get(value)!].filter(retainedReaction).map(encode)} : {}),
        state: captureObjectState(value, encode)!};
    if (asyncFunctionResultOwners.get(value)?.phase === "running")
      throw new SnapshotNotReadyError("Cannot snapshot an active async function.");
    const atomicWait = atomicWaitStates.get(value);
    const atomicState = atomicWait === undefined ? {} : {atomicWait: {
      view: encode(atomicWait.view), index: atomicWait.index, order: atomicWait.order,
      remaining: atomicWait.timeout === Infinity ? null : Math.max(0, atomicWait.timeout -
        (atomicWait.startedAt === undefined ? 0 : performance.now() - atomicWait.startedAt))
    }};
    if (unrepresentedPromiseContinuations.has(value))
      throw new TypeError("Cannot serialize host reference: unrepresented promise continuation.");
    if (continuation?.kind === "reaction" && (continuation.phase === "running" ||
        continuation.phase === "checkpoint" && continuation.call?.enter !== true && continuation.call?.frame === undefined && continuation.call?.consumer === undefined && continuation.iterator?.lookup === undefined))
      throw new SnapshotNotReadyError("Cannot snapshot an active promise reaction.");
    const imported = importedPromiseOrigins.get(value);
    if (imported !== undefined)
      return {kind: "pending-promise", imported, ...ownerState, ...producerState, ...cancellationState, ...observationState,
        reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
    const hostCall = hostCallInvocations.get(value);
    if (hostCall !== undefined) {
      if (hostCall.callbacks.includes(undefined) ||
          hostCall.callbacks.length !== (value.hostCall?.callbacks?.length ?? hostCall.callbacks.length))
        throw new SnapshotNotReadyError("Cannot snapshot an active host callback.");
      if (hostCall.nested?.some(frame => !("status" in frame) && frame.execution === undefined && frame.compilation === undefined && frame.queued !== true))
        throw new SnapshotNotReadyError("Cannot snapshot nested execution before its frame is ready.");
      return {kind: "pending-promise", hostCall: {id: hostCall.id, ...(hostCall.retainedRecovery ? {retainedRecovery: true as const} : {}), ...(hostCall.retainedFrom === undefined ? {} : {retainedFrom: hostCall.retainedFrom}), ...(hostCall.output === undefined ? {} : {output: encode(hostCall.output)}), ...(hostCall.nested === undefined ? {} : {nested: hostCall.nested.map(frame => ({source: frame.source,
        ...("status" in frame ? {status: frame.status, value: encode(frame.value)} : frame.queued ? {queued: true as const} : frame.compilation !== undefined ? {compilation: encode(frame.compilation)} : {execution: encode(frame.execution!)})}))}), capability: encode(hostCall.capability), args: hostCall.args.map(encode),
        ...(hostCall.promiseProperties === undefined ? {} : {promiseProperties: hostCall.promiseProperties.map(([promise, properties]) => [encode(promise), encode(properties)] as [T, T])}),
        callbacks: hostCall.callbacks.map(callback => ({...("pending" in callback! ? {pending: encode(callback.pending)}
          : {status: callback!.status, value: encode(callback!.value)}),
          ...(callback!.callbackIds === undefined ? {} : {callbackIds: [...callback!.callbackIds]})}))},
        ...ownerState, ...producerState, ...cancellationState, ...observationState,
        reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
    }
    if (continuation?.kind === "capability") {
      if (continuation.state.settled && continuation.resolution?.frame !== undefined)
        return {kind: "pending-promise", resolution: encode(continuation.resolution.frame),
          ...producerState, ...cancellationState, ...observationState, ...ownerState,
          reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
      const thenable = thenableContinuations.get(value);
      if (continuation.state.settled && thenable !== undefined && !thenable.completed && thenable.owner === value)
        return {kind: "pending-promise", thenable: encode(thenable), ...producerState, ...cancellationState, ...observationState, ...ownerState,
          reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
      const adoption = promiseAdoptions.get(value);
      const bridge = adoption === undefined ? undefined : promiseAdoptionBridges.get(adoption);
      if (continuation.state.settled && (bridge === undefined || bridge.settled || bridge.owner !== value ||
          continuation.resolution?.status !== "fulfilled" || continuation.resolution.value !== bridge.source))
        throw new SnapshotNotReadyError("Cannot snapshot promise resolution awaiting settlement.");
      return {kind: "pending-promise",
        ...(asyncFunctionResultOwners.has(value) ? {asyncOwner: encode(asyncFunctionResultOwners.get(value))} : {}),
        ...(continuation.state.settled ? {adoption: encode(adoption)} : {}),
        ...atomicState,
        ...ownerState,
        ...producerState, ...cancellationState, ...observationState,
        reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
    }
    if (continuation?.kind === "reaction" && (continuation.phase === "waiting" || continuation.phase === "checkpoint"))
      return {kind: "promise-reaction", source: encode(continuation.source),
        ...(rejectionOwner === undefined ? {} : {rejectionOwner: encode(rejectionOwner)}),
        ...(importGroup === undefined ? {} : {importGroup: encode(importGroup)}),
        ...(continuation.call === undefined ? {} : {call: mapSavedCall(continuation.call, encode)}),
        ...(continuation.settlement === undefined ? {} : {settlement: {status: continuation.settlement.status, value: encode(continuation.settlement.value)}}),
        ...(continuation.queuedOrder === undefined ? {} : {queuedOrder: continuation.queuedOrder}),
        ...(continuation.iterator === undefined ? {} : {iterator: {done: continuation.iterator.done,
          ...(continuation.iterator.lookup === undefined ? {} : {lookup: encode(continuation.iterator.lookup)}),
          ...(continuation.iterator.close === undefined ? {} : {close: mapIteratorSnapshot("kind" in continuation.iterator.close
            ? continuation.iterator.close : continuation.iterator.close.snapshot?.() ?? {kind: "unsupported"}, encode)})}}),
        ...producerState, ...cancellationState, ...observationState,
        ...(continuation.aggregate === undefined ? {} : {aggregate: encode(continuation.aggregate)}),
        ...(continuation.capability === undefined ? {} : {capability: {
          promise: encode(continuation.capability.promise), resolve: encode(continuation.capability.resolve), reject: encode(continuation.capability.reject)
        }}),
        onFulfilled: encode(continuation.onFulfilled), onRejected: encode(continuation.onRejected),
        reactions: [...(promiseReactionResults.get(value) ?? [])].filter(retainedReaction).map(encode), state: captureObjectState(value, encode)!};
    return undefined;
  }
  if (isSandboxLocale(value)) return { kind: "guest-locale", tag: localeTag(value), state: captureObjectState(value, encode)! };
  if (isSandboxListFormat(value)) return { kind: "guest-listformat", options: { ...listFormatState(value).options }, state: captureObjectState(value, encode)! };
  if (isSandboxSegmenter(value)) return { kind: "guest-segmenter", options: { ...segmenterState(value).options }, state: captureObjectState(value, encode)! };
  if (isSandboxSegments(value)) {
    const state = segmentState(value);
    return { kind: "guest-segments", segmenter: encode(state.segmenter), input: state.input,
      ...(state.index === undefined ? {} : { index: state.index }), state: captureObjectState(value, encode)! };
  }
  if (isSandboxRelativeTimeFormat(value)) return { kind: "guest-relativetimeformat", options: { ...relativeTimeFormatState(value).options }, state: captureObjectState(value, encode)! };
  if (isSandboxDisplayNames(value)) return { kind: "guest-displaynames", options: { ...displayNamesState(value).options }, state: captureObjectState(value, encode)! };
  if (isSandboxPluralRules(value)) {
    const options = pluralRulesState(value).options;
    return { kind: "guest-pluralrules", options: { ...options, pluralCategories: [...options.pluralCategories as string[]] }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxDurationFormat(value)) {
    const { fractionalDigits, ...settings } = durationFormatState(value).settings;
    return { kind: "guest-durationformat", settings: { ...settings, ...(fractionalDigits === undefined ? {} : { fractionalDigits }),
      units: Object.fromEntries(Object.entries(settings.units).map(([unit, options]) => [unit, { ...options }])) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxDateTimeFormat(value)) {
    const { options, requestedOptions, format } = dateTimeFormatState(value);
    return { kind: "guest-datetimeformat", options: { ...options }, ...(requestedOptions === undefined ? {} : { requestedOptions: { ...requestedOptions } }), ...(format === undefined ? {} : { format: encode(format) }), state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalInstant(value)) {
    return { kind: "guest-temporal-instant", epochNanoseconds: temporalInstantEpoch(value).toString(), state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalZonedDateTime(value)) {
    const fields = temporalZonedDateTimeFields(value);
    return { kind: "guest-temporal-zoned-date-time", slots: { ...fields, epochNanoseconds: fields.epochNanoseconds.toString() }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalDuration(value)) {
    return { kind: "guest-temporal-duration", slots: { ...temporalDurationFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalPlainDateTime(value)) {
    return { kind: "guest-temporal-plain-date-time", slots: { ...temporalPlainDateTimeFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalPlainDate(value)) {
    return { kind: "guest-temporal-plain-date", slots: { ...temporalPlainDateFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalPlainMonthDay(value)) {
    return { kind: "guest-temporal-plain-month-day", slots: { ...temporalPlainMonthDayFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalPlainYearMonth(value)) {
    return { kind: "guest-temporal-plain-year-month", slots: { ...temporalPlainYearMonthFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxTemporalPlainTime(value)) {
    return { kind: "guest-temporal-plain-time", slots: { ...temporalPlainTimeFields(value) }, state: captureObjectState(value, encode)! };
  }
  if (isSandboxNumberFormat(value)) {
    const { options, format } = numberFormatState(value);
    return { kind: "guest-numberformat", options: { ...options }, ...(format === undefined ? {} : { format: encode(format) }), state: captureObjectState(value, encode)! };
  }
  if (isSandboxCollator(value)) {
    const { options, compare } = collatorState(value);
    return { kind: "guest-collator", options: { ...options }, ...(compare === undefined ? {} : { compare: encode(compare) }), state: captureObjectState(value, encode)! };
  }
  if (getIntrinsicIdentity(value) === undefined && (hasExplicitSandboxPrototype(value) || hasGuestObjectState(value) || privateElements.has(value))) {
    if (isSandboxRegex(value)) return { kind: "guest-regex", source: value.source, flags: value.flags, pattern: encode(getSandboxRegexPattern(value)), state: captureObjectState(value, encode)! };
    if (isSandboxBox(value)) return { kind: "guest-boxed", value: encode(boxedValue(value)), state: captureObjectState(value, encode)! };
    if (isSandboxDate(value)) return { kind: "guest-date", value: encode(dateTime(value)), state: captureObjectState(value, encode)! };
  }
  const helper = iteratorHelperStates.get(value);
  if (helper !== undefined) {
    const activeFrame=iteratorHelperExecutions.get(value);
    const active=activeFrame?.call;
    if ((helper.status === "executing" || helper.status === "done" && (helper.batch !== undefined || helper.creator !== undefined)) &&
        (active?.enter !== true && active?.frame === undefined && active?.consumer === undefined && activeFrame?.checkpoint !== true)) throw new TypeError("Cannot snapshot an executing iterator helper.");
    return { kind: "iterator-helper", method: helper.method, status: helper.status,
      ...(helper.creator===undefined?{}:{creator:encode(helper.creator)}),
      ...(helper.batch===undefined?{}:{batch:{...helper.batch,buffer:helper.batch.buffer.map(encode),creator:encode(helper.batch.creator)}}),
      ...(helper.outer === undefined ? {} : { outer: { iterator: encode(helper.outer.iterator), next: encode(helper.outer.next) } }),
      ...(helper.inner === undefined ? {} : { inner: { iterator: encode(helper.inner.iterator), next: encode(helper.inner.next) } }),
      ...(helper.iterables === undefined ? {} : { iterables: helper.iterables.map(input=>({iterable:encode(input.iterable),open:encode(input.open)})) }),
      ...(helper.joint === undefined ? {} : { joint: {
        mode: helper.joint.mode,
        cursors: helper.joint.cursors.map(cursor=>cursor === null ? null : {iterator:encode(cursor.iterator),next:encode(cursor.next)}),
        padding: helper.joint.padding.map(encode),
        ...(helper.joint.arrayPrototype === undefined ? {} : {arrayPrototype:encode(helper.joint.arrayPrototype)}),
        ...(helper.joint.keys === undefined ? {} : {keys:helper.joint.keys.map(encode)})
      } }),
      callback: encode(helper.callback), remaining: helper.remaining === Infinity ? "Infinity" : helper.remaining,
      index: helper.index, state: captureObjectState(value, encode)! };
  }
  const wrapper = iteratorWrapperStates.get(value);
  if (wrapper !== undefined)
    return {kind:"iterator-wrapper",iterator:encode(wrapper.iterator),next:encode(wrapper.next),state:captureObjectState(value,encode)!};
  if (isSandboxModuleNamespace(value)) {
    const links = moduleNamespaceBindings.get(value);
    const scope = moduleNamespaceScopes.get(value);
    return {kind: "module-namespace",
      ...(scope === undefined ? {} : {scope: encode(scope)}),
      entries: Object.getOwnPropertyNames(value).filter(key => !links?.has(key)).map(key => [key, encode(value[key])]),
      ...(links === undefined || links.size === 0 ? {} : {bindings: Object.fromEntries([...links].map(([key, link]) =>
        [key, {scope: encode(link.scope), name: link.name}]))})};
  }
  if (isSandboxStringIterator(value)) {
    const cursor = stringIteratorState(value);
    return { kind: "string-iterator", input: encode(cursor.input), index: cursor.index, state: captureObjectState(value, encode)! };
  }
  if (isSandboxCollectionIterator(value) && (hasGuestObjectState(value) || hasExplicitSandboxPrototype(value))) {
    const cursor = snapshotCollectionIterator(value);
    return { kind: "guest-collection-iterator", collectionKind: cursor.collectionKind, method: cursor.method,
      collection: encode(cursor.collection), index: cursor.index, exhausted: cursor.exhausted, state: captureObjectState(value, encode)! };
  }
  if (isSandboxRegExpIterator(value) && hasGuestObjectState(value)) {
    const cursor = regexpIteratorState(value);
    return { kind: "guest-regexp-iterator", matcher: encode(cursor.matcher), input: encode(cursor.input), exhausted: cursor.exhausted,
      ...(cursor.global === undefined ? {} : { global: cursor.global, unicode: cursor.unicode }), state: captureObjectState(value, encode)! };
  }
  if (isRawJson(value)) return { kind: "raw-json", text: value.rawJSON };
  const intrinsic = getIntrinsicIdentity(value);
  if (intrinsic !== undefined) {
    const state = captureObjectState(value, encode);
    const registry = isSandboxClosure(value) ? symbolRegistryOrigins.get(value) : undefined;
    const realm = realmScopeIntrinsics.has(intrinsic) ? functionRealms.get(value) : undefined;
    const scope = realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.scope;
    return { kind: "intrinsic", id: intrinsic, ...(scope === undefined ? {} : {globalScope: encode(scope)}), ...(state === undefined ? {} : { state }),
      ...(registry === undefined ? {} : {symbolRegistry: encode(registry)}) };
  }
  const hostMethod = isSandboxClosure(value) ? hostObjectMethods.get(value) : undefined;
  if (hostMethod !== undefined) return {kind: "host-method", object: encode(hostMethod.object), method: hostMethod.name,
    ...(isSandboxClosure(value) && value.name !== undefined ? {name: value.name} : {}), state: captureObjectState(value, encode)!};
  const bound = boundFunctionStates.get(value);
  const moduleFunction = isSandboxClosure(value) ? moduleFunctionOrigins.get(value) : undefined;
  if (moduleFunction !== undefined) return {
    kind: "module-function", module: moduleFunction.module, path: [...moduleFunction.path],
    ...(isSandboxClosure(value) && value.name !== undefined ? { name: value.name } : {}),
    state: captureObjectState(value, encode)!
  };
  const hostCapability = isSandboxClosure(value) ? hostCapabilityIdentities.get(value) : undefined;
  if (hostCapability !== undefined) return {
    kind: "host-function", capability: hostCapability,
    ...(isSandboxClosure(value) && value.name !== undefined ? {name: value.name} : {}),
    state: captureObjectState(value, encode)!
  };
  if (bound !== undefined && isSandboxClosure(value)) {
    return { kind: "bound-function", target: encode(bound.target), thisValue: encode(bound.thisValue),
      args: bound.args.map(encode), length: encode(value.length),
      ...(value.name === undefined ? {} : { name: value.name }), state: captureObjectState(value, encode)! };
  }
  if (isSandboxMap(value)) return { kind: "map", entries: [...value.entries].map(([key,entry]) => [encode(key),encode(entry)]), ...serializeCollectionProperties(value,encode),
    ...(privateElements.has(value) ? { privateElements: capturePrivateElements(privateElements.get(value)!, encode) } : {}) };
  if (isSandboxSet(value)) return { kind: "set", values: [...value.values].map(encode), ...serializeCollectionProperties(value,encode),
    ...(privateElements.has(value) ? { privateElements: capturePrivateElements(privateElements.get(value)!, encode) } : {}) };
  if (isSandboxArrayIterator(value)) {
    const cursor = arrayIteratorState(value);
    return { kind: "array-iterator", source: encode(cursor.source), index: cursor.index, method: cursor.method,
      state: captureObjectState(value, encode)! };
  }
  const classOrigin = classOrigins.get(value);
  if (classOrigin !== undefined) {
    if (classOrigin.node.nodeId === undefined)
      throw new TypeError("Classes require a captured source origin.");
    return { kind: "guest-class", astNodeId: classOrigin.node.nodeId, scope: encode(classOrigin.scope),
      ...(classOrigin.sourceReference === undefined ? {} : {sourceReference: encode(classOrigin.sourceReference)}),
      ...(dynamicNodeSources.has(classOrigin.node) ? {dynamicSource: encode(dynamicNodeSources.get(classOrigin.node))} : {}),
      ...(isSandboxClosure(value) && value.name !== undefined ? { name: value.name } : {}),
      fields: classOrigin.fields.map(field => ({ index: classOrigin.node.body.body.indexOf(field.element), key: encode(field.key),
        ...(field.privateName === undefined ? {} : { privateName: encode(field.privateName) }) })),
      ...(classOrigin.privateMethods.size === 0 ? {} : { privateMethods: capturePrivateElements(classOrigin.privateMethods, encode) }),
      state: captureObjectState(value, encode)! };
  }
  if (value instanceof Scope) {
    const frame = value.captureFrame();
    return {
      kind: "scope-frame", parent: encode(frame.parent), importMeta: encode(frame.importMeta),
      ...(frame.moduleId === undefined ? {} : {moduleId: frame.moduleId}),
      functionBoundary: frame.functionBoundary, chargeData: frame.chargeData,
      ...(frame.simpleCatchParameter === undefined ? {} : {simpleCatchParameter: frame.simpleCatchParameter}),
      ...(frame.globalEnvironment === true ? {globalEnvironment: true} : {}),
      ...(frame.globalVarNames === undefined ? {} : {globalVarNames: frame.globalVarNames}),
      bindings: frame.bindings,
      ...(frame.moduleEnvironment === undefined ? {} : {moduleEnvironment: {
        available: [...frame.moduleEnvironment.available], namespaces: encode(frame.moduleEnvironment.namespaces)
      }}),
      ...(frame.moduleEnvironment?.input === undefined ? {} : {moduleInput: encode(frame.moduleEnvironment.input)}),
      ...(frame.objectEnvironment === undefined ? {} : {objectEnvironment: encode(frame.objectEnvironment)}),
      ...(frame.withObject === undefined ? {} : {withObject: encode(frame.withObject)}),
      ...(frame.resourceState === undefined ? {} : {resourceState: encode(frame.resourceState)}),
      ...(frame.privateNames === undefined ? {} : { privateNames: frame.privateNames.map(([name, identity]) => [name, encode(identity)] as [string, T]) }),
      cells: frame.cells.map(({importTarget, ...cell}) => ({...(cell.initialized ? {...cell, value: encode(cell.value)} : cell),
        ...(importTarget === undefined ? {} : {importTarget: {scope: encode(importTarget.scope), name: importTarget.name}})})),
      ...(frame.restoredBindings === undefined ? {} : {
        restoredBindings: frame.restoredBindings.map(([name, entry]) => [name, encode(entry)] as [string, T])
      })
    };
  }
  if (isSandboxGenerator(value)) {
    const origin = getGeneratorOrigin(value);
    const sourceReference = getGeneratorSourceReference(value);
    if (origin?.node.nodeId === undefined) throw new TypeError("Generators require a captured origin for public dumps.");
    const channel = value.channel.snapshot();
    return {
      kind: "guest-generator", state: value.state, astNodeId: origin.node.nodeId, async: value.async === true,
      ...(sourceReference === undefined ? {} : {sourceReference: encode(sourceReference)}),
      ...(origin.resultPrototype === undefined ? {} : {resultPrototype: encode(origin.resultPrototype)}),
      ...(dynamicNodeSources.has(origin.node) ? {dynamicSource: encode(dynamicNodeSources.get(origin.node))} : {}),
      ...(origin.asyncFunction ? {asyncFunction: true as const} : {}),
      ...(origin.returnResolution === undefined ? {} : {returnResolution: "value" in origin.returnResolution ? {value: encode(origin.returnResolution.value),
        ...(origin.returnResolution.lookup === undefined ? {} : {lookup: encode(origin.returnResolution.lookup)})} : {
        resolve: encode(origin.returnResolution.resolve), frame: encode(origin.returnResolution.frame)}}),
      ...(origin.syncFrame ? {syncFrame: {stack: [...origin.syncFrame.stack], ...(origin.syncFrame.callee === undefined ? {} : {callee: encode(origin.syncFrame.callee)}), ...(origin.syncFrame.parameters === undefined ? {} : {parameters: {index: origin.syncFrame.parameters.index, args: encode(origin.syncFrame.parameters.args), ...(origin.syncFrame.parameters.initialize ? {initialize: true as const} : {}), ...(origin.syncFrame.parameters.rest === undefined ? {} : {rest: encode(origin.syncFrame.parameters.rest)})}})}} : {}),
      ...(origin.checkpoint === undefined ? {} : {checkpoint: true as const}),
      ...(channel.keptTargets?.length ? {keptTargets: encode(channel.keptTargets)} : {}),
      ...(origin.joinedAwait === undefined ? {} : {joinedAwait: encode(origin.joinedAwait)}),
      ...(origin.executionRoot === undefined ? {} : {executionRoot: {...origin.executionRoot}}),
      ...(generatorDriver === undefined ? {} : {driver: encode(generatorDriver)}),
      ...(origin.awaitPhase === undefined ? {} : {awaitPhase: origin.awaitPhase}),
      ...(origin.syncFrame === undefined ? {objectState: captureObjectState(value, encode)} : {}),
      scope: encode(origin.scope), closureScope: encode(origin.closureScope),
      ...(value.state !== "suspended" || origin.suspendedScope === undefined ? {} : { suspendedScope: encode(origin.suspendedScope) }),
      ...(value.state !== "suspended" || origin.blockScopes === undefined ? {} : {
        blockScopes: Object.fromEntries([...origin.blockScopes].map(([id, scope]) => [String(id), encode(scope)]))
      }),
      ...(value.state !== "suspended" || origin.completedNode === undefined ? {} : {
        completedNode: (() => {
          const {node, value, tailCall, stackFrames, ...metadata} = origin.completedNode.result;
          const ref = origin.completedNode.reference;
          return {result: {...metadata, value: encode(value), ...(node === undefined ? {} : {nodeId: node.nodeId}),
            ...(stackFrames === undefined ? {} : {stackFrames: [...stackFrames]}),
            ...(tailCall === undefined ? {} : {tailCall: {
              callee: encode(tailCall.callee), thisValue: encode(tailCall.thisValue), args: tailCall.args.map(encode),
              ...(tailCall.node === undefined ? {} : {nodeId: tailCall.node.nodeId}),
              ...(tailCall.sourceReference === undefined ? {} : {sourceReference: encode(tailCall.sourceReference)}),
              ...(tailCall.constructThis === undefined ? {} : {constructThis: encode(tailCall.constructThis)}),
              ...(tailCall.construction === undefined ? {} : {construction: encode(tailCall.construction)})
            }})}, ...(ref === undefined ? {} : {reference: ref.kind === "binding" ? {...ref, scope: encode(ref.scope)}
              : ref.kind === "object" ? {kind: ref.kind, name: ref.name, withEnvironment: ref.withEnvironment, object: encode(ref.object),
                ...(ref.globalEnvironment === undefined ? {} : {globalEnvironment: encode(ref.globalEnvironment)})} : ref})};
        })()
      }),
      ...(value.state !== "suspended" || origin.statementCompletions === undefined ? {} : {
        statementCompletions: Object.fromEntries([...origin.statementCompletions].map(([id, completion]) =>
          [String(id), {...completion, value: encode(completion.value)}]))
      }),
      ...(value.state !== "suspended" || origin.finallyCompletions === undefined ? {} : {
        finallyCompletions: Object.fromEntries([...origin.finallyCompletions].map(([id, completion]) => {
          const { node, value, stackFrames, ...metadata } = completion;
          return [String(id), { ...metadata, value: encode(value), ...(node === undefined ? {} : { nodeId: node.nodeId }),
            ...(stackFrames === undefined ? {} : { stackFrames: [...stackFrames] }) }];
        }))
      }),
      ...(value.state !== "suspended" || channel.yieldNodeId === undefined ? {} : { yieldNodeId: channel.yieldNodeId }),
      ...(value.state !== "suspended" || origin.expressionStates === undefined ? {} : {
        expressionStates: Object.fromEntries([...origin.expressionStates].map(([id, expression]) => [String(id),
          expression.kind === "regex-literal" ? {...expression, parser: encode(expression.parser)}
            : expression.kind === "bigint-literal" ? {...expression}
            : expression.kind === "binding" ? mapBindingExpression(expression, encode, encode)
            : expression.kind === "update" ? mapUpdateExpression(expression, encode, encode)
            : expression.kind === "binary" ? { kind: "binary", left: encode(expression.left),
            ...(expression.frame === undefined ? {} : {right: encode(expression.right), frame: encode(expression.frame)}),
            ...mapBinaryConversionState(expression, encode) }
            : expression.kind === "await" ? {...expression, value: encode(expression.value), frame: encode(expression.frame)}
            : expression.kind === "unary" ? {kind: "unary", value: encode(expression.value),
              ...(expression.phase === undefined ? {} : {phase: expression.phase, index: expression.index}),
              ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: encode(expression.conversion.hook), property: expression.conversion.property === undefined ? undefined : encode(expression.conversion.property)}}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)})}
            : expression.kind === "class" ? {kind: "class", phase: expression.phase, index: expression.index,
              scope: encode(expression.scope), parent: encode(expression.parent),
              prototypeParent: encode(expression.prototypeParent), keys: expression.keys.map(encode),
              ...(expression.frame === undefined ? {} : {frame: encode(expression.frame)}),
              ...(expression.classValue === undefined ? {} : {classValue: encode(expression.classValue)}),
              ...(expression.initializerScope === undefined ? {} : {initializerScope: encode(expression.initializerScope)}),
              ...(expression.privateScope === undefined ? {} : {privateScope: encode(expression.privateScope)}) }
            : expression.kind === "field" ? {kind: "field", value: encode(expression.value), frame: encode(expression.frame)}
            : expression.kind === "dynamic-import" ? mapImportExpression(expression,encode)
            : expression.kind === "declaration" ? {kind: expression.kind, index: expression.index,
              ...(expression.phase === undefined ? {} : {phase: expression.phase, value: encode(expression.value!)}),
              ...(expression.property === undefined ? {} : {property: encode(expression.property)}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)})}
            : expression.kind === "switch" ? { ...expression, value: encode(expression.value), scope: encode(expression.scope) }
            : expression.kind === "iterator-acquire" ? {kind: expression.kind, value: encode(expression.value), async: expression.async,
              factory: encode(expression.factory), ...(expression.fromSync ? {fromSync: true as const} : {}),
              ...(expression.property === undefined ? {} : {property: encode(expression.property)}),
              ...(expression.lookup === undefined ? {} : {lookup: {...expression.lookup, value: encode(expression.lookup.value)}}),
              ...(expression.phase === undefined ? {} : {phase: expression.phase}),
              ...(expression.iteratorObject === undefined ? {} : {iteratorObject: encode(expression.iteratorObject)}),
              ...(expression.call === undefined ? {} : {call: {
                callee: encode(expression.call.callee), thisValue: encode(expression.call.thisValue), args: encode(expression.call.args),
                ...(expression.call.property === undefined ? {} : {property: encode(expression.call.property)}),
                ...(expression.call.sourceReference === undefined ? {} : {sourceReference: encode(expression.call.sourceReference)}),
                ...(expression.call.enter ? {enter: true as const} : {}),
                ...(expression.call.tail ? {tail: true as const} : {}),
                ...(expression.call.consumer === undefined ? {} : {consumer: encode(expression.call.consumer)}),
                ...(expression.call.frame === undefined ? {} : {frame: encode(expression.call.frame)})}})}
            : expression.kind === "object-spread" || expression.kind === "object-rest" ? {
              ...(expression.kind === "object-rest" ? {kind: expression.kind, target: encode(expression.target)} : {kind: expression.kind}),
              phase: expression.phase, index: expression.index, value: encode(expression.value), keys: expression.keys.map(key => encode(key)),
              ...(expression.property === undefined ? {} : {property: encode(expression.property)}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)})}
            : expression.kind === "spread" ? {kind: expression.kind, value: encode(expression.value), values: encode(expression.values),
              ...(expression.phase === undefined ? {} : {phase: expression.phase, current: encode(expression.current)}),
              ...(expression.iteration === undefined ? {} : {iteration: encode(expression.iteration), read: expression.read}),
              ...(expression.call === undefined ? {} : {call: {
                callee: encode(expression.call.callee), thisValue: encode(expression.call.thisValue), args: encode(expression.call.args),
                ...(expression.call.sourceReference === undefined ? {} : {sourceReference: encode(expression.call.sourceReference)}),
                ...(expression.call.enter ? {enter: true as const} : {}),
                ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
                ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: encode(expression.call.proxyTarget)}),
                ...(expression.call.consumer === undefined ? {} : {consumer: encode(expression.call.consumer)}),
                ...(expression.call.frame === undefined ? {} : {frame: encode(expression.call.frame)})}}),
              iterator: mapIteratorSnapshot("kind" in expression.iterator ? expression.iterator : expression.iterator.snapshot?.() ?? {kind: "unsupported"}, encode)}
            : expression.kind === "yield-delegate" ? { kind: expression.kind, async: expression.async, value: encode(expression.value), current: encode(expression.current),
              ...(expression.property === undefined ? {} : {property: encode(expression.property)}),
              ...(expression.frame === undefined ? {} : {frame: encode(expression.frame), awaited: encode(expression.awaited)}),
              ...(expression.iteration === undefined ? {} : {iteration: encode(expression.iteration), read: expression.read, ...(expression.done === undefined ? {} : {done: expression.done})}),
              ...(expression.call === undefined ? {} : {call: {
                callee: encode(expression.call.callee), thisValue: encode(expression.call.thisValue), args: encode(expression.call.args),
                ...(expression.call.sourceReference === undefined ? {} : {sourceReference: encode(expression.call.sourceReference)}),
                ...(expression.call.enter ? {enter: true as const} : {}),
                ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
                ...(expression.call.property === undefined ? {} : {property: encode(expression.call.property)}),
                ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: encode(expression.call.proxyTarget)}),
                ...(expression.call.consumer === undefined ? {} : {consumer: encode(expression.call.consumer)}),
                ...(expression.call.frame === undefined ? {} : {frame: encode(expression.call.frame)})}}),
              ...(expression.phase === undefined ? {} : {phase: expression.phase}),
              ...(expression.awaitState === undefined ? {} : {awaitState: expression.awaitState}),
              ...(expression.completion === undefined ? {} : {completion: {...expression.completion, value: encode(expression.completion.value)}}),
              iterator: mapIteratorSnapshot("kind" in expression.iterator ? expression.iterator : expression.iterator.snapshot?.() ?? { kind: "unsupported" }, encode) }
            : expression.kind === "pattern-source" ? { kind: "pattern-source", value: encode(expression.value) }
            : expression.kind === "object-pattern" ? { kind: "object-pattern", phase: expression.phase, index: expression.index,
              ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: encode(expression.conversion.hook),
                property: expression.conversion.property === undefined ? undefined : encode(expression.conversion.property)}}),
              ...(expression.property === undefined ? {} : {property: encode(expression.property)}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)}),
              ...(expression.referenceScope === undefined ? {} : {referenceScope: encode(expression.referenceScope)}),
              ...(expression.referenceUnresolvable === undefined ? {} : {referenceUnresolvable: true as const}),
              ...(Object.hasOwn(expression, "superReceiver") ? {superReceiver: encode(expression.superReceiver)} : {}),
              ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
              excludedKeys: expression.excludedKeys.map(encode), key: encode(expression.key), current: encode(expression.current),
              ...(Object.hasOwn(expression, "referenceObject") ? { referenceObject: encode(expression.referenceObject), referenceKey: encode(expression.referenceKey) } : {}) }
            : expression.kind === "array-pattern" ? { kind: "array-pattern", phase: expression.phase, index: expression.index, done: expression.done, current: encode(expression.current),
                ...(expression.iteration === undefined ? {} : {iteration: encode(expression.iteration), read: expression.read}),
                ...(expression.values === undefined ? {} : {values: encode(expression.values)}),
                ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)}),
                ...(expression.closeProperty === undefined ? {} : {closeProperty: encode(expression.closeProperty)}),
                ...(expression.readProperty === undefined ? {} : {readProperty: encode(expression.readProperty)}),
          ...(expression.closeCompletion === undefined ? {} : {closeCompletion: {...expression.closeCompletion, value: encode(expression.closeCompletion.value)}}),
              ...(expression.referenceScope === undefined ? {} : {referenceScope: encode(expression.referenceScope)}),
              ...(expression.referenceUnresolvable === undefined ? {} : {referenceUnresolvable: true as const}),
              ...(Object.hasOwn(expression, "superReceiver") ? {superReceiver: encode(expression.superReceiver)} : {}),
              ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
              iterator: mapIteratorSnapshot("kind" in expression.iterator ? expression.iterator : expression.iterator.snapshot?.() ?? { kind: "unsupported" }, encode),
              ...(Object.hasOwn(expression, "referenceObject") ? { referenceObject: encode(expression.referenceObject), referenceKey: encode(expression.referenceKey) } : {}) }
            : expression.kind === "for-of-array" ? { ...expression, values: encode(expression.values), current: encode(expression.current), scope: encode(expression.scope) }
            : expression.kind === "for-of-iterator" ? { kind: expression.kind, phase: expression.phase, async: expression.async, index: expression.index,
              ...(expression.closeProperty === undefined ? {} : {closeProperty: encode(expression.closeProperty)}),
              ...(expression.readProperty === undefined ? {} : {readProperty: encode(expression.readProperty)}),
              ...(expression.frame === undefined ? {} : {frame: encode(expression.frame), awaited: encode(expression.awaited)}),
              ...(expression.iteration === undefined ? {} : {iteration: encode(expression.iteration), read: expression.read}),
              ...(expression.call === undefined ? {} : {call: {
                callee: encode(expression.call.callee), thisValue: encode(expression.call.thisValue), args: encode(expression.call.args),
                ...(expression.call.sourceReference === undefined ? {} : {sourceReference: encode(expression.call.sourceReference)}),
                ...(expression.call.enter ? {enter: true as const} : {}),
                ...(expression.call.tail ? {tail: true as const} : {}), ...(expression.call.getter ? {getter: true as const} : {}),
                ...(expression.call.property === undefined ? {} : {property: encode(expression.call.property)}),
                ...(expression.call.proxyTarget === undefined ? {} : {proxyTarget: encode(expression.call.proxyTarget)}),
                ...(expression.call.consumer === undefined ? {} : {consumer: encode(expression.call.consumer)}),
                ...(expression.call.frame === undefined ? {} : {frame: encode(expression.call.frame)})}}),
              ...(expression.awaitState === undefined ? {} : {awaitState: expression.awaitState}),
              value: encode(expression.value), current: encode(expression.current), scope: encode(expression.scope),
              ...(expression.closeCompletion === undefined ? {} : {closeCompletion: {...expression.closeCompletion, value: encode(expression.closeCompletion.value)}}),
              iterator: mapIteratorSnapshot("kind" in expression.iterator ? expression.iterator : expression.iterator.snapshot?.() ?? { kind: "unsupported" }, encode) }
            : expression.kind === "for-in" ? { kind: "for-in", phase: expression.phase, index: expression.index,
              keys: [...expression.keys], object: encode(expression.object), scope: encode(expression.scope),
              ...(expression.traversal === undefined ? {} : {traversal: encode(expression.traversal)}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)}) }
            : expression.kind === "for" ? { kind: "for", phase: expression.phase, loopScope: encode(expression.loopScope), activeScope: encode(expression.activeScope) }
            : expression.kind === "identifier-assignment" ? { kind: "identifier-assignment", current: encode(expression.current),
              ...mapBinaryConversionState(expression, encode),
              ...(expression.frame === undefined ? {} : {frame: encode(expression.frame), value: encode(expression.value)}),
              ...(expression.referenceKind === undefined ? {} : {referenceKind: expression.referenceKind}),
              ...(expression.referenceScope === undefined ? {} : {referenceScope: encode(expression.referenceScope)}),
              ...(expression.referenceKind !== "object" ? {} : {referenceObject: encode(expression.referenceObject)}) }
            : expression.kind === "member-assignment" ? { kind: "member-assignment", object: encode(expression.object), property: encode(expression.property), current: encode(expression.current),
              ...mapBinaryConversionState(expression, encode),
              ...(expression.frame === undefined ? {} : {frame: encode(expression.frame), value: encode(expression.value)}),
              ...(expression.privateName === undefined ? {} : { privateName: expression.privateName }),
              ...(Object.hasOwn(expression, "key") ? { key: encode(expression.key) } : {}),
              ...(Object.hasOwn(expression, "superReceiver") ? { superReceiver: encode(expression.superReceiver) } : {}) }
            : expression.kind === "member" ? { kind: "member", object: encode(expression.object),
              ...(expression.frame === undefined ? {} : {frame:encode(expression.frame),property:encode(expression.property)}),
              ...(Object.hasOwn(expression, "superReceiver") ? { superReceiver: encode(expression.superReceiver) } : {}) }
            : expression.kind === "template" ? {kind: "template", prefix: expression.prefix, index: expression.index,
              ...(expression.phase === undefined ? {} : {phase: expression.phase, value: encode(expression.value!)}),
              ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: encode(expression.conversion.hook), property: expression.conversion.property === undefined ? undefined : encode(expression.conversion.property)}}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)})}
            : expression.kind === "object" ? { kind: "object", value: encode(expression.value), index: expression.index,
              ...(expression.phase === undefined ? {} : {phase: expression.phase}),
              ...(expression.conversion === undefined ? {} : {conversion: {...expression.conversion, hook: encode(expression.conversion.hook), property: expression.conversion.property === undefined ? undefined : encode(expression.conversion.property)}}),
              ...(expression.call === undefined ? {} : {call: mapSavedCall(expression.call, encode)}),
              ...(expression.lookup === undefined ? {} : {lookup: {
                ...(expression.lookup.depth === undefined ? {} : {depth: expression.lookup.depth}),
                ...(Object.hasOwn(expression.lookup, "value") ? {value: encode(expression.lookup.value)} : {})}}),
              ...(Object.hasOwn(expression, "current") ? { current: encode(expression.current) } : {}),
              ...(Object.hasOwn(expression, "key") ? { key: encode(expression.key) } : {}) }
            : expression.kind === "array" ? { kind: "array", values: encode(expression.values), index: expression.index, ...(expression.phase === undefined ? {} : {phase: expression.phase, current: encode(expression.current)}) }
            : expression.kind === "array-call" ? { ...(expression.phase === undefined ? {} : {phase: expression.phase, current: encode(expression.current)}), ...(expression.frame === undefined ? {} : {frame: encode(expression.frame)}), kind: "array-call", target: encode(expression.target), method: expression.method, args: encode(expression.args), index: expression.index }
            : { ...(expression.phase === undefined ? {} : {phase: expression.phase, current: encode(expression.current)}),
                ...(expression.fieldYield === undefined ? {} : {fieldYield: expression.fieldYield}), ...(expression.sourceReference === undefined ? {} : {sourceReference: encode(expression.sourceReference)}),
                ...(expression.enter ? {enter: true as const} : {}),
                ...(expression.tail ? {tail: true as const} : {}),
                ...(expression.constructThis === undefined ? {} : {constructThis: encode(expression.constructThis)}),
                ...(expression.construction === undefined ? {} : {construction: encode(expression.construction)}),
                ...(expression.consumer === undefined ? {} : {consumer: encode(expression.consumer)}),
                ...(expression.frame === undefined ? {} : {frame: encode(expression.frame)}), kind: expression.kind, callee: encode(expression.callee), thisValue: encode(expression.thisValue), args: encode(expression.args), index: expression.index }]))
      }),
      sent: (value.state === "done" ? [] : channel.sent).map(completion => ({ type: completion.type, value: encode(completion.value) })),
      ...(origin.environment === undefined ? {} : { environment: {
        ...(origin.environment.classInitializer ? {classInitializer: true as const} : {}),
        ...(origin.environment.homeObject === undefined ? {} : { homeObject: encode(origin.environment.homeObject) }),
        ...(origin.environment.newTarget === undefined ? {} : { newTarget: encode(origin.environment.newTarget) }),
        ...(origin.environment.construction === undefined ? {} : {construction: encode(origin.environment.construction)})
      } })
    };
  }
  const origin = getClosureOrigin(value);
  if (origin === undefined) {
    // Host accessors stay on the existing host-exclusion path; only guest
    // accessor identities can be portably represented as descriptors.
    if (Array.isArray(value) && Object.values(Object.getOwnPropertyDescriptors(value)).some(descriptor =>
      !("value" in descriptor) && retainedAccessorClosures(descriptor).length !==
        Number(descriptor.get !== undefined) + Number(descriptor.set !== undefined))) return undefined;
    if (Array.isArray(value) && (hasManagedDescriptors(value) || !Object.isExtensible(value) || hasExplicitSandboxPrototype(value) ||
        Reflect.ownKeys(value).some(key => {
          const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
          return key === "length" ? descriptor.writable !== true
            : !("value" in descriptor) || !descriptor.enumerable || !descriptor.configurable || !descriptor.writable;
        }))) {
      const templateNode = templateOrigins.get(value);
      const templateNodeId = templateNode?.nodeId;
      const dynamicSource = templateNode === undefined ? undefined : dynamicNodeSources.get(templateNode);
      const templateOwner = templateCookedArrays.get(value);
      return { kind: "guest-array", state: captureObjectState(value, encode)!,
        ...(templateNodeId === undefined ? {} : { templateNodeId }),
        ...(dynamicSource === undefined ? {} : {dynamicSource: encode(dynamicSource)}),
        ...(templateOwner === undefined ? {} : { templateOwner: encode(templateOwner) }) };
    }
    if (isLiveCapability(value) || isSandboxClosure(value) || isSandboxBox(value) || isSandboxDate(value) ||
        isSandboxRegex(value) || isSandboxMap(value) || isSandboxSet(value) || isSandboxPromise(value) ||
        isSandboxGenerator(value) || isSandboxArguments(value) || isSandboxCollectionIterator(value) ||
        isSandboxRegExpIterator(value)) return undefined;
    const prototype = Object.getPrototypeOf(value);
    // Null prototypes already have a lossless marker in the plain-data format.
    if ((prototype === null || prototype === Object.prototype) &&
        ((hasExplicitSandboxPrototype(value) && getSandboxPrototype(value) !== null) || hasGuestObjectState(value) ||
          hasManagedDescriptors(value) || textEncoderInstances.has(value))) {
      const errorType = sandboxErrorTypes.get(value);
      return { kind: "guest-object", state: captureObjectState(value, encode)!,
        ...(prototype === Object.prototype ? { nullPrototype: false as const } : {}),
        ...(errorType === undefined ? {} : { errorType }),
        ...(textEncoderInstances.has(value) ? {textEncoder: true as const} : {}) };
    }
    return undefined;
  }
  if (origin.node.nodeId === undefined) throw new TypeError("Guest closures require an AST node identity.");
  const state = captureObjectState(value, encode);
  if (state === undefined) throw new TypeError("Guest closures require a property state.");
  if (!hasExplicitSandboxPrototype(value) && origin.node.async &&
      (origin.node.type === "ArrowFunctionExpression" || !origin.node.generator) && runResources.getStore()?.functionSourceText !== false) {
    const prototype = getFunctionRealmPrototype(value as import("../interp/values.js").SandboxClosure, "AsyncFunction", undefined);
    if (prototype !== undefined) state.prototype = encode(prototype);
  }
  return {
    kind: "guest-function", astNodeId: origin.node.nodeId, scope: encode(origin.scope), state,
    ...(origin.sourceReference === undefined ? {} : {sourceReference: encode(origin.sourceReference)}),
    ...(dynamicNodeSources.has(origin.node) ? {dynamicSource: encode(dynamicNodeSources.get(origin.node))} : {}),
    ...(isSandboxClosure(value) && value.name !== undefined ? { name: value.name } : {}),
    ...(origin.environment === undefined ? {} : { environment: {
      ...(origin.environment.classInitializer ? {classInitializer: true as const} : {}),
      ...(origin.environment.homeObject === undefined ? {} : { homeObject: encode(origin.environment.homeObject) }),
      ...(origin.environment.newTarget === undefined ? {} : { newTarget: encode(origin.environment.newTarget) }),
      ...(origin.environment.construction === undefined ? {} : {construction: encode(origin.environment.construction)})
    } })
  };
}

function captureObjectState<T>(value: object, encode: (value: unknown) => T): GuestObjectState<T> | undefined {
  let properties: object | undefined = value;
  if (isSandboxRegex(value)) properties = getRegexProperties(value);
  if (isSandboxPromise(value)) properties = getPromiseProperties(value);
  if (isSandboxGenerator(value)) properties = getGeneratorProperties(value);
  if (isSandboxClosure(value)) {
    properties = value.properties;
    if (isGuestClosure(value) || hostCapabilityIdentities.has(value)) properties = materializeFunctionProperties(value);
  }
  if (properties === undefined) return undefined;
  return {
    properties: serializePropertyDescriptors(properties, encode),
    ...(privateElements.has(value) ? { privateElements: capturePrivateElements(privateElements.get(value)!, encode) } : {}),
    ...(hasExplicitSandboxPrototype(value) ? { prototype: encode(getSandboxPrototype(value)) } : {})
  };
}

export function capturePrivateElements<T>(elements: Map<PrivateName, PrivateElement>, encode: (value: unknown) => T): PrivateElementData<T>[] {
  return [...elements].map(([name, element]) => element.kind === "accessor"
    ? { name: encode(name), kind: "accessor", get: encode(element.get), set: encode(element.set) }
    : { name: encode(name), kind: element.kind, value: encode(element.value) });
}


function retainedReaction(promise: import("../interp/values.js").SandboxPromise): boolean {
  const continuation = promiseContinuations.get(promise);
  if (continuation?.kind === "reaction" && continuation.phase === "completed") return false;
  if (continuation?.kind !== "reaction" || continuation.phase !== "running") return true;
  const handler = isSandboxClosure(continuation.onFulfilled)
    ? asyncFunctionHandlers.get(continuation.onFulfilled) ?? asyncGeneratorHandlers.get(continuation.onFulfilled) : undefined;
  const generator = handler?.driver.generator;
  // This private reaction only advances its driver. The saved execution frame
  // now owns that continuation, including any subsequent throw or await.
  return generator === undefined || getGeneratorOrigin(generator)?.checkpoint !== true;
}
