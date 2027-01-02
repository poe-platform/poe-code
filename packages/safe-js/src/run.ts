import {promiseContinuations, thenableResolvers} from "./interp/promise-continuations.js";
import {hostInputStates, reconnectHostInput, resolveHostInputIdentity, type HostInputProgress, type HostInputIdentity} from "./interp/host-input-state.js";
import {restore as restoreExecution} from "./snapshot/restore.js";
import type {SerializedSnapshot} from "./snapshot/serialize.js";
import {getGeneratorOrigin} from "./interp/closure-origin.js";
import {asyncFunctionResultOwners} from "./interp/async-function-driver.js";
import {promiseStates} from "./interp/promise-state.js";
import { createExecutionRoot } from "./parse/execution-root.js";
import {callEntryPoint} from "./entry-point.js";
import {SourceModuleGraph, type SourceResolver, type SourceModuleGraphSnapshot} from "./modules/source-graph.js";
import { createHostCallbackContext } from "#safe-js-platform";
import { attachExecutionControl, SandboxJobQueue, type ExecutionControl } from "./interp/jobs.js";
import { runWithExtensions, type RealmOptions } from "./realm.js";

import { hashCompilationSource, hashParsedAst, hashSource } from "./parse/hash.js";
import {dynamicCompilations, type DynamicCompilationProgress} from "./parse/dynamic-compilation.js";
import { retainValues, runResources, withRunResources, type RunResources } from "./interp/resources.js";
import { createReplayableRandom } from "./random.js";
import {
  SnapshotValidationError,
  attachErrorSpan,
  describeThrownValue,
  materializeWrappedErrorCause,
  replaceErrorStack,
  type ErrorSourceSpan
} from "./error/shape.js";
import type { ParseResult } from "./parse.js";
import {
  findRegexLiteral,
  parseExecutableModule,
  parseSourceModule,
  type Module,
  type SourceSpan,
  type Statement
} from "./parse/parser.js";
import { restore, type SafeJSSnapshot } from "./restore.js";
import {surfaceThrownValue} from "./interp/exceptions.js";
import { Budget, isFatalSandboxError, type CompileTicket } from "./interp/budget.js";
import { CompileScope } from "./interp/regex/compile-guard.js";
import {
  PromiseReplay,
  promiseReplayContext,
  type PromiseReplaySnapshot
} from "./interp/promise-replay.js";
import { awaitWithSignal, wrapCancelableBindings } from "./interp/cancel.js";
import { enterSnapshotRun } from "./interp/running-state.js";
import {
  createSandboxPromiseRejectionTracker,
  observeSandboxPromise,
  withSandboxPromiseRejectionTracker,
  type SandboxPromiseRejectionTracker
} from "./interp/promise-tracker.js";
import {
  HostCallJournal,
  UnresolvedReplayCapabilityError,
  isFatalHostError,
  type HostCallRecord,
  type HostCallReplay,
  type HostCallResumeProvider
} from "./interp/host-call.js";
import type { ConsoleSink } from "./interp/globals/console-json.js";
import { createBuiltinBindings } from "./interp/globals.js";
import { releaseObjectPrototype } from "./interp/object-model.js";
import {
  wrapCallerInjectedBindings,
  copyHostValueToSandbox,
  reconnectHostInputFunction,
  type CallerInjectedBinding
} from "./interp/host-bridge.js";
import {
  interpret,
  Scope,
  type InterpreterResult,
  type LoopIterationSnapshot
} from "./interp/interpreter.js";
import { consumeSettledHostCall } from "./interp/promise.js";
import {
  createSandboxPromise,
  allocateProducedSandboxValue,
  isSandboxClosure,
  isSandboxPromise,
  measureSandboxData,
  defaultDataMeasurementOptions,
  reconcileCompiledValues,
  type SandboxValue,
  type SandboxPromise
} from "./interp/values.js";
import { createModuleEnvironment, resolveModuleFunction, resolveModuleImports, resolveModuleNamespace, type ModuleEnvironment, type ModuleEnvironmentOptions, type ModuleRegistry } from "./modules/registry.js";
import { createModuleNamespace } from "./interp/module-namespace.js";
import {
  activateOtelSink,
  getActiveOtelSpan,
  safeAddEvent,
  type OtelSink
} from "./observability/otel.js";
import type { SnapshotBackend } from "./snapshot/backend.js";
import { attachDumpController, createDumpController } from "./snapshot/dump.js";
import {SnapshotNotReadyError} from "./snapshot/not-ready.js";
import { DUMP_FORMAT_VERSION, EXECUTION_SEMANTICS, inMemoryRunSnapshots, serializeSafeJSSnapshot } from "./snapshot/dump-format.js";
import { createSnapshotScheduler, type SnapshotScheduler } from "./snapshot/scheduler.js";
import { UnsnapshotableValueError } from "./snapshot/serialize.js";
import { createInputPromiseBinding, prepareReplayInputs, projectRestoredModuleInputs, projectHeapModuleInputs, reconnectInputPromises, type ReplayInputs } from "./snapshot/replay-inputs.js";
import {
  decodeReplayData,
  MissingReplayCapabilityError,
  type ReplayData
} from "./snapshot/replay-data.js";

export type RunOptions = {
  importSpecifiers?: readonly string[];
  sourceType?: "module";
  sourceResolver?: SourceResolver;
  sourceRoot?: string;
  extensions?: RealmOptions["extensions"];
  builtinOverrides?: RealmOptions["builtinOverrides"];
  grants?: RealmOptions["grants"];
  limits?: RealmOptions["limits"];
  bindings?: Record<string, CallerInjectedBinding>;
  hostInputIdentity?: HostInputIdentity;
  budget?: Budget;
  clock?: RunClock;
  entryPointArgs?: readonly unknown[];
  filename?: string;
  /** Trusted diagnostic mapping; re-supply when resuming a snapshot. Does not change source or execution. */
  sourceLocation?: (position: { line: number; column: number }) => { filename: string; line: number; column: number } | undefined;
  importMeta?: Record<string, unknown>;
  hostCallResumeProvider?: HostCallResumeProvider;
  modules?: ModuleRegistry;
  random?: RunRandom;
  randomSeed?: number;
  otelSink?: OtelSink;
  signal?: AbortSignal;
  snapshot?: SafeJSSnapshot;
  snapshotBackend?: SnapshotBackend;
  snapshotIntervalMs?: number;
  snapshotPath?: string;
  sink?: ConsoleSink;
};

export class UnhandledRejectionError extends Error {
  readonly reason: unknown;

  constructor(reason: unknown, span?: ErrorSourceSpan) {
    super(`Unhandled rejection: ${describeThrownValue(reason)}`);
    this.name = "UnhandledRejectionError";
    this.reason = reason;
    attachErrorSpan(this, span);
    replaceErrorStack(this);
  }
}

export type RunSnapshot = SafeJSSnapshot & {
  bindings: InterpreterResult["snapshot"]["bindings"];
  clock?: RunClockSnapshot;
  hostCalls?: HostCallRecord[];
  replay?: HostCallReplay;
  replayError?: string;
  promiseReplay?: PromiseReplaySnapshot;
  initialInputs?: ReplayData;
  entryPointArgs?: SandboxValue[];
  loopIterations?: Record<string, LoopIterationSnapshot>;
  pendingAwaits?: RunPendingAwaitSnapshot[];
  random?: {
    seed: number;
    state: number;
    initialState?: number;
    resumeState?: number;
  };
};

export type RunPendingAwaitSnapshot = {
  nodeId?: number;
  span: SourceSpan;
};

export type RunClockSnapshot = {
  next: number;
};

export type RunClock = {
  now?: () => number;
  restore?: (snapshot: RunClockSnapshot) => void;
  snapshot: () => RunClockSnapshot | undefined;
};

export type RunRandom = {
  next: () => number;
  seed: number;
  snapshot: () => number;
};

type WithRunSnapshot<TResult extends InterpreterResult> = TResult extends unknown
  ? Omit<TResult, "snapshot"> & {
      snapshot: RunSnapshot;
    }
  : never;

export type RunResult = WithRunSnapshot<InterpreterResult>;
export type RunPromise = Promise<RunResult> & ExecutionControl;


export function run(source: string, options: RunOptions = {}): RunPromise {
  const jobs = new SandboxJobQueue();
  if (options.extensions !== undefined || options.builtinOverrides !== undefined)
    return runWithExtensions(source, options, jobs);
  let moduleController: AbortController | undefined;
  const parentSignal = options.signal;
  const abortModule = () => moduleController?.abort(parentSignal?.reason);
  let capturePausedSnapshot: (() => RunSnapshot) | undefined;
  let requestCapture: (() => void) | undefined;
  const lifecycle = {
    hostCallbackDepth: 0,
    hostCallbackContext: createHostCallbackContext()
  };
  const dumpController = createDumpController(lifecycle, {
    isPaused: () => jobs.executionState === "paused",
    snapshot: () => capturePausedSnapshot?.()
  }, () => requestCapture?.());
  const promiseTracker = createSandboxPromiseRejectionTracker();
  const detachExecutionFailure = promiseTracker.onFatalRejection((error) => jobs.interrupt(error));
  let completedSnapshot: RunSnapshot | undefined;
  const execute = async () => {
    const budget = options.budget?.forkRealm() ?? new Budget();
    const operation = budget.acquireCompileOwner(true);
    const compilation = new CompileScope(operation.owner);
    const releaseRejections = retainValues(budget, () => promiseTracker.snapshot());
    let rootedResolver: Awaited<ReturnType<typeof import("./modules/source-files.js").createRootedSourceResolver>> | undefined;
    let failed = true;
    let inputHostCalls: HostCallJournal | undefined;
    try {
      let restoredSnapshot: SafeJSSnapshot | undefined;
      try { restoredSnapshot =
        options.snapshot === undefined
          ? undefined
          : restore(options.snapshot, { source,
            ...(options.importSpecifiers ? { importSpecifiers: options.importSpecifiers } : {}) }, operation.owner);
      } catch (error) {
        if (options.snapshot !== undefined &&
            (error instanceof SnapshotValidationError || isFatalSandboxError(error)) && error.code === "budgetExceeded") {
          completedSnapshot = options.snapshot as RunSnapshot;
          dumpController.finalize(completedSnapshot);
        }
        throw error;
      }
      if (restoredSnapshot?.realm !== undefined)
        throw new TypeError("Use createRealm to restore a persistent realm snapshot.");
      if ((options.sourceType ?? restoredSnapshot?.sourceType) === "module") {
        moduleController = new AbortController();
        if (parentSignal?.aborted) abortModule();
        else parentSignal?.addEventListener("abort", abortModule, {once: true});
        options = {...options, signal: moduleController.signal};
      }
      if (options.sourceRoot !== undefined) {
        if (options.sourceResolver !== undefined) throw new TypeError("Specify sourceRoot or sourceResolver, not both.");
        if ((options.sourceType ?? restoredSnapshot?.sourceType) !== "module") throw new TypeError("Source resolution requires sourceType: 'module'.");
        const {createRootedSourceResolver} = await import("./modules/source-files.js");
        rootedResolver = await createRootedSourceResolver(options.sourceRoot, undefined, {signal: options.signal});
        options = {...options, filename: await rootedResolver.entryId(options.filename, {signal: options.signal}), sourceResolver: rootedResolver};
      }
      if (options.sourceType === undefined && restoredSnapshot?.sourceType === undefined && options.sourceResolver !== undefined)
        throw new TypeError("Source resolution requires sourceType: 'module'.");
      const sourceType = options.sourceType ?? restoredSnapshot?.sourceType;
      const generator = options.random ?? createReplayableRandom({seed: options.randomSeed, snapshot: restoredSnapshot});
      const random = {seed: generator.seed, initialState: generator.snapshot(), generator};
      let restoredBuiltinBindings: ReturnType<typeof createBuiltinBindings> | undefined;
      const compilingSnapshot = restoredSnapshot?.sourceHash.startsWith("raw:") ? restoredSnapshot : undefined;
      let initialCompilation: DynamicCompilationProgress = {index: 0};
      let initialInput: HostInputProgress = {index: 0, copied: {}, frames: [], copies: []};
      hostInputStates.set(initialInput, {seen: new Map(), identity: options.hostInputIdentity});
      const inputReference = restoredSnapshot?.execution as {id?: number} | undefined;
      const inputSnapshot = (restoredSnapshot?.heap as SerializedSnapshot["heap"] | undefined)?.[String(inputReference?.id)]?.kind === "host-input" ? restoredSnapshot : undefined;
      const preparingSnapshot = compilingSnapshot ?? inputSnapshot;
      if (preparingSnapshot !== undefined) {
        let restored: ReturnType<typeof restoreExecution>;
        const inputObjects = new Map<string, object | symbol>();
        try {
          if (inputSnapshot !== undefined) {
            inputHostCalls = new HostCallJournal(inputSnapshot.sourceHash, readHostCallSnapshot(inputSnapshot), options.hostCallResumeProvider, inputSnapshot.replay as HostCallReplay | undefined, budget, operation.owner);
            inputHostCalls.resumeExecution();
            for (const id of inputHostCalls.inputPromiseOrder()) createInputPromiseBinding(undefined, id,
              {budget, compileOwner: operation.owner, hostCalls: inputHostCalls, signal: options.signal, lifecycle});
            const heap = inputSnapshot.heap as NonNullable<SerializedSnapshot["heap"]>;
            for (const frame of Object.values(heap)) {
              if (frame.kind !== "host-input") continue;
              for (const [native, guest] of frame.copies) {
                const closure = typeof guest === "object" && guest !== null && "kind" in guest && guest.kind === "ref" ? heap[String(guest.id)] : undefined;
                if (closure?.kind !== "host-function" && closure?.kind !== "module-function") continue;
                if (!("id" in native) || options.hostInputIdentity === undefined) throw new TypeError("Restoring this input requires hostInputIdentity.");
                const value = resolveHostInputIdentity(native.id, options.hostInputIdentity, inputObjects);
                const capability = closure.kind === "host-function" ? closure.capability : `host:${JSON.stringify([closure.module, ...closure.path])}`;
                reconnectHostInputFunction(value, capability, {budget, compileOwner: operation.owner, hostCalls: inputHostCalls, signal: options.signal, lifecycle});
              }
            }
          }
          restored = restoreExecution({sourceHash: preparingSnapshot.sourceHash,
          ...(sourceType === undefined ? {} : {sourceType}), currentAstNodeId: 0,
          scopeChain: [{id: "root", bindings: {execution: preparingSnapshot.execution as import("./snapshot/serialize.js").SerializedSnapshotValue}}],
          heap: preparingSnapshot.heap as SerializedSnapshot["heap"], callStack: [], pendingPromises: [], moduleBindings: {}
        }, {source, importSpecifiers: options.importSpecifiers, budget, hostCalls: inputHostCalls,
          moduleOptions: {hostInputIdentity: options.hostInputIdentity},
          globals: {sink: options.sink, random: generator.next, clock: options.clock}}, operation.owner);
          restoredBuiltinBindings = restored.builtinBindings;
        }
        catch (error) {
          if (error instanceof SnapshotValidationError && error.code === "budgetExceeded" ||
              isFatalSandboxError(error) && error.code === "budgetExceeded") {
            completedSnapshot = preparingSnapshot as RunSnapshot;
            dumpController.finalize(completedSnapshot);
          }
          throw error;
        }
        const execution = restored.currentScope.lookup("execution");
        if (inputSnapshot !== undefined) {
          if (!execution.found || !hostInputStates.has(execution.value as object)) throw new TypeError("Missing host input frame.");
          initialInput = execution.value as unknown as HostInputProgress;
          for (let frame: HostInputProgress | undefined = initialInput; frame !== undefined; frame = frame.previous as unknown as HostInputProgress | undefined) {
            hostInputStates.get(frame)!.objects = new Map([...hostInputStates.get(frame)!.objects ?? [], ...inputObjects]);
            reconnectHostInput(frame, options.hostInputIdentity);
          }
        } else {
          if (!execution.found || !dynamicCompilations.has(execution.value as object)) throw new TypeError("Missing initial compiler frame.");
          initialCompilation = execution.value as unknown as DynamicCompilationProgress;
        }
        restoredSnapshot = undefined;
      }
      if (sourceType === "module" && options.entryPointArgs !== undefined)
        throw new TypeError("Source modules do not support entryPointArgs.");
      const durable = restoredSnapshot?.execution !== undefined || restoredSnapshot?.moduleGraph !== undefined;
      if (!durable && (restoredSnapshot?.replay as HostCallReplay | undefined)?.version === 3)
        throw new TypeError("A continuation journal requires a saved execution frame or module graph.");
      const promiseReplay = durable || restoredSnapshot === undefined
        ? undefined : new PromiseReplay(restoredSnapshot.promiseReplay);
      const executionResult = await promiseReplayContext.run(promiseReplay, async () => {
        const deactivateOtelSink = activateOtelSink(options.otelSink);
        let leaveSnapshotRun: (() => void) | undefined;
        let leaveHostReplay: (() => void) | undefined;
        let leaveInputReplay: (() => void) | undefined;
        let sourceGraph: SourceModuleGraph | undefined;
        let executionFrame: SandboxPromise | undefined;
        let captureExecutionSnapshot: (() => RunSnapshot) | undefined;
        let createFailureSnapshot: (() => RunSnapshot) | undefined;
        let cancellationSnapshot: RunSnapshot | undefined;
        let cancellationSnapshotError: { reason: unknown } | undefined;
        let restoringExecution = durable;
        let snapshotScheduler: SnapshotScheduler<RunSnapshot> | undefined;
        const captureCancellationSnapshot = () => {
          try {
            const capture = captureExecutionSnapshot ?? createFailureSnapshot;
            if (capture !== undefined) cancellationSnapshot = JSON.parse(serializeSafeJSSnapshot(capture())) as RunSnapshot;
          } catch (reason) {
            cancellationSnapshotError = { reason };
          }
        };
        options.signal?.addEventListener("abort", captureCancellationSnapshot, { once: true });
        try {
          const executionSemantics =
            restoredSnapshot?.executionSemantics === "jobs-v6" ||
            restoredSnapshot?.executionSemantics === "jobs-v7" ||
            restoredSnapshot?.executionSemantics === "jobs-v8"
              ? restoredSnapshot.executionSemantics
              : EXECUTION_SEMANTICS;
          const functionSourceText = executionSemantics === "jobs-v8" || executionSemantics === EXECUTION_SEMANTICS;
          runResources.getStore()!.functionSourceText = functionSourceText;
          runResources.getStore()!.hostDataMetadata = executionSemantics === EXECUTION_SEMANTICS;
          if (options.sourceLocation !== undefined) runResources.getStore()!.sourceLocation = options.sourceLocation;
          const convertInitialInput = <TValue>(convert: () => TValue): TValue =>
            executionSemantics === "jobs-v6" ? convert() : promiseReplayContext.exit(convert);
          if (restoredSnapshot !== undefined) {
            leaveSnapshotRun = enterSnapshotRun(options.snapshot ?? restoredSnapshot);
          }
          promiseReplay?.attachBudget(budget);
          const filename = options.filename ?? (sourceType === "module" ? "<realm>" : "<input>");
          let parsedSource: ReturnType<typeof parseSourceModule> | undefined;
          let module: Module;
          let sourceHash: string;
          let executionSourceHash: string | undefined;
          const admittedSource = (restoredSnapshot !== undefined && !restoredSnapshot.sourceHash.startsWith("raw:")) || inputSnapshot !== undefined;
          const resumeSourceSteps = restoredSnapshot === undefined && inputSnapshot === undefined ? undefined : budget.suspendStepCounting();
          try {
            try {
              parsedSource = sourceType === "module" ? parseSourceModule(source, filename, operation.owner, {
                sharedPositions: true, compactAst: true, progress: initialCompilation,
                admittedSource
              }) : undefined;
              module = parsedSource?.module ?? parseExecutableModule(source, filename, operation.owner, options.importSpecifiers, initialCompilation, admittedSource);
            } catch (error) {
              if (restoredSnapshot === undefined && isFatalSandboxError(error) && error.code === "budgetExceeded" && dynamicCompilations.has(initialCompilation)) {
                const snapshot: RunSnapshot = {version: DUMP_FORMAT_VERSION, executionSemantics,
                  sourceHash: hashCompilationSource(source, sourceType, options.importSpecifiers),
                  ...(sourceType === undefined ? {} : {sourceType}), bindings: {}, execution: initialCompilation};
                inMemoryRunSnapshots.set(snapshot, source);
                dumpController.finalize(snapshot);
                completedSnapshot = snapshot;
              }
              throw error;
            }
            promiseReplay?.validateNodes(module);
            sourceHash = parsedSource !== undefined ? hashParsedAst(parsedSource, functionSourceText) :
              findRegexLiteral(module) === undefined && options.importSpecifiers === undefined
                ? hashSource(source, operation.owner, functionSourceText, undefined, admittedSource)
                : hashParsedAst(module, functionSourceText);
            if (durable) executionSourceHash = sourceType === "module" ? sourceHash : options.importSpecifiers === undefined
              ? hashSource(source, operation.owner, true, undefined, admittedSource) : hashParsedAst(module);
          } finally {resumeSourceSteps?.();}
          const createHostCalls = () => inputHostCalls ?? new HostCallJournal(
            sourceHash,
            readHostCallSnapshot(restoredSnapshot),
            options.hostCallResumeProvider,
            restoredSnapshot?.replay,
            budget,
            operation.owner
          );
          const hostCalls = !durable ? createHostCalls() : promiseReplayContext.exit(createHostCalls);
          if (restoredSnapshot === undefined) hostCalls.resumeExecution();
          leaveHostReplay = hostCalls.dispose.bind(hostCalls);
          promiseReplay?.validateCallbacks(hostCalls.callbackPositions());
          const interpreterSnapshot =
            restoredSnapshot?.replay === undefined && hasLoopIterationSnapshot(restoredSnapshot)
              ? {
                  ...(restoredSnapshot as RunSnapshot),
                  resumeNodeId: (restoredSnapshot as RunSnapshot).pendingAwaits?.[0]?.nodeId
                }
              : undefined;
          const builtinBindings = !durable ? restoredBuiltinBindings ?? createBuiltinBindings({
            compileOwner: operation.owner,
            budget,
            hostCalls,
            sink: options.sink,
            random: random?.generator.next,
            clock: options.clock
          }) : {};
          const nativePromises = new WeakMap<object, SandboxPromise>();
          if (inputSnapshot !== undefined) {
            for (let frame: HostInputProgress | undefined = initialInput; frame !== undefined; frame = frame.previous as unknown as HostInputProgress | undefined) {
              for (const [native, guest] of hostInputStates.get(frame)!.seen)
                if (isSandboxPromise(guest)) nativePromises.set(native, guest);
            }
          }
          const inputPromiseReplacements = new WeakMap<SandboxPromise, SandboxPromise>();
          const restoredInputPromises = new Map<SandboxPromise, string>();
          const prepareInputPromise = (promise: SandboxPromise | undefined, id: string): SandboxPromise => {
            if (promise !== undefined && hostCalls.identifyPromise(promise) !== undefined) return promise;
            const binding = createInputPromiseBinding(promise, id, {
              budget, hostCalls, compileOwner: compilation.owner, signal: options.signal, lifecycle,
              promiseReplacements: inputPromiseReplacements
            });
            // The saved heap reconnects this operation. Preparing legacy inputs must not issue it again.
            if (restoringExecution) {
              if (promise !== undefined) restoredInputPromises.set(promise, id);
              return createSandboxPromise(Promise.resolve(undefined), {trackReplay: false});
            }
            const prepared = binding.call([]) as SandboxPromise;
            hostCalls.registerInputPromise(prepared);
            if (promise !== undefined) inputPromiseReplacements.set(promise, prepared);
            return prepared;
          };
          let suppliedBindings = options.bindings;
          if (durable && suppliedBindings !== undefined) {
            const required = new Set<string>();
            const pending: unknown[] = [restoredSnapshot?.initialInputs];
            while (pending.length > 0) {
              const value = pending.pop();
              if (value === null || typeof value !== "object") continue;
              const entry = value as Record<string, unknown>;
              if ((entry.tag === "capability" || entry.tag === "promise-capability" ||
                  entry.kind === "capability" || entry.kind === "promise-capability") && typeof entry.id === "string") {
                let path: unknown;
                try {path = JSON.parse(entry.id);}
                catch {continue;} // The input decoder validates reachable capability paths.
                if (Array.isArray(path) && path[0] === "bindings" && typeof path[1] === "string") required.add(path[1]);
              }
              for (const child of Object.values(entry)) if (child !== null && typeof child === "object") pending.push(child);
            }
            // A foreign realm can retain a host binding absent from the caller's initial inputs.
            for (const value of Object.values(restoredSnapshot?.heap ?? {})) {
              const entry = value as {kind?: string; capability?: string};
              if (entry.kind !== "host-function" || typeof entry.capability !== "string" || !entry.capability.startsWith("host:")) continue;
              let path: unknown;
              try {path = JSON.parse(entry.capability.slice("host:".length));}
              catch {continue;} // Heap validation reports malformed capability identities.
              if (Array.isArray(path) && path[0] === "<bindings>" && typeof path[1] === "string") required.add(path[1]);
            }
            // Data already belongs to the saved heap. Only external capabilities
            // need the caller's current values to reconnect their implementations.
            suppliedBindings = Object.fromEntries(Object.getOwnPropertyNames(suppliedBindings).flatMap(name =>
              required.has(name) && Object.getOwnPropertyDescriptor(suppliedBindings!, name)?.enumerable
                ? [[name, suppliedBindings![name]]] : []));
          }
          const legacyInputs = restoredSnapshot?.initialInputs;
          const copyInput = (value: unknown, name: string) => copyHostValueToSandbox(value, [], {
            budget, compileOwner: operation.owner, hostCalls, signal: options.signal, lifecycle, nativePromises,
            registerCapabilities: true, moduleId: "<bindings>", capabilityPath: [name], dataOnly: true,
            prepareInputPromise: (create, id) => prepareInputPromise(create(), JSON.stringify(JSON.parse(id).slice(1)))
          }, {seen: new WeakMap()}, "<root>");
          function failInput(error: unknown): never {
            if (isFatalSandboxError(error) && error.code === "budgetExceeded") {
              const snapshot: RunSnapshot = {version: DUMP_FORMAT_VERSION, executionSemantics, sourceHash,
                ...(sourceType === undefined ? {} : {sourceType}), bindings: {}, execution: initialInput,
                replay: hostCalls.snapshotReplay()};
              inMemoryRunSnapshots.set(snapshot, source);
              completedSnapshot = snapshot;
              try {completedSnapshot = JSON.parse(serializeSafeJSSnapshot(snapshot)) as RunSnapshot;}
              catch { /* Preserve the budget failure; dump reports unsupported recovery data. */ }
              dumpController.finalize(completedSnapshot);
            }
            throw error;
          }
          let bindingInput = initialInput;
          while (bindingInput.previous !== undefined) bindingInput = bindingInput.previous as unknown as HostInputProgress;
          let metadataInput = initialInput;
          while (metadataInput.section === "module" || metadataInput.section === "entry") metadataInput = metadataInput.previous as unknown as HostInputProgress;
          let callerBindings: Record<string, SandboxValue>;
          let importMeta: Record<string, SandboxValue>;
          try {
            callerBindings = initialInput.section !== undefined
              ? bindingInput.copied as Record<string, SandboxValue>
              : convertInitialInput(() => suppliedBindings === undefined && inputSnapshot === undefined ? {}
                : wrapCallerInjectedBindings(suppliedBindings ?? {}, {
                  budget, compileOwner: operation.owner, hostCalls, moduleId: "<bindings>",
                  signal: options.signal, lifecycle, nativePromises,
                  prepareInputPromise: durable ? undefined : (create, id) => prepareInputPromise(create(), id)
                }, initialInput, options.hostInputIdentity));
            if (initialInput.section === "module" || initialInput.section === "entry") importMeta = (metadataInput.copied as Record<string, SandboxValue>).importMeta as Record<string, SandboxValue>;
            else if (restoredSnapshot === undefined) {
              if (initialInput.section !== "importMeta") {
                const previous = initialInput;
                initialInput = {section: "importMeta", previous: previous as unknown as SandboxValue,
                  index: 0, copied: {}, frames: [], copies: []};
                hostInputStates.set(initialInput, {seen: new Map(), identity: options.hostInputIdentity});
              }
              importMeta = convertInitialInput(() => wrapCallerInjectedBindings({importMeta: (options.importMeta ?? {}) as CallerInjectedBinding}, {
                budget, compileOwner: operation.owner, hostCalls, signal: options.signal, lifecycle, nativePromises,
                moduleId: "<bindings>", dataOnly: true,
                prepareInputPromise: (create, id) => prepareInputPromise(create(), JSON.stringify(JSON.parse(id).slice(1)))
              }, initialInput, options.hostInputIdentity).importMeta as Record<string, SandboxValue>);
            } else importMeta = convertInitialInput(() => durable && legacyInputs === undefined ? {}
              : copyInput(options.importMeta ?? {}, "importMeta") as Record<string, SandboxValue>);
          } catch (error) {failInput(error);}
          if (restoredSnapshot?.migration !== undefined) {
            if (Object.hasOwn(importMeta, "migration"))
              throw new TypeError(
                "import.meta.migration is reserved for migrated checkpoint state."
              );
            Object.defineProperty(importMeta, "migration", {
              value: decodeReplayData(restoredSnapshot.migration.state, {}, compilation),
              enumerable: true,
              configurable: true,
              writable: true
            });
          }
          let moduleEnvironment: ModuleEnvironment | undefined;
          const suppliedModules = durable && restoredSnapshot?.initialInputs !== undefined && options.modules !== undefined
            ? projectRestoredModuleInputs(options.modules, restoredSnapshot.initialInputs as ReplayData)
            : durable && options.modules !== undefined ? projectHeapModuleInputs(options.modules, restoredSnapshot?.heap as SerializedSnapshot["heap"]) : options.modules;
          const moduleOptions: ModuleEnvironmentOptions = {budget,compileOwner:operation.owner,hostCalls,signal:options.signal,nativePromises,
            input: restoredSnapshot === undefined ? initialInput : undefined, hostInputIdentity: options.hostInputIdentity,
            prepareInputPromise: legacyInputs === undefined ? (create, id) => prepareInputPromise(create(), id) : undefined};
          const moduleInputOwner = {};
          let moduleInputSize = 0;
          let imports: Record<string, SandboxValue>;
          try {
            imports = convertInitialInput(() => {
              moduleEnvironment = createModuleEnvironment(suppliedModules, moduleOptions);
              return sourceType === "module" || durable && legacyInputs === undefined ? {} : resolveModuleImports(module, suppliedModules, {
                environment: moduleEnvironment, budget, compileOwner: operation.owner, hostCalls,
                signal: options.signal, allowMissing: restoredSnapshot?.initialInputs !== undefined
              });
            });
          } catch (error) {
            initialInput = moduleOptions.input ?? initialInput;
            failInput(error);
          }
          initialInput = moduleOptions.input ?? initialInput;
          let preparedEntry: SandboxValue[] | undefined;
          try {
            if (initialInput.section === "entry" || options.entryPointArgs !== undefined && !(durable && legacyInputs === undefined)) {
              if (initialInput.section !== "entry") {
                initialInput = {section: "entry", previous: initialInput as unknown as SandboxValue,
                  entry: [...options.entryPointArgs!], copied: [], index: 0, frames: [], copies: []};
                hostInputStates.set(initialInput, {seen: new Map(), identity: options.hostInputIdentity});
              }
              preparedEntry = convertInitialInput(() => wrapCallerInjectedBindings(initialInput.entry as unknown as Record<string, CallerInjectedBinding>, {
                budget, compileOwner: operation.owner, hostCalls, signal: options.signal, lifecycle, nativePromises,
                dataOnly: true, moduleId: "<bindings>", capabilityPath: ["entryPointArgs"],
                prepareInputPromise: (create, id) => prepareInputPromise(create(), JSON.stringify(JSON.parse(id).slice(1)))
              }, initialInput, options.hostInputIdentity)) as unknown as SandboxValue[];
              allocateProducedSandboxValue(preparedEntry, budget);
            }
          } catch (error) {failInput(error);}
          for (let frame: HostInputProgress | undefined = initialInput; frame !== undefined; frame = frame.previous as unknown as HostInputProgress | undefined)
            hostInputStates.delete(frame);
          moduleOptions.input = undefined;
          const values: ReplayInputs = {bindings: callerBindings, imports, entryPointArgs: preparedEntry, importMeta};
          const initialInputs = legacyInputs === undefined ? {values, snapshot: undefined} : prepareReplayInputs<ReplayInputs>(
            values, legacyInputs,
            prepareInputPromise,
            hostCalls.rebindHostCapability.bind(hostCalls),
            compilation,
            hostCalls.registerInputSymbols.bind(hostCalls),
            hostCalls.inputPromiseOrder(),
            durable
          );
          leaveInputReplay = () => {
            budget.setRetainedDataUsage(initialInputs,0);
            budget.setRetainedDataUsage(moduleInputOwner,0);
          };
          if (moduleEnvironment !== undefined) {
            moduleOptions.prepareNamespace = (namespace,name) => {
              const prepared = "prepareNamespace" in initialInputs ? initialInputs.prepareNamespace(namespace,name) : namespace;
              const included = new Set<CompileTicket>();
              const size = measureSandboxData([prepared],{...defaultDataMeasurementOptions,ignoreClosureCaptures:true,compileTickets:included});
              budget.reconcileCompileData(moduleInputSize+size,included,included,moduleInputOwner);
              moduleInputSize += size;
              return prepared;
            };
            for (const name of Object.keys(initialInputs.snapshot?.namespaceRoots ?? {})) {
              if (moduleEnvironment.available.includes(name)) resolveModuleNamespace(moduleEnvironment,name,false);
              else {
                moduleEnvironment.available.push(name);
                moduleEnvironment.namespaces[name] = createModuleNamespace({});
              }
            }
            for (const [name, namespace] of Object.entries(moduleEnvironment.namespaces))
              if ("captureNamespace" in initialInputs) initialInputs.captureNamespace(namespace as Record<string,SandboxValue>,name);
          }
          if (durable && legacyInputs === undefined && moduleEnvironment !== undefined) {
            const heap = restoredSnapshot?.heap as NonNullable<SerializedSnapshot["heap"]>;
            const pending: unknown[] = Object.values(heap).flatMap(node => node.kind === "scope-frame"
              ? node.cells.flatMap(cell => cell.initialized ? [cell.value] : []) : []);
            const seen = new Set<unknown>();
            while (pending.length > 0) {
              const value = pending.pop();
              if (value === null || typeof value !== "object" || seen.has(value)) continue;
              seen.add(value);
              const ref = value as {kind?: string; id?: number};
              const node = ref.kind === "ref" ? heap[String(ref.id)] : undefined;
              if (node?.kind === "module-function") {
                try {resolveModuleFunction(moduleEnvironment, {module: node.module, path: node.path});}
                catch (error) {
                  // Heap restoration preserves missing operations and reports
                  // recovery failure on use, including iterator cleanup.
                  if (!(error instanceof UnresolvedReplayCapabilityError)) throw error;
                }
              } else if (node === undefined) {
                for (const child of Object.values(value)) pending.push(child);
              } else if (node.kind !== "scope-frame" && node.kind !== "module-namespace" && node.kind !== "intrinsic") pending.push(node);
            }
          }
          hostCalls.validateHostCapabilities();
          const inputTickets = new Set<CompileTicket>();
          const inputSize = measureSandboxData(
            [
              ...Object.values(initialInputs.values.bindings),
              ...Object.values(initialInputs.values.imports),
              ...(initialInputs.values.entryPointArgs ?? []),
              initialInputs.values.importMeta
            ],
            { ...defaultDataMeasurementOptions, ignoreClosureCaptures: true, compileTickets: inputTickets }
          );
          budget.reconcileCompileData(inputSize, inputTickets, inputTickets, initialInputs);
          let entryPointArgs = initialInputs.values.entryPointArgs;
          if (entryPointArgs !== undefined) allocateProducedSandboxValue(entryPointArgs, budget);
          const cancelableCallerBindings = wrapCancelableBindings(
            initialInputs.values.bindings,
            options.signal
          );

          const scope = new Scope(
            builtinBindings,
            undefined,
            undefined,
            { chargeData: false },
            interpreterSnapshot?.bindings as Record<string, SandboxValue> | undefined
          );
          const callerScope = scope.child(cancelableCallerBindings, {globalEnvironment: true});
          let executionScope = new Scope(
            initialInputs.values.imports,
            callerScope,
            initialInputs.values.importMeta,
            { functionBoundary: true }
          );
          executionScope.moduleEnvironment = moduleEnvironment;
          const resources = runResources.getStore();
          const createRunSnapshot = (input: Omit<Parameters<typeof buildRunSnapshot>[0], "promiseTracker" | "source" | "resources">) => buildRunSnapshot({
            ...input, entryPointArgs, source, promiseTracker, resources, ...(sourceType === "module" ? {sourceType} : {}),
            ...(sourceGraph === undefined ? {} : {bindings: {}, moduleGraph: sourceGraph.snapshot()})
          });
          const activeSnapshotScheduler = createSnapshotScheduler<RunSnapshot>({
            snapshotBackend: options.snapshotBackend,
            snapshotIntervalMs: options.snapshotIntervalMs,
            snapshotPath: options.snapshotPath
          });
          snapshotScheduler = activeSnapshotScheduler;
          createFailureSnapshot = () =>
            createRunSnapshot({
              executionSemantics,
              migration: restoredSnapshot?.migration,
              bindings: executionScope.snapshot().bindings,
              clock: options.clock,
              hostCalls,
              initialInputs: initialInputs.snapshot,
              promiseReplay,
              random,
              sourceHash
            });
          capturePausedSnapshot = createFailureSnapshot;
          const fallbackFailureSnapshot = createFailureSnapshot;
          let checkpointGeneration = 0;
          const publishCheckpoint = (capture: (frame?: SandboxPromise) => RunSnapshot, frame?: SandboxPromise) => {
            if (frame !== undefined && asyncFunctionResultOwners.get(frame)?.phase === "done") frame = executionFrame;
            else if (frame !== undefined) executionFrame = frame;
            capturePausedSnapshot = () => capture(frame);
            const generation = ++checkpointGeneration;
            let retry = false;
            const captureStable = () => {
              try { return JSON.parse(serializeSafeJSSnapshot(capture(frame))) as RunSnapshot; }
              catch (error) { if (error instanceof SnapshotNotReadyError) retry = true; throw error; }
            };
            createFailureSnapshot = () => {
              if (sourceGraph !== undefined || frame !== undefined && asyncFunctionResultOwners.get(frame)?.phase === "waiting") {
                try { return captureStable(); }
                catch (error) { if (!(error instanceof SnapshotNotReadyError)) throw error; }
              }
              return fallbackFailureSnapshot();
            };
            if (sourceGraph !== undefined || frame !== undefined && asyncFunctionResultOwners.get(frame)?.phase === "waiting") {
              activeSnapshotScheduler.onYield(captureStable);
              dumpController.onYield(captureStable);
            } else retry = true;
            requestCapture = () => { void jobs.drain().then(() => {
              if (generation !== checkpointGeneration || (sourceGraph === undefined && frame !== undefined && asyncFunctionResultOwners.get(frame)?.phase !== "waiting")) return;
              activeSnapshotScheduler.onYield(captureStable);
              dumpController.onYield(captureStable);
            }).catch(error => dumpController.fail(error)); };
            if (retry) requestCapture();
          };
          const captureExecution = (frame: SandboxPromise) => {
            executionFrame = frame;
            capturePausedSnapshot = captureExecutionSnapshot = () => createRunSnapshot({executionSemantics, migration: restoredSnapshot?.migration,
              bindings: executionScope.snapshot().bindings, execution: frame, clock: options.clock,
              hostCalls, initialInputs: initialInputs.snapshot, promiseReplay, random, sourceHash});
          };
          jobs.onFailureCheckpoint = () => {
            if (cancellationSnapshot !== undefined) return;
            try {
              cancellationSnapshot = JSON.parse(serializeSafeJSSnapshot((captureExecutionSnapshot ?? createFailureSnapshot!)())) as RunSnapshot;
              cancellationSnapshotError = undefined;
            } catch (reason) { cancellationSnapshotError = {reason}; }
          };
          let snapshotIteration = 0;
          let restoredEntryPoint = false;
          let moduleEntryId = filename;
          const onRestoredYield: NonNullable<import("./interp/async.js").AsyncEvaluationContext["onYield"]> = point => {
            const capture = () => createRunSnapshot({executionSemantics, migration: restoredSnapshot?.migration,
              bindings: executionScope.snapshot().bindings, execution: executionFrame,
              clock: options.clock, hostCalls, initialInputs: initialInputs.snapshot, promiseReplay, random,
              pendingAwaits: sourceGraph === undefined ? [createPendingAwaitSnapshot(point)] : undefined, sourceHash});
            publishCheckpoint(capture, executionFrame);
          };
          if (sourceType === "module") {
            sourceGraph = new SourceModuleGraph({
              scope: callerScope, modules: moduleEnvironment!, resolver: options.sourceResolver ?? (() => undefined),
              jobs, budget, compilation, signal: options.signal, serializePreparation: true,
              shouldCheckpoint: () => activeSnapshotScheduler.checkpointDue,
              onYield: onRestoredYield, onCheckpointReady: () => requestCapture?.()
            });
            captureExecutionSnapshot = fallbackFailureSnapshot;
          }
          if (durable && restoredSnapshot !== undefined) {
            hostCalls.resumeExecution();
            if (legacyInputs === undefined) for (const id of hostCalls.inputPromiseOrder()) prepareInputPromise(undefined, id);
            const restored = restoreExecution({...(sourceType === "module" ? {sourceType} : {}), sourceHash: executionSourceHash!, currentAstNodeId: 0,
              scopeChain: [{id: "root", bindings: {
                ...(restoredSnapshot.entryPointArgs === undefined ? {} : {entryPointArgs: restoredSnapshot.entryPointArgs as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.execution === undefined ? {} : {execution: restoredSnapshot.execution as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.moduleGraph === undefined ? {} : {moduleGraph: restoredSnapshot.moduleGraph as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.hostCalls === undefined ? {} : {hostCalls: restoredSnapshot.hostCalls as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.unobservedPromises === undefined ? {} : {unobservedPromises: restoredSnapshot.unobservedPromises as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.queuedPromiseJobs === undefined ? {} : {queuedPromiseJobs: restoredSnapshot.queuedPromiseJobs as import("./snapshot/serialize.js").SerializedSnapshotValue}),
                ...(restoredSnapshot.pendingHostCalls === undefined ? {} : {pendingHostCalls: restoredSnapshot.pendingHostCalls as import("./snapshot/serialize.js").SerializedSnapshotValue})}}],
              heap: (restoredSnapshot.heap ?? {}) as SerializedSnapshot["heap"], callStack: [], pendingPromises: [], moduleBindings: {}
            }, {source, importSpecifiers: options.importSpecifiers, budget, hostCalls, hostBindings: restoredSnapshot.hostBindings as import("./snapshot/serialize.js").SerializedSnapshotValue | undefined,
              sharedStorage: restoredSnapshot.sharedStorage as import("./snapshot/serialize.js").SerializedSnapshotValue | undefined, modules: suppliedModules,
              moduleOptions: {nativePromises,promiseReplacements:inputPromiseReplacements,hostInputIdentity:options.hostInputIdentity,
                prepareInputPromise: legacyInputs === undefined ? (create, id) => prepareInputPromise(create(), id) : undefined}, signal: options.signal, jobs,
              globals: {sink: options.sink, random: random.generator.next, clock: options.clock}, shouldCheckpoint: () => activeSnapshotScheduler.checkpointDue, onYield: onRestoredYield}, operation.owner);
            for (const [promise, id] of restoredInputPromises) {
              const record = hostCalls.records.find(record => record.moduleId === "<inputs>" && record.operation === id);
              const saved = record === undefined ? undefined : hostCalls.resolvePromise(`${record.id}/promise`);
              if (saved !== undefined) inputPromiseReplacements.set(promise, saved);
            }
            restoredInputPromises.clear();
            if (legacyInputs === undefined) reconnectInputPromises({bindings: options.bindings,
              entryPointArgs: options.entryPointArgs, moduleNamespaces: options.modules, importMeta: options.importMeta}, hostCalls, nativePromises, budget);
            const args = restored.currentScope.lookup("entryPointArgs");
            if (args.found) {
              if (!Array.isArray(args.value)) throw new TypeError("Invalid saved entry-point arguments.");
              entryPointArgs = args.value;
            }
            const unobserved = restored.currentScope.lookup("unobservedPromises");
            if (unobserved.found) {
              if (!Array.isArray(unobserved.value) || !unobserved.value.every(isSandboxPromise))
                throw new TypeError("Invalid saved unobserved promises.");
              promiseTracker.restore(unobserved.value);
            }
            const graphBinding = restored.currentScope.lookup("moduleGraph");
            if (sourceGraph !== undefined && graphBinding.found) {
              const graph = graphBinding.value as unknown as SourceModuleGraphSnapshot;
              sourceGraph.restore(graph);
              moduleEntryId = graph.entry ?? filename;
            }
            const binding = restored.currentScope.lookup("execution");
            if (sourceGraph === undefined) {
              if (!binding.found || !isSandboxPromise(binding.value)) throw new TypeError("Missing saved execution frame.");
              captureExecution(binding.value);
            }
            const restoredCalls = restored.currentScope.lookup("hostCalls");
            if (restoredCalls.found && Array.isArray(restoredCalls.value)) {
              for (const saved of restoredCalls.value as unknown as HostCallRecord[]) {
                const record = hostCalls.records.find(record => record.id === saved.id);
                if (record !== undefined && saved.outcome !== undefined) record.outcome = saved.outcome;
              }
            }
            const driver = executionFrame === undefined ? undefined : asyncFunctionResultOwners.get(executionFrame);
            const origin = driver?.generator === undefined ? undefined : getGeneratorOrigin(driver.generator);
            if (sourceGraph === undefined) {
              if (origin?.executionRoot === undefined) throw new TypeError("Missing saved execution root.");
              executionScope = origin.scope;
              restoredEntryPoint = restoredSnapshot.completed === true || origin.executionRoot.entryPointArgs !== undefined;
            }
            restoringExecution = false;
            await restored.activateAtomicWaits();
            publishCheckpoint(() => createRunSnapshot({executionSemantics, migration: restoredSnapshot.migration,
              bindings: executionScope.snapshot().bindings, execution: executionFrame,
              clock: options.clock, hostCalls, initialInputs: initialInputs.snapshot, promiseReplay, random,
              pendingAwaits: restoredSnapshot.pendingAwaits as RunPendingAwaitSnapshot[] | undefined, sourceHash}), executionFrame);
          }

          if (sourceGraph !== undefined && !durable) sourceGraph.register({id: filename, source}, parsedSource);
          const moduleEvaluation = sourceGraph?.evaluateSource({id: moduleEntryId, source});
          if (sourceGraph !== undefined) publishCheckpoint(() => createRunSnapshot({executionSemantics,
            bindings: {}, clock: options.clock, hostCalls, initialInputs: initialInputs.snapshot, promiseReplay, random, sourceHash}));
          const topLevelResult: InterpreterResult = sourceGraph === undefined ? await interpret(createExecutableNode(module), {
            onExecution: captureExecution,
            shouldCheckpoint: () => activeSnapshotScheduler.checkpointDue,
            jobs,
            compilation,
            budget,
            captureReplayState: random.generator.snapshot,
            onYield: (yieldPoint) => {
              snapshotIteration += 1;
              safeAddEvent(yieldPoint.otelSpan ?? getActiveOtelSpan(), "snapshot.saved", {
                iteration: snapshotIteration
              });
              const createSnapshot = (frame?: SandboxPromise) => {
                const interpreterSnapshot = yieldPoint.snapshot();
                return createRunSnapshot({
                  executionSemantics,
                  migration: restoredSnapshot?.migration,
                  bindings: interpreterSnapshot.bindings,
                  execution: frame ?? interpreterSnapshot.execution,
                  clock: options.clock,
                  hostCalls,
                  loopIterations: interpreterSnapshot.loopIterations,
                  pendingAwaits: [createPendingAwaitSnapshot(yieldPoint)],
                  initialInputs: initialInputs.snapshot,
                  promiseReplay,
                  random,
                  randomResumeState:
                    typeof yieldPoint.replayState === "number" ? yieldPoint.replayState : undefined,
                  sourceHash
                });
              };

              publishCheckpoint(createSnapshot, executionFrame);
            },
            scope: executionScope,
            signal: options.signal,
            snapshot: executionFrame === undefined ? interpreterSnapshot : {bindings: {}, execution: executionFrame},
            surfaceUnhandledThrows: true,
            useScopeDirectly: true
          }) : {ok: true, returnValue: await moduleEvaluation!,
            snapshot: {bindings: {}}, stats: {...sourceGraph.stats, currentDataSize: budget.currentDataSize, peakDataSize: budget.peakDataSize}};
          if (sourceGraph !== undefined) await sourceGraph.settle();
          const result =
            restoredEntryPoint || entryPointArgs === undefined || !topLevelResult.ok
              ? topLevelResult
              : await callEntryPoint({
                  onExecution: captureExecution,
                  jobs,
                  args: entryPointArgs,
                  budget,
                  compilation,
                  captureReplayState: random.generator.snapshot,
                  filename,
                  span: module.span,
                  onYield: (yieldPoint) => {
                    snapshotIteration += 1;
                    safeAddEvent(yieldPoint.otelSpan ?? getActiveOtelSpan(), "snapshot.saved", {
                      iteration: snapshotIteration
                    });
                    const createSnapshot = (frame?: SandboxPromise) => {
                      const interpreterSnapshot = yieldPoint.snapshot();
                      return createRunSnapshot({
                        executionSemantics,
                        migration: restoredSnapshot?.migration,
                        bindings: interpreterSnapshot.bindings,
                        execution: frame ?? interpreterSnapshot.execution,
                        clock: options.clock,
                        hostCalls,
                        loopIterations: interpreterSnapshot.loopIterations,
                        pendingAwaits: [createPendingAwaitSnapshot(yieldPoint)],
                        initialInputs: initialInputs.snapshot,
                        promiseReplay,
                        random,
                        randomResumeState:
                          typeof yieldPoint.replayState === "number"
                            ? yieldPoint.replayState
                            : undefined,
                        sourceHash
                      });
                    };

                    publishCheckpoint(createSnapshot, executionFrame);
                  },
                  scope: executionScope,
                  signal: options.signal,
                  snapshot: interpreterSnapshot
                });
          await throwIfReturnedPromiseRejected(result);
          await throwIfUnhandledPromiseRejected(promiseTracker);
          try {await activeSnapshotScheduler.finish();}
          catch (error) {
            if (result.ok) throw error;
            console.warn("Failed to finish scheduled snapshots.", error);
          }

          const snapshot = createRunSnapshot({
            executionSemantics,
            migration: restoredSnapshot?.migration,
            bindings: executionScope.snapshot().bindings,
            execution: result.snapshot.execution, completed: true,
            clock: options.clock,
            hostCalls,
            initialInputs: initialInputs.snapshot,
            promiseReplay,
            random,
            sourceHash
          });
          if (restoredSnapshot?.completed === true && restoredSnapshot.promiseReplay !== undefined)
            snapshot.promiseReplay = structuredClone(restoredSnapshot.promiseReplay as PromiseReplaySnapshot);
          dumpController.finalize(snapshot);
          completedSnapshot = snapshot;

          reconcileCompiledValues(
            budget,
            [
              ...Object.values(result.snapshot.bindings),
              ...(result.ok && "returnValue" in result ? [result.returnValue] : [])
            ],
            compilation
          );

          return {
            ...result,
            snapshot
          };
        } catch (caught) {
          const failure = runResources.getStore()?.signal;
          const reason = failure?.aborted && (isFatalSandboxError(failure.reason) || isFatalHostError(failure.reason))
            ? failure.reason : caught;
          const error = moduleController?.signal.aborted ? moduleController.signal.reason
            : sourceGraph !== undefined && !isFatalSandboxError(reason) && !isFatalHostError(reason)
              ? surfaceThrownValue(reason, budget) : reason;
          promiseReplay?.fail(error);
          materializeWrappedErrorCause(error);
          if (restoringExecution && restoredSnapshot !== undefined &&
              (error instanceof SnapshotValidationError || isFatalSandboxError(error)) && error.code === "budgetExceeded") {
            completedSnapshot = restoredSnapshot as RunSnapshot;
            dumpController.finalize(completedSnapshot);
          } else if (completedSnapshot?.completed !== true && createFailureSnapshot !== undefined && snapshotScheduler !== undefined) {
            try {
              if (cancellationSnapshotError !== undefined && !(cancellationSnapshotError.reason instanceof SnapshotNotReadyError))
                throw cancellationSnapshotError.reason;
              const snapshot = cancellationSnapshot ?? (
                !isFatalSandboxError(error) && !isFatalHostError(error) && captureExecutionSnapshot !== undefined && executionFrame !== undefined &&
                asyncFunctionResultOwners.get(executionFrame)?.phase === "done" &&
                promiseStates.get(executionFrame)?.status === "fulfilled"
                  ? captureExecutionSnapshot() : createFailureSnapshot());
              dumpController.finalize(snapshot);
              await snapshotScheduler.write(snapshot);
            } catch (snapshotError) {
              if (snapshotError instanceof UnsnapshotableValueError) {
                console.warn(`Skipping failure snapshot: ${snapshotError.message}`);
              } else {
                console.warn("Failed to write failure snapshot.", snapshotError);
              }
            }
          }
          dumpController.fail(error);
          throw error;
        } finally {
          jobs.onFailureCheckpoint = undefined;
          lifecycle.hostCallbackContext.disable();
          options.signal?.removeEventListener("abort", captureCancellationSnapshot);
          leaveInputReplay?.();
          leaveHostReplay?.();
          promiseReplay?.dispose();
          leaveSnapshotRun?.();
          deactivateOtelSink();
          moduleController?.abort();
          sourceGraph?.close();
        }
      });
      failed = !executionResult.ok;
      return executionResult;
    } finally {
      inputHostCalls?.dispose();
      releaseRejections();
      releaseObjectPrototype(budget);
      compilation.dispose();
      operation.release();
      if (rootedResolver !== undefined) {
        const disposal = rootedResolver.dispose();
        if (parentSignal?.aborted) void disposal.catch(() => undefined);
        else await awaitWithSignal(disposal, parentSignal).catch(error => {if (!failed) throw error;});
      }
    }
  };
  const result = withRunResources(options.signal, () => {
    runResources.getStore()!.promiseTracker = promiseTracker;
    return withSandboxPromiseRejectionTracker(promiseTracker, execute);
  }).catch(async (error: unknown) => {
    if (completedSnapshot !== undefined) {
      try {
        await createSnapshotScheduler<RunSnapshot>(options).write(completedSnapshot);
      } catch (snapshotError) {
        console.warn("Failed to write failure snapshot.", snapshotError);
      }
    }
    dumpController.fail(error);
    throw error;
  });

  const controlled = result.finally(() => {
    moduleController?.abort();
    parentSignal?.removeEventListener("abort", abortModule);
    capturePausedSnapshot = undefined;
    detachExecutionFailure();
    jobs.finish();
  });
  return attachExecutionControl(attachDumpController(controlled, dumpController), jobs, options.signal);
}

async function throwIfReturnedPromiseRejected(result: InterpreterResult): Promise<void> {
  if (!result.ok || !isSandboxPromise(result.returnValue)) {
    return;
  }

  observeSandboxPromise(result.returnValue, true);

  let rejected = false;
  let rejectionReason: unknown;
  result.returnValue.promise.then(
    () => undefined,
    (reason) => {
      rejected = true;
      rejectionReason = reason;
    }
  );

  await Promise.resolve();
  await Promise.resolve();

  if (rejected) {
    consumeSettledHostCall(result.returnValue);
    throw new UnhandledRejectionError(rejectionReason, result.returnValue.span);
  }
}

async function throwIfUnhandledPromiseRejected(
  tracker: SandboxPromiseRejectionTracker
): Promise<void> {
  const unhandled = await tracker.findUnhandledRejection();
  if (unhandled !== undefined) {
    throw new UnhandledRejectionError(unhandled.reason, unhandled.span);
  }
}


function createExecutableNode(module: Module): ParseResult {
  const executableStatements = module.body.filter(
    (statement): statement is Exclude<Statement, { type: "ImportDeclaration" }> =>
      statement.type !== "ImportDeclaration"
  );

  if (executableStatements.length === 0) {
    return createExecutionRoot(module);
  }

  if (executableStatements.length === 1) {
    const [statement] = executableStatements;
    return statement.type === "ExpressionStatement" ? statement.expression : statement;
  }

  return createExecutionRoot(module);
}

function buildRunSnapshot(input: {
  source: string;
  resources: RunResources | undefined;
  sourceType?: "module";
  moduleGraph?: SourceModuleGraphSnapshot;
  completed?: true;
  executionSemantics: "jobs-v6" | "jobs-v7" | "jobs-v8" | typeof EXECUTION_SEMANTICS;
  migration?: SafeJSSnapshot["migration"];
  bindings: InterpreterResult["snapshot"]["bindings"];
  execution?: import("./interp/values.js").SandboxPromise;
  clock: RunClock | undefined;
  hostCalls: HostCallJournal;
  promiseReplay: PromiseReplay | undefined;
  promiseTracker: SandboxPromiseRejectionTracker;
  initialInputs?: ReplayData;
  entryPointArgs?: SandboxValue[];
  loopIterations?: Record<string, LoopIterationSnapshot>;
  pendingAwaits?: RunPendingAwaitSnapshot[];
  randomResumeState?: number;
  random:
    | {
        seed: number;
        initialState: number;
        generator: RunRandom;
      }
    | undefined;
  sourceHash: string;
}): RunSnapshot {
  let replay: HostCallReplay | undefined;
  let replayError: string | undefined;
  try {
    replay = input.hostCalls.snapshotReplay();
  } catch (error) {
    if (!(error instanceof MissingReplayCapabilityError)) throw error;
    replayError = error.message;
  }
  const hostCalls = input.hostCalls.snapshot();
  const hostBindings = input.execution === undefined && input.moduleGraph === undefined ? [] : (replay?.calls ?? hostCalls).flatMap(record => {
    if (record.lifecycle !== "settled" && record.lifecycle !== "consumed") return [];
    const invocation = input.hostCalls.reconnectableCalls.get(record.id);
    if (invocation?.callbacks.includes(undefined)) throw new SnapshotNotReadyError("Cannot snapshot an active host callback.");
    return invocation === undefined ? [] : [invocation];
  });
  const queuedPromiseJobs = [...input.resources?.queuedPromiseJobs ?? []].filter(promise => {
    if (isSandboxClosure(promise)) {
      const continuation = thenableResolvers.get(promise)?.continuation;
      return continuation?.queued !== undefined || continuation?.invocation?.phase === "checkpoint";
    }
    const continuation = promiseContinuations.get(promise);
    return continuation?.kind === "reaction" && continuation.phase === "waiting";
  });
  const unobservedPromises = input.execution === undefined && input.moduleGraph === undefined ? [] : input.promiseTracker.snapshot();
  const snapshot: RunSnapshot = {
    version: DUMP_FORMAT_VERSION,
    executionSemantics: input.executionSemantics,
    sourceHash: input.sourceHash,
    ...(input.sourceType === undefined ? {} : {sourceType: input.sourceType}),
    ...(input.moduleGraph === undefined ? {} : {moduleGraph: input.moduleGraph}),
    ...(input.migration === undefined ? {} : { migration: structuredClone(input.migration) }),
    bindings: input.bindings,
    ...(input.execution === undefined ? {} : {execution: input.execution}),
    ...(input.execution === undefined && input.moduleGraph === undefined || input.hostCalls.pendingPromises.size === 0 ? {} : {pendingHostCalls: [...input.hostCalls.pendingPromises.values()]}),
    ...(queuedPromiseJobs.length === 0 ? {} : {queuedPromiseJobs}),
    ...(unobservedPromises.length === 0 ? {} : {unobservedPromises}),
    ...(hostBindings.length === 0 ? {} : {hostBindings}),
    ...(input.hostCalls.exposedSharedStorage.size === 0 ? {} : {sharedStorage: [...input.hostCalls.exposedSharedStorage.values()]}),
    ...(input.completed ? {completed: true} : {}),
    clock: input.clock?.snapshot(),
    ...(hostCalls.length === 0 ? {} : { hostCalls }),
    ...(input.loopIterations === undefined ? {} : { loopIterations: input.loopIterations }),
    ...(replay === undefined ? {} : { replay }),
    ...(replayError === undefined ? {} : { replayError }),
    ...(input.initialInputs === undefined ? {} : { initialInputs: structuredClone(input.initialInputs) }),
    ...(input.entryPointArgs === undefined ? {} : {entryPointArgs: input.entryPointArgs}),
    ...(input.promiseReplay === undefined ? {} : {promiseReplay: input.promiseReplay.snapshot()}),
    ...(input.pendingAwaits === undefined || input.pendingAwaits.length === 0
      ? {}
      : { pendingAwaits: input.pendingAwaits }),
    random:
      input.random === undefined
        ? undefined
        : {
            seed: input.random.seed,
            initialState: input.random.initialState,
            ...(input.randomResumeState === undefined
              ? {}
              : { resumeState: input.randomResumeState }),
            state: input.random.generator.snapshot()
          }
  };
  inMemoryRunSnapshots.set(snapshot, input.source);
  return snapshot;
}

function readHostCallSnapshot(snapshot: SafeJSSnapshot | undefined): HostCallRecord[] {
  if (snapshot === undefined || !Array.isArray(snapshot.hostCalls)) {
    return [];
  }

  return snapshot.hostCalls.map((value, index) => {
    if (typeof value !== "object" || value === null) {
      throw new TypeError(`Snapshot hostCalls[${index}] must be an object.`);
    }

    const record = value as Partial<HostCallRecord>;
    const requiredStrings = [
      "id",
      "runId",
      "sourceHash",
      "moduleId",
      "operation",
      "argumentDigest"
    ] as const;
    for (const key of requiredStrings) {
      if (typeof record[key] !== "string" || record[key].length === 0) {
        throw new TypeError(`Snapshot hostCalls[${index}].${key} must be a non-empty string.`);
      }
    }
    if (record.sourceHash !== snapshot.sourceHash) {
      throw new TypeError(`Snapshot hostCalls[${index}].sourceHash must match the snapshot.`);
    }
    if (record.policy !== "re-issue" && record.policy !== "read-side-effect") {
      throw new TypeError(`Snapshot hostCalls[${index}].policy is invalid.`);
    }
    if (
      record.lifecycle !== "created" &&
      record.lifecycle !== "running" &&
      record.lifecycle !== "settled" &&
      record.lifecycle !== "consumed" &&
      record.lifecycle !== "cancelled"
    ) {
      throw new TypeError(`Snapshot hostCalls[${index}].lifecycle is invalid.`);
    }
    if (
      (record.lifecycle === "settled" || record.lifecycle === "cancelled") &&
      record.outcome === undefined &&
      (snapshot.replay as HostCallReplay | undefined)?.version !== 3
    ) {
      throw new TypeError(`Snapshot hostCalls[${index}].outcome is required.`);
    }

    return record as HostCallRecord;
  });
}

function hasLoopIterationSnapshot(snapshot: SafeJSSnapshot | undefined): snapshot is RunSnapshot {
  return (
    snapshot !== undefined &&
    typeof snapshot.loopIterations === "object" &&
    snapshot.loopIterations !== null &&
    Object.keys(snapshot.loopIterations).length > 0
  );
}

function createPendingAwaitSnapshot(yieldPoint: ResumeBreakpoint): RunPendingAwaitSnapshot {
  return {
    ...(yieldPoint.nodeId === undefined ? {} : { nodeId: yieldPoint.nodeId }),
    span: yieldPoint.span
  };
}

type ResumeBreakpoint = Parameters<
  NonNullable<NonNullable<Parameters<typeof interpret>[1]>["onYield"]>
>[0];
