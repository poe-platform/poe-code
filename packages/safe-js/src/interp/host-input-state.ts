import type {SandboxValue} from "./values.js";

/** Reconnect native inputs and active Map/Set iterators at their saved positions. */
export type HostInputIdentity = {
  id(value: object): string;
  resolve(id: string): object;
};

export type HostInputReference<T> = {id: string} | {value: T};

export type HostCopyProgress<T = SandboxValue, R = unknown> = {
  input: R;
  kind: "value" | "array" | "object" | "boxed" | "temporal" | "error" | "arraybuffer" | "typed-array" | "data-view" | "regex" | "function" | "date" | "host-promise" | "guest-error" | "map" | "set" | "unsupported";
  cursor?: R;
  entry?: R[];
  result?: T;
  copy?: T;
  scalar?: T;
  name?: string;
  regex?: {source: string; flags: string; parser?: T};
  phase?: "prototype" | "properties" | "metadata" | "data" | "buffer" | "entries" | "key" | "value" | "commit";
  diagnostics?: {name: string; message: string};
  properties?: Array<{key: T; enumerable: boolean; writable?: boolean; configurable?: boolean; value?: R}>;
  keys?: T[];
  index: number;
  descriptorUnits: number;
  length?: number;
};

export type HostInputProgress<T = SandboxValue, R = unknown> = {
  section?: "importMeta" | "module" | "entry";
  entry?: R[];
  moduleName?: string;
  modules?: Array<[string, Array<[string, R]>]>;
  previous?: T;
  names?: string[];
  index: number;
  copied: T;
  frames: HostCopyProgress<T, R>[];
  copies: Array<[R, T]>;
};

export const hostInputStates = new WeakMap<object, {
  seen: Map<object, SandboxValue>;
  identity?: HostInputIdentity;
  restored?: true;
  reading?: boolean;
  ids?: Map<object, string>;
  objects?: Map<string, object>;
}>();

export function mapHostInputProgress<T, U, R, S>(
  progress: HostInputProgress<T, R>, map: (value: T) => U, raw: (value: R) => S
): HostInputProgress<U, S> {
  const {previous, modules, entry, ...current} = progress;
  return {...current, ...(previous === undefined ? {} : {previous: map(previous)}),
    ...(entry === undefined ? {} : {entry: entry.map(raw)}),
    ...(modules === undefined ? {} : {modules: modules.map(([name, entries]) => [name, entries.map(([key, value]) => [key, raw(value)])])}),
    copied: map(progress.copied), copies: progress.copies.map(([native, guest]) => [raw(native), map(guest)]),
    frames: progress.frames.map(({input, copy, scalar, result, cursor, entry, regex, properties, keys, ...frame}) => ({...frame, input: raw(input),
      ...(copy === undefined ? {} : {copy: map(copy)}),
      ...(result === undefined ? {} : {result: map(result)}),
      ...(cursor === undefined ? {} : {cursor: raw(cursor)}),
      ...(entry === undefined ? {} : {entry: entry.map(raw)}),
      ...(scalar === undefined ? {} : {scalar: map(scalar)}),
      ...(regex === undefined ? {} : {regex: {source: regex.source, flags: regex.flags, ...(regex.parser === undefined ? {} : {parser: map(regex.parser)})}}),
      ...(keys === undefined ? {} : {keys: keys.map(map)}),
      ...(properties === undefined ? {} : {properties: properties.map(property => {
        const {key, value, ...descriptor} = property;
        return {...descriptor, key: map(key), ...(Object.hasOwn(property, "value") ? {value: raw(value!)} : {})};
      })})}))};
}

export function captureHostInput<T>(progress: HostInputProgress, encode: (value: SandboxValue) => T): HostInputProgress<T, HostInputReference<T>> {
  const state = hostInputStates.get(progress)!;
  if (state.reading) throw new TypeError("Cannot snapshot an active host input read.");
  if (progress.frames.some(frame => frame.kind === "unsupported"))
    throw new TypeError("Cannot snapshot the active host input conversion.");
  const ids = new Map<string, object>();
  const known = state.ids ??= new Map();
  const identify = (value: unknown): HostInputReference<T> => {
    if ((typeof value !== "object" || value === null) && typeof value !== "function") return {value: encode(value as SandboxValue)};
    if (state.identity === undefined) throw new TypeError("A partial host input containing objects requires hostInputIdentity.");
    const id = known.get(value as object) ?? state.identity.id(value as object);
    if (typeof id !== "string" || id.length === 0) throw new TypeError("Host input IDs must be nonempty strings.");
    if (ids.has(id) && ids.get(id) !== value) throw new TypeError("Host input IDs must identify distinct objects.");
    ids.set(id, value as object);
    known.set(value as object, id);
    return {id};
  };
  return mapHostInputProgress({...progress, copies: [...state.seen]}, encode, identify);
}

export function reconnectHostInput(progress: HostInputProgress, identity?: HostInputIdentity): void {
  const state = hostInputStates.get(progress)!;
  state.identity = identity;
  if (!state.restored) return;
  const resolved = state.objects ?? new Map<string, object>();
  const native = (value: HostInputReference<SandboxValue>): unknown => {
    if ("value" in value) return value.value;
    return resolveHostInputObject(value.id, identity, resolved);
  };
  const restored = mapHostInputProgress(progress as HostInputProgress<SandboxValue, HostInputReference<SandboxValue>>, value => value, native);
  Object.assign(progress, restored);
  state.seen = new Map(restored.copies as Array<[object, SandboxValue]>);
  state.ids = new Map([...resolved].map(([id, object]) => [object, id]));
  progress.copies = [];
  delete state.restored;
  delete state.objects;
}

export function resolveHostInputObject(id: string, identity: HostInputIdentity | undefined, objects: Map<string, object>): object {
  const existing = objects.get(id);
  if (existing !== undefined) return existing;
  if (identity === undefined) throw new TypeError("Restoring this input requires hostInputIdentity.");
  const object = identity.resolve(id);
  if ((typeof object !== "object" || object === null) && typeof object !== "function") throw new TypeError("Host input resolver must return an object.");
  if (identity.id(object) !== id) throw new TypeError("Host input resolver returned a different identity.");
  objects.set(id, object);
  return object;
}
