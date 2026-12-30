import type {SourceRequest} from "../parse/module-syntax.js";
import {admitJson} from "../interp/globals/json-admission.js";
import {copyJsonToSandbox} from "../interp/globals/console-json.js";
import type {SourceExport, SourceImport} from "../parse/source-module.js";
import {createSourceModule} from "../parse/dynamic-source.js";
import {importGroupContext} from "../interp/import-group.js";
import type { Module } from "../parse/parser.js";
import {interpret, type InterpretOptions} from "../interp/interpreter.js";
import {Scope} from "../interp/scope.js";
import {createModuleNamespace, moduleNamespaceBindings, moduleNamespaceScopes} from "../interp/module-namespace.js";
import {setSandboxPrototype} from "../interp/object-model.js";
import type {SandboxObject, SandboxValue, SandboxPromise} from "../interp/values.js";
import {awaitWithSignal} from "../interp/cancel.js";
import {SandboxJobQueue} from "../interp/jobs.js";
import {SnapshotNotReadyError} from "../snapshot/not-ready.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {coerceThrownValue} from "../interp/exceptions.js";
import {pendingPromiseRejectors} from "../interp/promise.js";
import {isFatalHostError} from "../interp/host-call.js";
import {Budget, isFatalSandboxError, SandboxError} from "../interp/budget.js";
import {attachSourceLoader, resolveModuleNamespace, type SourceImportCapability, type ModuleEnvironment} from "./registry.js";

export type SourceModule = {id: string; source: string; type?: "json"};
export type SourceResolver = (specifier: string, referrer: string, context: {signal?: AbortSignal; attributes?: ReadonlyArray<readonly [string, string]>}) =>
  SourceModule | undefined | Promise<SourceModule | undefined>;

type RecordEntry = {
  id: string;
  source: string;
  parsed?: ReturnType<typeof createSourceModule>;
  json?: SandboxValue;
  requests: Map<string, SourceRequest>;
  explicitExports: Map<string, SourceExport>;
  localImports: Map<string, SourceImport>;
  starExports: SourceExport[];
  scope: Scope;
  dependencies: Map<string, RecordEntry | SandboxObject>;
  namespace?: SandboxObject;
  linked?: Promise<void>;
  evaluation?: Promise<void>;
  execution?: SandboxPromise;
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
export type SourceModuleGraphSnapshot<T = unknown> = {
  entry?: string;
  groups?: T[];
  entryGroup?: number;
  evaluationStack?: string[];
  scope: T;
  records: Array<{
    id: string; source: string; scope: T; namespace?: T; type?: "json"; json?: T;
    dependencies: Array<[string | SourceRequest, {id: string} | {namespace: T}]>;
    execution?: T; waitingOn: string[]; started: boolean; linked: boolean;
    async: boolean; completed: boolean; failure?: {reason: T}; cycleRoot?: string; dfsIndex?: number;
    dependencyIndex?: number; dfsAncestor?: number; group?: number;
  }>;
  requests: Array<[string, {id: string} | {failure: T}]>;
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
  private readonly requestResults = new Map<string, {id: string} | {failure: unknown}>();
  private traversing = 0;
  private linking = 0;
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
      return setRetainedArrayPrototype(roots, retainedArrayPrototype);
    });
  }

  snapshot(): SourceModuleGraphSnapshot {
    if (this.linking !== 0 || this.entry !== undefined && !this.records.has(this.entry))
      throw new SnapshotNotReadyError("Cannot snapshot module preparation.");
    const groups = new Map([...this.importGroups.keys()].map((group,index) => [group,index]));
    const snapshot: SourceModuleGraphSnapshot = {
      ...(groups.size === 0 ? {} : {groups: [...groups.keys()]}),
      ...(this.entryGroup === undefined || !groups.has(this.entryGroup) ? {} : {entryGroup: groups.get(this.entryGroup)}),
      ...(this.entry === undefined ? {} : {entry: this.entry}),
      evaluationStack: this.evaluationStack.map(record => record.id),
      scope: this.options.scope,
      records: [...this.records.values()].map(record => ({
        id: record.id, source: record.source, scope: record.scope,
        ...(record.parsed === undefined ? {type: "json" as const, json: record.json} : {}),
        ...(record.group === undefined || !groups.has(record.group) ? {} : {group: groups.get(record.group)}),
        ...(record.namespace === undefined ? {} : {namespace: record.namespace}),
        dependencies: [...record.dependencies].map(([key, dependency]) => {
          const request = record.requests.get(key)!;
          return [request.attributes.length === 0 ? request.specifier : request,
            isRecord(dependency) ? {id: dependency.id} : {namespace: dependency}];
        }),
        ...(record.execution === undefined ? {} : {execution: record.execution}),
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
        const record = this.register({id: saved.id, source: saved.source, type: saved.type}, undefined, saved.json as SandboxValue);
        record.scope = saved.scope as Scope;
        record.namespace = saved.namespace as SandboxObject | undefined;
        record.execution = saved.execution as SandboxPromise | undefined;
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
      for (const id of snapshot.evaluationStack ?? []) {
        const record = required(id);
        record.onStack = true;
        this.evaluationStack.push(record);
      }
      for (const [key, result] of snapshot.requests) {
        const requestDataSize = this.requestDataSize + key.length + 1;
        this.options.budget?.setRetainedDataUsage(this.requests, requestDataSize);
        this.requestDataSize = requestDataSize;
        const request = "id" in result ? Promise.resolve(required(result.id)) : Promise.reject(result.failure);
        void request.catch(() => undefined);
        this.requests.set(key, request);
        this.requestResults.set(key, result);
      }
      for (const entry of snapshot.imports) this.importContinuations.add({...entry,
        group: entry.group === undefined ? undefined : groups[entry.group],
        capability: entry.capability as SourceImportCapability});
      for (const record of this.records.values())
        if (record.linked !== undefined) this.namespace(record);
      this.restored = true;
    } finally {resumeSteps?.();}
  }

  resume(): void {
    if (!this.restored) return;
    this.restored = false;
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
        importGroupContext.run(record.group, () => {
          void Promise.all((record.waitingOn ?? []).map(dependency => dependency.evaluation)).then(() =>
            this.jobs.run(() => this.execute(record, "evaluate"))).then(() => {
            record.completed = true;
            record.execution = undefined;
            settlement.resolve();
          }, reason => {
            record.completed = true;
            record.execution = undefined;
            record.failure = {reason};
            settlement.reject(reason);
          });
        });
      }
    }
    // The saved traversal owns the cycle stack, even when it belongs to a lazy
    // module. Queue it before imports can schedule another depth-first walk.
    const active = this.evaluationStack[0];
    if (active !== undefined) importGroupContext.run(active.group, () => {void this.evaluate(active).catch(() => undefined);});
    const imports = [...this.importContinuations];
    this.importContinuations.clear();
    for (const entry of imports) {
      const {capability} = entry;
      void importGroupContext.run(entry.group, () => this.import(entry.specifier, entry.referrer, capability, entry.attributes)).then(
        namespace => this.jobs.run(() => invokeBuiltinClosure(capability.resolve, [namespace], this.options.budget!, undefined, undefined)),
        reason => {
          if (isFatalSandboxError(reason) || isFatalHostError(reason)) throw reason;
          return this.jobs.run(() => invokeBuiltinClosure(capability.reject,
            [coerceThrownValue(reason, this.options.budget!, [], undefined, true)], this.options.budget!, undefined, undefined));
        }
      ).catch(reason => {
        pendingPromiseRejectors.get(capability.promise)?.(reason);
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
    const group = importGroupContext.getStore();
    const pendingGroup = group === undefined ? undefined : this.importGroups.get(group);
    const continuation = capability === undefined ? undefined : {specifier, referrer, capability, group, ...(attributes.length === 0 ? {} : {attributes})};
    if (continuation !== undefined) this.importContinuations.add(continuation);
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
      await this.evaluate(entry);
      await this.jobs.drain();
      return this.namespace(entry);
    })();
    this.pendingImports.add(pending);
    pendingGroup?.add(pending);
    const release = () => {
      cancelDeadline();
      this.pendingImports.delete(pending);
      if (continuation !== undefined) this.importContinuations.delete(continuation);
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
    this.entry = source.id;
    this.entryGroup = importGroupContext.getStore();
    const restored = this.restored;
    this.resume();
    const entry = this.options.serializePreparation
      ? await this.jobs.run(() => this.register(source)) : this.register(source);
    if (entry.linked === undefined) await this.loadGraph(entry);
    if (!restored || entry.linked === undefined) {
      if (this.options.serializePreparation) await this.jobs.run(() => this.link(entry));
      else await this.link(entry);
    }
    if (entry.parsed !== undefined) beforeEvaluation?.(entry.parsed.module);
    await this.evaluate(entry);
    await this.jobs.drain();
    return this.namespace(entry);
  }

  register(source: SourceModule, prepared?: import("../parse/source-module.js").ParsedSourceModule, json?: SandboxValue): RecordEntry {
      this.options.assertActive?.();
      this.options.signal?.throwIfAborted();
      const known = this.records.get(source.id);
      if (known !== undefined) {
        if (known.source !== source.source || (known.parsed === undefined) !== (source.type === "json")) throw new TypeError(`Source identity '${source.id}' changed within the graph.`);
        return known;
      }
      this.options.budget?.chargeDataUsage(source.source.length + source.id.length + 1);
      if (source.type !== undefined && source.type !== "json") throw new TypeError("Unsupported source module type.");
      if (source.type === "json" && json === undefined) {
        const budget = this.options.budget ?? new Budget();
        admitJson(source.source, budget);
        json = copyJsonToSandbox(JSON.parse(source.source), budget);
      }
      const parsed = source.type === "json" ? undefined : createSourceModule(source.source, this.options.compilation?.owner ?? this.options.compileOwner, source.id, prepared);
      const explicitExports = new Map<string, SourceExport>();
      const localImports = new Map<string, SourceImport>();
      const starExports: SourceExport[] = [];
      for (const entry of parsed?.exports ?? [{exported: "default", local: "default"}]) {
        this.options.budget?.visitNode();
        if (entry.exported === undefined) {
          const lookupDataSize = this.lookupDataSize + 1;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          starExports.push(entry);
        } else if (!explicitExports.has(entry.exported)) {
          const lookupDataSize = this.lookupDataSize + entry.exported.length + 2;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          explicitExports.set(entry.exported, entry);
        }
      }
      for (const entry of parsed?.imports ?? []) {
        this.options.budget?.visitNode();
        if (!localImports.has(entry.local)) {
          const lookupDataSize = this.lookupDataSize + entry.local.length + 2;
          this.options.budget?.setRetainedDataUsage(this.records, lookupDataSize);
          this.lookupDataSize = lookupDataSize;
          localImports.set(entry.local, entry);
        }
      }
      const importMeta = Object.create(null) as SandboxObject;
      setSandboxPrototype(importMeta,null);
      const record: RecordEntry = {id:source.id, source:source.source, parsed, json, explicitExports, localImports, starExports,
        requests: new Map((parsed?.moduleRequests ?? []).map(request => [requestKey(request.specifier, request.attributes), request])),
        scope: new Scope({this:undefined},this.options.scope,importMeta, {functionBoundary:true}), dependencies:new Map()};
      record.scope.moduleEnvironment = this.options.modules;
      record.scope.moduleId = record.id;
      sourceRecords.add(record);
      this.records.set(source.id,record);
      return record;
  }

  private load(specifier: string, referrer: string, attributes: Array<[string, string]> = []): Promise<RecordEntry | SandboxObject> {
    for (const [key, value] of attributes) {
      if (key !== "type") return Promise.reject(new SyntaxError(`Unsupported import attribute '${key}'.`));
      if (value !== "json") return Promise.reject(new TypeError(`Unsupported module type '${value}'.`));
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
    const requestDataSize = this.requestDataSize + key.length + 1;
    this.options.budget?.setRetainedDataUsage(this.requests,requestDataSize);
    this.requestDataSize = requestDataSize;
    const request = (async () => {
      this.options.signal?.throwIfAborted();
      const source = await awaitWithSignal(Promise.resolve(this.options.resolver(specifier, referrer, {signal:this.options.signal, attributes})),this.options.signal);
      this.options.signal?.throwIfAborted();
      if (source === undefined) throw new TypeError(`Source resolver denied '${specifier}' from '${referrer}'.`);
      if (typeof source.id !== "string" || source.id.length === 0 || typeof source.source !== "string")
        throw new TypeError("Source resolver must supply a nonempty identity and source text.");
      if ((source.type === "json") !== (attributes.length !== 0))
        throw new TypeError("JSON modules require the type: json import attribute and a JSON source.");
      return this.options.serializePreparation
        ? this.jobs.run(() => this.register(source)) : this.register(source);
    })().catch(reason => {
      if (this.options.budget === undefined || this.options.signal?.aborted || isFatalSandboxError(reason) || isFatalHostError(reason)) throw reason;
      throw coerceThrownValue(reason, this.options.budget, [], undefined, true);
    });
    this.requests.set(key,request);
    void request.then(record => {this.requestResults.set(key, {id: (record as RecordEntry).id});},
      failure => {this.requestResults.set(key, {failure});});
    return request;
  }

  private loadGraph(root: RecordEntry): Promise<void> {
    return new Promise((resolve, reject) => {
      const visited = new Set<RecordEntry>();
      let pending = 1;
      let loading = true;
      const fail = (reason: unknown) => {loading = false; reject(reason);};
      const finish = () => {
        if (--pending === 0 && loading) {loading = false; resolve();}
      };
      const visit = (record: RecordEntry) => {
        this.options.budget?.visitNode();
        if (visited.has(record)) return;
        visited.add(record);
        for (const [key, {specifier: request, attributes}] of record.requests) {
          this.options.budget?.visitNode();
          pending++;
          // Request every edge without waiting for its peers. Each resolution
          // continues loading its own descendants, including across cycles.
          void this.load(request,record.id,attributes).then(dependency => {
            if (!loading) return;
            try {
              record.dependencies.set(key,dependency);
              if (isRecord(dependency)) visit(dependency);
              finish();
            } catch (reason) {fail(reason);}
          }, fail);
        }
      };
      try {visit(root); finish();} catch (reason) {fail(reason);}
    });
  }

  private async link(root: RecordEntry): Promise<void> {
    this.linking++;
    try {
    const pending = [root];
    const visited = new Set<RecordEntry>();
    while (pending.length > 0) {
      this.options.budget?.visitNode();
      const record = pending.pop()!;
      if (visited.has(record)) continue;
      visited.add(record);
      for (const dependency of record.dependencies.values()) if (isRecord(dependency)) pending.push(dependency);
    }
    // Instantiate all local cells and hoisted functions before creating any import.
    for (const record of visited) if (record.linked === undefined) {
      record.linked = this.execute(record,"link");
      await record.linked;
    } else await record.linked;
    for (const record of visited) {
      for (const entry of [...record.explicitExports.values(), ...record.starExports]) {
        this.options.budget?.visitNode();
        if (entry.exported !== undefined && entry.request !== undefined) this.requireExport(record,entry.exported);
      }
      for (const entry of record.localImports.values()) {
        this.options.budget?.visitNode();
        if (record.scope.hasOwnBinding(entry.local)) continue;
        const dependency = record.dependencies.get(requestKey(entry.request, entry.attributes))!;
        if (entry.namespace === true) {
          record.scope.declare(entry.local,"const",isRecord(dependency) ? this.namespace(dependency) : dependency);
          continue;
        }
        const binding = isRecord(dependency) ? this.requireExport(dependency,entry.imported)
          : Object.hasOwn(dependency,entry.imported) ? {namespace:dependency,name:entry.imported} : undefined;
        if (binding === undefined) throw new SyntaxError(`Module '${entry.request}' does not export '${entry.imported}'.`);
        if ("record" in binding) record.scope.declareImport(entry.local,binding.record.scope,binding.name);
        else record.scope.declare(entry.local,"const",binding.whole ? binding.namespace : binding.namespace[binding.name]);
      }
    }
    // Resolve namespaces while linking, including dependencies imported by name
    // or for side effects. Later dynamic imports reuse these complete live cells.
    for (const record of visited) this.namespace(record);
    } finally {
      this.linking--;
      if (this.linking === 0) this.options.onCheckpointReady?.();
    }
  }

  private names(record: RecordEntry, visited = new Set<RecordEntry>()): Set<string> {
    this.options.budget?.visitNode();
    if (visited.has(record)) return new Set();
    const leave = this.options.budget?.enterCall();
    try {
      visited.add(record);
      const names = new Set<string>();
      for (const entry of [...record.explicitExports.values(), ...record.starExports]) {
        this.options.budget?.visitNode();
        if (entry.exported !== undefined) names.add(entry.exported);
        else {
          const dependency = record.dependencies.get(requestKey(entry.request!, entry.attributes))!;
          for (const name of isRecord(dependency) ? this.names(dependency,visited) : Object.keys(dependency))
            if (name !== "default") names.add(name);
        }
      }
      return names;
    } finally { leave?.(); }
  }

  private resolve(record: RecordEntry, name: string, visited = new Set<string>()): Binding | typeof ambiguous | undefined {
    this.options.budget?.visitNode();
    const key = JSON.stringify([record.id,name]);
    if (visited.has(key)) return undefined;
    const leave = this.options.budget?.enterCall();
    try {
      visited.add(key);
      const explicit = record.explicitExports.get(name);
      if (explicit?.local !== undefined) {
        const imported = record.localImports.get(explicit.local);
        if (imported === undefined) return {record,name:explicit.local};
        return this.resolveDependency(record, imported.request, imported.imported,visited, imported.namespace, imported.attributes);
      }
      if (explicit?.request !== undefined) return this.resolveDependency(record,explicit.request,explicit.imported!,visited,explicit.namespace,explicit.attributes);
      if (name === "default") return undefined;
      let resolved: Binding | undefined;
      for (const entry of record.starExports) {
        this.options.budget?.visitNode();
        const candidate = this.resolveDependency(record,entry.request!,name,visited,false,entry.attributes);
        if (candidate === ambiguous) return ambiguous;
        if (candidate === undefined) continue;
        if (resolved !== undefined && !sameBinding(resolved,candidate)) return ambiguous;
        resolved = candidate;
      }
      return resolved;
    } finally { leave?.(); }
  }

  private resolveDependency(record: RecordEntry, request: string, name: string, visited: Set<string>, whole = false, attributes: Array<[string, string]> = []): Binding | typeof ambiguous | undefined {
    const dependency = record.dependencies.get(requestKey(request, attributes))!;
    if (whole) {
      if (!isRecord(dependency)) return {namespace:dependency,name:"",whole:true};
      const local = "*namespace*";
      // Linking resolves namespace exports to a cell before any namespace is
      // published. Filling the cell later also closes self and mutual cycles.
      if (!dependency.scope.hasOwnBinding(local)) dependency.scope.declare(local,"var",dependency.namespace);
      return {record:dependency,name:local};
    }
    return isRecord(dependency) ? this.resolve(dependency,name,visited)
      : Object.hasOwn(dependency,name) ? {namespace:dependency,name} : undefined;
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
    const bindings = new Map<string,Binding>();
    const links = new Map<string, {scope: Scope; name: string}>();
    for (const name of this.names(record)) {
      const resolved = this.resolve(record,name);
      if (resolved !== undefined && resolved !== ambiguous) {
        bindings.set(name,resolved);
        if ("record" in resolved) links.set(name, {scope: resolved.record.scope, name: resolved.name});
      }
    }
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
    return record.namespace;
  }

  private async evaluate(record: RecordEntry): Promise<void> {
    await this.jobs.run(async () => {
      try {
        await this.start(record);
      } catch (reason) {
        for (const pending of this.evaluationStack.splice(0)) {
          pending.onStack=false;
          pending.cycleRoot=record;
          pending.failure ??= {reason};
        }
        throw reason;
      }
    });
    await (record.cycleRoot ?? record).evaluation;
  }

  private start(record: RecordEntry, ancestors = new Set<RecordEntry>()): Promise<void> {
    if (ancestors.has(record)) return Promise.resolve();
    if (record.traversal !== undefined) return record.traversal;
    record.group = importGroupContext.getStore();
    let fulfilled!: () => void;
    let rejected!: (reason: unknown) => void;
    record.evaluation = new Promise<void>((resolve,reject) => {fulfilled=resolve;rejected=reject;});
    void record.evaluation.catch(() => undefined);
    const complete = () => {record.completed=true;record.execution=undefined;fulfilled();};
    const fail = (reason: unknown) => {record.completed=true;record.execution=undefined;record.failure={reason};rejected(reason);};
    const next = new Set(ancestors).add(record);
    this.traversing++;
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
        if (!next.has(dependency)) await this.start(dependency,next);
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
        void Promise.all(dependencies).then(() => this.execute(record,"evaluate")).then(complete,fail);
      } else if (record.parsed?.hasTLA === true) {
        let suspend!: () => void;
        const prefix = new Promise<void>(resolve => {suspend=resolve;});
        void this.execute(record,"evaluate",suspend).then(complete,fail).then(suspend);
        await prefix;
      } else {
        await this.execute(record,"evaluate");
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
    })().catch(error => {fail(error);throw error;}).finally(() => {
      record.dependencyIndex=undefined;
      this.traversing--;
      if (this.traversing === 0) this.options.onCheckpointReady?.();
    });
    return record.traversal;
  }

  private async execute(record: RecordEntry, modulePhase: "link" | "evaluate", onSuspend?: () => void): Promise<void> {
    if (record.parsed === undefined) {
      if (modulePhase === "link") record.scope.declare("default", "let", undefined);
      else record.scope.assign("default", record.json);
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
function sameBinding(left: Binding, right: Binding): boolean {
  return left.name === right.name && ("record" in left && "record" in right ? left.record === right.record
    : "namespace" in left && "namespace" in right && left.namespace === right.namespace && left.whole === right.whole);
}

function requestKey(specifier: string, attributes: Array<[string, string]> = []): string {
  return JSON.stringify([specifier, [...attributes].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)]);
}
