import {validateDumpEnvelope} from "./validation.js";
import {hostCallInvocations} from "../interp/host-call-state.js";
import {asyncFunctionResultOwners} from "../interp/async-function-driver.js";
import { createWeakSnapshotGraph } from "./weak-graph.js";
import type { WeakCollectionKey } from "../interp/weak-collection.js";
export const DUMP_FORMAT_VERSION = 2;
export const inMemoryRunSnapshots = new WeakMap<object, string | undefined>();
import { getRegexProperties, getSandboxRegexPattern, isSandboxClosure, isSandboxPromise, isSandboxRegex, type SandboxPromise } from "../interp/values.js";
import { promiseContinuations, promiseProducers, promiseReactionResults, promiseAdoptions, promiseAdoptionBridges, thenableContinuations } from "../interp/promise-continuations.js";
import { isPromiseResolvingFunction } from "../interp/promise.js";
import { unrepresentedPromiseContinuations } from "../interp/promise-tracker.js";
import { promiseStates } from "../interp/promise-state.js";
import { promiseResolvingFunctions } from "../interp/promise-resolvers.js";
import { asyncGeneratorDrivers } from "../interp/async-generator-driver.js";
import { asyncCleanupStates } from "../interp/async-disposable-stack.js";
import { SnapshotNotReadyError } from "./not-ready.js";
import { isSandboxRegExpIterator, regexpIteratorState } from "../interp/regexp-iterator.js";
import { serializeRegexProperties, type RegexPropertyData } from "./regexp-properties.js";
export const EXECUTION_SEMANTICS = "jobs-v9";
import { assertSnapshotGraphDepth, assertSnapshotDataDepth } from "../graph-depth.js";
import { captureGuestHeapNode, captureGuestHeapRealm, captureGuestModuleSource, type GuestHeapNode } from "./guest-heap.js";
import { hasGuestObjectState, hasNullObjectPrototype, isGuestClosure } from "../interp/object-model.js";
import { sandboxErrorTypes, type SandboxErrorName } from "../error/shape.js";
import { getSandboxArgumentEntries, isSandboxArguments } from "../interp/arguments.js";
import { serializeArguments, type SerializedArguments } from "./arguments.js";
import { requiresArrayEntries, serializeArray, type SerializedArray } from "./arrays.js";
import { typedArrayStorage, isNumericTypedArray, type NumericTypedArray } from "../interp/typed-array.js";
import { captureTypedArrayState, encodeTypedArrayLayout, type TypedArrayData } from "./typed-array.js";
import { isSandboxArrayBuffer } from "../interp/array-buffer.js";
import { isSandboxSharedArrayBuffer } from "../interp/shared-array-buffer.js";
import { encodeSharedArrayBufferStorage, type SharedArrayBufferData } from "./shared-array-buffer.js";
import { dataViewBuffer, isSandboxDataView } from "../interp/data-view.js";
import { captureDataViewState, encodeDataViewLayout, type DataViewData } from "./data-view.js";
import { captureArrayBufferState, encodeArrayBufferStorage, type ArrayBufferData } from "./array-buffer.js";
import { dateDataProperties, isSandboxDate } from "../interp/date.js";
import { serializeDate, type SerializedDate } from "./date-properties.js";
import { boxedDataProperties, isSandboxBox } from "../interp/boxed.js";
import { encodeBoxedData, type BoxedData } from "./boxed.js";
import { ownSerializableSymbolKeys, serializeSymbol, serializeSymbolProperties, type SerializedSymbol, type SerializedSymbolProperty } from "./symbols.js";

const SKIP_VALUE = Symbol("SafeJS.skip-dump-value");

type DumpPrimitive = boolean | null | number | string;

type DumpValue =
  | DumpPrimitive
  | DumpValue[]
  | {
      [key: string]: DumpValue;
    };

type DumpHeapValue =
  | (SharedArrayBufferData<DumpValue> & {state:ReturnType<typeof captureArrayBufferState<DumpValue>>})
  | GuestHeapNode<DumpValue>
  | { kind: "regexp-iterator"; matcher: DumpValue; input: DumpValue; exhausted: boolean; global?: boolean; unicode?: boolean; entries: Record<string, DumpValue>; symbolEntries?: Array<SerializedSymbolProperty<DumpValue>> }
  | ({ kind: "regex-object"; source: string; flags: string; pattern?: DumpValue; lastIndex: DumpValue } & RegexPropertyData<DumpValue>)
  | SerializedSymbol
  | BoxedData<DumpValue>
  | SerializedDate<DumpValue>
  | (TypedArrayData<DumpValue> & { entries: Record<string, DumpValue>; state: ReturnType<typeof captureTypedArrayState<DumpValue>> })
  | (ArrayBufferData<DumpValue> & { state: ReturnType<typeof captureArrayBufferState<DumpValue>> })
  | (DataViewData<DumpValue> & { state: ReturnType<typeof captureDataViewState<DumpValue>> })
  | SerializedArguments<DumpValue>
  | SerializedArray<DumpValue>
  | {
      kind: "object";
      nullPrototype?: false;
      sandboxNullPrototype?: true;
      entries: Record<string, DumpValue>;
      symbolEntries?: Array<SerializedSymbolProperty<DumpValue>>;
      errorType?: SandboxErrorName;
    };

type DumpState = {
  trustedRunReplay: boolean;
  float32Buffers: WeakMap<ArrayBuffer, number>;
  sharedBlocks?:WeakMap<object,number>;
  heap: Record<string, DumpHeapValue>;
  heapIds: Map<object | symbol, number>;
  serializedHeapIds: Set<number>;
  guestValues: Set<object>;
  weakEntries: Map<object, Array<[WeakCollectionKey, unknown]>>;
  weakTargets: Map<object, object | symbol>;
  finalizationTargets: Map<object, Array<{target?: object | symbol; token?: object | symbol}>>;
  source?: string;
  moduleSources: Map<string, number>;
  intrinsicRealms: Map<object, number>;
  pendingHeap: Array<{ value: object; path: string; id: number }>;
};

type ContainerStat = {
  count: number;
  cyclic: boolean;
  expanded: boolean;
  forceHeap?: boolean;
};

export type DumpableSnapshot = {
  sourceHash: string;
  [key: string]: unknown;
};

export function serializeSafeJSSnapshot(snapshot: DumpableSnapshot): string {
  if (Object.hasOwn(snapshot, "heap") && !inMemoryRunSnapshots.has(snapshot)) {
    const serialized = { version: DUMP_FORMAT_VERSION, ...snapshot };
    validateDumpEnvelope(serialized);
    return JSON.stringify(serialized, null, 2);
  }
  const replayError = Object.getOwnPropertyDescriptor(snapshot, "replayError");
  if (replayError !== undefined) {
    const reason =
      "value" in replayError && typeof replayError.value === "string"
        ? replayError.value
        : "missing resume capability";
    throw new TypeError(`Snapshot is not replayable: ${reason}`);
  }
  for (const [key, value] of getEnumerableDataEntries(snapshot)) {
    if (key !== "version" && key !== "sourceHash" && key !== "heap") {
      assertSnapshotGraphDepth(value, key);
    }
  }
  return JSON.stringify(createDumpFile(snapshot), null, 2);
}

// A replay-only promise cannot be referenced from a durable promise graph.
// Keep its connected producer/reaction component on the trusted replay path.
function requiresPromiseReplay(promise: SandboxPromise): boolean {
  const seen = new Set<SandboxPromise>();
  const pending = [promise];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    if (asyncFunctionResultOwners.get(current)?.phase === "running")
      throw new SnapshotNotReadyError("Cannot snapshot an active async function.");
    const continuation = promiseContinuations.get(current);
    if (promiseStates.get(current)?.status === "pending") {
      if (continuation?.kind === "reaction" && continuation.phase === "running")
        throw new SnapshotNotReadyError("Cannot snapshot an active promise reaction.");
      if (unrepresentedPromiseContinuations.has(current) || (continuation === undefined && !hostCallInvocations.has(current))) return true;
    }
    pending.push(...(promiseProducers.get(current) ?? []), ...(promiseReactionResults.get(current) ?? []));
    if (continuation?.kind === "reaction") {
      pending.push(continuation.source);
      if (continuation.aggregate !== undefined) pending.push(continuation.aggregate);
      if (continuation.capability !== undefined) pending.push(continuation.capability.promise);
    } else if (continuation?.resolution !== undefined && isSandboxPromise(continuation.resolution.value)) {
      pending.push(continuation.resolution.value);
    }
    const adoption = promiseAdoptions.get(current);
    const bridge = adoption === undefined ? undefined : promiseAdoptionBridges.get(adoption);
    if (bridge !== undefined) pending.push(bridge.source);
    const thenable = thenableContinuations.get(current);
    if (thenable?.resolutionTarget !== undefined) pending.push(thenable.resolutionTarget);
    if (isSandboxPromise(thenable?.source)) pending.push(thenable.source);
    if (isSandboxPromise(thenable?.settlement?.value)) pending.push(thenable.settlement.value);
  }
  return false;
}

function createDumpFile(snapshot: DumpableSnapshot): Record<string, DumpValue> {
  const state: DumpState = {
    trustedRunReplay: inMemoryRunSnapshots.has(snapshot) && snapshot.execution === undefined && snapshot.moduleGraph === undefined,
    float32Buffers: new WeakMap(),
    heap: {},
    ...indexHeapContainers(snapshot),
    serializedHeapIds: new Set(),
    source: inMemoryRunSnapshots.get(snapshot),
    moduleSources: new Map(),
    intrinsicRealms: new Map(),
    pendingHeap: []
  };
  const dumped: Record<string, DumpValue> = {
    version: DUMP_FORMAT_VERSION,
    sourceHash: snapshot.sourceHash
  };

  for (const [key, value] of getEnumerableDataEntries(snapshot)) {
    if (key === "version" || key === "sourceHash" || key === "heap") {
      continue;
    }

    const serialized = serializeDumpValue(value, key, state);
    if (serialized !== SKIP_VALUE) {
      dumped[key] = serialized;
    }
  }

  // Allocate references before capturing their nodes; target chains and cycles
  // extend this worklist instead of nesting encoder calls.
  while (state.pendingHeap.length > 0) {
    const { value, path, id } = state.pendingHeap.pop()!;
    if (!state.guestValues.has(value)) {
      captureNativeHeapNode(value as Record<string, unknown>, path, state, id);
      continue;
    }
    const node = captureGuestHeapNode(value, entry => {
      if (entry === undefined) return { kind: "undefined" };
      const serialized = serializeDumpValue(entry, `${path}.<guest>`, state);
      if (serialized === SKIP_VALUE) throw new TypeError(`Unsupported guest graph value at ${path}.`);
      return serialized;
    }, state.weakEntries.get(value), state.weakTargets.get(value), state.finalizationTargets.get(value));
    if (node === undefined) throw new TypeError(`Missing guest heap node at ${path}.`);
    captureGuestModuleSource(node, value, state.source, state.heapIds, state.moduleSources, state.heap);
    captureGuestHeapRealm(node, value, state.intrinsicRealms);
    state.heap[String(id)] = node;
  }

  const hostIdentities = new Set<string>();
  for (const node of Object.values(state.heap)) {
    if (node.kind !== "host-object" && node.kind !== "host-constructor" && !((node.kind === "arraybuffer" || node.kind === "sharedarraybuffer") && "identity" in node)) continue;
    if (hostIdentities.has(node.identity)) throw new TypeError("Duplicate live host capability identity.");
    hostIdentities.add(node.identity);
  }

  if (state.intrinsicRealms.size === 1) {
    for (const node of Object.values(state.heap)) if ("realm" in node) delete node.realm;
  }
  if (Object.keys(state.heap).length > 0) {
    dumped.heap = state.heap;
  }

  return dumped;
}

function serializeDumpValue(
  value: unknown,
  path: string,
  state: DumpState
): DumpValue | typeof SKIP_VALUE {
  if (typeof value === "bigint") return { kind: "bigint", value: String(value) };
  if (typeof value === "symbol") return serializeSymbol(value, state.heapIds, state.heap);
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    if (Object.is(value, -0)) return { kind: "number", value: "-0" };
    if (Number.isFinite(value)) {
      return value;
    }

    return {
      kind: "number",
      value: Number.isNaN(value)
        ? "NaN"
        : value === Number.POSITIVE_INFINITY
          ? "Infinity"
          : "-Infinity"
    };
  }

  if (typeof value !== "object") {
    return SKIP_VALUE;
  }

  if (state.guestValues.has(value)) {
    const id = state.heapIds.get(value)!;
    if (!state.serializedHeapIds.has(id)) {
      state.serializedHeapIds.add(id);
      state.pendingHeap.push({ value, path, id });
    }
    return { kind: "ref", id };
  }

  // Trusted run snapshots rebuild Date, promise and resolver properties by replay;
  // retain their ordinary runtime metadata below. Arbitrary snapshot inputs
  // still cannot serialize their managed state through this path.
  if (hasGuestObjectState(value) && !isSandboxArrayBuffer(value) && !isSandboxSharedArrayBuffer(value) && !isSandboxDataView(value) && !isNumericTypedArray(value) && !(state.trustedRunReplay && ((isSandboxClosure(value) && !isGuestClosure(value)) || isSandboxDate(value) || isSandboxPromise(value) || isPromiseResolvingFunction(value)))) {
    throw new TypeError("Guest function properties and prototype links cannot be serialized.");
  }

  if (isSandboxSharedArrayBuffer(value) || isSandboxDataView(value) || isSandboxArrayBuffer(value) || isSandboxRegExpIterator(value) || isSandboxRegex(value) || isSandboxBox(value) || isSandboxDate(value) || isNumericTypedArray(value)) return serializeHeapReference(value, path, state)!;

  if (Array.isArray(value)) {
    const reference = serializeHeapReference(value, path, state);
    if (reference !== undefined) {
      return reference;
    }

    return serializeArrayItems(value, path, state);
  }

  if (!isPlainObject(value)) {
    return SKIP_VALUE;
  }

  const reference = serializeHeapReference(value, path, state);
  if (reference !== undefined) {
    return reference;
  }

  return serializeObjectEntries(value, path, state);
}

function serializeHeapReference(
  value: unknown[] | Record<string, unknown> | NumericTypedArray | Date | ArrayBufferLike | DataView<ArrayBufferLike>,
  path: string,
  state: DumpState
):
  | {
      kind: "ref";
      id: number;
    }
  | undefined {
  const id = state.heapIds.get(value);
  if (id === undefined) return undefined;
  if (!state.serializedHeapIds.has(id)) {
    state.serializedHeapIds.add(id);
    state.pendingHeap.push({value, path, id});
  }
  return {kind: "ref", id};
}

function captureNativeHeapNode(
  value: Parameters<typeof serializeHeapReference>[0],
  path: string,
  state: DumpState,
  id: number
): void {
  if (isSandboxRegExpIterator(value)) {
    const snapshot = regexpIteratorState(value);
    const matcher = snapshot.matcher;
    const serializedMatcher: DumpValue | typeof SKIP_VALUE = serializeDumpValue(matcher, `${path}.<matcher>`, state);
    if (serializedMatcher === SKIP_VALUE) throw new TypeError("Unsupported RegExp iterator matcher in public dump.");
    const entries: Record<string, DumpValue> = Object.create(null);
    state.heap[String(id)] = {
      kind: "regexp-iterator", exhausted: snapshot.exhausted,
      matcher: serializedMatcher,
      ...(snapshot.global === undefined ? {} : { global: snapshot.global, unicode: snapshot.unicode }),
      input: snapshot.input ?? { kind: "undefined" }, entries,
      symbolEntries: serializeSymbolProperties(value, entry => {
        const serialized = serializeDumpValue(entry, `${path}.[symbol]`, state);
        if (serialized === SKIP_VALUE) throw new TypeError("Unsupported RegExp iterator symbol property in public dump.");
        return serialized;
      })
    };
    for (const [key, entry] of getEnumerableDataEntries(value)) {
      const serialized = serializeDumpValue(entry, `${path}.${key}`, state);
      if (serialized === SKIP_VALUE) throw new TypeError("Unsupported RegExp iterator property in public dump.");
      entries[key] = serialized;
    }
  } else if (isSandboxRegex(value)) {
    const encode = (entry: unknown): DumpValue => {
      if (entry === undefined) return { kind: "undefined" };
      const serialized = serializeDumpValue(entry, `${path}.<regex-property>`, state);
      if (serialized === SKIP_VALUE) throw new TypeError("Unsupported RegExp property in public dump.");
      return serialized;
    };
    state.heap[String(id)] = { kind: "regex-object", source: value.source, flags: value.flags, pattern: encode(getSandboxRegexPattern(value)),
      lastIndex: encode(value.lastIndex), ...serializeRegexProperties(value, encode) };
  } else if (isSandboxBox(value)) {
    state.heap[String(id)] = encodeBoxedData(value, (entry, key) => {
      if (Object.is(entry, -0)) return { kind: "number", value: "-0" };
      const serialized = serializeDumpValue(entry, `${path}.${key}`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
  } else if (isSandboxDate(value)) {
    state.heap[String(id)] = serializeDate(value, entry => {
      const serialized = serializeDumpValue(entry, `${path}.<date-property>`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
  } else if (isSandboxDataView(value)) {
    state.heap[String(id)] = { ...encodeDataViewLayout(value),
      buffer: serializeHeapReference(dataViewBuffer(value), `${path}.buffer`, state)!,
      state: captureDataViewState(value, entry => {
        if (entry === undefined) return { kind: "undefined" };
        if (Object.is(entry, -0)) return { kind: "number", value: "-0" };
        const serialized = serializeDumpValue(entry, `${path}.<view>`, state);
        if (serialized === SKIP_VALUE) throw new TypeError("Unsupported DataView property in public dump.");
        return serialized;
      }) };
  } else if (isSandboxSharedArrayBuffer(value)) {
    state.sharedBlocks??=new WeakMap();
    state.heap[String(id)]={...encodeSharedArrayBufferStorage(value,id,state.sharedBlocks,id=>({kind:"ref",id})),
      state:captureArrayBufferState(value,entry=>{
        const serialized=serializeDumpValue(entry,`${path}.<buffer>`,state);
        return serialized===SKIP_VALUE?{kind:"undefined"}:serialized;
      })};
  } else if (isSandboxArrayBuffer(value)) {
    state.heap[String(id)] = { ...encodeArrayBufferStorage(value, id, state.float32Buffers, id => ({ kind: "ref", id })),
      state: captureArrayBufferState(value, entry => {
        const serialized = serializeDumpValue(entry, `${path}.<buffer>`, state);
        return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
      }) };
  } else if (isNumericTypedArray(value)) {
    const backing = typedArrayStorage(value);
    const storage: TypedArrayData<DumpValue> = { ...encodeTypedArrayLayout(value),
      buffer: serializeHeapReference(backing.buffer, `${path}.buffer`, state)! };
    state.heap[String(id)] = { ...storage, entries: {},
      state: captureTypedArrayState(value, entry => {
        if (entry === undefined) return { kind: "undefined" };
        if (Object.is(entry, -0)) return { kind: "number", value: "-0" };
        const serialized = serializeDumpValue(entry, `${path}.<typed-array>`, state);
        if (serialized === SKIP_VALUE) throw new TypeError("Unsupported typed array property in public dump.");
        return serialized;
      }) };
  } else if (isSandboxArguments(value)) {
    state.heap[String(id)] = serializeArguments(value, (entry, key) => {
      const serialized = serializeDumpValue(entry, `${path}.${key}`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
  } else if (Array.isArray(value)) {
    const array = serializeArray(value, (entry, key) => {
      const serialized = serializeDumpValue(entry, `${path}[${key}]`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
    state.heap[String(id)] = array;
    const symbols = serializeSymbolProperties(value, entry => {
      const serialized = serializeDumpValue(entry, `${path}.[symbol]`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
    if (symbols.length > 0) array.symbolEntries = symbols;
  } else {
    const errorType = sandboxErrorTypes.get(value);
    const symbolEntries = serializeSymbolProperties(value, entry => {
      const serialized = serializeDumpValue(entry, `${path}.[symbol]`, state);
      return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
    });
    state.heap[String(id)] = {
      kind: "object",
      ...(Object.getPrototypeOf(value) === Object.prototype ? { nullPrototype: false as const } : {}),
      ...(hasNullObjectPrototype(value) ? { sandboxNullPrototype: true as const } : {}),
      entries: serializeObjectEntries(value, path, state),
      ...(symbolEntries.length === 0 ? {} : { symbolEntries }),
      ...(errorType === undefined ? {} : { errorType })
    };
  }
}

function serializeObjectEntries(
  value: Record<string, unknown>,
  path: string,
  state: DumpState
): Record<string, DumpValue> {
  const serialized: Record<string, DumpValue> = Object.create(null);

  for (const [key, entry] of getEnumerableDataEntries(value)) {
    const dumped = state.heapIds.has(value) && entry === undefined ? {kind: "undefined"}
      : state.heapIds.has(value) && Object.is(entry, -0) ? {kind: "number", value: "-0"}
      : serializeDumpValue(entry, `${path}.${key}`, state);
    if (dumped !== SKIP_VALUE) {
      serialized[key] = dumped;
    }
  }

  return serialized;
}

function indexHeapContainers(snapshot: DumpableSnapshot): Pick<DumpState, "heapIds" | "guestValues" | "weakEntries" | "weakTargets" | "finalizationTargets"> {
  const stats = new Map<object, ContainerStat>();
  const ancestors = new WeakSet<object>();
  const guestValues = new Set<object>();
  const trusted = inMemoryRunSnapshots.has(snapshot) && snapshot.execution === undefined && snapshot.moduleGraph === undefined;
  const weakGraph = createWeakSnapshotGraph(value => stats.has(value), value => { stats.get(value)!.forceHeap = true; },
    (value, depth, reached) => collectContainerStats(value, stats, ancestors, guestValues, trusted, depth, reached));

  for (const [key, value] of getEnumerableDataEntries(snapshot)) {
    if (key === "version" || key === "sourceHash" || key === "heap") {
      continue;
    }

    collectContainerStats(value, stats, ancestors, guestValues, trusted, 0, weakGraph.reached);
    if (key === "bindings" && value !== null && typeof value === "object") {
      for (const entry of getEnumerableDataValues(value))
        collectContainerStats(entry, stats, ancestors, guestValues, trusted, 0, weakGraph.reached, true);
    }
  }

  const weakState = weakGraph.finish(guestValues);
  const heapIds = new Map<object | symbol, number>();
  let nextId = 1;
  for (const [value, stat] of stats.entries()) {
    if (trusted && !guestValues.has(value) && (isSandboxClosure(value) || isSandboxPromise(value))) continue;
    if (
      stat.count > 1 ||
      stat.forceHeap === true ||
      guestValues.has(value) ||
      stat.cyclic ||
      hasNullObjectPrototype(value) ||
      ownSerializableSymbolKeys(value).length > 0 ||
      isSandboxBox(value) ||
      isSandboxRegExpIterator(value) ||
      isSandboxDate(value) ||
      isNumericTypedArray(value) ||
      isSandboxArrayBuffer(value) ||
      isSandboxSharedArrayBuffer(value) ||
      isSandboxDataView(value) ||
      (Array.isArray(value) && requiresArrayEntries(value)) ||
      isSandboxArguments(value) ||
      sandboxErrorTypes.has(value)
    ) {
      heapIds.set(value, nextId);
      nextId += 1;
    }
  }

  return { heapIds, guestValues, ...weakState };
}

function collectContainerStats(
  value: unknown,
  stats: Map<object, ContainerStat>,
  ancestors: WeakSet<object>,
  guestValues: Set<object>,
  trustedRunReplay: boolean,
  depth = 0,
  reached?: (value: WeakCollectionKey, depth: number) => void,
  forceHeap = false
): void {
  const pending: Array<{ value: unknown; depth: number; exiting?: boolean; forceHeap?: boolean }> = [{ value, depth, forceHeap }];
  while (pending.length > 0) {
    const frame = pending.pop()!;
    const { value, depth } = frame;
    if (frame.exiting) {
      ancestors.delete(value as object);
      // A cycle may require heap storage after this object's children were queued.
      if (stats.get(value as object)?.expanded === false) pending.push({ value, depth });
      continue;
    }
    if (typeof value === "symbol") { reached?.(value, depth); continue; }
    if (value === null || typeof value !== "object") {
      continue;
    }

    assertSnapshotDataDepth(depth, "<snapshot-heap>");

    let stat = stats.get(value);
    if (stat === undefined) {
      stat = {
        count: 0,
        cyclic: false,
        expanded: false
      };
      stats.set(value, stat);
      reached?.(value, depth);
    }

    if (!stat.forceHeap && (frame.forceHeap || isSandboxRegex(value))) {
      stat.forceHeap = true;
      stat.expanded = false;
    }
    stat.count += 1;

    if (ancestors.has(value)) {
      stat.cyclic = true;
      continue;
    }

    if (stat.expanded) {
      continue;
    }

    stat.expanded = true;
    ancestors.add(value);
    pending.push({ value, depth, exiting: true });

    const guestEntries: unknown[] = [];
    const driver = trustedRunReplay ? asyncGeneratorDrivers.get(value) : undefined;
    if (driver !== undefined && driver.requests.some(request => requiresPromiseReplay(request.capability.promise)))
      throw new SnapshotNotReadyError("Cannot snapshot an async generator with a replay-only request.");
    const cleanup = trustedRunReplay ? asyncCleanupStates.get(value) : undefined;
    if (cleanup !== undefined && requiresPromiseReplay(cleanup.capability.promise))
      throw new SnapshotNotReadyError("Cannot snapshot async cleanup with a replay-only result.");
    const replayPromise = isSandboxPromise(value) ? value
      : isPromiseResolvingFunction(value) ? promiseResolvingFunctions.get(value)?.promise : undefined;
    const replayMetadata = trustedRunReplay && replayPromise !== undefined && requiresPromiseReplay(replayPromise);
    if (isSandboxDataView(value)) guestEntries.push(dataViewBuffer(value));
    if (isNumericTypedArray(value)) guestEntries.push(typedArrayStorage(value).buffer);
    const guest = isSandboxDataView(value)
      ? { kind: "dataview", state: captureDataViewState(value, entry => { guestEntries.push(entry); return null; }) }
      : isNumericTypedArray(value)
      ? { kind: "typedarray", state: captureTypedArrayState(value, entry => { guestEntries.push(entry); return null; }) }
      : isSandboxArrayBuffer(value) || isSandboxSharedArrayBuffer(value)
      ? { kind: "arraybuffer", state: captureArrayBufferState(value, entry => { guestEntries.push(entry); return null; }) }
      : replayMetadata
      ? undefined
      : captureGuestHeapNode(value, entry => { guestEntries.push(entry); return null; });
    if (guest !== undefined) {
      if (!isSandboxArrayBuffer(value) && !isSandboxSharedArrayBuffer(value) && !isSandboxDataView(value) && !isNumericTypedArray(value)) guestValues.add(value);
      for (const entry of guestEntries) {
        pending.push({ value: entry, depth: depth + 1, forceHeap: true });
      }
      continue;
    }
    if (!trustedRunReplay && stat.forceHeap && (isSandboxClosure(value) || isSandboxPromise(value)))
      throw new TypeError("Cannot serialize host reference without a durable capability or promise continuation.");
    for (const entry of guestEntries) pending.push({ value: entry, depth: depth + 1, forceHeap: stat.forceHeap });
    if (!Array.isArray(value) && !isPlainObject(value) && !isNumericTypedArray(value) && !isSandboxDate(value)) {
      continue;
    }

    const entries = isSandboxRegex(value)
      ? [getSandboxRegexPattern(value), ...Reflect.ownKeys(getRegexProperties(value)).flatMap(key => {
        const descriptor = Object.getOwnPropertyDescriptor(getRegexProperties(value), key)!;
        return "value" in descriptor ? [descriptor.value] : [];
      })]
      : isSandboxRegExpIterator(value)
      ? [regexpIteratorState(value).matcher, regexpIteratorState(value).input, ...Object.values(value)]
      : isSandboxDate(value)
      ? dateDataProperties(value).flatMap(([key, descriptor]) => typeof key === "string" ? [descriptor.value] : [])
      : isSandboxBox(value)
      ? boxedDataProperties(value).map(([, descriptor]) => descriptor.value)
      : isSandboxArguments(value)
      ? getSandboxArgumentEntries(value).map(([, entry]) => entry)
      : getEnumerableDataValues(value);
    for (const entry of entries) {
      pending.push({ value: entry, depth: depth + 1, forceHeap: stat.forceHeap });
    }
    for (const key of ownSerializableSymbolKeys(value)) {
      reached?.(key, depth + 1);
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if ("value" in descriptor)
        pending.push({ value: descriptor.value, depth: depth + 1, forceHeap: stat.forceHeap });
    }
  }
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serializeArrayItems(value: unknown[], path: string, state: DumpState): DumpValue[] {
  return getArrayDataItems(value).map((entry, index) => {
    const serialized = serializeDumpValue(entry, `${path}[${index}]`, state);
    return serialized === SKIP_VALUE ? { kind: "undefined" } : serialized;
  });
}

function getArrayDataItems(value: unknown[]): unknown[] {
  const items: unknown[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    items.push(descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined);
  }

  return items;
}

function getEnumerableDataEntries(value: object): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];

  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable || !("value" in descriptor)) {
      continue;
    }

    entries.push([key, descriptor.value]);
  }

  return entries;
}

function getEnumerableDataValues(value: object): unknown[] {
  return getEnumerableDataEntries(value).map(([, entry]) => entry);
}
