import type {SourceRequest} from "../parse/module-syntax.js";
import {admitJson, type JsonAdmissionState} from "../interp/globals/json-admission.js";
import {copyJsonToSandbox} from "../interp/globals/console-json.js";
import type {SourceExport, SourceImport} from "../parse/source-module.js";
import {createSourceModule} from "../parse/dynamic-source.js";
import {importGroupContext} from "../interp/import-group.js";
import {parseSourceModule, type Module, type DynamicCompilationProgress} from "../parse/parser.js";
import {interpret, type InterpretOptions} from "../interp/interpreter.js";
import {Scope} from "../interp/scope.js";
import {createModuleNamespace, moduleNamespaceBindings, moduleNamespaceScopes} from "../interp/module-namespace.js";
import {setSandboxPrototype} from "../interp/object-model.js";
import type {SandboxObject, SandboxValue, SandboxPromise} from "../interp/values.js";
import {awaitWithSignal} from "../interp/cancel.js";
import {SandboxJobQueue, captureJobContext, getJobAttribution, suspendJob} from "../interp/jobs.js";
import {runResources} from "../interp/resources.js";
import {SnapshotNotReadyError} from "../snapshot/not-ready.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {coerceThrownValue} from "../interp/exceptions.js";
import {pendingPromiseRejectors} from "../interp/promise.js";
import {promiseRejectionOwners, activePromiseTracker, assertPromiseExecutionAllowed} from "../interp/promise-tracker.js";
import {isFatalHostError} from "../interp/host-call.js";
import {Budget, isFatalSandboxError, SandboxError} from "../interp/budget.js";
import {attachSourceLoader, resolveModuleNamespace, type SourceImportCapability, type ModuleEnvironment} from "./registry.js";

export type SourceModule = {id: string; source: string; type?: "json" | "text"};
export type SourceResolver = (specifier: string, referrer: string, context: {signal?: AbortSignal; attributes?: ReadonlyArray<readonly [string, string]>}) =>
  SourceModule | undefined | Promise<SourceModule | undefined>;

type RecordEntry = {
  id: string;
  source: string;
  type?: SourceModule["type"];
  parsed?: ReturnType<typeof createSourceModule>;
  json?: SandboxValue;
  requests: Map<string, SourceRequest>;
  explicitExports: Map<string, SourceExport>;
  localImports: Map<string, SourceImport>;
  starExports: SourceExport[];
  scope: Scope;
  dependencies: Map<string, RecordEntry | SandboxObject>;
  namespace?: SandboxObject;
  registration?: number;
  loaded?: true;
  linked?: Promise<void>;
  evaluation?: Promise<void>;
  execution?: SandboxPromise;
  rejectionOwner?: object;
  group?: SandboxObject;
  waitingOn?: RecordEntry[];
  traversal?: Promise<void>;
  dependencyIndex?: number;
  async?: boolean;
  completed?: boolean;
  failure?: {reason: unknown};
  dfsIndex?: number;
  dfsAncestor?: number;
  onStack?: boolean;
  cycleRoot?: RecordEntry;
};
export const sourceModuleGraphSnapshots = new WeakSet<object>();
type LoadProgress = {
  records: Array<{id: string; index: number; entered?: true}>;
  visited: string[];
  waiting: Array<{id: string; key: string}>;
};
type SourcePreparation<T = DynamicCompilationProgress> = {
  source: SourceModule;
  charged?: true;
  compilation?: T;
  json?: JsonAdmissionState;
};
type LinkProgress = {
  phase: "visit" | "instantiate" | "exports" | "imports" | "namespaces";
  pending: string[];
  records: string[];
  index: number;
  element: number;
  charged?: true;
};
type NamesProgress = {
  frames: Array<{id: string; index: number; names: string[]; entered?: true}>;
  visited: string[];
  result?: string[];
};
type SavedBinding<T = SandboxObject> = {record: string; name: string} | {namespace: T; name: string; whole?: true};
type ResolveProgress<T = SandboxObject> = {
  frames: Array<{id: string; name: string; index: number; entered?: true; direct?: true; candidate?: SavedBinding<T>}>;
  visited: string[];
};
type NamespaceProgress<T = SandboxObject> = {
  names: NamesProgress;
  index: number;
  bindings: Array<[string, SavedBinding<T>]>;
};
export type SourceModuleGraphSnapshot<T = unknown> = {
  entry?: string;
  groups?: T[];
  entryGroup?: number;
  evaluationStack?: string[];
  scope: T;
  loading?: Array<[string, LoadProgress]>;
  preparing?: SourcePreparation<T>[];
  linking?: Array<[string, LinkProgress]>;
  resolutions?: Array<[string, ResolveProgress<T>]>;
  namespaces?: Array<[string, NamespaceProgress<T>]>;
  records: Array<{
    id: string; source: string; scope: T; namespace?: T; type?: SourceModule["type"]; json?: T;
    dependencies: Array<[string | SourceRequest, {id: string} | {namespace: T}]>;
    execution?: T; rejectionOwner?: T; waitingOn: string[]; started: boolean; linked: boolean;
    async: boolean; completed: boolean; failure?: {reason: T}; cycleRoot?: string; dfsIndex?: number;
    dependencyIndex?: number; dfsAncestor?: number; group?: number; registration?: number; loaded?: true;
  }>;
  requests: Array<[string, {id: string} | {source: SourceModule} | {failure: T}]>;
  imports: Array<{specifier: string; referrer: string; attributes?: Array<[string, string]>; group?: number; capability: {promise: T; resolve: T; reject: T}}> ;
};
type Binding = {record: RecordEntry; name: string} | {namespace: SandboxObject; name: string; whole?: true};
const ambiguous = Symbol("ambiguous module export");
const sourceRecords = new WeakSet<object>();
const retainedRecordValues = Function.prototype.call.bind(Map.prototype.values) as (
  records: Map<string, RecordEntry>
) => MapIterator<RecordEntry>;
const retainedRequestKeys = Function.prototype.call.bind(Map.prototype.keys) as (
  requests: Map<string, SourceRequest>
) => MapIterator<string>;
const retainedRequestNext = Function.prototype.call.bind(
  Object.getPrototypeOf(new Map().keys()).next
) as (iterator: MapIterator<string>) => IteratorResult<string>;
const retainedRecordNext = Function.prototype.call.bind(
  Object.getPrototypeOf(new Map().values()).next
) as (iterator: MapIterator<RecordEntry>) => IteratorResult<RecordEntry>;
const retainedArrayPrototype = Array.prototype;
const setRetainedArrayPrototype = Object.setPrototypeOf;

/** Owns one realm's canonical source identities. The resolver is the only source authority. */
export class SourceModuleGraph {
  readonly stats = {nodeVisits:0};
  private readonly records = new Map<string, RecordEntry>();
  private readonly requests = new Map<string, Promise<RecordEntry | SandboxObject>>();
  private readonly requestResults = new Map<string, {id: string} | {source: SourceModule} | {failure: unknown}>();
  private readonly preparing = new Map<string, SourcePreparation>();
  private readonly loading = new Map<string, LoadProgress>();
  private readonly activeLoads = new Map<string, Promise<void>>();
  private traversing = 0;
  private linking = 0;
  private readonly activeLinks = new Map<string, Promise<void>>();
  private readonly activeEvaluations = new Map<string, Promise<void>>();
  private readonly linkProgress = new Map<string, LinkProgress>();
  private readonly resolveProgress = new Map<string, ResolveProgress>();
  private readonly namespaceProgress = new Map<string, NamespaceProgress>();
  private restored = false;
  private entry?: string;
  private requestDataSize = 0;
  private lookupDataSize = 0;
  private readonly pendingImports = new Set<Promise<SandboxObject>>();
  private readonly importContinuations = new Set<{specifier: string; referrer: string; attributes?: Array<[string, string]>; group?: SandboxObject; capability: SourceImportCapability}>();
  private fulfilledImports = 0;
  private rejectedImports = 0;
  private readonly importGroups = new Map<SandboxObject, Set<Promise<SandboxObject>>>();
  private entryGroup?: SandboxObject;
  private readonly jobs: SandboxJobQueue;
  private readonly evaluationStack: RecordEntry[] = [];
  private evaluationIndex = 0;

  constructor(private readonly options: InterpretOptions & {
    scope: Scope;
    resolver: SourceResolver;
    modules: ModuleEnvironment;
    serializePreparation?: boolean;
    onCheckpointReady?: () => void;
    importDeadline?: {timeoutMs: number; abort(reason: unknown): void};
  }) {
    this.options = {...options, resources: options.resources ?? runResources.getStore()};
    this.jobs = options.jobs ?? new SandboxJobQueue();
    attachSourceLoader(options.modules, this.import.bind(this), { preserveImmutableNamespaces: true });
    options.scope.globalScope().moduleEnvironment = options.modules;
    options.budget?.setRetainedValues(this, () => {
      // Snapshot private records before any scope reader can admit another module.
      // Native iteration/array hooks must not receive or replace these records.
      const records: RecordEntry[] = setRetainedArrayPrototype([], null);
      const iterator = retainedRecordValues(this.records);
      for (let next = retainedRecordNext(iterator); !next.done; next = retainedRecordNext(iterator))
        records[records.length] = next.value;
      const roots: SandboxValue[] = setRetainedArrayPrototype([], null);
      for (let index = 0; index < records.length; index++) {
        const record = records[index]!;
        roots[roots.length] = record.id;
        roots[roots.length] = record.source;
        roots[roots.length] = record.execution;
        roots[roots.length] = record.namespace;
        if (record.failure !== undefined) roots[roots.length] = record.failure.reason as SandboxValue;
        if (record.parsed === undefined) roots[roots.length] = record.json;
        const requests = retainedRequestKeys(record.requests);
        for (let request = retainedRequestNext(requests); !request.done; request = retainedRequestNext(requests))
          roots[roots.length] = request.value;
        // Keep foreign scope readers/iterables live and capture the complete
        // ordered result before measurement visits any retained callbacks.
        for (const root of record.scope.retainedDataRoots()) roots[roots.length] = root;
      }
      for (const entry of this.importContinuations) {
        roots[roots.length] = entry.capability.promise;
        roots[roots.length] = entry.capability.resolve;
        roots[roots.length] = entry.capability.reject;
      }
      for (const progress of this.loading.values()) roots[roots.length] = progress as unknown as SandboxValue;
      for (const progress of this.preparing.values()) roots[roots.length] = progress as unknown as SandboxValue;
      for (const progress of this.linkProgress.values()) roots[roots.length] = progress as unknown as SandboxValue;
      for (const progress of this.resolveProgress.values()) roots[roots.length] = progress as unknown as SandboxValue;
      for (const progress of this.namespaceProgress.values()) roots[roots.length] = progress as unknown as SandboxValue;
      return setRetainedArrayPrototype(roots, retainedArrayPrototype);
    });
  }

  snapshot(): SourceModuleGraphSnapshot {
    if (this.linking !== 0 || this.entry !== undefined && !this.records.has(this.entry) && !this.preparing.has(this.entry))
      throw new SnapshotNotReadyError("Cannot snapshot module preparation.");
    const groups = new Map([...this.importGroups.keys()].map((group,index) => [group,index]));
    const snapshot: SourceModuleGraphSnapshot = {
      ...(groups.size === 0 ? {} : {groups: [...groups.keys()]}),
      ...(this.entryGroup === undefined || !groups.has(this.entryGroup) ? {} : {entryGroup: groups.get(this.entryGroup)}),
      ...(this.entry === undefined ? {} : {entry: this.entry}),
      evaluationStack: this.evaluationStack.map(record => record.id),
      scope: this.options.scope,
      ...(this.loading.size === 0 ? {} : {loading: [...this.loading].map(([id, progress]) => [id, structuredClone(progress)] as [string, LoadProgress])}),
      ...(this.preparing.size === 0 ? {} : {preparing: [...this.preparing.values()].map(progress => ({...progress,
        source: {...progress.source}, ...(progress.json === undefined ? {} : {json: structuredClone(progress.json)})}))}),
      ...(this.linkProgress.size === 0 ? {} : {linking: [...this.linkProgress].map(([id, progress]) => [id, structuredClone(progress)] as [string, LinkProgress])}),
      ...(this.resolveProgress.size === 0 ? {} : {resolutions: [...this.resolveProgress].map(([key, progress]) => [key, {
        visited: [...progress.visited], frames: progress.frames.map(frame => ({...frame,
          ...(frame.candidate === undefined ? {} : {candidate: {...frame.candidate}})}))
      }] as [string, ResolveProgress])}),
      ...(this.namespaceProgress.size === 0 ? {} : {namespaces: [...this.namespaceProgress].map(([id, progress]) => [id, {
        names: structuredClone(progress.names), index: progress.index,
        bindings: progress.bindings.map(([name, binding]) => [name, {...binding}])
      }] as [string, NamespaceProgress])}),
      records: [...this.records.values()].map(record => ({
        id: record.id, source: record.source, scope: record.scope,
        ...(record.registration === undefined ? {} : {registration: record.registration}),
        ...(record.loaded ? {loaded: true as const} : {}),
        ...(record.type === undefined ? {} : {type: record.type}),
        ...(record.type === "json" ? {json: record.json} : {}),
        ...(record.group === undefined || !groups.has(record.group) ? {} : {group: groups.get(record.group)}),
        ...(record.namespace === undefined ? {} : {namespace: record.namespace}),
        dependencies: [...record.dependencies].map(([key, dependency]) => {
          const request = record.requests.get(key)!;
          return [request.attributes.length === 0 ? request.specifier : request,
            isRecord(dependency) ? {id: dependency.id} : {namespace: dependency}];
        }),
        ...(record.execution === undefined ? {} : {execution: record.execution}),
        ...(record.rejectionOwner === undefined || record.completed ? {} : {rejectionOwner: record.rejectionOwner}),
        waitingOn: (record.waitingOn ?? []).map(dependency => dependency.id),
        started: record.dfsIndex !== undefined, linked: record.linked !== undefined, async: record.async === true, completed: record.completed === true,
        ...(record.failure === undefined ? {} : {failure: record.failure}),
        ...(record.cycleRoot === undefined ? {} : {cycleRoot: record.cycleRoot.id}),
        ...(record.dfsIndex === undefined ? {} : {dfsIndex: record.dfsIndex}),
        ...(record.dfsAncestor === undefined ? {} : {dfsAncestor: record.dfsAncestor}),
        ...(record.dependencyIndex === undefined ? {} : {dependencyIndex: record.dependencyIndex})
      })),
      requests: [...this.requestResults],
      imports: [...this.importContinuations].map(({group,...entry}) => ({...entry,
        ...(group === undefined || !groups.has(group) ? {} : {group: groups.get(group)})}))
    };
    sourceModuleGraphSnapshots.add(snapshot);
    return snapshot;
  }

  restore(snapshot: SourceModuleGraphSnapshot): void {
    if (!(snapshot.scope instanceof Scope) || !Array.isArray(snapshot.records) || !Array.isArray(snapshot.requests))
      throw new TypeError("Invalid saved module graph.");
    const resumeSteps = this.options.budget?.suspendStepCounting();
    try {
      this.options.scope = snapshot.scope;
      this.entry = snapshot.entry;
      const groups = (snapshot.groups ?? []) as SandboxObject[];
      for (const group of groups) this.importGroups.set(group, new Set());
      this.entryGroup = snapshot.entryGroup === undefined ? undefined : groups[snapshot.entryGroup];
      for (const saved of snapshot.records) {
        const record = this.register({id: saved.id, source: saved.source, type: saved.type}, undefined, saved.json as SandboxValue, saved.registration, true);
        record.scope = saved.scope as Scope;
        record.loaded = saved.loaded ?? (saved.linked ? true : undefined);
        record.namespace = saved.namespace as SandboxObject | undefined;
        record.execution = saved.execution as SandboxPromise | undefined;
        record.rejectionOwner = saved.rejectionOwner as object | undefined;
        record.group = saved.group === undefined ? undefined : groups[saved.group];
        record.async = saved.async;
        record.completed = saved.completed;
        record.failure = saved.failure;
        record.dfsIndex = saved.dfsIndex;
        record.dfsAncestor = saved.dfsAncestor;
        record.dependencyIndex = saved.dependencyIndex;
        if (saved.dfsIndex !== undefined) this.evaluationIndex = Math.max(this.evaluationIndex, saved.dfsIndex + 1);
        if (saved.linked) record.linked = Promise.resolve();
        record.scope.moduleEnvironment ??= this.options.modules;
        attachSourceLoader(record.scope.moduleEnvironment, this.import.bind(this), {preserveImmutableNamespaces: true});
      }
      const environment = (snapshot.records[0]?.scope as Scope | undefined)?.moduleEnvironment;
      if (environment !== undefined) this.options.modules = environment;
      this.options.scope.globalScope().moduleEnvironment = this.options.modules;
      const required = (id: string) => {
        const record = this.records.get(id);
        if (record === undefined) throw new TypeError(`Unknown saved module '${id}'.`);
        return record;
      };
      for (const saved of snapshot.records) {
        const record = required(saved.id);
        record.dependencies = new Map(saved.dependencies.map(([request, dependency]) =>
          [typeof request === "string" ? requestKey(request) : requestKey(request.specifier, request.attributes), "id" in dependency ? required(dependency.id) : dependency.namespace as SandboxObject]));
        record.waitingOn = saved.waitingOn.map(required);
        record.cycleRoot = saved.cycleRoot === undefined ? undefined : required(saved.cycleRoot);
        if (saved.started && saved.dependencyIndex === undefined) record.traversal = Promise.resolve();
      }
      for (const progress of snapshot.preparing ?? []) this.preparing.set(progress.source.id, {...progress,
        source: {...progress.source}, compilation: progress.compilation as DynamicCompilationProgress | undefined,
        ...(progress.json === undefined ? {} : {json: structuredClone(progress.json)})});
      for (const [id, progress] of snapshot.loading ?? []) this.loading.set(id, structuredClone(progress));
      for (const [id, progress] of snapshot.linking ?? []) this.linkProgress.set(id, structuredClone(progress));
      for (const [key, progress] of snapshot.resolutions ?? []) this.resolveProgress.set(key, {
        visited: [...progress.visited], frames: progress.frames.map(({candidate, ...frame}) => ({...frame,
          ...(candidate === undefined ? {} : {candidate: {...candidate} as SavedBinding})}))
      });
      for (const [id, progress] of snapshot.namespaces ?? []) this.namespaceProgress.set(id, {
        names: structuredClone(progress.names), index: progress.index,
        bindings: progress.bindings.map(([name, binding]) => [name, {...binding} as NamespaceProgress["bindings"][number][1]])
      });
      for (const id of snapshot.evaluationStack ?? []) {
        const record = required(id);
        record.onStack = true;
        this.evaluationStack.push(record);
      }
      for (const [key, result] of snapshot.requests) {
        const requestDataSize = this.requestDataSize + key.length + 1;
        this.options.budget?.setRetainedDataUsage(this.requests, requestDataSize);
        this.requestDataSize = requestDataSize;
        this.requestResults.set(key, result);
        if (!("source" in result)) {
          const request = "id" in result ? Promise.resolve(required(result.id)) : Promise.reject(result.failure);
          void request.catch(() => undefined);
          this.requests.set(key, request);
        }
      }
      for (const entry of snapshot.imports) this.importContinuations.add({...entry,
        group: entry.group === undefined ? undefined : groups[entry.group],
        capability: entry.capability as SourceImportCapability});
      if (this.linkProgress.size === 0) for (const record of this.records.values())
        if (record.linked !== undefined) this.namespace(record);
      this.restored = true;
    } finally {resumeSteps?.();}
  }

  resume(): void {
    if (!this.restored) return;
    this.restored = false;
    const tracker = this.options.resources?.promiseTracker ?? activePromiseTracker.getStore();
    const settlements = new Map<RecordEntry, {resolve(): void; reject(reason: unknown): void}>();
    const ordered = [...this.records.values()].filter(record => record.traversal !== undefined)
      .sort((left, right) => left.dfsIndex! - right.dfsIndex!);
    for (const record of ordered) {
      record.evaluation = new Promise<void>((resolve, reject) => settlements.set(record, {resolve, reject}));
      void record.evaluation.catch(() => undefined);
    }
    for (const [record, settlement] of settlements) {
      if (record.completed) {
        if (record.failure === undefined) settlement.resolve();
        else settlement.reject(record.failure.reason);
      } else {
        const resume = () => importGroupContext.run(record.group, () => {
          const withJob = captureJobContext();
          void Promise.all((record.waitingOn ?? []).map(dependency => dependency.evaluation)).then(() =>
            withJob(() => this.jobs.run(() => this.execute(record, "evaluate")))).then(() => {
            record.completed = true;
            record.execution = undefined;
            settlement.resolve();
          }, reason => {
            if (!(isFatalSandboxError(reason) && reason.code === "budgetExceeded") && !this.options.signal?.aborted) {
              record.completed = true;
              record.execution = undefined;
              record.failure = {reason};
            }
            settlement.reject(reason);
          });
        });
        if (tracker === undefined) resume();
        else tracker.withOperation(record.rejectionOwner, resume);
      }
    }
    // The saved traversal owns the cycle stack, even when it belongs to a lazy
    // module. Queue it before imports can schedule another depth-first walk.
    const active = this.evaluationStack[0];
    if (active !== undefined) {
      const resume = () => importGroupContext.run(active.group, () => {void this.evaluate(active).catch(() => undefined);});
      if (tracker === undefined) resume();
      else tracker.withOperation(active.rejectionOwner, resume);
    }
    const imports = [...this.importContinuations];
    this.importContinuations.clear();
    for (const entry of imports) {
      const {capability} = entry;
      const resume = () => importGroupContext.run(entry.group, () => this.import(entry.specifier, entry.referrer, capability, entry.attributes));
      const pending = tracker === undefined ? resume() : tracker.withOperation(promiseRejectionOwners.get(capability.promise), resume);
      void pending.then(
        namespace => this.jobs.run(() => invokeBuiltinClosure(capability.resolve, [namespace], this.options.budget!, undefined, undefined)),
        reason => {
          if (isFatalSandboxError(reason) || isFatalHostError(reason)) throw reason;
          return this.jobs.run(() => invokeBuiltinClosure(capability.reject,
            [coerceThrownValue(reason, this.options.budget!, [], undefined, true)], this.options.budget!, undefined, undefined));
        }
      ).catch(reason => {
        const tracker = activePromiseTracker.getStore();
        if (isFatalSandboxError(reason) && reason.code === "budgetExceeded" && tracker !== undefined)
          tracker.recordFatalRejection(reason);
        else pendingPromiseRejectors.get(capability.promise)?.(reason);
        if (isFatalSandboxError(reason) || isFatalHostError(reason)) this.jobs.interrupt(reason);
      });
    }
  }

  close(): void {
    this.options.budget?.setRetainedValues(this,undefined);
    this.options.budget?.setRetainedDataUsage(this.requests,0);
    for (const record of this.records.values()) {
      record.explicitExports.clear();
      record.localImports.clear();
      record.starExports.length = 0;
    }
    this.options.budget?.setRetainedDataUsage(this.records,0);
    this.lookupDataSize = 0;
    this.requestDataSize = 0;
    this.records.clear();
    this.preparing.clear();
    this.loading.clear();
    this.activeLoads.clear();
    this.linkProgress.clear();
    this.activeLinks.clear();
    this.activeEvaluations.clear();
    this.namespaceProgress.clear();
    this.resolveProgress.clear();
    this.requests.clear();
    this.requestResults.clear();
    this.importContinuations.clear();
    this.importGroups.clear();
    this.entryGroup = undefined;
  }

  sourceModuleStatus() {
    return Object.freeze({
      pendingImports: this.pendingImports.size,
      preparedModules: this.records.size,
      fulfilledImports: this.fulfilledImports,
      rejectedImports: this.rejectedImports,
    });
  }

  import(specifier: string, referrer: string, capability?: SourceImportCapability, attributes: Array<[string, string]> = []): Promise<SandboxObject> {
    const withJob = captureJobContext();
    const group = importGroupContext.getStore();
    const pendingGroup = group === undefined ? undefined : this.importGroups.get(group);
    const continuation = capability === undefined ? undefined : {specifier, referrer, capability, group, ...(attributes.length === 0 ? {} : {attributes})};
    if (continuation !== undefined) {
      this.importContinuations.add(continuation);
      const settled = () => {this.importContinuations.delete(continuation);};
      void continuation.capability.promise.promise.then(settled, settled);
    }
    const cancelDeadline = this.startImportDeadline();
    const pending=(async () => {
      const entry = await this.load(specifier, referrer, attributes);
      if (!isRecord(entry)) return entry;
      if (entry.dfsIndex === undefined) {
        await this.loadGraph(entry);
        if (this.options.serializePreparation) await this.jobs.run(() => this.link(entry));
        else await this.link(entry);
      }
      this.resume();
      await withJob(() => this.evaluate(entry));
      await this.jobs.drain();
      return this.namespace(entry);
    })();
    this.pendingImports.add(pending);
    pendingGroup?.add(pending);
    const release = () => {
      cancelDeadline();
      this.pendingImports.delete(pending);
      pendingGroup?.delete(pending);
    };
    void pending.then(
      () => {this.fulfilledImports++; release();},
      () => {this.rejectedImports++; release();}
    );
    return pending;
  }

  private startImportDeadline(): () => void {
    const policy = this.options.importDeadline;
    const signal = this.options.signal;
    if (policy === undefined || signal?.aborted) return () => {};
    const deadline = Date.now() + policy.timeoutMs;
    let expired = false;
    const expire = (reason: SandboxError) => {
      if (expired) return;
      expired = true;
      cancel();
      policy.abort(reason);
    };
    const releaseDeadline = this.options.budget?.acquireDeadline(deadline, expire);
    const timer = setTimeout(() => {
      expire(new SandboxError({
        budget: "deadline",
        current: Date.now(),
        limit: deadline
      }));
    }, policy.timeoutMs);
    const cancel = () => {
      clearTimeout(timer);
      releaseDeadline?.();
      signal?.removeEventListener("abort", cancel);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    return cancel;
  }

  withoutImportGroup<Result>(task: () => Result): Result {
    return importGroupContext.exit(task);
  }

  withImportGroup<Result>(task: () => Promise<Result>): Promise<Result> {
    const group = this.restored && this.entryGroup !== undefined ? this.entryGroup : Object.create(null) as SandboxObject;
    const pending = this.importGroups.get(group) ?? new Set<Promise<SandboxObject>>();
    this.importGroups.set(group, pending);
    return importGroupContext.run(group, async () => {
      try {
        const result = await task();
        await this.settle(pending);
        return result;
      } finally {this.importGroups.delete(group);}
    });
  }

  async settle(pendingImports = this.pendingImports): Promise<void> {
    do {
      await Promise.allSettled([...pendingImports]);
      await this.jobs.drain();
    } while (pendingImports.size > 0);
  }

  async evaluateSource(source: SourceModule, beforeEvaluation?: (module: Module) => void): Promise<SandboxObject> {
    const withJob = captureJobContext();
    this.entry = source.id;
    this.entryGroup = importGroupContext.getStore();
    const restored = this.restored;
    this.resume();
    // Keep the entry source in the graph while registration waits for a job.
    if (this.options.serializePreparation && !this.records.has(source.id) && !this.preparing.has(source.id))
      this.preparing.set(source.id, {source: {id: source.id, source: source.source, type: source.type}});
    const entry = this.options.serializePreparation
      ? await this.jobs.run(() => this.register(source)) : this.register(source);
    if (entry.linked === undefined) await this.loadGraph(entry);
    if (!restored || entry.linked === undefined || this.linkProgress.has(entry.id)) {
      if (this.options.serializePreparation) await this.jobs.run(() => this.link(entry));
      else await this.link(entry);
    }
    if (entry.parsed !== undefined) beforeEvaluation?.(entry.parsed.module);
    await withJob(() => this.evaluate(entry));
    await this.jobs.drain();
    return this.namespace(entry);
  }

  register(source: SourceModule, prepared?: import("../parse/source-module.js").ParsedSourceModule, json?: SandboxValue, registrationEnd?: number, admittedSource = false): RecordEntry {
    this.options.assertActive?.();
    this.options.signal?.throwIfAborted();
    let record = this.records.get(source.id);
    if (record !== undefined) {
      if (record.source !== source.source || record.type !== source.type)
        throw new TypeError(`Source identity '${source.id}' changed within the graph.`);
      if (record.registration === undefined) return record;
    } else {
      const progress = this.preparing.get(source.id) ?? {source: {id: source.id, source: source.source, type: source.type}};
      if (progress.source.source !== source.source || progress.source.type !== source.type)
        throw new TypeError(`Source identity '${source.id}' changed within the graph.`);
      this.preparing.set(source.id, progress);
      try {
        if (!progress.charged) {
          this.options.budget?.chargeDataUsage(source.source.length + source.id.length + 1);
          progress.charged = true;
        }
        if (source.type !== undefined && source.type !== "json" && source.type !== "text") throw new TypeError("Unsupported source module type.");
        if (source.type === "text" && !admittedSource) this.options.budget?.allocateString(source.source);
        if (source.type === "json" && json === undefined) {
          const budget = this.options.budget ?? new Budget();
          admitJson(source.source, budget, progress.json ??= {charged: 0, index: 0, quoted: false, escaped: false, frames: []});
          json = copyJsonToSandbox(JSON.parse(source.source), budget);
        }
        const owner = this.options.compilation?.owner ?? this.options.compileOwner;
        const parsed = source.type !== undefined ? undefined : createSourceModule(source.source, owner, source.id,
          prepared ?? parseSourceModule(source.source, source.id, owner, {sharedPositions: true, compactAst: true,
            progress: progress.compilation ??= {index: 0}, admittedSource}));
        const importMeta = Object.create(null) as SandboxObject;
        setSandboxPrototype(importMeta, null);
        record = {id: source.id, source: source.source, type: source.type, parsed, json,
          explicitExports: new Map(), localImports: new Map(), starExports: [], registration: 0,
          requests: new Map((parsed?.moduleRequests ?? []).map(request => [requestKey(request.specifier, request.attributes), request])),
          scope: new Scope({this: undefined}, this.options.scope, importMeta, {functionBoundary: true}), dependencies: new Map()};
        record.scope.moduleEnvironment = this.options.modules;
        record.scope.moduleId = record.id;
        sourceRecords.add(record);
        this.records.set(source.id, record);
      } catch (error) {
        if (!(isFatalSandboxError(error) && error.code === "budgetExceeded") && !this.options.signal?.aborted)
          this.preparing.delete(source.id);
        throw error;
      }
      this.preparing.delete(source.id);
    }
    const exports = record.parsed?.exports ?? [{exported: "default", local: "default"}];
    const imports = record.parsed?.imports ?? [];
    const end = registrationEnd ?? exports.length + imports.length;
    if (!Number.isSafeInteger(end) || end < 0 || end > exports.length + imports.length)
      throw new TypeError("Invalid module registration cursor.");
    // Restore rebuilds exactly the admitted metadata prefix. Normal execution
    // continues the same loop with the saved cursor and active step accounting.
    for (; record.registration! < end; record.registration!++) {
      this.options.budget?.visitNode();
      if (record.registration! < exports.length) {
        const entry = exports[record.registration!];
        if (entry.exported === undefined) {
          const lookupDataSize = this.lookupDataSize + 1;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          record.starExports.push(entry);
        } else if (!record.explicitExports.has(entry.exported)) {
          const lookupDataSize = this.lookupDataSize + entry.exported.length + 2;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          record.explicitExports.set(entry.exported, entry);
        }
      } else {
        const entry = imports[record.registration! - exports.length];
        if (!record.localImports.has(entry.local)) {
          const lookupDataSize = this.lookupDataSize + entry.local.length + 2;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          record.localImports.set(entry.local, entry);
        }
      }
    }
    if (record.registration === exports.length + imports.length) delete record.registration;
    return record;
  }

  private load(specifier: string, referrer: string, attributes: Array<[string, string]> = []): Promise<RecordEntry | SandboxObject> {
    for (const [key, value] of attributes) {
      if (key !== "type") return Promise.reject(new SyntaxError(`Unsupported import attribute '${key}'.`));
      if (value !== "json" && value !== "text") return Promise.reject(new TypeError(`Unsupported module type '${value}'.`));
    }
    if (this.options.modules.available.includes(specifier)) {
      if (attributes.length !== 0) return Promise.reject(new TypeError("Registered modules do not support import attributes."));
      return Promise.resolve(resolveModuleNamespace(this.options.modules, specifier));
    }
    const key = JSON.stringify(attributes.length === 0 ? [referrer, specifier] : [referrer, specifier, attributes]);
    const cached = this.requests.get(key);
    if (cached !== undefined) return cached;
    // Both successful aliases and denied requests are cached for this realm's
    // lifetime. Reserve their identities before calling the host resolver.
    if (!this.requestResults.has(key)) {
      const requestDataSize = this.requestDataSize + key.length + 1;
      this.options.budget?.setRetainedDataUsage(this.requests,requestDataSize);
      this.requestDataSize = requestDataSize;
    }
    const request = (async () => {
      this.options.signal?.throwIfAborted();
      const saved = this.requestResults.get(key);
      const source = saved !== undefined && "source" in saved ? saved.source
        : await awaitWithSignal(Promise.resolve(this.options.resolver(specifier, referrer, {signal:this.options.signal, attributes})),this.options.signal);
      this.options.signal?.throwIfAborted();
      if (source === undefined) throw new TypeError(`Source resolver denied '${specifier}' from '${referrer}'.`);
      if (typeof source.id !== "string" || source.id.length === 0 || typeof source.source !== "string")
        throw new TypeError("Source resolver must supply a nonempty identity and source text.");
      if (source.type !== attributes.find(([key]) => key === "type")?.[1])
        throw new TypeError("Module source type must match its type import attribute.");
      this.requestResults.set(key, {source: {id: source.id, source: source.source, type: source.type}});
      return this.options.serializePreparation
        ? this.jobs.run(() => this.register(source)) : this.register(source);
    })().catch(reason => {
      if (this.options.budget === undefined || this.options.signal?.aborted || isFatalSandboxError(reason) || isFatalHostError(reason)) throw reason;
      throw coerceThrownValue(reason, this.options.budget, [], undefined, true);
    });
    this.requests.set(key,request);
    void request.then(record => {this.requestResults.set(key, {id: (record as RecordEntry).id});},
      failure => {
        if (isFatalSandboxError(failure) && failure.code === "budgetExceeded" || this.options.signal?.aborted)
          this.requests.delete(key);
        else this.requestResults.set(key, {failure});
      });
    return request;
  }

  private loadGraph(root: RecordEntry): Promise<void> {
    if (root.loaded) return Promise.resolve();
    const active = this.activeLoads.get(root.id);
    if (active !== undefined) return active;
    const progress = this.loading.get(root.id) ?? {records: [{id: root.id, index: 0}], visited: [root.id], waiting: []};
    this.loading.set(root.id, progress);
    const task = new Promise<void>((resolve, reject) => {
      let running = true;
      const fail = (reason: unknown) => {
        if (!running) return;
        running = false;
        if (!(isFatalSandboxError(reason) && reason.code === "budgetExceeded") && !this.options.signal?.aborted)
          this.loading.delete(root.id);
        reject(reason);
      };
      const issue = (edge: LoadProgress["waiting"][number]) => {
        const parent = this.records.get(edge.id)!;
        const request = parent.requests.get(edge.key)!;
        void this.load(request.specifier, parent.id, request.attributes).then(dependency => {
          if (!running) return;
          parent.dependencies.set(edge.key, dependency);
          progress.waiting.splice(progress.waiting.indexOf(edge), 1);
          if (isRecord(dependency) && !dependency.loaded && !progress.visited.includes(dependency.id)) {
            progress.visited.push(dependency.id);
            progress.records.push({id: dependency.id, index: 0});
          }
          pump();
        }, fail);
      };
      const pump = () => {
        try {
          while (running && progress.records.length > 0) {
            const frame = progress.records[0];
            const record = this.records.get(frame.id)!;
            if (!frame.entered) {this.options.budget?.visitNode(); frame.entered = true;}
            const requests = [...record.requests.keys()];
            while (frame.index < requests.length) {
              this.options.budget?.visitNode();
              const edge = {id: record.id, key: requests[frame.index++]};
              progress.waiting.push(edge);
              issue(edge);
            }
            progress.records.shift();
          }
          if (running && progress.waiting.length === 0) {
            for (const id of progress.visited) this.records.get(id)!.loaded = true;
            this.loading.delete(root.id);
            running = false;
            resolve();
          }
        } catch (reason) {fail(reason);}
      };
      try {
        for (const edge of progress.waiting) issue(edge);
        pump();
      } catch (reason) {fail(reason);}
    });
    this.activeLoads.set(root.id, task);
    const release = () => {this.activeLoads.delete(root.id);};
    void task.then(release, release);
    return task;
  }

  private link(root: RecordEntry): Promise<void> {
    const active = this.activeLinks.get(root.id);
    if (active !== undefined) return active;
    const pending = (async () => {
      this.linking++;
      const progress: LinkProgress = this.linkProgress.get(root.id) ?? {
        phase: "visit", pending: [root.id], records: [], index: 0, element: 0
      };
      this.linkProgress.set(root.id, progress);
      try {
        if (progress.phase === "visit") {
          while (progress.pending.length > 0) {
            this.options.budget?.visitNode();
            const id = progress.pending.pop()!;
            if (progress.records.includes(id)) continue;
            progress.records.push(id);
            for (const dependency of this.records.get(id)!.dependencies.values())
              if (isRecord(dependency)) progress.pending.push(dependency.id);
          }
          progress.phase = "instantiate";
        }
        if (progress.phase === "instantiate") {
          for (; progress.index < progress.records.length; progress.index++) {
            const record = this.records.get(progress.records[progress.index])!;
            record.linked ??= this.execute(record, "link").catch(reason => {
              if (isFatalSandboxError(reason) && reason.code === "budgetExceeded" || this.options.signal?.aborted)
                record.linked = undefined;
              throw reason;
            });
            await record.linked;
          }
          progress.phase = "exports";
          progress.index = 0;
        }
        if (progress.phase === "exports" || progress.phase === "imports") {
          while (progress.index < progress.records.length) {
            const record = this.records.get(progress.records[progress.index])!;
            const entries = progress.phase === "exports"
              ? [...record.explicitExports.values(), ...record.starExports] : [...record.localImports.values()];
            for (; progress.element < entries.length; progress.element++) {
              if (!progress.charged) {this.options.budget?.visitNode(); progress.charged = true;}
              if (progress.phase === "exports") {
                const entry = entries[progress.element] as SourceExport;
                if (entry.exported !== undefined && entry.request !== undefined) this.requireExport(record, entry.exported);
              } else {
                const entry = entries[progress.element] as SourceImport;
                if (!record.scope.hasOwnBinding(entry.local)) {
                  const dependency = record.dependencies.get(requestKey(entry.request, entry.attributes))!;
                  if (entry.namespace === true) {
                    record.scope.declare(entry.local, "const", isRecord(dependency) ? this.namespace(dependency) : dependency);
                  } else {
                    const binding = isRecord(dependency) ? this.requireExport(dependency, entry.imported)
                      : Object.hasOwn(dependency, entry.imported) ? {namespace: dependency, name: entry.imported} : undefined;
                    if (binding === undefined) throw new SyntaxError(`Module '${entry.request}' does not export '${entry.imported}'.`);
                    if ("record" in binding) record.scope.declareImport(entry.local, binding.record.scope, binding.name);
                    else record.scope.declare(entry.local, "const", binding.whole ? binding.namespace : binding.namespace[binding.name]);
                  }
                }
              }
              delete progress.charged;
            }
            progress.element = 0;
            if (progress.phase === "exports") progress.phase = "imports";
            else {progress.phase = "exports"; progress.index++;}
          }
          progress.phase = "namespaces";
          progress.index = 0;
        }
        for (; progress.index < progress.records.length; progress.index++) this.namespace(this.records.get(progress.records[progress.index])!);
        this.linkProgress.delete(root.id);
      } catch (error) {
        if (!(isFatalSandboxError(error) && error.code === "budgetExceeded") && !this.options.signal?.aborted)
          this.linkProgress.delete(root.id);
        throw error;
      } finally {
        this.linking--;
        if (this.linking === 0) this.options.onCheckpointReady?.();
      }
    })();
    this.activeLinks.set(root.id, pending);
    const release = () => {this.activeLinks.delete(root.id);};
    void pending.then(release, release);
    return pending;
  }

  private names(progress: NamesProgress): string[] {
    if (progress.result !== undefined) return progress.result;
    const releases: Array<(() => void) | undefined> = [];
    const finish = (names: string[]) => {
      const frame = progress.frames.pop()!;
      if (frame.entered) releases.pop()?.();
      const parent = progress.frames.at(-1);
      if (parent === undefined) progress.result = names;
      else for (const name of names) if (name !== "default" && !parent.names.includes(name)) parent.names.push(name);
    };
    try {
      for (const frame of progress.frames) if (frame.entered) releases.push(this.options.budget?.enterCall());
      while (progress.frames.length > 0) {
        const frame = progress.frames.at(-1)!;
        if (!frame.entered) {
          this.options.budget?.visitNode();
          if (progress.visited.includes(frame.id)) {finish([]); continue;}
          releases.push(this.options.budget?.enterCall());
          frame.entered = true;
          progress.visited.push(frame.id);
        }
        const current = this.records.get(frame.id)!;
        const entries = [...current.explicitExports.values(), ...current.starExports];
        if (frame.index === entries.length) {finish(frame.names); continue;}
        this.options.budget?.visitNode();
        const entry = entries[frame.index++];
        if (entry.exported !== undefined) {
          if (!frame.names.includes(entry.exported)) frame.names.push(entry.exported);
        } else {
          const dependency = current.dependencies.get(requestKey(entry.request!, entry.attributes))!;
          if (isRecord(dependency)) progress.frames.push({id: dependency.id, index: 0, names: []});
          else for (const name of Object.keys(dependency))
            if (name !== "default" && !frame.names.includes(name)) frame.names.push(name);
        }
      }
      return progress.result!;
    } finally {for (const release of releases.reverse()) release?.();}
  }

  private resolve(record: RecordEntry, name: string): Binding | typeof ambiguous | undefined {
    const key = JSON.stringify([record.id, name]);
    const progress = this.resolveProgress.get(key) ?? {frames: [{id: record.id, name, index: 0}], visited: []};
    this.resolveProgress.set(key, progress);
    const releases: Array<(() => void) | undefined> = [];
    let result: SavedBinding | typeof ambiguous | undefined;
    const finish = (value: typeof result) => {
      for (;;) {
        const frame = progress.frames.pop()!;
        if (frame.entered) releases.pop()?.();
        const parent = progress.frames.at(-1);
        if (parent === undefined) {result = value; return;}
        if (parent.direct || value === ambiguous) continue;
        if (value === undefined) return;
        const previous = parent.candidate;
        if (previous !== undefined && (previous.name !== value.name ||
            ("record" in previous && "record" in value ? previous.record !== value.record
              : !("namespace" in previous && "namespace" in value && previous.namespace === value.namespace && previous.whole === value.whole)))) {
          value = ambiguous;
          continue;
        }
        parent.candidate = value;
        return;
      }
    };
    const dependency = (current: RecordEntry, request: string, name: string, whole = false, attributes: Array<[string, string]> = []) => {
      const target = current.dependencies.get(requestKey(request, attributes))!;
      if (whole) {
        if (!isRecord(target)) return finish({namespace: target, name: "", whole: true});
        const local = "*namespace*";
        if (!target.scope.hasOwnBinding(local)) target.scope.declare(local, "var", target.namespace);
        finish({record: target.id, name: local});
      } else if (isRecord(target)) progress.frames.push({id: target.id, name, index: 0});
      else finish(Object.hasOwn(target, name) ? {namespace: target, name} : undefined);
    };
    try {
      for (const frame of progress.frames) if (frame.entered) releases.push(this.options.budget?.enterCall());
      while (progress.frames.length > 0) {
        const frame = progress.frames.at(-1)!;
        const current = this.records.get(frame.id)!;
        if (!frame.entered) {
          this.options.budget?.visitNode();
          const identity = JSON.stringify([frame.id, frame.name]);
          if (progress.visited.includes(identity)) {finish(undefined); continue;}
          releases.push(this.options.budget?.enterCall());
          frame.entered = true;
          progress.visited.push(identity);
          const explicit = current.explicitExports.get(frame.name);
          if (explicit?.local !== undefined) {
            const imported = current.localImports.get(explicit.local);
            if (imported === undefined) finish({record: current.id, name: explicit.local});
            else {frame.direct = true; dependency(current, imported.request, imported.imported, imported.namespace, imported.attributes);}
            continue;
          }
          if (explicit?.request !== undefined) {
            frame.direct = true;
            dependency(current, explicit.request, explicit.imported!, explicit.namespace, explicit.attributes);
            continue;
          }
          if (frame.name === "default") {finish(undefined); continue;}
        }
        if (frame.index === current.starExports.length) {finish(frame.candidate); continue;}
        this.options.budget?.visitNode();
        const entry = current.starExports[frame.index++];
        const target = current.dependencies.get(requestKey(entry.request!, entry.attributes))!;
        if (isRecord(target)) progress.frames.push({id: target.id, name: frame.name, index: 0});
        else if (Object.hasOwn(target, frame.name)) {
          const candidate: SavedBinding = {namespace: target, name: frame.name};
          const previous = frame.candidate;
          if (previous !== undefined && !("namespace" in previous && previous.namespace === target && previous.name === frame.name && !previous.whole)) finish(ambiguous);
          else frame.candidate = candidate;
        }
      }
      this.resolveProgress.delete(key);
      return result === undefined || result === ambiguous ? result
        : "record" in result ? {record: this.records.get(result.record)!, name: result.name} : result;
    } catch (error) {
      if (!(isFatalSandboxError(error) && error.code === "budgetExceeded") && !this.options.signal?.aborted)
        this.resolveProgress.delete(key);
      throw error;
    } finally {for (const release of releases.reverse()) release?.();}
  }

  private requireExport(record: RecordEntry, name: string): Binding {
    const resolved = this.resolve(record,name);
    if (resolved === undefined || resolved === ambiguous)
      throw new SyntaxError(`Module '${record.id}' has ${resolved === ambiguous ? "an ambiguous" : "no"} export '${name}'.`);
    return resolved;
  }

  private namespace(record: RecordEntry): SandboxObject {
    if (record.namespace !== undefined) return record.namespace;
    if (record.scope.hasOwnBinding("*namespace*")) {
      const saved = record.scope.lookup("*namespace*");
      if (saved.found && saved.value !== undefined) return record.namespace = saved.value as SandboxObject;
    }
    const progress: NamespaceProgress = this.namespaceProgress.get(record.id) ?? {
      names: {frames: [{id: record.id, index: 0, names: []}], visited: []}, index: 0, bindings: []
    };
    this.namespaceProgress.set(record.id, progress);
    try {
      const names = this.names(progress.names);
      for (; progress.index < names.length; progress.index++) {
        const name = names[progress.index];
        const resolved = this.resolve(record, name);
        if (resolved !== undefined && resolved !== ambiguous)
          progress.bindings.push([name, "record" in resolved ? {record: resolved.record.id, name: resolved.name} : resolved]);
      }
      const bindings = new Map<string, Binding>(progress.bindings.map(([name, binding]) => [name,
        "record" in binding ? {record: this.records.get(binding.record)!, name: binding.name} : binding]));
      const links = new Map<string, {scope: Scope; name: string}>();
      for (const [name, binding] of bindings)
        if ("record" in binding) links.set(name, {scope: binding.record.scope, name: binding.name});
      record.namespace = createModuleNamespace(Object.fromEntries([...bindings.keys()].map(name => [name,undefined])), name => {
        const binding = bindings.get(name)!;
        if ("namespace" in binding) return binding.whole ? binding.namespace : binding.namespace[binding.name];
        const value = binding.record.scope.lookup(binding.name);
        if (!value.found) throw new ReferenceError(`Uninitialized module export '${name}'.`);
        return value.value;
      }, () => {
        const scopes = new Set([record.scope, ...[...links.values()].map(link => link.scope)]);
        return [...[...scopes].flatMap(scope => scope.retainedDataRoots()),
          ...[...bindings.values()].flatMap(binding => "namespace" in binding ? [binding.namespace] : [])];
      });
      moduleNamespaceBindings.set(record.namespace, links);
      moduleNamespaceScopes.set(record.namespace, record.scope);
      if (record.scope.hasOwnBinding("*namespace*")) record.scope.assignOwnBinding("*namespace*", record.namespace);
      this.namespaceProgress.delete(record.id);
      return record.namespace;
    } catch (error) {
      if (!(isFatalSandboxError(error) && error.code === "budgetExceeded") && !this.options.signal?.aborted)
        this.namespaceProgress.delete(record.id);
      throw error;
    }
  }

  private evaluate(record: RecordEntry): Promise<void> {
    const active = this.activeEvaluations.get(record.id);
    if (active !== undefined) return active;
    const task = this.jobs.run(async () => {
      try {
        await this.start(record);
      } catch (reason) {
        if (isFatalSandboxError(reason) && reason.code === "budgetExceeded" || this.options.signal?.aborted) throw reason;
        for (const pending of this.evaluationStack.splice(0)) {
          pending.onStack=false;
          pending.cycleRoot=record;
          pending.failure ??= {reason};
        }
        throw reason;
      }
    }).then(() => (record.cycleRoot ?? record).evaluation);
    this.activeEvaluations.set(record.id, task);
    const release = () => {this.activeEvaluations.delete(record.id);};
    void task.then(release, release);
    return task;
  }

  private start(record: RecordEntry, ancestors = new Set<RecordEntry>()): Promise<void> {
    if (ancestors.has(record)) return Promise.resolve();
    if (record.traversal !== undefined) return record.traversal;
    const withJob = captureJobContext();
    record.group = importGroupContext.getStore();
    const tracker = this.options.resources?.promiseTracker ?? activePromiseTracker.getStore();
    record.rejectionOwner ??= tracker === undefined ? undefined : getJobAttribution(tracker);
    let fulfilled!: () => void;
    let rejected!: (reason: unknown) => void;
    record.evaluation = new Promise<void>((resolve,reject) => {fulfilled=resolve;rejected=reject;});
    void record.evaluation.catch(() => undefined);
    const complete = () => {record.completed=true;record.execution=undefined;fulfilled();};
    const fail = (reason: unknown) => {
      if (!(isFatalSandboxError(reason) && reason.code === "budgetExceeded") && !this.options.signal?.aborted) {
        record.completed=true;record.execution=undefined;record.failure={reason};
      }
      rejected(reason);
    };
    const next = new Set(ancestors).add(record);
    this.traversing++;
    let suspended = false;
    record.traversal = (async () => {
      if (record.dfsIndex === undefined) {
        record.dfsIndex=this.evaluationIndex++;
        record.dfsAncestor=record.dfsIndex;
        record.onStack=true;
        this.evaluationStack.push(record);
      }
      record.waitingOn ??= [];
      // Host resolution completion order must not change evaluation order.
      const requests = [...record.requests.keys()];
      for (record.dependencyIndex ??= 0; record.dependencyIndex < requests.length; record.dependencyIndex++) {
        const request = requests[record.dependencyIndex]!;
        const dependency = record.dependencies.get(request)!;
        if (!isRecord(dependency)) continue;
        if (!next.has(dependency)) await withJob(() => this.start(dependency,next));
        if (dependency.onStack) record.dfsAncestor=Math.min(record.dfsAncestor!,dependency.dfsAncestor!);
        const required=dependency.onStack ? dependency : dependency.cycleRoot ?? dependency;
        if (required.failure !== undefined) throw required.failure.reason;
        if (required.async && !required.completed) {
          record.waitingOn.push(required);
        }
      }
      const dependencies = record.waitingOn.map(dependency => dependency.evaluation!);
      record.async = (record.parsed?.hasTLA === true) || dependencies.length > 0;
      if (dependencies.length > 0) {
        void Promise.all(dependencies).then(() => withJob(() => this.execute(record,"evaluate"))).then(complete,fail);
      } else if (record.parsed?.hasTLA === true) {
        let suspend!: () => void, rejectPrefix!: (reason: unknown) => void;
        const prefix = new Promise<void>((resolve, reject) => {suspend=resolve; rejectPrefix=reject;});
        const execution = record.execution;
        void withJob(() => this.execute(record,"evaluate",suspend)).then(complete, reason => {
          fail(reason);
          if (isFatalSandboxError(reason) && reason.code === "budgetExceeded" || this.options.signal?.aborted) rejectPrefix(reason);
        }).then(suspend);
        // An existing frame resumes through the job queue. Release the traversal's
        // token while waiting for that frame to reach its first actual await.
        await (execution === undefined ? prefix : suspendJob(prefix));
      } else {
        await withJob(() => this.execute(record,"evaluate"));
        complete();
      }
      if (record.dfsIndex === record.dfsAncestor) {
        for (;;) {
          const member=this.evaluationStack.pop()!;
          member.onStack=false;
          member.dependencyIndex=undefined;
          member.cycleRoot=record;
          if (member===record) break;
        }
      }
    })().catch(error => {
      suspended = isFatalSandboxError(error) && error.code === "budgetExceeded" || this.options.signal?.aborted === true;
      fail(error);throw error;
    }).finally(() => {
      if (!suspended) record.dependencyIndex=undefined;
      this.traversing--;
      if (this.traversing === 0) this.options.onCheckpointReady?.();
    });
    return record.traversal;
  }

  private async execute(record: RecordEntry, modulePhase: "link" | "evaluate", onSuspend?: () => void): Promise<void> {
    assertPromiseExecutionAllowed();
    if (record.parsed === undefined) {
      if (modulePhase === "link") record.scope.declare("default", "let", undefined);
      else record.scope.assign("default", record.type === "text" ? record.source : record.json);
      return;
    }
    const result = await interpret(record.parsed.node,
      {...this.options, scope:record.scope, useScopeDirectly:true, captureSnapshot:false, jobs:this.jobs, nested:true,modulePhase,onSuspend,
        ...(record.execution === undefined ? {} : {snapshot: {bindings: {}, execution: record.execution}}),
        onExecution: execution => {record.execution = execution;}});
    this.stats.nodeVisits += result.stats.nodeVisits;
    if (!result.ok) throw new Error(result.error.message);
  }
}

function isRecord(value: RecordEntry | SandboxObject): value is RecordEntry {
  return sourceRecords.has(value);
}
function requestKey(specifier: string, attributes: Array<[string, string]> = []): string {
  return JSON.stringify([specifier, [...attributes].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)]);
}
