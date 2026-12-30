import {declareHostOperation, wrapCallerInjectedBindings, type CallerInjectedBinding, type HostBridgeOptions} from "../interp/host-bridge.js";
import {observeSandboxPromise} from "../interp/promise-tracker.js";
import { collectionIteratorState, isSandboxCollectionIterator } from "../interp/collection-iterator.js";
import { regexpIteratorState, isSandboxRegExpIterator } from "../interp/regexp-iterator.js";
import {
  createSandboxPromise,
  createSandboxClosure,
  isSandboxClosure,
  isSandboxMap,
  isSandboxSet,
  isSandboxRegex,
  getRegexProperties,
  isSandboxPromise,
  promiseProperties,
  type SandboxClosure,
  type SandboxPromise,
  type SandboxValue
} from "../interp/values.js";
import { createReplayEncodingContext, decodeReplayData, encodeReplayData, type ReplayData, type ReplayPathSegment } from "./replay-data.js";
import { CompileScope } from "../interp/regex/compile-guard.js";
import { ownSerializableSymbolKeys } from "./symbols.js";
import { isSandboxModuleNamespace } from "../interp/module-namespace.js";
import { validateSnapshotData } from "./validation.js";
import { types } from "#safe-js-platform";
import { readNativeMap, readNativeSet } from "../interp/native-collections.js";
import { nativePromiseDataProperties } from "../interp/native-promise-properties.js";
import { UnresolvedReplayCapabilityError, type HostCallJournal } from "../interp/host-call.js";
import type { Budget } from "../interp/budget.js";
import { getCollectionProperties } from "../interp/collection-properties.js";
import { dataViewBuffer, isSandboxDataView } from "../interp/data-view.js";
import { isNumericTypedArray, typedArrayStorage, typedArrayProperties } from "../interp/typed-array.js";
import {nativeBoxedValue} from "../interp/boxed.js";
import type {ModuleExports, ModuleRegistry} from "../modules/registry.js";


export type ReplayInputs = {
  bindings: Record<string, SandboxValue>;
  imports: Record<string, SandboxValue>;
  entryPointArgs: SandboxValue[] | undefined;
  importMeta: SandboxValue;
  moduleNamespaces?: Record<string,SandboxValue>;
};

export function projectHeapModuleInputs(modules: ModuleRegistry, heap: import("./serialize.js").SerializedSnapshot["heap"]): ModuleRegistry {
  // A pending copy owns the normalized registry. Reconnect it from its saved
  // identities after heap hydration instead of reading export getters again.
  if (Object.values(heap ?? {}).some(node => node.kind === "scope-frame" && node.moduleInput !== undefined)) return new Map();
  const saved = new Set<string>();
  const required = new Map<string, Set<string>>();
  for (const node of Object.values(heap ?? {})) {
    if (node.kind === "scope-frame" && node.moduleEnvironment !== undefined) {
      const reference = node.moduleEnvironment.namespaces;
      const namespaces = reference !== null && typeof reference === "object" && "kind" in reference && reference.kind === "ref"
        ? heap![String(reference.id)] : undefined;
      if (namespaces?.kind === "object") for (const name of Object.keys(namespaces.entries)) saved.add(name);
      else if (namespaces?.kind === "guest-object") for (const [name] of namespaces.state.properties.properties) {
        if (typeof name === "string") saved.add(name);
      } else if (reference !== null && typeof reference === "object" && !("kind" in reference)) {
        for (const name of Object.keys(reference)) saved.add(name);
      }
    }
    let path: unknown;
    if (node.kind === "module-function") path = [node.module, ...node.path];
    else if (node.kind === "host-function" && node.capability.startsWith("host:")) path = JSON.parse(node.capability.slice(5));
    if (!Array.isArray(path) || typeof path[0] !== "string" || typeof path[1] !== "string") continue;
    let names = required.get(path[0]);
    if (names === undefined) required.set(path[0], names = new Set());
    names.add(path[1]);
  }
  const projected = new Map<string, ModuleExports>();
  for (const name of modules instanceof Map ? modules.keys() : Object.getOwnPropertyNames(modules)) {
    if (!(modules instanceof Map) && !Object.getOwnPropertyDescriptor(modules, name)?.enumerable) continue;
    if (!saved.has(name)) {projected.set(name, modules instanceof Map ? modules.get(name)! : Reflect.get(modules, name)); continue;}
    const names = required.get(name);
    if (names === undefined) {projected.set(name, new Map()); continue;}
    const current: ModuleExports = modules instanceof Map ? modules.get(name)! : Reflect.get(modules, name);
    const exports = new Map<string, CallerInjectedBinding>();
    for (const key of current instanceof Map ? current.keys() : Object.getOwnPropertyNames(current)) {
      if (!names.has(key) || !(current instanceof Map) && !Object.getOwnPropertyDescriptor(current, key)?.enumerable) continue;
      exports.set(key, current instanceof Map ? current.get(key) : Reflect.get(current, key));
    }
    projected.set(name, exports);
  }
  return projected;
}

type ModuleReplayInputs = {namespace: Record<string,SandboxValue>};

export function projectRestoredModuleInputs(modules: ModuleRegistry, saved: ReplayData): ModuleRegistry {
  validateSnapshotData(saved);
  const external = new Set<number>();
  const parents = new Map<number, Set<number>>();
  for (let id = 0; id < saved.nodes.length; id++) {
    const pending: unknown[] = [saved.nodes[id]];
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      if (entry.kind === "capability" || entry.kind === "promise-capability" ||
          entry.tag === "capability" || entry.tag === "promise-capability") external.add(id);
      if (entry.tag === "ref" && typeof entry.id === "number") {
        let references = parents.get(entry.id);
        if (references === undefined) parents.set(entry.id, references = new Set());
        references.add(id);
      } else for (const child of Object.values(entry)) if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  // Propagate through the saved graph once, including cyclic and shared values.
  const pending = [...external];
  while (pending.length > 0) {
    for (const parent of parents.get(pending.pop()!) ?? []) {
      if (!external.has(parent)) {external.add(parent); pending.push(parent);}
    }
  }
  const projected = new Map<string, ModuleExports>();
  for (const name of modules instanceof Map ? modules.keys() : Object.getOwnPropertyNames(modules)) {
    if (!(modules instanceof Map) && !Object.getOwnPropertyDescriptor(modules, name)?.enumerable) continue;
    const root = Object.hasOwn(saved.namespaceRoots ?? {}, name) ? saved.namespaceRoots![name] : undefined;
    const namespace = root !== null && typeof root === "object" && root.tag === "ref" ? saved.nodes[root.id] : undefined;
    const required = namespace?.kind === "module-namespace" ? new Set(namespace.entries.flatMap(([key, value]) =>
      value !== null && typeof value === "object" &&
        (value.tag === "capability" || value.tag === "promise-capability" || value.tag === "ref" && external.has(value.id)) ? [key] : [])) : undefined;
    const exports = new Map<string, CallerInjectedBinding>();
    if (required?.size === 0) {projected.set(name, exports); continue;}
    const current: ModuleExports = modules instanceof Map ? modules.get(name)! : Reflect.get(modules, name);
    if (required === undefined) {projected.set(name, current); continue;}
    if (current instanceof Map) {
      for (const [key, value] of current) if (required.has(key)) exports.set(key, value);
    } else {
      for (const key of Object.getOwnPropertyNames(current))
        if (required.has(key) && Object.getOwnPropertyDescriptor(current, key)?.enumerable) exports.set(key, Reflect.get(current, key));
    }
    projected.set(name, exports);
  }
  return projected;
}

export function reconnectInputPromises(inputs: Record<string, unknown>, journal: HostCallJournal,
  identities: WeakMap<object, SandboxPromise>, budget: Budget, legacyEntryPaths = false): void {
  for (const record of journal.records) {
    if (record.moduleId !== "<inputs>") continue;
    const path: unknown = JSON.parse(record.operation);
    if (!Array.isArray(path) || !Object.hasOwn(inputs, path[0])) continue;
    const saved = journal.resolvePromise(`${record.id}/promise`);
    if (saved === undefined) continue;
    let value: unknown = inputs[path[0]];
    let properties = false;
    let index = 0;
    const legacy = legacyEntryPaths && path[0] === "entryPointArgs";
    for (let segment of path.slice(1)) {
      index++;
      budget.visitNode();
      if (value === null || typeof value !== "object" || types.isProxy(value)) {value = undefined; break;}
      if (segment !== null && typeof segment === "object" && !Array.isArray(segment) && Object.keys(segment).length === 1 && segment.buffer === true) {
        value = isSandboxDataView(value) ? dataViewBuffer(value) : isNumericTypedArray(value) ? typedArrayStorage(value).buffer : undefined;
        continue;
      }
      if (legacy && segment === "properties" && !properties && (types.isPromise(value) || value instanceof Map || value instanceof Set || types.isRegExp(value))) {
        properties = true; continue;
      }
      if (path[0] === "moduleNamespaces" && index === 1 && value instanceof Map) {value = value.get(segment); continue;}
      if (!legacy && typeof segment === "string" && segment === "buffer") {
        if (isSandboxDataView(value)) {value = dataViewBuffer(value); continue;}
        if (isNumericTypedArray(value)) {value = typedArrayStorage(value).buffer; continue;}
      }
      if (!legacy && typeof segment === "string") {
        if ((value instanceof Map || value instanceof Set) && segment.startsWith("[")) {
          const encoded: unknown = JSON.parse(segment);
          if (Array.isArray(encoded) && encoded[0] === "property" && Array.isArray(encoded[1])) {
            properties = true;
            segment = encoded[1][0] === "string" ? encoded[1][1] : {symbol: encoded[1][1]};
          }
        } else if (!(value instanceof Map || value instanceof Set) && ownSerializableSymbolKeys(value).length > 0) {
          const encoded: unknown = JSON.parse(segment);
          if (Array.isArray(encoded) && encoded[0] === "property") segment = encoded[1];
          else if (Array.isArray(encoded) && encoded[0] === "symbol") {
            const primitive = nativeBoxedValue(value);
            const keys = types.isPromise(value) ? nativePromiseDataProperties(value).map(([key]) => key)
              : isNumericTypedArray(value) ? typedArrayProperties(value).map(([key]) => key)
              : Reflect.ownKeys(value).filter(key => {
                if (typeof primitive !== "string" || typeof key !== "string") return true;
                const position = Number(key);
                return key !== "length" && !(Number.isInteger(position) && position >= 0 && position < primitive.length && String(position) === key);
              });
            const descriptor = keys[encoded[1]] === undefined ? undefined : Object.getOwnPropertyDescriptor(value, keys[encoded[1]]);
            value = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
            continue;
          }
        }
      }
      if (!properties && typeof segment === "string" && (value instanceof Map || value instanceof Set)) {
        const map = value instanceof Map;
        const [kind, ordinal] = map ? segment.split(":") : ["value", segment];
        const index = Number(ordinal);
        if (!(kind === "key" || kind === "value") || !Number.isSafeInteger(index) || index < 0 || String(index) !== ordinal) {value = undefined; break;}
        const entries = value instanceof Map ? readNativeMap(value, true).entries : readNativeSet(value, true).entries;
        value = undefined;
        let current = 0;
        for (const entry of entries) {
          budget.visitNode();
          if (current++ === index) {value = map ? (entry as [unknown, unknown])[kind === "key" ? 0 : 1] : entry; break;}
        }
        continue;
      }
      properties = false;
      const key = typeof segment === "string" ? segment
        : segment !== null && typeof segment === "object" && Number.isSafeInteger(segment.symbol) && segment.symbol >= 0
          ? (types.isPromise(value) ? nativePromiseDataProperties(value).map(([key]) => key).filter(key => typeof key === "symbol")
            : ownSerializableSymbolKeys(value))[segment.symbol] : undefined;
      const descriptor = key === undefined ? undefined : Object.getOwnPropertyDescriptor(value, key);
      value = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
    }
    if (types.isPromise(value)) identities.set(value, saved);
  }
}

export function createInputPromiseBinding(promise: SandboxPromise | undefined, id: string, options: HostBridgeOptions): SandboxClosure {
  if (promise !== undefined) observeSandboxPromise(promise);
  const operation = declareHostOperation(() => {
    if (promise === undefined) throw new TypeError(`Missing initial promise '${id}'.`);
    return promise.promise;
  }, "read-side-effect");
  const binding = wrapCallerInjectedBindings({[id]: operation}, {...options, moduleId: "<inputs>"})[id]!;
  if (!isSandboxClosure(binding)) throw new TypeError("Invalid initial promise operation.");
  return binding;
}

export function prepareReplayInputs<T extends ReplayInputs | ModuleReplayInputs>(
  current: T,
  saved?: unknown,
  preparePromise?: (promise: SandboxPromise | undefined, id: string) => SandboxPromise,
  onCapabilityRestored?: (original: SandboxClosure, restored: SandboxClosure) => void,
  compilation?: CompileScope,
  onInputSymbols?: (symbols: ReadonlyMap<number, symbol>) => void,
  restoredPromiseOrder: readonly string[] = [],
  restoreFromHeap = false
): {
  values: T;
  snapshot: ReplayData;
  captureNamespace: (namespace: Record<string, SandboxValue>, name: string) => void;
  prepareNamespace: (namespace: Record<string, SandboxValue>, name: string) => Record<string, SandboxValue>;
} {
  const identities = new WeakMap<object, string>();
  const capabilities = new Map<string, SandboxClosure>();
  const promises = new Map<string, SandboxPromise>();
  const namespaces: Record<string, SandboxValue> = Object.create(null);
  if ("moduleNamespaces" in current) Object.assign(namespaces, current.moduleNamespaces);
  const context = createReplayEncodingContext();
  const identifyCapability = (closure: SandboxClosure, path: readonly ReplayPathSegment[]) => {
    const id = identities.get(closure) ?? JSON.stringify(path);
    identities.set(closure, id);
    capabilities.set(id, closure);
    return id;
  };
  const inputPromises = new Map<string, SandboxPromise>();
  const identifyPromise = (promise: SandboxPromise, path: readonly ReplayPathSegment[]) => {
    if (preparePromise === undefined) return undefined;
    const id = identities.get(promise) ?? JSON.stringify(path);
    identities.set(promise, id);
    inputPromises.set(id, promise);
    return id;
  };
  const readCapability = (id: string): SandboxValue => {
    const path: unknown = JSON.parse(id);
    if (!Array.isArray(path) || path.length === 0)
      throw new TypeError("Invalid replay input capability path.");
    let value: SandboxValue = { ...current, moduleNamespaces: namespaces };
    for (const key of path) {
      if (typeof key !== "string") {
        if (key !== null && typeof key === "object" && !Array.isArray(key) && Object.keys(key).length === 1 && key.buffer === true) {
          value = isSandboxDataView(value) ? dataViewBuffer(value) : isNumericTypedArray(value) ? typedArrayStorage(value).buffer : undefined;
          continue;
        }
        if (key === null || typeof key !== "object" || Array.isArray(key) ||
            Object.keys(key).length !== 1 || !Object.hasOwn(key, "symbol") ||
            !Number.isSafeInteger(key.symbol) || key.symbol < 0)
          throw new TypeError("Invalid replay input symbol capability path.");
        if (value === null || typeof value !== "object") return undefined;
        const symbol = ownSerializableSymbolKeys(value)[key.symbol];
        if (symbol === undefined) return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(value, symbol);
        if (descriptor === undefined || !("value" in descriptor)) return undefined;
        value = descriptor.value;
        continue;
      }
      if (isSandboxRegExpIterator(value)) {
        if (key === "<matcher>") value = regexpIteratorState(value).matcher;
        else if (key === "<input>") value = regexpIteratorState(value).input;
        else {
          const property: unknown = JSON.parse(key);
          if (!Array.isArray(property) || property.length !== 2 || property[0] !== "property" || typeof property[1] !== "string") throw new TypeError("Invalid replay input iterator capability path.");
          const descriptor = Object.getOwnPropertyDescriptor(value, property[1]);
          value = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
        }
        continue;
      }
      if (isSandboxCollectionIterator(value)) {
        if (key === "<collection>") value = collectionIteratorState(value).collection;
        else {
          const property: unknown = JSON.parse(key);
          if (!Array.isArray(property) || property.length !== 2 || property[0] !== "property" || typeof property[1] !== "string") throw new TypeError("Invalid replay input iterator capability path.");
          const descriptor = Object.getOwnPropertyDescriptor(value, property[1]);
          value = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
        }
        continue;
      }
      if (key === "properties" && (isSandboxMap(value) || isSandboxSet(value) || isSandboxRegex(value))) {
        value = isSandboxRegex(value) ? getRegexProperties(value) : getCollectionProperties(value);
        continue;
      }
      if (isSandboxMap(value)) {
        const parts = key.split(":");
        const [kind, ordinal] = parts;
        const index = Number(ordinal);
        if (
          parts.length !== 2 ||
          !["key", "value"].includes(kind) ||
          String(index) !== ordinal ||
          !Number.isSafeInteger(index) ||
          index < 0
        )
          throw new TypeError("Invalid replay input map capability path.");
        value = [...value.entries][index]?.[kind === "key" ? 0 : 1];
        continue;
      }
      if (isSandboxSet(value)) {
        const index = Number(key);
        if (String(index) !== key || !Number.isSafeInteger(index) || index < 0)
          throw new TypeError("Invalid replay input set capability path.");
        value = [...value.values][index];
        continue;
      }
      if (key === "properties" && isSandboxClosure(value)) {
        value = value.properties;
        continue;
      }
      if (key === "properties" && isSandboxPromise(value)) {
        value = promiseProperties.get(value);
        continue;
      }
      if (value === null || typeof value !== "object") return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) return undefined;
      value = descriptor.value;
    }
    return value;
  };
  const deferredGuestInputs = new Map<string, SandboxClosure>();
  const resolveCapability = (id: string, guest = false) => {
    const value = saved === undefined ? capabilities.get(id) : readCapability(id);
    if (isSandboxClosure(value)) return value;
    // The saved execution restores these functions, including their lexical
    // identity. Entry arguments may still be needed before entrypoint invocation.
    if (!restoreFromHeap || !guest || JSON.parse(id)[0] === "entryPointArgs") return undefined;
    if (!deferredGuestInputs.has(id)) deferredGuestInputs.set(id, createSandboxClosure({
      call: () => {throw new UnresolvedReplayCapabilityError(id);}
    }));
    return deferredGuestInputs.get(id);
  };
  const memo = { nodes: context.nodes, values: new Map<number, SandboxValue>() };
  const restoredRootPromises = new Set<string>();
  const restoredNamespacePromises = new Map<string, Set<string>>();
  if (saved !== undefined) validateSnapshotData(saved);
  const snapshot = saved === undefined ? encodeReplayData(current, {
    context, captureCapabilityProperties: true, identifyCapability, identifyPromise,
    onValueEncoded: (id, value) => { memo.values.set(id, value); }
  }) : structuredClone(saved) as ReplayData;
  if (saved !== undefined) {
    const validationScope = new CompileScope(compilation?.owner);
    try {
      const validated = decodeReplayData(snapshot, {
        resolveCapability,
        resolvePromise: id => { readCapability(id); restoredRootPromises.add(id); return createSandboxPromise(Promise.resolve(undefined), { trackReplay: false }); }
      }, validationScope);
      assertReplayInputShape(validated, "namespace" in current);
      if (snapshot.namespaceRoots !== undefined) {
        if (snapshot.namespaceRoots === null || typeof snapshot.namespaceRoots !== "object" || Array.isArray(snapshot.namespaceRoots))
          throw new TypeError("Invalid replay namespace roots.");
        const validationCapability = createSandboxClosure({ call: () => undefined });
        for (const [name, root] of Object.entries(snapshot.namespaceRoots)) {
          const ids = new Set<string>();
          const namespace = decodeReplayData({ root, nodes: snapshot.nodes }, {
            resolveCapability: id => { readCapability(id); return validationCapability; },
            resolvePromise: id => { readCapability(id); ids.add(id); return createSandboxPromise(Promise.resolve(undefined), { trackReplay: false }); }
          }, validationScope);
          if (!isSandboxModuleNamespace(namespace)) throw new TypeError("Invalid replay module namespace.");
          restoredNamespacePromises.set(name, ids);
        }
      }
    } finally {
      validationScope.dispose();
    }
    context.nodes = snapshot.nodes;
    memo.nodes = snapshot.nodes;
  }
  const inputSymbols = new Map<number, symbol>();
  for (let id = 0; id < snapshot.nodes.length; id++) {
    if (snapshot.nodes[id]?.kind !== "symbol") continue;
    const symbol = decodeReplayData({ root: { tag: "ref", id }, nodes: snapshot.nodes }, { memo }, compilation);
    if (typeof symbol !== "symbol") throw new TypeError("Invalid input symbol.");
    inputSymbols.set(id, symbol);
  }
  onInputSymbols?.(inputSymbols);
  const resolvePromise = (id: string) => {
    const value = saved === undefined ? inputPromises.get(id) : readCapability(id);
    if (!promises.has(id) && preparePromise !== undefined)
      promises.set(id, preparePromise(isSandboxPromise(value) ? value : undefined, id));
    return promises.get(id);
  };
  // Graph construction may traverse breadth first. Restored host calls must
  // instead retain their recorded declaration order, including old snapshots.
  for (const id of restoredPromiseOrder) if (restoredRootPromises.has(id)) resolvePromise(id);
  if (inputPromises.size > 0) {
    memo.values.clear();
    for (const [id, symbol] of inputSymbols) memo.values.set(id, symbol);
  }
  const values = saved === undefined && inputPromises.size === 0 ? current
    : decodeReplayData(snapshot, { memo, resolveCapability, resolvePromise, onCapabilityRestored }, compilation) as T;
  const captureNamespace = (namespace: Record<string, SandboxValue>, name: string) => {
    if (!Object.hasOwn(namespaces, name)) namespaces[name] = namespace;
    if (snapshot.namespaceRoots !== undefined && Object.hasOwn(snapshot.namespaceRoots, name)) return;
    if (!isSandboxModuleNamespace(namespace)) throw new TypeError("Invalid replay module namespace.");
    const encoded = encodeReplayData(namespace, {
      context, path: ["moduleNamespaces", name], captureCapabilityProperties: true,
      identifyCapability, identifyPromise
    });
    snapshot.namespaceRoots ??= Object.create(null) as NonNullable<ReplayData["namespaceRoots"]>;
    Object.defineProperty(snapshot.namespaceRoots, name, {
      value: encoded.root, enumerable: true, configurable: true, writable: true
    });
  };
  return {
    values, snapshot, captureNamespace,
    prepareNamespace: (namespace, name) => {
      captureNamespace(namespace, name);
      const ids = restoredNamespacePromises.get(name);
      if (ids !== undefined) for (const id of restoredPromiseOrder) if (ids.has(id)) resolvePromise(id);
      return decodeReplayData({ root: snapshot.namespaceRoots![name], nodes: snapshot.nodes },
        { memo, resolveCapability, resolvePromise, onCapabilityRestored }, compilation) as Record<string, SandboxValue>;
    }
  };
}

function assertReplayInputShape(restored: SandboxValue, moduleInput: boolean): void {
  if (
    restored === null ||
    typeof restored !== "object" ||
    Array.isArray(restored) ||
    isSandboxClosure(restored) ||
    isSandboxPromise(restored) ||
    isSandboxCollectionIterator(restored) ||
    isSandboxRegExpIterator(restored) ||
    isSandboxMap(restored) ||
    isSandboxSet(restored)
  )
    throw new TypeError("Invalid replay inputs.");
  const values = restored as Record<string,SandboxValue>;
  for (const key of moduleInput ? ["namespace"] : ["bindings", "imports", ...(values.moduleNamespaces===undefined ? [] : ["moduleNamespaces"])]) {
    if (
      values[key] === null ||
      typeof values[key] !== "object" ||
      Array.isArray(values[key]) ||
      isSandboxClosure(values[key]) ||
      isSandboxPromise(values[key]) ||
      isSandboxCollectionIterator(values[key]) ||
      isSandboxRegExpIterator(values[key]) ||
      isSandboxMap(values[key]) ||
      isSandboxSet(values[key])
    )
      throw new TypeError(`Invalid replay input ${key}.`);
  }
  if (values.entryPointArgs !== undefined && !Array.isArray(values.entryPointArgs))
    throw new TypeError("Invalid replay entry point arguments.");
  const namespaces = moduleInput ? [values.namespace]
    : Object.values((values.moduleNamespaces ?? {}) as Record<string,SandboxValue>);
  if (namespaces.some(namespace=>!isSandboxModuleNamespace(namespace)))
    throw new TypeError("Invalid replay module namespace.");
}
