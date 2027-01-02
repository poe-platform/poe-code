import {hostInputStates, reconnectHostInput, resolveHostInputIdentity, type HostInputProgress, type HostInputIdentity} from "./interp/host-input-state.js";
import {invokeRawClosure} from "./interp/values.js";
import {runCallTrampoline} from "./interp/tail-call.js";
import {coerceThrownValue,createThrowCompletion,isCapturedException} from "./interp/exceptions.js";
import {createInputPromiseBinding, reconnectInputPromises, projectHeapModuleInputs} from "./snapshot/replay-inputs.js";
import {callEntryPoint} from "./entry-point.js";
import {HostCallJournal} from "./interp/host-call.js";
import {promiseContinuations, thenableResolvers} from "./interp/promise-continuations.js";
import {asyncFunctionResultOwners} from "./interp/async-function-driver.js";
import {getGeneratorOrigin} from "./interp/closure-origin.js";
import { denyGuestStringCompilation } from "./interp/string-compilation.js";
import { arrayBufferDetached, arrayBufferLength, arrayBufferOptions, isSandboxArrayBuffer } from "./interp/array-buffer.js";
import {isSandboxSharedArrayBuffer, receiveSharedArrayBufferStorage, sharedArrayBufferStorage} from "./interp/shared-array-buffer.js";
import {hashParsedAst} from "./parse/hash.js";
import { AsyncLocalStorage } from "#safe-js-platform";
import { types } from "#safe-js-platform";
import { guestProxyStates } from "./interp/guest-proxy.js";
import { prepareGuestProxyCall } from "./interp/guest-proxy-call.js";
import { sandboxGetProperty } from "./interp/guest-proxy-get.js";
import { invokeBuiltinClosure } from "./interp/builtin-call.js";
import { Budget, SandboxError, isFatalSandboxError } from "./interp/budget.js";
import { SnapshotValidationError } from "./snapshot/validation.js";
import { CompileScope } from "./interp/regex/compile-guard.js";
import { createBuiltinBindings } from "./interp/globals.js";
import { getRealmGlobalObject } from "./interp/intrinsics.js";
import { releaseObjectPrototype } from "./interp/object-model.js";
import { interpret, Scope, type InterpreterResult } from "./interp/interpreter.js";
import { attachExecutionControl, captureJobContext, getJobAttribution, SandboxJobQueue, runAsyncPrefix, suspendJob, type ExecutionControl } from "./interp/jobs.js";
import { withCancellationSignal, awaitSandboxValue, awaitWithSignal } from "./interp/cancel.js";
import { enterRunningState } from "./interp/running-state.js";
import { retainValues, runResources, type RunResources } from "./interp/resources.js";
import {
  createSandboxPromiseRejectionTracker,
  withSandboxPromiseRejectionTracker
} from "./interp/promise-tracker.js";
import {
  copyHostValueToSandbox,
  invokeJournaledCallback,
  type HostCallbacks,
  type CallbackExports,
  schedulesHostCallbacks,
  wrapHostConstructor,
  wrapCallerInjectedBindings,
  reconnectHostInputFunction,
  type CallerInjectedBinding,
  type HostBridgeOptions,
  type RealmBridge
} from "./interp/host-bridge.js";
import {
  createLiveHostObject,
  setHostObjectPrototype,
  hostObjectPrototypeRoot,
  hostObjectGuestRoot,
  hostObjectMethodRoots,
  createGuestReference,
  exportHostCapability,
  importHostCapability,
  readGuestReference,
  readGuestCallback,
  registerGuestCallback,
  revokeGuestCallback,
  revokeHostObject,
  revokeGuestReference,
  type GuestReference,
  type HostObjectDefinition,
  type HostObject
} from "./interp/host-capabilities.js";
import {
  deepCopyFromSandbox,
  allocateProducedSandboxValue,
  cloneSandboxValue,
  isSandboxClosure,
  isSandboxPromise,
  measureSandboxData,
  reconcileCompiledValues,
  type SandboxPromise,
  type SandboxClosure,
  type SandboxCallContext,
  type SandboxValue
} from "./interp/values.js";
import {
  getExtensionSetup,
  readDataRecord,
  readStringList,
  type CallbackOptions,
  type CallbackInvocation,
  type ExtensionContext,
  type ExtensionExports,
  type HostOperation,
  type SafeJSExtension
} from "./extensions.js";
import {SourceModuleGraph, type SourceResolver} from "./modules/source-graph.js";
import { attachSourceLoader, createImmutableEmptyModuleEnvironment, createModuleEnvironment, resolveModuleImports, type ModuleRegistry } from "./modules/registry.js";
import {dynamicCompilations, type DynamicCompilationProgress} from "./parse/dynamic-compilation.js";
import { parseExecutableModule } from "./parse/parser.js";
import { createEvalSource, registerModuleSource } from "./parse/dynamic-source.js";
import { createReplayableRandom } from "./random.js";
import { hashSource } from "./parse/hash.js";
import { describeThrownValue } from "./error/shape.js";
import { encodeReplayData } from "./snapshot/replay-data.js";
import {attachDumpController, type DumpOptions} from "./snapshot/dump.js";
import {serializeSafeJSSnapshot, EXECUTION_SEMANTICS} from "./snapshot/dump-format.js";
import {SnapshotNotReadyError} from "./snapshot/not-ready.js";
import {createSnapshotScheduler, type SnapshotScheduler} from "./snapshot/scheduler.js";
import {restore as validateSnapshot, type SafeJSSnapshot} from "./restore.js";
import {restore as restoreExecution} from "./snapshot/restore.js";
import type {SerializedSnapshot} from "./snapshot/serialize.js";
import type { ConsoleSink } from "./interp/globals/console-json.js";
import type { RunClock, RunOptions, RunResult, RunPromise } from "./run.js";

const retainedArrayPrototype = Array.prototype;
const nativeRetainedArrayPrototype = Object.setPrototypeOf;
const nativeRetainedArrayAppend = Function.prototype.call.bind(Array.prototype.push) as (
  values: SandboxValue[],
  value: SandboxValue
) => number;

export type RealmLimits = {
  extensions?: number;
  hostObjects?: number;
  callbacks?: number;
  guestReferences?: number;
  cleanups?: number;
  nestedEvaluations?: number;
};
export type RealmOptions = {
  snapshot?: SafeJSSnapshot;
  stringCompilation?: "allow" | "deny";
  classicScripts?: boolean;
  classicScriptErrors?: "fatal" | "report";
  callbackScheduling?: "after-prefix";
  sourceResolver?: SourceResolver;
  /** Elapsed host-time limit per dynamic import; expiry revokes the whole realm. */
  sourceImportTimeoutMs?: number;
  clock?: RunClock;
  bindings?: Record<string, CallerInjectedBinding>;
  hostInputIdentity?: HostInputIdentity;
  hostCallResumeProvider?: RunOptions["hostCallResumeProvider"];
  modules?: ModuleRegistry;
  extensions?: readonly SafeJSExtension[];
  builtinOverrides?: { console?: string };
  grants?: readonly string[];
  budget?: Budget;
  signal?: AbortSignal;
  sink?: ConsoleSink;
  randomSeed?: number;
  limits?: RealmLimits;
};
export type RealmResult =
  | (Omit<Extract<InterpreterResult, { ok: true }>, "snapshot" | "returnValue"> & {
      returnValue?: unknown;
    })
  | (Omit<Extract<InterpreterResult, { ok: false }>, "snapshot"> & { recoverable?: true });
export type SafeJSRealm = ExecutionControl & {
  readonly stringCompilation: "allow" | "deny";
  readonly classicScriptErrors: "fatal" | "report";
  readonly supportsDiscardResult: true;
  readonly sourceImportTimeoutMs?: number;
  readonly extensions: readonly SafeJSExtension["manifest"][];
  evaluate(source: string, options?: { filename?: string; sourceType?: "module"; discardResult?: boolean }): Promise<RealmResult>;
  startCallback(callback: unknown, options?: CallbackOptions): CallbackInvocation;
  invokeCallback(callback: unknown, options?: CallbackOptions): Promise<unknown>;
  releaseCallback(callback: unknown): void;
  releaseGuestReference(reference: unknown): void;
  sourceModuleStatus(): ReturnType<SourceModuleGraph["sourceModuleStatus"]>;
  close(): Promise<void>;
};

type SourcePreparation = {source: string; filename: string; compilation: DynamicCompilationProgress};

type HostPhase = {
  active: boolean;
  extension?: SafeJSExtension;
  evaluating: boolean;
  pending: Set<Promise<void>>;
  failure?: { reason: unknown };
  nested?: import("./interp/host-call-state.js").HostCallInvocation["nested"];
  nestedIndex: number;
};
type Callback = (...args: readonly unknown[]) => Promise<unknown>;

const freezeSourceReference = Object.freeze;

class RealmState {
  readonly budget: Budget;
  readonly lease: ReturnType<Budget["acquireCompileOwner"]>;
  readonly compilation: CompileScope;
  readonly random: ReturnType<typeof createReplayableRandom>;
  readonly controller = new AbortController();
  readonly phase = new AsyncLocalStorage<HostPhase>();
  readonly queue: SandboxJobQueue;
  readonly tracker = createSandboxPromiseRejectionTracker();
  readonly bridge: RealmBridge;
  readonly limits: Required<RealmLimits>;
  readonly extensions: readonly SafeJSExtension[];
  readonly consoleExtension?: string;
  readonly cleanups: Array<() => void | Promise<void>> = [];
  readonly referenceReleases = new Set<() => void>();
  readonly resources: RunResources;
  readonly callbacks = new Map<Callback, SandboxClosure>();
  readonly callbackJournals = new WeakMap<Callback, {callbacks: HostCallbacks; id: number}>();
  readonly pendingCallbacks = new Set<{ closure: SandboxClosure; prefixComplete: boolean; continuation?: SandboxPromise; promise?: Promise<unknown>; evaluation?: Promise<unknown> }>();
  readonly pendingWork = new Set<Promise<unknown>>();
  releaseReconciliation?: () => void;
  readonly callbackCache = new WeakMap<SandboxClosure, Callback>();
  readonly queuedCallbackCache = new WeakMap<SandboxClosure, Callback>();
  readonly queuedCallbacks = new WeakSet<Callback>();
  readonly hostObjects = new Set<HostObject>();
  readonly guestReferences = new Map<GuestReference, [SandboxValue]>();
  readonly liveReferences = new WeakMap<object, GuestReference>();
  readonly sharedReferences = new WeakMap<object, {reference: WeakRef<GuestReference>; identity?: string}>();
  readonly guestReferenceJournals = new WeakMap<GuestReference, HostCallbacks>();
  readonly retainedOperations = new WeakMap<
    HostOperation,
    { from: number; extension: SafeJSExtension }
  >();
  readonly nestedOperations = new WeakMap<HostOperation, SafeJSExtension>();
  readonly callbackOperations = new WeakMap<HostOperation, SafeJSExtension>();
  readonly convertedModules = new Map<string, Record<string, SandboxValue>>();
  readonly nativeConversions = { seen: new WeakMap<object, SandboxValue>() };
  readonly modules: Record<string, Record<string, CallerInjectedBinding>>;
  readonly globals: Record<string, CallerInjectedBinding>;
  builtinBindings: Record<string, SandboxValue>;
  hostCalls?: HostCallJournal;
  scope?: Scope;
  sourceGraph?: SourceModuleGraph;
  sourceModuleHash?: string;
  restoration?: Promise<InterpreterResult | void>;
  active?: Promise<unknown>;
  sourceRejectionOwner?: object;
  readonly callbackRejectionOwners = new Map<object, {completion: SandboxPromise; work?: Promise<unknown>}>();
  execution?: SandboxPromise;
  entryPointArgs?: SandboxValue[];
  inputBindingNames?: string[];
  initialInput?: HostInputProgress;
  sourcePreparation?: SourcePreparation;
  preparationRestored = false;
  snapshotScheduler?: SnapshotScheduler<SafeJSSnapshot>;
  pendingCheckpoint?: Promise<void>;
  evaluatingModule = false;
  disposal?: Promise<void>;
  closed = false;
  initialized = false;
  private restoringSnapshot = false;
  nestedDepth = 0;
  failure?: { reason: unknown };

  constructor(readonly options: RealmOptions, queue = new SandboxJobQueue(), readonly source?: string, readonly sourceType?: "module") {
    if (options.classicScripts !== undefined && typeof options.classicScripts !== "boolean")
      throw new TypeError("Realm classicScripts must be a boolean.");
    this.queue = queue;
    queue.onFailureCheckpoint = this.captureFailureSnapshot;
    const limitInput = readDataRecord(options.limits ?? {}, "Realm limits");
    this.limits = {
      extensions: Infinity,
      hostObjects: Infinity,
      callbacks: Infinity,
      guestReferences: Infinity,
      cleanups: Infinity,
      nestedEvaluations: Infinity
    };
    for (const [name, value] of Object.entries(limitInput)) {
      if (!Object.hasOwn(this.limits, name) || (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || Number(value) < 1)))
        throw new TypeError("Realm limits must be positive safe integers or Infinity with supported names.");
      if (value !== undefined) this.limits[name as keyof RealmLimits] = Number(value);
    }
    if (
      options.extensions !== undefined &&
      (!Array.isArray(options.extensions) || types.isProxy(options.extensions))
    )
      throw new TypeError("Extensions must be a registration array.");
    const registrations = options.extensions ?? [];
    const extensions: SafeJSExtension[] = [];
    if (registrations.length > this.limits.extensions)
      throw new RangeError("Realm extension limit exceeded.");
    for (let index = 0; index < registrations.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(registrations, String(index));
      if (descriptor === undefined || !("value" in descriptor))
        throw new TypeError("Extension registrations require data properties, not accessors.");
      extensions.push(descriptor.value);
    }
    if (Reflect.ownKeys(registrations).length !== extensions.length + 1)
      throw new TypeError("Extension registrations have unsupported fields.");
    this.extensions = Object.freeze(extensions);
    if (this.extensions.length > this.limits.extensions)
      throw new RangeError("Realm extension limit exceeded.");
    const inputs = options.bindings ?? {};
    if (typeof inputs !== "object" || inputs === null || types.isProxy(inputs) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(inputs)))
      throw new TypeError("Realm bindings must be a plain record.");
    const descriptors = Object.getOwnPropertyDescriptors(inputs);
    const keys = Reflect.ownKeys(descriptors);
    if (keys.length > 4096) throw new RangeError("Realm bindings has too many fields.");
    this.globals = Object.create(null) as Record<string, CallerInjectedBinding>;
    for (const key of keys) {
      if (typeof key !== "string") throw new TypeError("Realm bindings require string keys.");
      Object.defineProperty(this.globals, key, {...descriptors[key], enumerable: true, configurable: true,
        ...("value" in descriptors[key] ? {writable: true} : {})});
    }
    if (options.classicScripts && ["this", "globalThis"].some(name => Object.hasOwn(this.globals, name)))
      throw new TypeError("Classic Script receiver bindings cannot be replaced.");
    this.modules = readModules(options.snapshot === undefined || options.modules === undefined ? options.modules
      : projectHeapModuleInputs(options.modules, options.snapshot.heap as SerializedSnapshot["heap"]));
    const grants = new Set(readStringList(options.grants ?? [], "Realm grants"));
    for (const extension of this.extensions) getExtensionSetup(extension);
    const overrides = readDataRecord(options.builtinOverrides === undefined ? {} : options.builtinOverrides, "Builtin overrides");
    for (const [name, extensionName] of Object.entries(overrides)) {
      if (name !== "console" || typeof extensionName !== "string" || extensionName.length === 0 || extensionName.length > 256)
        throw new TypeError("Builtin overrides only supports console with a nonempty extension name.");
      if (!this.extensions.some(extension => extension.manifest.name === extensionName && extension.manifest.globals?.includes(name)))
        throw new TypeError("Console override requires a registered extension declaring console.");
      this.consoleExtension = extensionName;
    }
    this.budget = options.budget ?? new Budget();
    this.lease = this.budget.acquireRealmOwner();
    this.compilation = new CompileScope(this.lease.owner);
    this.random = createReplayableRandom({seed: options.randomSeed, snapshot: options.snapshot});
    this.bridge = {
      owner: this,
      inputPromises: new WeakMap(),
      assertActive: this.assertOpen,
      wrapCallback: this.wrapCallback,
      captureArguments: this.captureArguments,
      invoke: this.invokeHost,
      awaitResult: (operation) => this.nestedOperations.has(operation)
    };
    this.resources = {
      signal: this.controller.signal,
      promiseTracker: this.tracker,
      referenceReleases: this.referenceReleases,
      identifyHostReference: value => {
        const shared = this.sharedReferences.get(value);
        const reference = this.liveReferences.get(value) ?? shared?.reference.deref();
        if (reference === undefined && shared === undefined) return undefined;
        if (shared?.identity !== undefined) return shared.identity;
        if (reference === undefined) throw new TypeError("Released shared storage requires a saved hostInputIdentity.");
        const identity = this.options.hostInputIdentity?.id(reference);
        if (typeof identity !== "string" || identity.length === 0)
          throw new TypeError("Live references require a nonempty hostInputIdentity.");
        if (shared !== undefined) shared.identity = identity;
        return identity;
      },
      add: this.onCleanup,
      reportError: reason => this.poison(reason)
    };
    try {
      if (options.snapshot === undefined)
        this.hostCalls = new HostCallJournal(hashSource(this.source ?? "", undefined, true, this.sourceType), [],
          options.hostCallResumeProvider, undefined, this.budget, this.lease.owner);
      this.builtinBindings = options.snapshot === undefined ? createBuiltinBindings({
        budget: this.budget,
        compileOwner: this.lease.owner,
        hostCalls: this.hostCalls,
        sink: options.sink,
        clock: options.clock,
        random: this.random.next
      }) : {};
      const names = new Set<string>();
      const globals = new Set([
        ...Object.keys(this.builtinBindings).filter(name => name !== "console" || this.consoleExtension === undefined),
        ...Object.keys(this.globals)
      ]);
      const modules = new Map(
        Object.entries(this.modules).map(([name, exports]) => [name, new Set(Object.keys(exports))])
      );
      for (const extension of this.extensions) {
        const manifest = extension.manifest;
        if (options.classicScripts && manifest.globals?.some(name => name === "this" || name === "globalThis"))
          throw new TypeError("Classic Script receiver bindings cannot be replaced.");
        if (names.has(manifest.name))
          throw new TypeError(`Duplicate extension '${manifest.name}'.`);
        names.add(manifest.name);
        for (const capability of manifest.capabilities ?? []) {
          if (!grants.has(capability))
            throw new TypeError(`Missing grant '${capability}' for extension '${manifest.name}'.`);
        }
        for (const name of manifest.globals ?? []) {
          if (name === "console" && this.consoleExtension !== undefined && manifest.name !== this.consoleExtension)
            throw new TypeError(`Conflicting global 'console': replacement is authorized only for '${this.consoleExtension}'.`);
          if (globals.has(name)) throw new TypeError(`Conflicting global '${name}'.`);
          globals.add(name);
        }
        for (const [name, exports] of Object.entries(manifest.modules ?? {})) {
          const occupied = modules.get(name) ?? new Set<string>();
          for (const key of exports) {
            if (occupied.has(key)) throw new TypeError(`Conflicting export '${name}.${key}'.`);
            occupied.add(key);
          }
          modules.set(name, occupied);
        }
      }
      this.controller.signal.addEventListener("abort", () => this.queue.interrupt(this.controller.signal.reason), { once: true });
      options.signal?.addEventListener("abort", this.abort, { once: true });
      if (options.signal?.aborted) this.abort();
      this.budget.setRetainedValues(this, this.retainedRoots);
      this.tracker.onFatalRejection((error) => this.poison(error));
    } catch (error) {
      this.hostCalls?.dispose();
      releaseObjectPrototype(this.budget);
      this.compilation.dispose();
      this.lease.release();
      throw error;
    }
  }

  bridgeOptions = (): HostBridgeOptions => ({
    resources: this.resources,
    hostInputIdentity: this.options.hostInputIdentity,
    budget: this.budget,
    compileOwner: this.lease.owner,
    signal: this.controller.signal,
    realm: this.bridge,
    prepareInputPromise: this.bridge.prepareInputPromise,
    ...(this.source === undefined ? {} : {hostCalls: this.hostCalls})
  });

  retainedRoots = (): SandboxValue[] => {
    // Capture the complete ordered snapshot before accounting visits callbacks.
    // Pinned own-slot writes avoid later Array hooks and inherited index setters.
    const roots: SandboxValue[] = nativeRetainedArrayPrototype([], null);
    for (const object of this.hostObjects) {
      const root = hostObjectGuestRoot(object);
      if (root !== undefined) nativeRetainedArrayAppend(roots, root);
      const prototype = hostObjectPrototypeRoot(object);
      if (prototype !== undefined) nativeRetainedArrayAppend(roots, prototype);
      for (const method of hostObjectMethodRoots(object)) nativeRetainedArrayAppend(roots, method);
    }
    if (this.execution !== undefined) nativeRetainedArrayAppend(roots, this.execution);
    if (this.entryPointArgs !== undefined) nativeRetainedArrayAppend(roots, this.entryPointArgs);
    if (this.inputBindingNames !== undefined) nativeRetainedArrayAppend(roots, this.inputBindingNames);
    for (const promise of this.tracker.snapshot()) nativeRetainedArrayAppend(roots, promise);
    for (const {completion} of this.callbackRejectionOwners.values()) nativeRetainedArrayAppend(roots, completion);
    for (const closure of this.callbacks.values()) nativeRetainedArrayAppend(roots, closure);
    for (const pending of this.pendingCallbacks) nativeRetainedArrayAppend(roots, pending.closure);
    for (const reference of this.guestReferences.values()) nativeRetainedArrayAppend(roots, reference);
    return nativeRetainedArrayPrototype(roots, retainedArrayPrototype);
  };

  captureArguments: RealmBridge["captureArguments"] = (operation, args, copy, journal) => {
    const queued = schedulesHostCallbacks(operation);
    const from = this.retainedOperations.get(operation)?.from ?? args.length;
    // Completed-call reconnection never exposes these temporary wrappers to the host.
    const owned = this.callbackOperations.has(operation) || journal?.record !== undefined &&
      (journal.record.lifecycle === "settled" || journal.record.lifecycle === "consumed")
      ? new Map<SandboxClosure, Callback>() : undefined;
    const captured: GuestReference[] = [];
    const rollback = () => {
      for (const reference of captured) {
        revokeGuestReference(reference, this);
        this.guestReferences.delete(reference);
      }
      for (const callback of owned?.values() ?? []) {
        revokeGuestCallback(callback, this);
        this.callbacks.delete(callback);
      }
    };
    try {
      // One copy preserves aliases within this call. Separate calls receive
      // separate revocation handles, even when they capture the same closure.
      const values = copy(args.slice(0, from), owned === undefined
        ? queued ? (closure, _owned, _queued, journal) => this.wrapCallback(closure, false, true, journal) : undefined
        : (closure, _owned, _queued, journal) => {
        let callback = owned.get(closure);
        if (callback === undefined) {
          callback = this.wrapCallback(closure, true, queued, journal);
          owned.set(closure, callback);
        }
        return callback;
      });
      for (const value of args.slice(from)) {
        this.checkCollection(
          this.guestReferences.size + 1,
          this.limits.guestReferences,
          "guest reference"
        );
        const root: [SandboxValue] = [value];
        const reference = createGuestReference(root, this, this.assertOpen);
        this.guestReferences.set(reference, root);
        if (journal !== undefined) this.guestReferenceJournals.set(reference, journal);
        captured.push(reference);
        values.push(reference);
      }
      if (captured.length > 0)
        this.budget.reconcileDataUsage(
          measureSandboxData([...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots(), ...this.budget.retainedValues()])
        );
      return { args: values, ...(captured.length === 0 ? {} : {retainedFrom: from}), rollback };
    } catch (error) {
      rollback();
      if (error instanceof SandboxError) this.poison(error);
      throw error;
    }
  };

  createArrayBufferReference = (buffer: ArrayBuffer | SharedArrayBuffer): GuestReference => {
    this.assertOpen();
    const shared = types.isSharedArrayBuffer(buffer);
    if (
      (shared ? Object.getPrototypeOf(buffer) !== SharedArrayBuffer.prototype
        : !isSandboxArrayBuffer(buffer) || arrayBufferDetached(buffer) || arrayBufferOptions(buffer) !== undefined) ||
      Reflect.ownKeys(buffer).length !== 0
    )
      throw new TypeError(
        "Live buffer references require a plain SharedArrayBuffer or fixed, attached ArrayBuffer without metadata.",
      );
    try {
      if (shared) receiveSharedArrayBufferStorage(buffer as SharedArrayBuffer, this.budget);
      else this.budget.allocateArrayLength(arrayBufferLength(buffer));
      const reference = this.retainGuestValue(buffer);
      if (!this.liveReferences.has(buffer)) this.liveReferences.set(buffer, reference);
      if (shared) {
        const block = sharedArrayBufferStorage(buffer as SharedArrayBuffer).block;
        if (!this.sharedReferences.has(block)) this.sharedReferences.set(block, {reference: new WeakRef(reference)});
      }
      return reference;
    } catch (error) {
      if (error instanceof SandboxError) this.poison(error);
      throw error;
    }
  };

  createHostConstructor: ExtensionContext["createHostConstructor"] = (name, construct, options) => {
    this.assertOpen();
    if (typeof name !== "string" || name.length === 0 || name.length > 1024)
      throw new TypeError("Host constructor names require 1 to 1024 code units.");
    if (typeof construct !== "function" || types.isProxy(construct) ||
        types.isAsyncFunction(construct) || types.isGeneratorFunction(construct))
      throw new TypeError("Host constructors require a synchronous non-proxy callback.");
    const definition = readDataRecord(options ?? {}, "Host constructor options");
    if (Object.keys(definition).some(key => !["parent", "hasInstance", "constants"].includes(key)))
      throw new TypeError("Unknown host constructor option.");
    const hasInstance = definition.hasInstance;
    if (hasInstance !== undefined && (typeof hasInstance !== "function" || types.isProxy(hasInstance) ||
        types.isAsyncFunction(hasInstance) || types.isGeneratorFunction(hasInstance)))
      throw new TypeError("Host instance checks require a synchronous non-proxy callback.");
    const constants = readDataRecord(definition.constants ?? {}, "Host constructor constants");
    for (const [key, value] of Object.entries(constants)) {
      if (["prototype", "constructor", "name", "length"].includes(key) || typeof value !== "number" || !Number.isFinite(value))
        throw new TypeError("Host constructor constants require unreserved names and finite numbers.");
    }
    const parent = definition.parent === undefined ? undefined : readGuestReference(definition.parent, this);
    try {
      this.budget.allocateString(name);
      for (const key of Object.keys(constants)) this.budget.allocateString(key);
      const constructor = wrapHostConstructor(name, construct, {...this.bridgeOptions(), hostCalls: undefined}, {
        parent,
        hasInstance: hasInstance as HostOperation | undefined,
        constants: constants as Record<string, number>
      });
      const reference = this.retainGuestValue(constructor);
      this.liveReferences.set(constructor, reference);
      return reference;
    } catch (error) {
      if (error instanceof SandboxError) this.poison(error);
      throw error;
    }
  };

  private retainGuestValue(value: SandboxValue): GuestReference {
    let reference: GuestReference | undefined;
    try {
      this.checkCollection(
        this.guestReferences.size + 1,
        this.limits.guestReferences,
        "guest reference",
      );
      const root: [SandboxValue] = [value];
      reference = createGuestReference(root, this, this.assertOpen);
      this.guestReferences.set(reference, root);
      this.budget.reconcileDataUsage(
        measureSandboxData([
          ...(this.scope?.retainedDataRoots() ?? []),
          ...this.retainedRoots(),
          ...this.budget.retainedValues(),
        ]),
      );
      return reference;
    } catch (error) {
      if (reference !== undefined) {
        revokeGuestReference(reference, this);
        this.guestReferences.delete(reference);
      }
      if (error instanceof SandboxError) this.poison(error);
      throw error;
    }
  }

  releaseGuestReference = (reference: unknown): void => {
    if (!this.guestReferences.has(reference as GuestReference)) readGuestReference(reference, this);
    const value = this.guestReferences.get(reference as GuestReference)?.[0];
    if (isSandboxSharedArrayBuffer(value) && this.liveReferences.has(value) && this.options.hostInputIdentity !== undefined)
      this.resources.identifyHostReference?.(sharedArrayBufferStorage(value).block);
    revokeGuestReference(reference as GuestReference, this);
    this.guestReferences.delete(reference as GuestReference);
    if (!this.closed && this.active === undefined)
      reconcileCompiledValues(
        this.budget,
        [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
        this.compilation
      );
  };

  assertOpen = (): void => {
    if (this.failure !== undefined) throw this.failure.reason;
    if (this.closed) throw new Error("SafeJS realm is closed; capabilities are revoked.");
    this.controller.signal.throwIfAborted();
  };

  abort = (): void => {
    this.poison(this.options.signal?.reason ?? new SandboxError("aborted"));
    if (this.active === undefined) void this.close().catch(() => undefined);
  };

  poison(reason: unknown): void {
    if (this.restoringSnapshot && this.options.snapshot !== undefined &&
        (reason instanceof SnapshotValidationError || isFatalSandboxError(reason)) && reason.code === "budgetExceeded") {
      try {
        this.failureSnapshot = JSON.parse(serializeSafeJSSnapshot(this.options.snapshot)) as SafeJSSnapshot;
        this.failureSnapshotError = undefined;
      } catch (reason) {this.failureSnapshotError = {reason};}
    } else this.captureFailureSnapshot();
    this.failure ??= { reason };
    this.controller.abort(reason);
    if (this.active === undefined)
      queueMicrotask(() => {
        void this.dispose().catch(() => undefined);
      });
  }

  trackWork<Result>(pending: Promise<Result>): Promise<Result> {
    this.pendingWork.add(pending);
    void pending.then(
      () => { this.pendingWork.delete(pending); },
      () => { this.pendingWork.delete(pending); }
    );
    return pending;
  }

  reconcileWhenIdle(): void {
    if (this.closed || this.active !== undefined || this.pendingCallbacks.size > 0) return;
    this.releaseReconciliation?.();
    this.releaseReconciliation = undefined;
    try {
      reconcileCompiledValues(
        this.budget,
        [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
        this.compilation
      );
    } catch (error) {
      this.poison(error);
      void this.dispose().catch(() => undefined);
      throw error;
    }
  }

  chargeWork = (units = 1): void => {
    this.assertOpen();
    if (!Number.isSafeInteger(units) || units < 0)
      throw new TypeError("Work charges must be non-negative safe integers.");
    try {
      for (let index = 0; index < units; index++) this.budget.visitNode();
    } catch (error) {
      this.poison(error);
      throw error;
    }
  };

  onCleanup = (cleanup: () => void | Promise<void>): (() => void) => {
    this.assertOpen();
    if (typeof cleanup !== "function") throw new TypeError("Cleanup must be a function.");
    this.checkCollection(this.cleanups.length + 1, this.limits.cleanups, "cleanup");
    // Each registration has its own identity even when callbacks are reused.
    const registration = () => cleanup();
    this.cleanups.push(registration);
    return () => {
      const index = this.cleanups.indexOf(registration);
      if (index !== -1) this.cleanups.splice(index,1);
    };
  };

  checkCollection(count: number, limit: number, name: string): void {
    this.assertOpen();
    try {
      this.budget.allocateCollectionEntries(count);
    } catch (error) {
      this.poison(error);
      throw error;
    }
    if (count > limit) throw new RangeError(`Realm ${name} limit exceeded.`);
  }

  invokeHost = (operation: HostOperation, call: () => unknown, nested?: import("./interp/host-call-state.js").HostCallInvocation["nested"]): unknown => {
    this.assertOpen();
    const phase: HostPhase = {
      active: true,
      extension: this.nestedOperations.get(operation),
      evaluating: false,
      pending: new Set(), nested, nestedIndex: 0
    };
    return this.phase.run(phase, () => {
      try {
        const result = call();
        if (types.isPromise(result) || phase.pending.size > 0 || phase.failure !== undefined) {
          return Promise.resolve(result)
            .then(
              async (value) => {
                await Promise.allSettled(phase.pending);
                if (phase.failure !== undefined) throw phase.failure.reason;
                this.assertOpen();
                return value;
              },
              async (error) => {
                if (error instanceof SandboxError || phase.pending.size > 0) this.poison(error);
                await Promise.allSettled(phase.pending);
                throw error;
              }
            )
            .finally(() => {
              phase.active = false;
            });
        }
        // Save a completed synchronous call before cancellation reaches the
        // next guest checkpoint. Throwing here discards its continuation.
        phase.active = false;
        return result;
      } catch (error) {
        phase.active = false;
        if (error instanceof SandboxError) this.poison(error);
        if (phase.pending.size > 0) {
          this.poison(error);
          return Promise.allSettled(phase.pending).then(() => {
            throw error;
          });
        }
        throw error;
      }
    });
  };

  importValue(value: unknown): SandboxValue {
    return copyHostValueToSandbox(
      value,
      [],
      this.bridgeOptions(),
      { seen: new WeakMap() },
      "<realm>"
    );
  }

  exportValue(value: SandboxValue, journal?: HostCallbacks, callbackIds?: number[]): unknown {
    return deepCopyFromSandbox(value, {
      compilation: this.compilation,
      wrapClosure: closure => this.wrapCallback(closure, false, false, journal, callbackIds === undefined ? undefined : {ids: callbackIds}),
      onSharedBuffer: journal?.journal?.registerSharedStorage.bind(journal.journal),
      unwrapHostObject: (object) => exportHostCapability(object, this)
    });
  }

  createHostObject = (definition: HostObjectDefinition): HostObject => {
    this.checkCollection(this.hostObjects.size + 1, this.limits.hostObjects, "host object");
    const object = createLiveHostObject(definition, {
      owner: this,
      identity: this.options.hostInputIdentity,
      assertActive: this.assertOpen,
      chargeWork: this.chargeWork,
      chargeGuestData: (units) => this.budget.chargeDataUsage(units),
      checkLength: (length) => this.budget.allocateArrayLength(length),
      checkString: (value) => { this.budget.allocateString(value); },
      checkTemporaryDataSize: (size) => {
        const temporary = {};
        try {
          this.budget.setRetainedDataUsage(temporary, size);
        } finally {
          this.budget.setRetainedDataUsage(temporary, 0);
        }
      },
      read: (operation, validate) => {
        const value = this.invokeHost(operation, operation);
        if (types.isPromise(value)) {
          void Promise.resolve(value).catch(() => undefined);
          throw new TypeError("Live property operations must be synchronous.");
        }
        return this.importValue(validate === undefined ? value : validate(value));
      },
      write: (operation, value) => {
        const result = this.invokeHost(operation, () => operation(this.exportValue(value)));
        if (types.isPromise(result)) {
          void Promise.resolve(result).catch(() => undefined);
          throw new TypeError("Live property setters must be synchronous.");
        }
      },
      method: (operation) => {
        const value = copyHostValueToSandbox(
          operation,
          [],
          this.bridgeOptions(),
          this.nativeConversions,
          "<host-method>"
        );
        if (!isSandboxClosure(value)) throw new TypeError("Invalid host method.");
        return value;
      }
    });
    this.hostObjects.add(object);
    try {
      this.budget.chargeDataUsage(1);
    } catch (error) {
      this.poison(error);
      throw error;
    }
    return object;
  };

  setHostObjectPrototype: ExtensionContext["setHostObjectPrototype"] = (value, prototype, assertActive) => {
    this.assertOpen();
    try {
      setHostObjectPrototype(value, prototype, this, assertActive);
      reconcileCompiledValues(this.budget,
        [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
        this.compilation);
    } catch (error) {
      if (error instanceof SandboxError) this.poison(error);
      throw error;
    }
  };

  wrapCallback = (closure: SandboxClosure, owned = false, queued = false, journal?: HostCallbacks, exports?: CallbackExports): Callback => {
    this.assertOpen();
    const cache = queued ? this.queuedCallbackCache : this.callbackCache;
    const restoredId = exports?.index === undefined ? undefined : exports.ids[exports.index++];
    if (exports?.index !== undefined && (restoredId === undefined || journal === undefined))
      throw new TypeError("Invalid exported callback identity.");
    const existing = restoredId === undefined
      ? journal?.seen.get(closure) ?? (owned || journal !== undefined ? undefined : cache.get(closure))
      : journal!.hostFunctions.get(restoredId);
    if (existing !== undefined && (restoredId !== undefined || this.callbacks.has(existing))) {
      if (restoredId !== undefined && journal!.sourceFunctions.get(restoredId) !== closure)
        throw new TypeError("Conflicting exported callback identity.");
      if (exports !== undefined && exports.index === undefined) exports.ids.push(this.callbackJournals.get(existing)!.id);
      return existing;
    }
    this.checkCollection(this.callbacks.size + 1, this.limits.callbacks, "callback");
    const invokeCallback = this.invokeCallback;
    const callback = function (this: unknown, ...args: readonly unknown[]) {
      return invokeCallback(callback, { args, thisValue: this });
    };
    this.callbacks.set(callback, closure);
    if (journal === undefined) {
      if (!owned) cache.set(closure, callback);
    } else {
      let id = restoredId ?? 1;
      if (restoredId === undefined) {
        for (const known of journal.sourceFunctions.keys()) id = Math.max(id, known + 1);
        if (exports !== undefined) for (const known of journal.record?.functions ?? []) id = Math.max(id, known + 1);
      }
      if (exports !== undefined && exports.index === undefined) exports.ids.push(id);
      journal.sourceFunctions.set(id, closure);
      journal.hostFunctions.set(id, callback);
      journal.seen.set(closure, callback);
      journal.proofFunctions.set(callback, closure);
      if (journal.record !== undefined)
        journal.journal?.registerCallbackFunction(journal.record, id, closure, callback);
      this.callbackJournals.set(callback, {callbacks: journal, id});
    }
    if (queued) this.queuedCallbacks.add(callback);
    registerGuestCallback(callback, {
      owner: this,
      closure,
      assertActive: () => {
        this.assertOpen();
        if (!this.callbacks.has(callback)) throw new TypeError("Guest callback is revoked.");
      }
    });
    try {
      this.budget.reconcileDataUsage(
        measureSandboxData([...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots(), ...this.budget.retainedValues()])
      );
    } catch (error) {
      this.poison(error);
      throw error;
    }
    return callback;
  };

  releaseCallback = (callback: unknown): void => {
    if (!this.callbacks.has(callback as Callback)) readGuestCallback(callback, this);
    revokeGuestCallback(callback as object, this);
    this.callbacks.delete(callback as Callback);
    if (!this.closed && this.active === undefined)
      reconcileCompiledValues(
        this.budget,
        [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
        this.compilation
      );
  };

  startCallback = (callback: unknown, options: CallbackOptions = {}): CallbackInvocation => {
    let complete!: () => void;
    let fail!: (reason: unknown) => void;
    const synchronous = new Promise<void>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    const result = this.executeCallback(callback, options, complete);
    void result.catch(fail);
    void synchronous.catch(() => undefined);
    return Object.freeze({ synchronous, result });
  };

  invokeCallback = this.executeCallback.bind(this);

  private async executeCallback(
    callback: unknown,
    options: CallbackOptions = {},
    completeSynchronous?: () => void
  ): Promise<unknown> {
    if (this.disposal === undefined && this.active === undefined && this.pendingCallbacks.size === 0 &&
        (this.closed || this.failure !== undefined) && this.options.callbackScheduling !== "after-prefix")
      await this.dispose();
    this.assertOpen();
    const closure = readGuestCallback(callback, this);
    this.checkCollection(this.pendingCallbacks.size + 1, this.limits.callbacks, "pending callback");
    const scheduled = this.options.callbackScheduling === "after-prefix" || this.queuedCallbacks.has(callback as Callback);
    const record: { closure: SandboxClosure; prefixComplete: boolean; continuation?: SandboxPromise; promise?: Promise<unknown>; evaluation?: Promise<unknown> } = {
      closure, prefixComplete: false
    };
    this.pendingCallbacks.add(record);
    if (scheduled) this.releaseReconciliation ??= this.budget.deferReconciliation();
    const rejectionOwner = scheduled ? this.tracker.startOperation() : undefined;
    const invoke = async () => {
      const withJob = captureJobContext();
      if (this.queuedCallbacks.has(callback as Callback)) {
        this.options.signal?.throwIfAborted();
        this.controller.signal.throwIfAborted();
      }
      this.assertOpen();
      readGuestCallback(callback, this);
      const leave = enterRunningState(closure);
      const leaveCall = this.budget.enterCall();
      try {
        const values = this.importValue([
          options.thisValue,
          [...(options.args ?? [])]
        ]) as SandboxValue[];
        const journal = this.callbackJournals.get(callback as Callback);
        const invokeGuest = async (token?: string) => {
          const index = token === undefined ? undefined : Number(token.slice(token.lastIndexOf("/") + 1)) - 1;
          const capture = (status: "fulfilled" | "rejected", value: SandboxValue) => {
            if (journal === undefined || index === undefined) return;
            const outcome: NonNullable<HostCallbacks["outcomes"][number]> = {status, value: cloneSandboxValue(value, {compilation: this.compilation})};
            journal.callbacks.outcomes[index] = outcome;
            return outcome;
          };
          let status: "fulfilled" | "rejected" = "fulfilled";
          let settled: SandboxValue;
          try {
            const value = await runCallTrampoline({callee: closure, args: values[1] as SandboxValue[], thisValue: values[0]}, (target, _hop, executionBudget) => {
              const callerContext: SandboxCallContext = {
                thisValue: target.thisValue,
                sourceReference: target.sourceReference,
                compilation: this.compilation,
                stack: [],
                getProperty: (object, key) => sandboxGetProperty(object, key, object, this.budget, bridge)
              };
              const bridge: SandboxCallContext = {
                ...callerContext,
                invokeClosure: (target, args, receiver, construct, newTarget) =>
                  invokeBuiltinClosure(target, args, this.budget, callerContext, receiver, construct, newTarget)
              };
              return guestProxyStates.has(target.callee)
                ? prepareGuestProxyCall(target.callee, target.args, this.budget, bridge, target.thisValue)
                : withJob(() => invokeRawClosure(target.callee, target.args, callerContext, false, executionBudget));
            }, this.budget);
            if (journal !== undefined && index !== undefined && isSandboxPromise(value)) {
              journal.callbacks.outcomes[index] = {pending: value};
              record.continuation = value;
              if (rejectionOwner !== undefined) this.callbackRejectionOwners.set(rejectionOwner, {completion: value});
            }
            const settlement = awaitSandboxValue(value, this.controller.signal, this.budget, undefined, record.continuation !== undefined);
            void settlement.catch(() => undefined);
            if (isSandboxPromise(value) && value.synchronousPrefix !== undefined)
              await value.synchronousPrefix;
            this.assertOpen();
            record.prefixComplete = true;
            completeSynchronous?.();
            settled = await withJob(() => suspendJob(settlement));
          } catch (error) {
            if (error instanceof SandboxError || this.controller.signal.aborted && error === this.controller.signal.reason) throw error;
            status = "rejected";
            settled = isCapturedException(error) ? createThrowCompletion(error, this.budget, []).value
              : coerceThrownValue(error, this.budget, []);
          }
          const outcome = capture(status, settled);
          const callbackIds: number[] = [];
          const exported = this.exportValue(settled, journal?.callbacks, journal === undefined ? undefined : callbackIds);
          if (outcome !== undefined && callbackIds.length > 0) outcome.callbackIds = callbackIds;
          if (status === "rejected") throw exported;
          return exported;
        };
        if (journal === undefined) return await invokeGuest();
        const args = values[1] as SandboxValue[];
        const hasReceiver = options.thisValue !== undefined;
        const next = journal.callbacks.nextReissuedInvocation;
        const restored = next === undefined ? undefined : journal.callbacks.restored[next];
        const pending = invokeJournaledCallback(journal.callbacks, journal.id,
          hasReceiver ? [values[0], ...args] : args, hasReceiver, invokeGuest);
        if (restored !== undefined) {
          const outcome = journal.callbacks.outcomes[next!];
          if (outcome !== undefined && "pending" in outcome) {
            record.continuation = outcome.pending;
            if (rejectionOwner !== undefined) this.callbackRejectionOwners.set(rejectionOwner, {completion: outcome.pending});
          }
          record.prefixComplete = true;
          completeSynchronous?.();
        }
        return await (restored === undefined ? pending : suspendJob(pending));
      } finally {
        leaveCall();
        leave();
      }
    };
    try {
      const active = this.active !== undefined || (scheduled && this.phase.getStore()?.active === true);
      const execute = () => this.tracker.withOperation(rejectionOwner, () =>
        withSandboxPromiseRejectionTracker(this.tracker, () =>
          runResources.run(this.resources, () =>
            withCancellationSignal(this.controller.signal, () =>
              !this.queuedCallbacks.has(callback as Callback) && active && this.phase.getStore()?.active && this.phase.getStore()?.nested === undefined
                ? runAsyncPrefix(invoke, completeSynchronous === undefined && this.phase.getStore()?.extension !== undefined)
                : this.queue.run(invoke)
            )
          )
        )
      );
      const pending = scheduled && this.sourceGraph !== undefined
        ? this.sourceGraph.withoutImportGroup(execute) : execute();
      record.promise = scheduled ? this.trackWork(pending) : active ? pending : this.perform(() => pending);
      if (!scheduled && !active) record.evaluation = this.active;
      const result = await record.promise;
      if (scheduled) {
        await this.checkUnhandledRejection(rejectionOwner);
        this.assertOpen();
      }
      return result;
    } catch (error) {
      if (scheduled || error instanceof SandboxError) this.poison(error);
      if (scheduled) void this.dispose().catch(() => undefined);
      throw error;
    } finally {
      this.tracker.finishOperation(rejectionOwner);
      if (rejectionOwner !== undefined) this.callbackRejectionOwners.delete(rejectionOwner);
      this.pendingCallbacks.delete(record);
      this.checkpoint();
      if (scheduled) this.reconcileWhenIdle();
      else if (!this.closed && this.active === undefined)
        reconcileCompiledValues(
          this.budget,
          [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
          this.compilation
        );
    }
  }

  initialize(entryInputs?: readonly unknown[]): void {
    if (this.initialized) return;
    this.assertOpen();
    let snapshot = this.options.snapshot === undefined || this.preparationRestored ? undefined
      : validateSnapshot(this.options.snapshot, {source: this.source ?? ""}, this.lease.owner);
    if (snapshot?.sourcePreparation !== undefined && snapshot.rootScope === undefined && snapshot.execution === undefined) {
      const restored = restoreExecution({sourceHash: snapshot.sourceHash, currentAstNodeId: 0,
        scopeChain: [{id: "root", bindings: {sourcePreparation: snapshot.sourcePreparation as import("./snapshot/serialize.js").SerializedSnapshotValue}}],
        heap: snapshot.heap as SerializedSnapshot["heap"], callStack: [], pendingPromises: [], moduleBindings: {}
      }, {source: this.source ?? "", budget: this.budget}, this.lease.owner);
      this.restoreSourcePreparation(restored.currentScope);
      this.hostCalls = new HostCallJournal(hashSource(this.source ?? "", undefined, true, this.sourceType), [],
        this.options.hostCallResumeProvider, undefined, this.budget, this.lease.owner);
      this.builtinBindings = restored.builtinBindings ?? createBuiltinBindings({budget: this.budget,
        compileOwner: this.lease.owner, hostCalls: this.hostCalls, sink: this.options.sink, clock: this.options.clock, random: this.random.next});
      this.preparationRestored = true;
      const preparation = this.sourcePreparation!;
      this.restoration = this.evaluateRaw(preparation.source, preparation.filename, false, undefined,
        this.options.classicScriptErrors === "report", undefined, true);
      this.trackWork(this.restoration);
      void this.restoration.catch(reason => this.poison(reason));
      return;
    }
    this.initialized = true;
    this.restoringSnapshot = this.options.snapshot !== undefined;
    for (const extension of this.extensions) {
      const context: ExtensionContext = Object.freeze({
        signal: this.controller.signal,
        // Detachment is internal, not an extension capability.
        onCleanup: cleanup => { this.onCleanup(cleanup); },
        chargeWork: this.chargeWork,
        createHostObject: this.createHostObject,
        setHostObjectPrototype: this.setHostObjectPrototype,
        createHostConstructor: this.createHostConstructor,
        createArrayBufferReference: buffer => {
          this.assertOpen();
          if (!extension.manifest.capabilities?.includes("array-buffer:share"))
            throw new TypeError("Live buffers require the array-buffer:share grant.");
          return this.createArrayBufferReference(buffer);
        },
        startCallback: this.startCallback,
        invokeCallback: this.invokeCallback,
        releaseCallback: this.releaseCallback,
        releaseGuestReference: this.releaseGuestReference,
        retainCallbackArguments: <Operation extends HostOperation>(operation: Operation): Operation => {
          this.assertOpen();
          if (!extension.manifest.capabilities?.includes("guest:retain"))
            throw new TypeError("Retaining callbacks requires the guest:retain grant.");
          if (typeof operation !== "function")
            throw new TypeError("Retained callback operation must be a function.");
          if (this.scope !== undefined)
            throw new TypeError("Retained callback operations must be registered during setup.");
          const owner = this.callbackOperations.get(operation);
          if (owner !== undefined && owner !== extension)
            throw new TypeError("Retained callback operation already belongs to another extension.");
          this.callbackOperations.set(operation, extension);
          return operation;
        },
        retainGuestArguments: <Operation extends HostOperation>(
          operation: Operation,
          from: number
        ): Operation => {
          this.assertOpen();
          if (!extension.manifest.capabilities?.includes("guest:retain"))
            throw new TypeError("Retaining arguments requires the guest:retain grant.");
          if (typeof operation !== "function")
            throw new TypeError("Retained operation must be a function.");
          if (!Number.isSafeInteger(from) || from < 0)
            throw new TypeError("Argument index must be a non-negative safe integer.");
          if (this.scope !== undefined)
            throw new TypeError("Retained operations must be registered during setup.");
          const previous = this.retainedOperations.get(operation);
          if (
            previous !== undefined &&
            (previous.extension !== extension || previous.from !== from)
          )
            throw new TypeError("Conflicting retained operation declaration.");
          this.retainedOperations.set(operation, { extension, from });
          return operation;
        },
        nestedOperation: <Operation extends HostOperation>(operation: Operation): Operation => {
          this.assertOpen();
          if (!extension.manifest.capabilities?.includes("source:nested"))
            throw new TypeError("Nested source requires the source:nested grant.");
          if (typeof operation !== "function")
            throw new TypeError("Nested operation must be a function.");
          if (this.scope !== undefined)
            throw new TypeError("Nested operations must be registered during setup.");
          const owner = this.nestedOperations.get(operation);
          if (owner !== undefined && owner !== extension)
            throw new TypeError("Nested operation already belongs to another extension.");
          this.nestedOperations.set(operation, extension);
          return operation;
        },
        evaluateNested: (source) => {
          const phase = this.phase.getStore();
          if (
            !extension.manifest.capabilities?.includes("source:nested") ||
            !phase?.active ||
            phase.extension !== extension ||
            phase.evaluating
          ) {
            const error = new SandboxError("reentry");
            this.poison(error);
            const rejected = Promise.reject<void>(error);
            void rejected.catch(() => undefined);
            return rejected;
          }
          const pending = this.evaluateNested(source, extension);
          phase.pending.add(pending);
          void pending.then(
            () => {
              phase.pending.delete(pending);
            },
            (reason) => {
              phase.pending.delete(pending);
              phase.failure ??= { reason };
            }
          );
          return pending;
        }
      });
      const output = getExtensionSetup(extension)(context);
      if (types.isPromise(output)) {
        void Promise.resolve(output).catch(() => undefined);
        throw new TypeError("Extension setup must be synchronous.");
      }
      const exports = readDataRecord(output, "Extension exports");
      if (Object.keys(exports).some((key) => key !== "globals" && key !== "modules"))
        throw new TypeError("Unknown extension export field.");
      const globals = readDataRecord(
        exports.globals ?? {},
        "Extension globals"
      ) as ExtensionExports["globals"] & {};
      const modules = readModules(exports.modules as ModuleRegistry | undefined);
      assertNames(Object.keys(globals), extension.manifest.globals ?? [], "global");
      if (extension.manifest.name === this.consoleExtension && !this.hostObjects.has(globals.console as HostObject))
        throw new TypeError("Console replacement must be a host object created in this realm.");
      assertNames(Object.keys(modules), Object.keys(extension.manifest.modules ?? {}), "module");
      for (const [name, values] of Object.entries(modules)) {
        assertNames(Object.keys(values), extension.manifest.modules?.[name] ?? [], "module export");
        this.modules[name] ??= Object.create(null) as Record<string, CallerInjectedBinding>;
        Object.assign(this.modules[name], values);
      }
      Object.assign(this.globals, globals);
    }
    this.hostCalls ??= new HostCallJournal(hashSource(this.source ?? "", undefined, true, this.sourceType), [], this.options.hostCallResumeProvider, snapshot?.replay, this.budget, this.lease.owner);
    this.bridge.hostCalls = this.hostCalls;
    this.hostCalls.resumeExecution();
    const inputReference = snapshot?.execution as {id?: number} | undefined;
    const heap = snapshot?.heap as SerializedSnapshot["heap"];
    const inputFrame = heap?.[String(inputReference?.id)];
    if (inputFrame?.kind === "host-input") {
      for (const id of this.hostCalls.inputPromiseOrder()) createInputPromiseBinding(undefined, id, {...this.bridgeOptions(), hostCalls: this.hostCalls});
      const objects = new Map<string, object | symbol>();
      for (const [native, guest] of inputFrame.copies) {
        const closure = typeof guest === "object" && guest !== null && "kind" in guest && guest.kind === "ref" ? heap![String(guest.id)] : undefined;
        if (closure?.kind !== "host-function") continue;
        if (!("id" in native)) throw new TypeError("Missing host function identity.");
        reconnectHostInputFunction(resolveHostInputIdentity(native.id, this.options.hostInputIdentity, objects), closure.capability, this.bridgeOptions());
      }
      const restored = restoreExecution({sourceHash: snapshot!.sourceHash, currentAstNodeId: 0,
        ...(this.sourceType === undefined ? {} : {sourceType: this.sourceType}),
        scopeChain: [{id: "root", bindings: {execution: snapshot!.execution as import("./snapshot/serialize.js").SerializedSnapshotValue,
          ...(snapshot!.sourcePreparation === undefined ? {} : {sourcePreparation: snapshot!.sourcePreparation as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot!.entryPointArgs === undefined ? {} : {entryPointArgs: snapshot!.entryPointArgs as import("./snapshot/serialize.js").SerializedSnapshotValue})}}],
        heap, callStack: [], pendingPromises: [], moduleBindings: {}
      }, {...this.bridgeOptions(), source: this.source ?? "", moduleOptions: {hostInputIdentity: this.options.hostInputIdentity}, globals: {sink: this.options.sink, random: this.random.next, clock: this.options.clock}}, this.lease.owner);
      this.restoreSourcePreparation(restored.currentScope);
      const args = restored.currentScope.lookup("entryPointArgs");
      if (args.found) {
        if (!Array.isArray(args.value)) throw new TypeError("Invalid saved entry-point arguments.");
        this.entryPointArgs = args.value;
      }
      const input = restored.currentScope.lookup("execution");
      if (!input.found || !hostInputStates.has(input.value as object)) throw new TypeError("Missing host input frame.");
      this.initialInput = input.value as unknown as HostInputProgress;
      hostInputStates.get(this.initialInput)!.objects = new Map([...hostInputStates.get(this.initialInput)!.objects ?? [], ...objects]);
      this.builtinBindings = restored.builtinBindings ?? createBuiltinBindings({budget: this.budget,
        compileOwner: this.lease.owner, hostCalls: this.hostCalls, sink: this.options.sink, clock: this.options.clock, random: this.random.next});
      snapshot = undefined;
      this.restoringSnapshot = false;
    }
    if (this.initialInput?.section === "entry") this.copyEntryPointArgs();
    if (snapshot === undefined && this.initialInput === undefined) {
      this.initialInput = {index: 0, copied: {}, frames: [], copies: []};
      hostInputStates.set(this.initialInput, {seen: new Map(), identity: this.options.hostInputIdentity});
    }
    if (snapshot !== undefined && Array.isArray(snapshot.inputBindingNames)) {
      const capabilities = new Set<string>();
      for (const node of Object.values(heap ?? {})) {
        if (node.kind !== "host-function" || !node.capability.startsWith("host:")) continue;
        const path: unknown = JSON.parse(node.capability.slice("host:".length));
        if (Array.isArray(path) && path[0] === "<bindings>" && typeof path[1] === "string") capabilities.add(path[1]);
      }
      // Do not invoke completed data getters. Supplied data properties still
      // participate in the existing restored-binding compatibility checks.
      for (const name of snapshot.inputBindingNames) {
        if (typeof name !== "string" || capabilities.has(name)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(this.globals, name);
        if (descriptor !== undefined && !("value" in descriptor)) Reflect.deleteProperty(this.globals, name);
      }
    }
    const promiseReplacements = new WeakMap<SandboxPromise, SandboxPromise>();
    const inputOptions = {...this.bridgeOptions(), hostCalls: this.hostCalls, promiseReplacements};
    this.bridge.prepareInputPromise = (create, id) => {
      // Before heap restoration only callable bindings need registration.
      if (snapshot !== undefined && this.scope === undefined) return undefined;
      const saved = snapshot === undefined ? undefined
        : this.hostCalls!.records.find(record => record.moduleId === "<inputs>" && record.operation === id);
      if (saved !== undefined) return this.hostCalls!.resolvePromise(`${saved.id}/promise`);
      if (snapshot !== undefined) {
        const path = JSON.parse(id) as string[];
        if (path[0] === "bindings" && this.scope!.lookup(path[1]!).found) {
          if (path.length === 2) throw new TypeError(`Conflicting restored binding '${path[1]}'.`);
          return undefined;
        }
      }
      const promise = create();
      const existing = promiseReplacements.get(promise);
      if (existing !== undefined) return existing;
      const prepared = createInputPromiseBinding(promise, id, inputOptions).call([]) as SandboxPromise;
      this.hostCalls!.registerInputPromise(prepared);
      promiseReplacements.set(promise, prepared);
      return prepared;
    };
    const bindings = snapshot === undefined ? wrapCallerInjectedBindings(this.globals, this.bridgeOptions(), this.initialInput, this.options.hostInputIdentity) : undefined;
    if (bindings !== undefined) this.initialInput = undefined;
    if (bindings !== undefined && Object.keys(bindings).length > 0) this.inputBindingNames = Object.keys(bindings);
    if (snapshot !== undefined) {
      for (const id of this.hostCalls.inputPromiseOrder()) createInputPromiseBinding(undefined, id, inputOptions);
    }
    if (snapshot === undefined) {
      this.scope = new Scope(this.builtinBindings, undefined, undefined, { chargeData: false }).child(
        bindings!,
        this.options.classicScripts ? { globalEnvironment: true } : { functionBoundary: true }
      );
      if (this.options.classicScripts)
        this.scope.declare("this", "const", getRealmGlobalObject(this.budget));
      if (this.options.stringCompilation === "deny") denyGuestStringCompilation(this.scope);
    }
    if (snapshot !== undefined) {
      this.bridge.inputPromises = new WeakMap();
      wrapCallerInjectedBindings(this.globals, this.bridgeOptions());
      const restored = restoreExecution({sourceHash: snapshot.sourceHash, currentAstNodeId: 0,
        ...(this.sourceType === undefined ? {} : {sourceType: this.sourceType}),
        rootScope: snapshot.rootScope as SerializedSnapshot["rootScope"],
        scopeChain: [{id: "root", bindings: {
          ...(snapshot.hostObjects === undefined ? {} : {hostObjects: snapshot.hostObjects as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.pendingHostCalls === undefined ? {} : {pendingHostCalls: snapshot.pendingHostCalls as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.execution === undefined ? {} : {execution: snapshot.execution as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.sourcePreparation === undefined ? {} : {sourcePreparation: snapshot.sourcePreparation as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.entryPointArgs === undefined ? {} : {entryPointArgs: snapshot.entryPointArgs as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.rejectionOperations === undefined ? {} : {rejectionOperations: snapshot.rejectionOperations as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.unobservedPromises === undefined ? {} : {unobservedPromises: snapshot.unobservedPromises as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.queuedPromiseJobs === undefined ? {} : {queuedPromiseJobs: snapshot.queuedPromiseJobs as import("./snapshot/serialize.js").SerializedSnapshotValue}),
          ...(snapshot.moduleGraph === undefined ? {} : {moduleGraph: snapshot.moduleGraph as import("./snapshot/serialize.js").SerializedSnapshotValue})
        }}], callStack: [], pendingPromises: [], moduleBindings: {},
        heap: snapshot.heap as SerializedSnapshot["heap"]
      }, {...this.bridgeOptions(), source: this.source ?? "", jobs: this.queue,
        onYield: this.checkpoint, shouldCheckpoint: () => this.failure !== undefined && this.failureSnapshot === undefined || (this.snapshotScheduler?.checkpointDue ?? false),
        hostBindings: snapshot.hostBindings as import("./snapshot/serialize.js").SerializedSnapshotValue | undefined,
        sharedStorage: snapshot.sharedStorage as import("./snapshot/serialize.js").SerializedSnapshotValue | undefined,
        moduleOptions: {hostInputIdentity: this.options.hostInputIdentity, nativePromises: this.bridge.inputPromises},
        modules: this.modules, globals: {sink: this.options.sink, random: this.random.next, clock: this.options.clock}
      }, this.lease.owner);
      this.restoreSourcePreparation(restored.currentScope);
      const operations = restored.currentScope.lookup("rejectionOperations");
      const savedOperations = operations.found ? operations.value as {source?: object; callbacks: Array<[object, SandboxPromise]>} : undefined;
      const isOwner = (value: unknown): value is object => typeof value === "object" && value !== null && Object.getPrototypeOf(value) === null && Reflect.ownKeys(value).length === 0;
      if (savedOperations !== undefined && (savedOperations === null || typeof savedOperations !== "object" ||
          savedOperations.source !== undefined && !isOwner(savedOperations.source) || !Array.isArray(savedOperations.callbacks) ||
          !savedOperations.callbacks.every(entry => Array.isArray(entry) && entry.length === 2 && isOwner(entry[0]) && isSandboxPromise(entry[1]))))
        throw new TypeError("Invalid saved Promise rejection operations.");
      const rejectionOwner = this.tracker.startOperation(savedOperations?.source);
      if (savedOperations?.source !== undefined) this.sourceRejectionOwner = rejectionOwner;
      // A saved callback remains active even when its original host caller is gone.
      for (const [owner, completion] of savedOperations?.callbacks ?? []) {
        if (this.callbackRejectionOwners.has(owner) || owner === rejectionOwner) throw new TypeError("Duplicate saved Promise rejection operation.");
        this.tracker.startOperation(owner);
        const pending = completion.promise.then(() => this.checkUnhandledRejection(owner)).finally(() => {
          this.tracker.finishOperation(owner);
          this.callbackRejectionOwners.delete(owner);
          this.checkpoint();
        });
        this.callbackRejectionOwners.set(owner, {completion, work: pending});
        this.trackWork(pending);
        void pending.catch(reason => this.poison(reason));
      }
      const args = restored.currentScope.lookup("entryPointArgs");
      if (args.found) {
        if (!Array.isArray(args.value)) throw new TypeError("Invalid saved entry-point arguments.");
        this.entryPointArgs = args.value;
      }
      const unobserved = restored.currentScope.lookup("unobservedPromises");
      if (unobserved.found) {
        if (!Array.isArray(unobserved.value) || !unobserved.value.every(isSandboxPromise))
          throw new TypeError("Invalid saved unobserved promises.");
        this.tracker.restore(unobserved.value);
      }
      if (restored.rootScope === undefined) throw new TypeError("Missing saved realm scope.");
      this.scope = restored.rootScope;
      if (entryInputs !== undefined) reconnectInputPromises({entryPointArgs: entryInputs, entryPointData: entryInputs}, this.hostCalls, this.bridge.inputPromises, this.budget, true);
      for (const [name, input] of Object.entries(this.globals)) {
        const saved = this.scope.lookup(name);
        if (typeof input === "object" && input !== null && saved.found && isSandboxPromise(saved.value) && saved.value.hostCall?.moduleId === "<inputs>")
          this.bridge.inputPromises.set(input, saved.value);
      }
      for (const extension of this.extensions) {
        for (const name of extension.manifest.globals ?? []) {
          if (Object.hasOwn(getRealmGlobalObject(this.budget), name) && !(name === "console" && this.consoleExtension === extension.manifest.name))
            throw new TypeError(`Conflicting global '${name}'.`);
        }
      }
      const bindings = wrapCallerInjectedBindings(this.globals, this.bridgeOptions());
      const names = snapshot.inputBindingNames ?? [];
      if (!Array.isArray(names) || names.some(name => typeof name !== "string"))
        throw new TypeError("Saved realm input binding names must be strings.");
      const inputNames = new Set<string>(names);
      // Supplied objects register capabilities; the saved scope owns their guest state.
      for (const [name, value] of Object.entries(bindings)) {
        const saved = this.scope.lookup(name);
        const global = this.scope.hasOwnBinding(name) ? undefined : Object.getOwnPropertyDescriptor(getRealmGlobalObject(this.budget), name);
        if (!saved.found) {this.scope.declare(name, "const", value); inputNames.add(name);}
        else if ((!Object.is(saved.value, value) && !(inputNames.has(name)
          && typeof saved.value === "object" && saved.value !== null && typeof value === "object" && value !== null
          && isSandboxClosure(saved.value) === isSandboxClosure(value)
          && isSandboxPromise(saved.value) === isSandboxPromise(value)))
          || global !== undefined && !("value" in global))
          throw new TypeError(`Conflicting restored binding '${name}'.`);
      }
      if (inputNames.size > 0) this.inputBindingNames = [...inputNames];
      if (this.options.stringCompilation === "deny") denyGuestStringCompilation(this.scope);
      const graph = restored.currentScope.lookup("moduleGraph");
      const savedGraph = graph.found ? graph.value as unknown as import("./modules/source-graph.js").SourceModuleGraphSnapshot : undefined;
      if (savedGraph !== undefined) this.ensureSourceGraph().restore(savedGraph);
      const moduleEntry = savedGraph?.records.find(record => record.id === savedGraph.entry && (this.sourceType === "module" || !record.completed || savedGraph.entryGroup !== undefined))
        ?? savedGraph?.preparing?.find(progress => progress.source.id === savedGraph.entry)?.source;
      for (const [name, namespace] of Object.entries(this.scope.lookupModuleEnvironment()?.namespaces ?? {}))
        this.convertedModules.set(name, namespace as Record<string, SandboxValue>);
      if (this.options.sourceResolver !== undefined) {
        const moduleOptions = {...this.bridgeOptions(), hostInputIdentity: this.options.hostInputIdentity, wrappedModules: this.convertedModules};
        const moduleEnvironment = this.scope.lookupModuleEnvironment() ?? (
          Object.keys(this.modules).length === 0 && this.convertedModules.size === 0
            ? createImmutableEmptyModuleEnvironment(moduleOptions) : createModuleEnvironment(this.modules, moduleOptions));
        this.scope.moduleEnvironment = moduleEnvironment;
        attachSourceLoader(moduleEnvironment,
          (specifier, referrer, capability, attributes) => this.ensureSourceGraph().import(specifier, referrer, capability, attributes),
          {preserveImmutableNamespaces: true});
      }
      if (snapshot.clock !== undefined) this.options.clock?.restore?.(snapshot.clock);
      const savedExecution = restored.currentScope.lookup("execution");
      if (this.sourcePreparation !== undefined) {
        if (savedExecution.found) throw new TypeError("Conflicting saved realm preparation and execution.");
        const preparation = this.sourcePreparation;
        this.restoration = restored.activateAtomicWaits().then(() => this.tracker.withOperation(rejectionOwner, async () => {
          this.sourceGraph?.resume();
          const result = await this.evaluateRaw(preparation.source, preparation.filename, false, undefined,
            this.options.classicScriptErrors === "report", undefined, true);
          await this.queue.drain();
          await this.checkUnhandledRejection(rejectionOwner);
          return result;
        }));
      } else if (savedExecution.found) {
        if (!isSandboxPromise(savedExecution.value)) throw new TypeError("Missing saved realm execution frame.");
        const execution = savedExecution.value;
        const driver = asyncFunctionResultOwners.get(execution);
        const origin = driver?.generator === undefined ? undefined : getGeneratorOrigin(driver.generator);
        if (origin?.executionRoot === undefined) throw new TypeError("Missing saved realm execution root.");
        const reportUnhandledThrows = origin.executionRoot.script === true && this.options.classicScriptErrors === "report";
        this.execution = execution;
        this.restoration = restored.activateAtomicWaits().then(() => this.tracker.withOperation(rejectionOwner, async () => {
          this.sourceGraph?.resume();
          const result = await interpret(origin.node, {
            scope: origin.scope, useScopeDirectly: true, budget: this.budget, compilation: this.compilation,
            signal: this.controller.signal, jobs: this.queue, assertActive: this.assertOpen,
            onYield: this.checkpoint, shouldCheckpoint: () => this.failure !== undefined && this.failureSnapshot === undefined || (this.snapshotScheduler?.checkpointDue ?? false),
            surfaceUnhandledThrows: true, reportUnhandledThrows,
            ...(origin.executionRoot!.script ? {script: {strict: origin.executionRoot!.strict ?? false}} : {}),
            snapshot: {bindings: {}, execution}
          });
          if (this.source === undefined && !result.ok && !(reportUnhandledThrows && result.error.code === "UNCAUGHT_EXCEPTION"))
            throw new Error(result.error.message);
          await this.queue.drain();
          await this.checkUnhandledRejection(rejectionOwner);
          if (this.source === undefined && this.execution === execution) this.execution = undefined;
          return result;
        }));
      } else if (moduleEntry !== undefined) {
        this.evaluatingModule = true;
        this.restoration = restored.activateAtomicWaits().then(() => this.tracker.withOperation(rejectionOwner, async () => {
          const result = await this.evaluateModule(moduleEntry.source, moduleEntry.id);
          await this.checkUnhandledRejection(rejectionOwner);
          return result;
        })).finally(() => {this.evaluatingModule = false;});
      } else {
        this.restoration = restored.activateAtomicWaits().then(() => this.tracker.withOperation(rejectionOwner, async () => {
          this.sourceGraph?.resume();
          await this.queue.drain();
          await this.checkUnhandledRejection(rejectionOwner);
        }));
      }
      this.restoration = this.restoration.finally(() => {
        this.tracker.finishOperation(rejectionOwner);
        if (this.sourceRejectionOwner === rejectionOwner) this.sourceRejectionOwner = undefined;
      }).catch(reason => {
        throw this.controller.signal.aborted ? this.controller.signal.reason : reason;
      });
      this.trackWork(this.restoration);
      void this.restoration.catch(reason => this.poison(reason));
      reconcileCompiledValues(this.budget, this.scope.retainedDataRoots(), this.compilation);
    }
    this.restoringSnapshot = false;
    if (snapshot === undefined && this.sourcePreparation !== undefined && this.options.snapshot?.clock !== undefined)
      this.options.clock?.restore?.(this.options.snapshot.clock);
    if (snapshot === undefined && !this.preparationRestored && this.options.snapshot !== undefined && this.sourcePreparation !== undefined) {
      this.preparationRestored = true;
      const preparation = this.sourcePreparation;
      this.restoration = this.evaluateRaw(preparation.source, preparation.filename, false, undefined,
        this.options.classicScriptErrors === "report", undefined, true);
      this.trackWork(this.restoration);
      void this.restoration.catch(reason => this.poison(reason));
    }
  }

  restoreSourcePreparation(scope: Scope): void {
    const saved = scope.lookup("sourcePreparation");
    if (!saved.found) return;
    const preparation = saved.value as unknown as SourcePreparation;
    if (preparation === null || typeof preparation !== "object" || typeof preparation.source !== "string" ||
        typeof preparation.filename !== "string" || preparation.compilation === null ||
        typeof preparation.compilation !== "object" || !dynamicCompilations.has(preparation.compilation) ||
        preparation.compilation.index > preparation.source.length)
      throw new TypeError("Invalid saved realm source preparation.");
    this.sourcePreparation = preparation;
  }

  copyEntryPointArgs(args?: readonly unknown[]): void {
    const hostCalls = this.hostCalls ??= new HostCallJournal(hashSource(this.source ?? "", undefined, true, this.sourceType), [],
      this.options.hostCallResumeProvider, undefined, this.budget, this.lease.owner);
    hostCalls.resumeExecution();
    if (this.initialInput === undefined) {
      this.initialInput = {section: "entry", entry: [...args!], copied: [], index: 0, frames: [], copies: []};
      hostInputStates.set(this.initialInput, {seen: new Map(), identity: this.options.hostInputIdentity});
    }
    reconnectHostInput(this.initialInput, this.options.hostInputIdentity);
    for (const [native, guest] of hostInputStates.get(this.initialInput)!.seen)
      if (isSandboxPromise(guest)) this.bridge.inputPromises!.set(native, guest);
    const inputOptions = {...this.bridgeOptions(), hostCalls};
    try {
      this.entryPointArgs = wrapCallerInjectedBindings(this.initialInput.entry as unknown as Record<string, CallerInjectedBinding>, {
        ...inputOptions, dataOnly: true, moduleId: "<bindings>", capabilityPath: ["entryPointData"],
        prepareInputPromise: (create, id) => {
          const promise = create();
          if (promise !== undefined && hostCalls.identifyPromise(promise) !== undefined) return promise;
          const prepared = createInputPromiseBinding(promise, JSON.stringify(JSON.parse(id).slice(1)), inputOptions).call([]) as SandboxPromise;
          hostCalls.registerInputPromise(prepared);
          return prepared;
        }
      }, this.initialInput, this.options.hostInputIdentity) as unknown as SandboxValue[];
      allocateProducedSandboxValue(this.entryPointArgs, this.budget);
      this.budget.chargeDataUsage(measureSandboxData([this.entryPointArgs]));
      hostInputStates.delete(this.initialInput);
      this.initialInput = undefined;
    } catch (error) {
      if (isFatalSandboxError(error) && error.code === "budgetExceeded") this.captureFailureSnapshot();
      throw error;
    }
  }

  private hasActiveCallbackWork(): boolean {
    const represented = new Set<Promise<unknown>>();
    for (const {work} of this.callbackRejectionOwners.values()) if (work !== undefined) represented.add(work);
    for (const record of this.pendingCallbacks) {
      if (!record.prefixComplete || record.continuation === undefined) return true;
      if (record.promise !== undefined) represented.add(record.promise);
    }
    return [...this.pendingWork].some(work => work !== this.active && work !== this.restoration && !represented.has(work));
  }

  dump = async (options: DumpOptions = {}): Promise<string> => {
    if (this.failure !== undefined && options.onFailure === "checkpoint") {
      await this.active?.catch(() => undefined);
      if (this.failureSnapshot !== undefined) return JSON.stringify(this.failureSnapshot);
      if (this.failureSnapshotError !== undefined && !(this.failureSnapshotError.reason instanceof SnapshotNotReadyError))
        throw this.failureSnapshotError.reason;
    }
    this.assertOpen();
    const active = this.active !== undefined || this.execution !== undefined || this.evaluatingModule;
    const executionPhase = this.execution === undefined ? undefined : asyncFunctionResultOwners.get(this.execution)?.phase;
    const pendingImport = this.execution === undefined && (this.sourceGraph?.sourceModuleStatus().pendingImports ?? 0) > 0;
    const callbackEvaluation = this.active !== undefined && [...this.pendingCallbacks].some(record => record.evaluation === this.active);
    if (this.hasActiveCallbackWork() ||
        active && !callbackEvaluation && !this.evaluatingModule && !pendingImport && executionPhase !== "waiting" && executionPhase !== "done")
      throw new SnapshotNotReadyError("Cannot snapshot a realm during an active evaluation or callback.");
    const pending = Promise.resolve().then(() => withSandboxPromiseRejectionTracker(this.tracker, () =>
      runResources.run(this.resources, () => withCancellationSignal(this.controller.signal, async () => {
        try {
          this.initialize();
          if (this.execution === undefined && !this.evaluatingModule && this.queue.executionState !== "paused") await this.restoration;
        } catch (error) {
          this.poison(error);
          await this.dispose();
          throw error;
        }
        if (this.queue.executionState !== "paused") {
          await this.queue.drain();
          // A finished frame still has native error/rejection bookkeeping to join.
          const graph = this.evaluatingModule ? this.sourceGraph?.snapshot() : undefined;
          const moduleDone = graph !== undefined && graph.imports.length === 0 && graph.records.some(record => record.id === graph.entry && record.completed);
          if (moduleDone || !this.evaluatingModule && (this.execution === undefined || asyncFunctionResultOwners.get(this.execution)?.phase === "done"))
            await this.restoration;
        }
        return runResources.run(this.resources, () => serializeSafeJSSnapshot(this.captureSnapshot()));
      }))));
    if (!active) this.active = pending;
    try {return await pending;}
    finally {if (this.active === pending) this.active = undefined;}
  };

  failureSnapshot?: SafeJSSnapshot;
  failureSnapshotError?: {reason: unknown};

  captureFailureSnapshot = (): void => {
    if (this.failureSnapshot !== undefined || this.closed) return;
    try {
      this.failureSnapshot = runResources.run(this.resources, () => JSON.parse(serializeSafeJSSnapshot(this.captureSnapshot())) as SafeJSSnapshot);
      this.failureSnapshotError = undefined;
    } catch (reason) {this.failureSnapshotError = {reason};}
  };

  captureSnapshot = (): SafeJSSnapshot => {
    const context = {
      ...(this.sourcePreparation === undefined ? {} : {sourcePreparation: this.sourcePreparation}),
      sourceHash: hashSource(this.source ?? "", undefined, true, this.sourceType), executionSemantics: EXECUTION_SEMANTICS,
      ...(this.sourceType === undefined ? {} : {sourceType: this.sourceType}),
      realm: {classicScripts: this.options.classicScripts ?? false,
        classicScriptErrors: this.options.classicScriptErrors ?? "fatal",
        stringCompilation: this.options.stringCompilation ?? "allow",
        ...(this.options.callbackScheduling === undefined ? {} : {callbackScheduling: this.options.callbackScheduling})},
      random: {seed: this.random.seed, state: this.random.snapshot()},
      ...(this.options.clock === undefined ? {} : {clock: this.options.clock.snapshot()})};
    if (this.initialInput !== undefined) return {...context, bindings: {}, execution: this.initialInput,
      ...(this.entryPointArgs === undefined ? {} : {entryPointArgs: this.entryPointArgs}), replay: this.hostCalls!.snapshotReplay()};
    if (this.sourcePreparation !== undefined && this.scope === undefined) return {...context, bindings: {}};
    if (this.hostCalls === undefined || this.scope === undefined)
      throw new SnapshotNotReadyError("Cannot snapshot a realm before initialization.");
    if (this.source !== undefined && this.sourceType !== "module" && this.execution === undefined && this.sourcePreparation === undefined)
      throw new SnapshotNotReadyError("Cannot snapshot an extension run between execution frames.");
    const capturedPhase = this.execution === undefined ? undefined : asyncFunctionResultOwners.get(this.execution)?.phase;
    if (this.execution !== undefined && capturedPhase !== "waiting" && capturedPhase !== "done")
      throw new SnapshotNotReadyError("Cannot snapshot a realm while its evaluation is completing.");
    if (this.hasActiveCallbackWork())
      throw new SnapshotNotReadyError("Cannot snapshot a realm during an active callback.");
    if ([...this.callbacks.keys()].some(callback => {
      const record = this.callbackJournals.get(callback)?.callbacks.record;
      return record === undefined || (!this.hostCalls!.pendingPromises.has(record.id) &&
        this.hostCalls!.reconnectableCalls.get(record.id)?.retainedRecovery !== true);
    }) || [...this.guestReferences.keys()].some(reference => {
      const value = this.guestReferences.get(reference)![0];
      if ((isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) || isSandboxClosure(value)) && this.liveReferences.has(value)) return false;
      const record = this.guestReferenceJournals.get(reference)?.record;
      return record === undefined || (!this.hostCalls!.pendingPromises.has(record.id) &&
        this.hostCalls!.reconnectableCalls.get(record.id)?.retainedRecovery !== true);
    }) || (this.hostObjects.size > 0 && this.options.hostInputIdentity === undefined))
      throw new TypeError("Realm snapshots require recovery for retained host objects, callbacks and guest references.");
    const queuedPromiseJobs = [...this.resources.queuedPromiseJobs ?? []].filter(promise => {
      if (isSandboxClosure(promise)) {
        const continuation = thenableResolvers.get(promise)?.continuation;
        return continuation?.queued !== undefined || continuation?.invocation?.phase === "checkpoint";
      }
      const continuation = promiseContinuations.get(promise);
      return continuation?.kind === "reaction" && continuation.phase === "waiting";
    });
    const unobservedPromises = this.tracker.snapshot();
    const hostBindings = this.hostCalls!.records.flatMap(record => {
      if (record.lifecycle !== "settled" && record.lifecycle !== "consumed") return [];
      // The provider snapshot restores the clock once, after heap restoration.
      if (context.clock !== undefined && record.moduleId === "<Date>" && record.operation === "now") return [];
      const invocation = this.hostCalls!.reconnectableCalls.get(record.id);
      if (invocation?.callbacks.includes(undefined)) throw new SnapshotNotReadyError("Cannot snapshot an active host callback.");
      return invocation === undefined ? [] : [invocation];
    });
    const hostObjects: SandboxValue[] = [...this.hostObjects].map(object => importHostCapability(object, this));
    for (const [value] of this.guestReferences.values())
      if ((isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value) || isSandboxClosure(value)) && this.liveReferences.has(value)) hostObjects.push(value);
    return {...context,
      bindings: {}, rootScope: this.scope,
      ...(hostObjects.length === 0 ? {} : {hostObjects}),
      replay: this.hostCalls!.snapshotReplay(),
      ...(hostBindings.length === 0 ? {} : {hostBindings}),
      ...(this.hostCalls!.exposedSharedStorage.size === 0 ? {} : {sharedStorage: [...this.hostCalls!.exposedSharedStorage.values()]}),
      ...(this.hostCalls!.pendingPromises.size === 0 ? {} : {pendingHostCalls: [...this.hostCalls!.pendingPromises.values()]}),
      ...(this.execution === undefined ? {} : {execution: this.execution}),
      ...(this.entryPointArgs === undefined ? {} : {entryPointArgs: this.entryPointArgs}),
      ...(this.inputBindingNames === undefined ? {} : {inputBindingNames: this.inputBindingNames}),
      ...(queuedPromiseJobs.length === 0 ? {} : {queuedPromiseJobs}),
      ...(unobservedPromises.length === 0 ? {} : {unobservedPromises}),
      ...(this.sourceRejectionOwner === undefined && this.callbackRejectionOwners.size === 0 ? {} : {rejectionOperations: {
        ...(this.sourceRejectionOwner === undefined ? {} : {source: this.sourceRejectionOwner}), callbacks: [...this.callbackRejectionOwners].map(([owner, {completion}]) => [owner, completion])
      }}),
      ...(this.sourceGraph === undefined ? {} : {moduleGraph: this.sourceGraph.snapshot()}),
    };
  };

  checkpoint = (): void => {
    if (this.failure !== undefined) this.captureFailureSnapshot();
    const scheduler = this.snapshotScheduler;
    if (this.closed || !scheduler?.checkpointDue) return;
    runResources.run(this.resources, () => scheduler.onYield(this.captureSnapshot));
    if (!scheduler.checkpointDue || this.pendingCheckpoint !== undefined) return;
    this.pendingCheckpoint = this.queue.drain().then(() => {
      if (!this.closed) runResources.run(this.resources, () => scheduler.onYield(this.captureSnapshot));
    }).catch(error => {
      if (!this.closed) scheduler.onYield(() => {throw error;});
    }).finally(() => {this.pendingCheckpoint = undefined;});
  };

  sourceModuleStatus = (): ReturnType<SourceModuleGraph["sourceModuleStatus"]> => {
    this.assertOpen();
    if (this.options.snapshot !== undefined && !this.initialized) {
      try {
        withSandboxPromiseRejectionTracker(this.tracker, () =>
          runResources.run(this.resources, () => withCancellationSignal(this.controller.signal, () => this.initialize())));
      } catch (error) {
        this.poison(error);
        throw error;
      }
    }
    return this.sourceGraph?.sourceModuleStatus() ?? Object.freeze({
      pendingImports: 0,
      preparedModules: 0,
      fulfilledImports: 0,
      rejectedImports: 0
    });
  };

  private ensureSourceGraph(): SourceModuleGraph {
    this.assertOpen();
    this.initialize();
    if (this.sourceGraph !== undefined) return this.sourceGraph;
    const moduleOptions = {...this.bridgeOptions(), hostInputIdentity: this.options.hostInputIdentity, wrappedModules: this.convertedModules};
    const modules = this.scope!.lookupModuleEnvironment() ?? (Object.keys(this.modules).length === 0 && this.convertedModules.size === 0
      ? createImmutableEmptyModuleEnvironment(moduleOptions)
      : createModuleEnvironment(this.modules, moduleOptions));
    return (this.sourceGraph ??= new SourceModuleGraph({
      resources: this.resources,
      resolver: this.options.sourceResolver ?? (() => undefined),
      scope: this.scope!,
      modules,
      budget: this.budget,
      compilation: this.compilation,
      signal: this.controller.signal,
      jobs: this.queue,
      assertActive: this.assertOpen,
      surfaceUnhandledThrows: true,
      onYield: this.checkpoint, onCheckpointReady: this.checkpoint,
      shouldCheckpoint: () => this.failure !== undefined && this.failureSnapshot === undefined || (this.snapshotScheduler?.checkpointDue ?? false),
      serializePreparation: true,
      ...(this.options.sourceImportTimeoutMs === undefined
        ? {}
        : {
          importDeadline: {
            timeoutMs: this.options.sourceImportTimeoutMs,
            abort: (reason: unknown) => {
              this.poison(reason);
              void this.close().catch(() => undefined);
            }
          }
        })
    }));
  }

  private async evaluateModule(source: string, filename: string): Promise<InterpreterResult> {
    const graph = this.ensureSourceGraph();
    const scheduled = this.options.callbackScheduling === "after-prefix";
    const before = graph.stats.nodeVisits;
    const evaluate = async () => {
      const namespace = await graph.evaluateSource({id:filename,source}, module => {
        this.sourceModuleHash = hashParsedAst(module);
      });
      if (!scheduled) await graph.settle();
      return namespace;
    };
    this.evaluatingModule = true;
    try {
      const namespace = await graph.withImportGroup(evaluate);
      return {ok:true,returnValue:namespace,snapshot:{bindings:{}},stats:{nodeVisits:graph.stats.nodeVisits - before,currentDataSize:this.budget.currentDataSize,peakDataSize:this.budget.peakDataSize}};
    } finally {this.evaluatingModule = false;}
  }

  async evaluateRaw(
    source: string,
    filename = "<realm>",
    nested = false,
    sourceType?: "module",
    reportUnhandledThrows = false,
    nestedFrame?: {source: string; execution?: SandboxPromise; compilation?: DynamicCompilationProgress},
    resumingPreparation = false
  ): Promise<InterpreterResult> {
    const withJob = captureJobContext();
    if (this.options.snapshot !== undefined && nestedFrame === undefined && !resumingPreparation) {this.initialize(); await suspendJob(this.restoration!);}
    this.assertOpen();
    if (typeof source !== "string") throw new TypeError("Realm source must be a string.");
    if (nestedFrame === undefined && this.nestedDepth === 0) this.sourceRejectionOwner = withJob(() => getJobAttribution(this.tracker));
    if (sourceType === "module") return await withJob(() => this.evaluateModule(source, filename));
    const savedDriver = nestedFrame?.execution === undefined ? undefined : asyncFunctionResultOwners.get(nestedFrame.execution);
    const savedOrigin = savedDriver?.generator === undefined ? undefined : getGeneratorOrigin(savedDriver.generator);
    if (nestedFrame?.execution !== undefined && savedOrigin?.executionRoot === undefined)
      throw new TypeError("Missing saved nested execution root.");
    const preparation = savedOrigin === undefined && this.nestedDepth === 0 ? this.sourcePreparation ??= {
      source, filename, compilation: {index: 0}
    } : undefined;
    const compilation = savedOrigin !== undefined ? undefined : nestedFrame === undefined
      ? preparation?.compilation : nestedFrame.compilation ??= {index: 0};
    if (compilation !== undefined) dynamicCompilations.add(compilation);
    // Completed syntax is reconstructed after input initialization failures;
    // only the saved compiler cursor may consume new preparation steps.
    const resumeSteps = compilation?.parsing ? this.budget.suspendStepCounting() : undefined;
    let script: ReturnType<typeof createEvalSource> | undefined;
    let module: ReturnType<typeof parseExecutableModule> | undefined;
    try {
      script = savedOrigin === undefined && this.options.classicScripts ? createEvalSource(source, {}, this.lease.owner, filename,
        {compactAst: true, progress: compilation, admittedSource: compilation?.parsing}) : undefined;
      module = savedOrigin === undefined ? script?.node ?? parseExecutableModule(source, filename, this.lease.owner,
        undefined, compilation, compilation?.parsing) : undefined;
    } catch (error) {
      if (!(error instanceof SandboxError) || error.code !== "budgetExceeded") {
        if (nestedFrame !== undefined) delete nestedFrame.compilation;
        else this.sourcePreparation = undefined;
      }
      throw error;
    } finally {resumeSteps?.();}
    const sourceRecord = module === undefined ? undefined : script?.source ?? registerModuleSource(module, source);
    // Each Script owns a charged identity that survives through its saved closures.
    const sourceReference = savedOrigin?.sourceReference ?? (this.options.sourceResolver !== undefined
      ? freezeSourceReference({ referrer: filename }) : undefined);
    const releaseSource = retainValues(this.budget, () => [sourceRecord, sourceReference]);
    try {
      this.budget.chargeDataUsage(measureSandboxData([sourceRecord]));
      if (savedOrigin === undefined && sourceReference) this.budget.chargeDataUsage(measureSandboxData([sourceReference]));
      this.initialize();
      if (module !== undefined) {
        const moduleOptions = {...this.bridgeOptions(), hostInputIdentity: this.options.hostInputIdentity, wrappedModules: this.convertedModules};
        const moduleEnvironment = this.scope!.lookupModuleEnvironment() ?? (script && Object.keys(this.modules).length === 0 && this.convertedModules.size === 0
          ? createImmutableEmptyModuleEnvironment(moduleOptions)
          : createModuleEnvironment(this.modules, moduleOptions));
        if (sourceReference)
          attachSourceLoader(moduleEnvironment,
            (specifier, referrer, capability, attributes) => this.ensureSourceGraph().import(specifier, referrer, capability, attributes),
            { preserveImmutableNamespaces: true });
        const imports = script ? {} : resolveModuleImports(module, this.modules, {
          environment: moduleEnvironment,
          ...this.bridgeOptions(),
          wrappedModules: this.convertedModules
        });
        this.scope!.moduleEnvironment = moduleEnvironment;
        for (const [name, value] of Object.entries(imports)) {
          const binding = this.scope!.lookup(name);
          if (!binding.found) this.scope!.declare(name, "const", value);
          else if (binding.value !== value) throw new TypeError(`Conflicting import '${name}'.`);
        }
      }
      const result = await withJob(() => interpret(
        savedOrigin?.node ?? sourceRecord!.nodes.get(0)!,
        {
          resources: this.resources,
          ...(savedOrigin?.executionRoot?.script ? {script: {strict: savedOrigin.executionRoot.strict ?? false}} : script ? { script: { strict: script.strict } } : {}),
          sourceReference,
          onExecution: nestedFrame !== undefined ? execution => {delete nestedFrame.compilation; nestedFrame.execution = execution;}
            : this.nestedDepth === 0 ? execution => {this.sourcePreparation = undefined; this.execution = execution;} : undefined,
          ...(nestedFrame?.execution === undefined ? {} : {snapshot: {bindings: {}, execution: nestedFrame.execution}}),
          onYield: this.checkpoint, shouldCheckpoint: () => this.failure !== undefined && this.failureSnapshot === undefined || (this.snapshotScheduler?.checkpointDue ?? false),
          scope: this.scope,
          useScopeDirectly: true,
          budget: this.budget,
          compilation: this.compilation,
          signal: this.controller.signal,
          surfaceUnhandledThrows: true,
          reportUnhandledThrows: script !== undefined && reportUnhandledThrows,
          jobs: this.queue,
          nested,
          assertActive: this.assertOpen
        }
      ));
      this.assertOpen();
      if (this.source === undefined && this.nestedDepth === 0) this.execution = undefined;
      return result;
    } finally {
      releaseSource();
    }
  }

  evaluateNested = async (source: string, extension: SafeJSExtension): Promise<void> => {
    this.assertOpen();
    const phase = this.phase.getStore();
    if (
      !phase?.active ||
      phase.extension !== extension ||
      phase.evaluating ||
      (this.active === undefined && !(this.options.callbackScheduling === "after-prefix" && this.pendingCallbacks.size > 0))
    )
      throw new SandboxError("reentry");
    if (typeof source !== "string") throw new TypeError("Realm source must be a string.");
    const leave = this.budget.enterCall();
    phase.evaluating = true;
    try {
      if (++this.nestedDepth > this.limits.nestedEvaluations) {
        const error = new SandboxError({
          budget: "callDepth",
          current: this.nestedDepth,
          limit: this.limits.nestedEvaluations
        });
        this.poison(error);
        throw error;
      }
      const index = phase.nestedIndex++;
      let frame = phase.nested?.[index];
      if (frame !== undefined && frame.source !== source)
        throw new TypeError("Nested source does not match its saved invocation.");
      if (frame !== undefined && "status" in frame) throw this.exportValue(frame.value);
      if (phase.nested !== undefined && frame === undefined) phase.nested[index] = frame = {source, queued: true};
      // A represented host wait releases the outer job. Give its nested
      // execution a separate owner before guest code can run or suspend.
      let result: InterpreterResult;
      try {
        result = await (frame === undefined
          ? this.evaluateRaw(source, "<nested>", true)
          : this.queue.run(() => {
            this.assertOpen();
            delete frame.queued;
            return this.evaluateRaw(source, "<nested>", true, undefined, false, frame);
          }));
      } catch (error) {
        if (frame !== undefined && frame.execution === undefined && !(error instanceof SandboxError) && this.failure === undefined)
          phase.nested![index] = {source, status: "rejected", value: coerceThrownValue(error, this.budget, [])};
        throw error;
      }
      if (!result.ok) throw new Error(result.error.message);
    } finally {
      this.nestedDepth--;
      phase.evaluating = false;
      leave();
    }
  };

  evaluate = async (source: string, options: { filename?: string; sourceType?: "module"; discardResult?: boolean } = {}): Promise<RealmResult> =>
    this.perform<RealmResult>(async () => {
      const discard = Object.getOwnPropertyDescriptor(options, "discardResult");
      if (discard && (!("value" in discard) || (discard.value !== undefined && typeof discard.value !== "boolean")))
        throw new TypeError("Realm evaluation discardResult must be an own-data boolean.");
      const scheduled = this.options.callbackScheduling === "after-prefix";
      const reportUnhandledThrows = options.sourceType !== "module" && this.options.classicScriptErrors === "report";
      const result = scheduled && options.sourceType !== "module"
        ? await this.queue.run(() => this.evaluateRaw(source, options.filename, true, undefined, reportUnhandledThrows))
        : await this.evaluateRaw(source, options.filename, false, options.sourceType, reportUnhandledThrows);
      if (!result.ok) {
        const recoverable = reportUnhandledThrows && result.error.code === "UNCAUGHT_EXCEPTION";
        if (!scheduled && !recoverable) await this.dispose();
        return { ok: false, error: result.error, stats: result.stats, ...(recoverable ? { recoverable: true } : {}) };
      }
      return { ok: true, ...(discard?.value === true ? {} : { returnValue: this.exportValue(result.returnValue) }), stats: result.stats };
    }, result => !result.ok && !result.recoverable);

  async checkUnhandledRejection(owner?: object): Promise<void> {
    const unhandled = await this.tracker.findUnhandledRejection(owner);
    if (unhandled !== undefined) {
      const error = new Error(
        `Unhandled guest promise rejection: ${describeThrownValue(unhandled.reason)}`
      );
      error.name = "UnhandledRejectionError";
      throw error;
    }
  }

  async perform<Result>(task: () => Promise<Result>, failed?: (result: Result) => boolean): Promise<Result> {
    if (this.disposal === undefined && this.active === undefined && this.pendingCallbacks.size === 0 &&
        (this.closed || this.failure !== undefined) && this.options.callbackScheduling !== "after-prefix")
      await this.dispose();
    this.assertOpen();
    if (this.active !== undefined) throw new SandboxError("reentry");
    const scheduled = this.options.callbackScheduling === "after-prefix" || this.releaseReconciliation !== undefined || this.pendingWork.size > 0;
    if (scheduled && (this.phase.getStore()?.active || [...this.pendingCallbacks].some(record => !record.prefixComplete)))
      throw new SandboxError("reentry");
    const rejectionOwner = scheduled ? this.tracker.startOperation() : undefined;
    this.sourceRejectionOwner = rejectionOwner;
    const pending = Promise.resolve().then(() =>
      this.tracker.withOperation(rejectionOwner, () =>
        withSandboxPromiseRejectionTracker(this.tracker, () =>
          runResources.run(this.resources, () =>
            withCancellationSignal(this.controller.signal, task)
          )
        )
      )
    );
    this.active = pending;
    if (scheduled) this.trackWork(pending);
    try {
      const result = await pending;
      if (scheduled && failed?.(result)) {
        this.closed = true;
        this.controller.abort(new Error("SafeJS source evaluation failed."));
        await this.dispose();
        return result;
      }
      if (scheduled) this.assertOpen();
      await this.queue.drain();
      await this.checkUnhandledRejection(rejectionOwner);
      if (this.failure !== undefined) throw this.failure.reason;
      if (scheduled) this.assertOpen();
      if (!this.closed)
        reconcileCompiledValues(
          this.budget,
          [...(this.scope?.retainedDataRoots() ?? []), ...this.retainedRoots()],
          this.compilation
        );
      return result;
    } catch (error) {
      const reason = this.failure === undefined ? error : this.failure.reason;
      this.poison(reason);
      if (this.failureSnapshot !== undefined) {
        try {await this.snapshotScheduler?.write(this.failureSnapshot);}
        catch (error) {console.warn("Failed to write failure snapshot.", error);}
      }
      try {
        await this.dispose();
      } catch (cleanup) {
        throw new AggregateError([reason, cleanup], "Realm execution and cleanup failed.");
      }
      throw reason;
    } finally {
      this.tracker.finishOperation(rejectionOwner);
      if (this.active === pending) this.active = undefined;
      if (this.sourceRejectionOwner === rejectionOwner) this.sourceRejectionOwner = undefined;
      if (scheduled || this.releaseReconciliation !== undefined) this.reconcileWhenIdle();
    }
  }

  close = (): Promise<void> => {
    this.closed = true;
    this.controller.abort(new Error("SafeJS realm is closed."));
    if (this.options.callbackScheduling === "after-prefix" || this.releaseReconciliation !== undefined || this.pendingWork.size > 0) {
      const disposal = this.dispose();
      if (this.phase.getStore()?.active) {
        void disposal.catch(() => undefined);
        return Promise.reject(new SandboxError("reentry"));
      }
      return disposal;
    }
    if (this.phase.getStore()?.active) return this.dispose();
    return Promise.allSettled([
      this.active,
      ...Array.from(this.pendingCallbacks, (pending) => pending.promise)
    ]).then(() => this.queue.settle()).then(() => this.dispose());
  };

  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal;
    this.closed = true;
    this.controller.abort(new Error("SafeJS realm is closed."));
    this.options.signal?.removeEventListener("abort", this.abort);
    if (this.options.callbackScheduling === "after-prefix" || this.releaseReconciliation !== undefined || this.pendingWork.size > 0 ||
        (this.sourceGraph?.sourceModuleStatus().pendingImports ?? 0) > 0) {
      this.disposal = Promise.resolve().then(async () => {
        while (this.pendingWork.size > 0) await Promise.allSettled([...this.pendingWork]);
        await this.sourceGraph?.settle();
        await this.queue.settle();
        this.releaseReconciliation?.();
        this.releaseReconciliation = undefined;
        await this.releaseResources();
      }).finally(() => this.queue.finish());
      return this.disposal;
    }
    this.disposal = this.releaseResources().finally(() => this.queue.finish());
    return this.disposal;
  }

  async releaseResources(): Promise<void> {
    this.queue.onFailureCheckpoint = undefined;
    const scheduler = this.snapshotScheduler;
    this.snapshotScheduler = undefined;
    scheduler?.pause();
    if (this.pendingCheckpoint !== undefined) await this.pendingCheckpoint;
    try {if (scheduler !== undefined) await scheduler.finish();}
    catch (error) {console.warn("Failed to finish scheduled snapshots.", error);}
    // Revoke immediately; retain ownership until extension cleanup can release its handles.
    for (const callback of this.callbacks.keys()) revokeGuestCallback(callback, this);
    for (const object of this.hostObjects) revokeHostObject(object, this);
    this.hostObjects.clear();
    for (const reference of this.guestReferences.keys()) revokeGuestReference(reference, this);
    for (const release of this.referenceReleases) release();
    this.referenceReleases.clear();
    this.budget.setRetainedValues(this, undefined);
    this.sourceGraph?.close();
    releaseObjectPrototype(this.budget);
    const errors: unknown[] = [];
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    this.callbacks.clear();
    this.guestReferences.clear();
    this.hostCalls?.dispose();
    this.scope = undefined;
    this.inputBindingNames = undefined;
    this.convertedModules.clear();
    for (const key of Object.keys(this.globals)) delete this.globals[key];
    for (const key of Object.keys(this.modules)) delete this.modules[key];
    for (const key of Object.keys(this.builtinBindings))
      Reflect.deleteProperty(this.builtinBindings, key);
    this.nativeConversions.seen = new WeakMap();
    this.bridge.inputPromises = new WeakMap();
    reconcileCompiledValues(this.budget, [], this.compilation);
    this.compilation.dispose();
    this.lease.release();
    if (errors.length > 0) throw new AggregateError(errors, "Realm cleanup failed.");
  }
}

function readModules(
  input: ModuleRegistry | undefined
): Record<string, Record<string, CallerInjectedBinding>> {
  const entries = (value: unknown, label: string): Array<[string, unknown]> => {
    if (types.isMap(value) && !types.isProxy(value)) {
      const result = [...Map.prototype.entries.call(value)] as Array<[string, unknown]>;
      if (
        result.length > 4096 ||
        result.some(([key]) => typeof key !== "string" || key.length === 0)
      )
        throw new TypeError(`${label} requires bounded string keys.`);
      return result;
    }
    return Object.entries(readDataRecord(value, label));
  };
  const modules = Object.create(null) as Record<string, Record<string, CallerInjectedBinding>>;
  for (const [name, exports] of entries(input ?? {}, "Module registry")) {
    const exported = Object.create(null) as Record<string, CallerInjectedBinding>;
    for (const [key, value] of entries(exports, "Module exports"))
      exported[key] = value as CallerInjectedBinding;
    modules[name] = exported;
  }
  return modules;
}

function assertNames(actual: readonly string[], expected: readonly string[], label: string): void {
  if (actual.length !== expected.length || actual.some((name) => !expected.includes(name)))
    throw new TypeError(`Extension ${label} names do not match its manifest.`);
}

export function createRealm(options: RealmOptions = {}): SafeJSRealm {
  const state = new RealmState(readRealmOptions(options));
  return Object.freeze(attachDumpController(attachExecutionControl({
    stringCompilation: state.options.stringCompilation ?? "allow",
    classicScriptErrors: state.options.classicScriptErrors ?? "fatal",
    supportsDiscardResult: true as const,
    sourceImportTimeoutMs: state.options.sourceImportTimeoutMs,
    extensions: Object.freeze(state.extensions.map((extension) => extension.manifest)),
    evaluate: state.evaluate,
    startCallback: state.startCallback,
    invokeCallback: state.invokeCallback,
    releaseCallback: state.releaseCallback,
    releaseGuestReference: state.releaseGuestReference,
    sourceModuleStatus: state.sourceModuleStatus,
    close: state.close
  }, state.queue), {requestSnapshot: state.dump, requestCurrentSnapshot: state.dump}));
}

export function runWithExtensions(source: string, options: RunOptions, jobs = new SandboxJobQueue()): RunPromise {
  let state: RealmState | undefined;
  let snapshot: string | undefined;
  let snapshotError: unknown;
  let completing = false;
  let initialized!: () => void;
  const ready = new Promise<void>(resolve => {initialized = resolve;});
  const execute = async (): Promise<RunResult> => {
    let sourceResolver: Awaited<ReturnType<typeof import("./modules/source-files.js")["createRootedSourceResolver"]>> | undefined;
    let failed = false;
    try {
      if (options.sourceType === "module" && options.entryPointArgs !== undefined)
        throw new TypeError("Source modules do not support entryPointArgs.");
      if (options.sourceType === undefined && (options.sourceResolver !== undefined || options.sourceRoot !== undefined))
        throw new TypeError("Source resolution requires sourceType: 'module'.");
      if (options.sourceRoot !== undefined) {
        if (options.sourceResolver !== undefined) throw new TypeError("Specify sourceRoot or sourceResolver, not both.");
        const {createRootedSourceResolver} = await import("./modules/source-files.js");
        sourceResolver = await createRootedSourceResolver(options.sourceRoot, undefined, {signal: options.signal});
        const {sourceRoot: ignoredSourceRoot, ...resolved} = options;
        options = {...resolved, filename: await sourceResolver.entryId(options.filename, {signal: options.signal}), sourceResolver};
      }
      state = new RealmState(readRealmOptions(options, true), jobs, source, options.sourceType);
      if (options.snapshotBackend !== undefined || options.snapshotPath !== undefined)
        state.snapshotScheduler = createSnapshotScheduler(options);
      if (options.snapshot === undefined && options.entryPointArgs !== undefined) state.copyEntryPointArgs(options.entryPointArgs);
      if (options.sourceLocation !== undefined) state.resources.sourceLocation = options.sourceLocation;
      initialized();
      const result = await state.perform(async () => {
        let topLevel: InterpreterResult | undefined;
        if (options.snapshot !== undefined) {
          state!.initialize(options.entryPointArgs);
          topLevel = await suspendJob(state!.restoration!) ?? undefined;
          if (topLevel === undefined && options.sourceType !== "module" && state!.restoration !== undefined) throw new TypeError("Missing saved extension execution frame.");
        }
        topLevel ??= await state!.evaluateRaw(source, options.filename, false, options.sourceType);
        const execution = topLevel.snapshot.execution;
        const driver = execution === undefined ? undefined : asyncFunctionResultOwners.get(execution);
        const origin = driver?.generator === undefined ? undefined : getGeneratorOrigin(driver.generator);
        if (!topLevel.ok || state!.entryPointArgs === undefined || origin?.executionRoot?.entryPointArgs !== undefined) return topLevel;
        return await callEntryPoint({
          args: state!.entryPointArgs, filename: options.filename ?? "<input>",
          span: origin!.node.span,
          scope: state!.scope!, budget: state!.budget, compilation: state!.compilation,
          signal: state!.controller.signal, jobs, assertActive: state!.assertOpen,
          onYield: state!.checkpoint, shouldCheckpoint: () => state!.failure !== undefined && state!.failureSnapshot === undefined || (state!.snapshotScheduler?.checkpointDue ?? false),
          onExecution: execution => {state!.execution = execution;}
        });
      });
      if (result.ok && options.sourceType !== "module") encodeReplayData(result.returnValue);
      failed = !result.ok;
      completing = true;
      state.snapshotScheduler?.pause();
      await state.pendingCheckpoint;
      try {await state.snapshotScheduler?.finish();}
      catch (error) {
        if (!failed) throw error;
        console.warn("Failed to finish scheduled snapshots.", error);
      } finally {state.snapshotScheduler = undefined;}
      state.execution = result.snapshot.execution;
      try {snapshot = await state.dump();} catch (error) {snapshotError = error;}
      return {...result, snapshot: snapshot === undefined ? {
        version: 1, sourceHash: state.sourceModuleHash ?? hashSource(source), bindings: {},
        replayError: snapshotError instanceof Error ? snapshotError.message : String(snapshotError)
      } : JSON.parse(snapshot)};
    } catch (error) {
      failed = true;
      snapshotError = error;
      if (state?.failureSnapshot !== undefined) snapshot = JSON.stringify(state.failureSnapshot);
      if (state !== undefined && state.disposal === undefined) {
        try {await state.close();}
        catch (cleanup) {throw new AggregateError([error, cleanup], "Realm execution and cleanup failed.");}
      }
      throw error;
    } finally {
      initialized();
      try {if (state !== undefined && state.disposal === undefined) await state.close();}
      finally {
        if (sourceResolver !== undefined) {
          const disposal = sourceResolver.dispose();
          if (options.signal?.aborted) void disposal.catch(() => undefined);
          else await awaitWithSignal(disposal, options.signal).catch(error => {if (!failed) throw error;});
        }
        jobs.onFailureCheckpoint = undefined;
        jobs.finish();
      }
    }
  };
  const result = execute().catch(error => {
    snapshotError = error;
    throw error;
  });
  const capture = async (captureOptions: DumpOptions = {}) => {
    await ready;
    const paused = jobs.executionState === "paused";
    let resume = false;
    try {
      if (completing) await result;
      if (snapshotError !== undefined) throw snapshotError;
      if (snapshot !== undefined) return snapshot;
      if (!paused) {await jobs.pause(); resume = true;}
      if (completing) await result;
      if (snapshotError !== undefined) throw snapshotError;
      if (snapshot !== undefined) return snapshot;
      return await state!.dump();
    } catch (error) {
      if (captureOptions.onFailure !== "checkpoint" || (snapshotError === undefined && state?.failure === undefined)) throw error;
      await result.catch(() => undefined);
      if (snapshot !== undefined) return snapshot;
      const captureError = state?.failureSnapshotError?.reason;
      if (captureError !== undefined && !(captureError instanceof SnapshotNotReadyError)) throw captureError;
      throw snapshotError ?? error;
    } finally {if (resume && jobs.executionState !== "finished") jobs.resume();}
  };
  return attachExecutionControl(attachDumpController(result, {
    requestSnapshot: capture, requestCurrentSnapshot: capture
  }), jobs, options.signal);
}

function readRealmOptions(value: unknown, oneShot = false): RealmOptions {
  const options = readDataRecord(value, "Realm options");
  if (!oneShot && options.snapshot !== undefined) {
    const snapshot = readDataRecord(options.snapshot, "Realm snapshot");
    const saved = readDataRecord(snapshot.realm, "Realm snapshot options");
    if (typeof saved.classicScripts !== "boolean")
      throw new TypeError("Saved realm classicScripts must be a boolean.");
    if (options.classicScripts !== undefined && options.classicScripts !== saved.classicScripts)
      throw new TypeError("Cannot change classicScripts when restoring a realm.");
    for (const [key, entry] of Object.entries(saved)) {
      if (!["classicScripts", "classicScriptErrors", "stringCompilation", "callbackScheduling"].includes(key))
        throw new TypeError(`Unsupported saved realm option '${key}'.`);
      if (!Object.hasOwn(options, key)) options[key] = entry;
    }
  }
  const supported = new Set([
    "bindings",
    "hostCallResumeProvider",
    "hostInputIdentity",
    "modules",
    "sourceResolver",
    "extensions",
    "builtinOverrides",
    "grants",
    "budget",
    "signal",
    "sink",
    "randomSeed",
    "clock",
    "limits"
  ]);
  if (!oneShot) supported.add("stringCompilation");
  supported.add("snapshot");
  if (!oneShot) supported.add("classicScripts");
  if (!oneShot) supported.add("classicScriptErrors");
  if (!oneShot) supported.add("callbackScheduling");
  if (!oneShot) supported.add("sourceImportTimeoutMs");
  if (oneShot) for (const name of ["snapshotBackend", "snapshotPath", "snapshotIntervalMs", "snapshotWriteMaxAttempts", "snapshotWriteRetryDelayMs"])
    supported.add(name);
  for (const [key, entry] of Object.entries(options)) {
    if (supported.has(key) || (oneShot && (key === "filename" || key === "sourceType" || key === "sourceLocation" || key === "entryPointArgs" || entry === undefined))) continue;
    throw new TypeError(`Unsupported ${oneShot ? "extension-run" : "realm"} option '${key}'.`);
  }
  if (options.hostCallResumeProvider !== undefined && typeof options.hostCallResumeProvider !== "function")
    throw new TypeError("Realm hostCallResumeProvider must be a function.");
  if (options.callbackScheduling !== undefined && options.callbackScheduling !== "after-prefix")
    throw new TypeError("Realm callbackScheduling must be 'after-prefix'.");
  if (
    options.sourceImportTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.sourceImportTimeoutMs) ||
      Number(options.sourceImportTimeoutMs) < 1 ||
      Number(options.sourceImportTimeoutMs) > 2147483647)
  )
    throw new TypeError("Realm sourceImportTimeoutMs must be an integer between 1 and 2147483647.");
  if (options.stringCompilation !== undefined && options.stringCompilation !== "allow" && options.stringCompilation !== "deny")
    throw new TypeError("Realm stringCompilation must be 'allow' or 'deny'.");
  if (options.classicScriptErrors !== undefined && options.classicScriptErrors !== "fatal" && options.classicScriptErrors !== "report")
    throw new TypeError("Realm classicScriptErrors must be 'fatal' or 'report'.");
  if (options.classicScriptErrors === "report" && options.classicScripts !== true)
    throw new TypeError("Reporting classic Script errors requires classicScripts:true.");
  return options as RealmOptions;
}
