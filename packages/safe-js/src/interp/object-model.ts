import { assertSandboxDataDepth } from "../graph-depth.js";
import { isSandboxArguments } from "./arguments.js";
import { guestProxyStates } from "./guest-proxy.js";
import { getGeneratorProperties } from "./generator-properties.js";
import { asyncFunctionPrototypes } from "./generator-prototypes.js";
import { getClosureOrigin } from "./closure-origin.js";
import { activeFunctionRealmPrototypes, getFunctionRealmPrototype } from "./function-realm.js";
import { runResources } from "./resources.js";
import { getIntrinsicIdentity, registerBuiltinIdentities, releaseIntrinsicIdentities } from "./intrinsics.js";
import { templateRealms } from "./template-cache.js";
import { isSandboxDate } from "./date.js";
import { isSandboxTemporalInstant } from "./temporal-instant.js";
import { isSandboxTemporalDuration } from "./temporal-duration.js";
import { isSandboxTemporalPlainTime } from "./temporal-plain-time.js";
import { isSandboxTemporalPlainDateTime } from "./temporal-plain-date-time.js";
import { isSandboxTemporalPlainDate } from "./temporal-plain-date.js";
import { isSandboxTemporalPlainMonthDay } from "./temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth } from "./temporal-plain-year-month.js";
import { isSandboxTemporalZonedDateTime } from "./temporal-zoned-date-time.js";
import { retainedAccessorClosures } from "./accessors.js";
import { internalSymbols } from "./internal-symbols.js";
import { intrinsicDataRoots } from "./intrinsic-data-roots.js";
import { recordDeferredMaterialization, scopeDataRoots } from "./scope-data-roots.js";
import { getHostObjectOwnMember, noHostObjectMember, getHostObjectPrototype, isGuestHostObject, isLiveCapability } from "./host-capabilities.js";
import type { Budget } from "./budget.js";
import { errorPrototypes } from "./error-prototypes.js";
import { typedArrayProperties, typedArrayStorage, isNumericTypedArray, isTypedArrayIndex } from "./typed-array.js";
import { typedArrayPrototypes } from "./typed-array-prototypes.js";
import { arrayBufferPrototypes, isSandboxArrayBuffer } from "./array-buffer.js";
import { isSandboxSharedArrayBuffer, sharedArrayBufferPrototypes } from "./shared-array-buffer.js";
import { dataViewPrototypes, isSandboxDataView } from "./data-view.js";
import { sandboxErrorTypes } from "../error/shape.js";
import { boxedValue, createTrackedSandboxBox, isSandboxBox, type BoxedKind, type BoxedPrimitive } from "./boxed.js";
import {
  isSandboxClosure,
  registerDeferredClosureProperties,
  isSandboxGenerator,
  isSandboxMap,
  isSandboxPromise,
  getPromiseProperties,
  isSandboxRegex,
  getRegexProperties,
  getCollectionProperties,
  isSandboxSet,
  type SandboxArray,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "./values.js";

const guestClosures = new WeakSet<object>();
const functionProperties = new WeakMap<object, SandboxObject>();
const deferredFunctionProperties = new WeakSet<object>();
const hasDeferredFunctionProperties = WeakSet.prototype.has.bind(deferredFunctionProperties);
const addDeferredFunctionProperties = WeakSet.prototype.add.bind(deferredFunctionProperties);
export const hostFunctionPropertyTables = new WeakSet<object>();
type TrackedPropertyState = {
  revision: number;
  measuredRevision: number | undefined;
  measuredDescriptors: Array<[string, PropertyDescriptor]> | undefined;
};
const functionPropertyRevisions = new WeakMap<object, TrackedPropertyState>();
const nativePropertyStateGet = WeakMap.prototype.get.bind(functionPropertyRevisions) as (value: object) => TrackedPropertyState | undefined;
const nativePropertyStateSet = WeakMap.prototype.set.bind(functionPropertyRevisions) as (value: object, state: TrackedPropertyState) => unknown;
type TrackedStringData = { readonly units: number; readonly references: readonly unknown[] };
type TrackedPropertyData = {
  readonly backing: SandboxObject;
  readonly array: boolean;
  allScalarUnits: number;
  enumerableScalarUnits: number;
  nonScalarProperties: number;
  symbols?: readonly symbol[];
  descriptors?: readonly (readonly [string, Readonly<PropertyDescriptor>])[];
  strings?: { readonly all: TrackedStringData; readonly enumerable: TrackedStringData };
  elements?: TrackedStringData;
};
// Do not attach cache/backing data to revision records used by intrinsic captures.
const trackedPropertyData = new WeakMap<object, TrackedPropertyData>();
const nativePropertyDataGet = WeakMap.prototype.get.bind(trackedPropertyData) as (value: object) => TrackedPropertyData | undefined;
const nativePropertyDataSet = WeakMap.prototype.set.bind(trackedPropertyData) as (value: object, state: TrackedPropertyData) => unknown;
const NativePropertyProxy = Proxy;
const nativePropertyCreate = Object.create;
const nativePropertyDefine = Object.defineProperties;
const nativePropertyDefineOne = Object.defineProperty;
const nativePropertyNames = Object.getOwnPropertyNames;
const nativePropertyKeys = Reflect.ownKeys;
const nativePropertySymbols = Object.getOwnPropertySymbols;
const nativePropertyHasOwn = Object.hasOwn;
const nativePropertyApply = Reflect.apply;
const nativePropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativePropertyDescriptors = Object.getOwnPropertyDescriptors;
const nativePropertyPrototype = Object.getPrototypeOf;
const nativePropertySetPrototype = Object.setPrototypeOf;
const nativePropertyFreeze = Object.freeze;
const nativePropertyWrite = Reflect.defineProperty;
const nativePropertyDelete = Reflect.deleteProperty;
const trackedIntrinsicObjects = new WeakSet<object>();
const nativeIntrinsicObjectHas = WeakSet.prototype.has.bind(trackedIntrinsicObjects);
const nativeIntrinsicObjectAdd = WeakSet.prototype.add.bind(trackedIntrinsicObjects);
// Only captured intrinsic tables invalidate retention caches. Other tables
// still update their own revisions for descriptor measurement.
const intrinsicRetentionTables = new WeakSet<object>();
const prototypes = new WeakMap<object, object | null>();
const defaultPrototypeLinks = new WeakMap<object, object>();
const intrinsicPrototypeOwners = new WeakMap<object, SandboxClosure>();
const trackedPrototypes = new WeakMap<object, { current: object | null }>();
// Identity tokens cannot overflow or retain subscribers and their owning budgets.
let intrinsicMutationToken = {};

export function storePrototype(value: object, prototype: object | null, initial = false): void {
  if (initial && prototype !== null) defaultPrototypeLinks.set(value, prototype);
  prototypes.set(value, prototype);
  const tracked = trackedPrototypes.get(value);
  if (tracked !== undefined && tracked.current !== prototype) {
    tracked.current = prototype;
    intrinsicMutationToken = {};
  }
}
const intrinsicPrototypes = new WeakMap<Budget, SandboxObject>();
const boxedPrototypes = new WeakMap<Budget, Map<BoxedKind, SandboxObject>>();
const regexPrototypes = new WeakMap<Budget, SandboxObject>();
const collectionPrototypes = new WeakMap<Budget, Map<"Map" | "Set", SandboxObject>>();
const promisePrototypes = new WeakMap<Budget, SandboxObject>();
const datePrototypes = new WeakMap<Budget, SandboxObject>();
const arrayPrototypes = new WeakMap<Budget, SandboxValue[]>();
const functionPrototypes = new WeakMap<Budget, SandboxClosure>();
const initialArrayMethods = new WeakMap<object, Map<string, SandboxValue>>();
const initialRegexDescriptors = new WeakMap<Budget, PropertyDescriptorMap>();
const intrinsicPrototypeRoots = new WeakMap<Budget, Set<object>>();
const intrinsicRetentionTargets = new WeakMap<Budget, WeakSet<object>>();
const intrinsicRetentionGroups = new WeakMap<Budget, Map<object, ReturnType<typeof captureIntrinsicRecords>>>();
const intrinsicConstructors = new WeakMap<object, () => boolean>();
const intrinsicFunctions = new WeakSet<object>();
const initialBoxedMethods = new WeakMap<object, Map<string, SandboxValue>>();
const descriptorObjects = new WeakSet<object>();

export function registerGuestClosure(closure: SandboxClosure): void {
  guestClosures.add(closure);
}

export function isGuestClosure(value: unknown): value is SandboxClosure {
  return typeof value === "object" && value !== null && guestClosures.has(value);
}

// Owned property proxies have no has or descriptor traps. Query their private
// backing directly, preserving fresh prototypes and any inherited proxy traps.
// Return only presence; callers and native hooks must never receive the backing.
export function hasPropertyBrand(value: object, brand: symbol): boolean {
  const state = nativePropertyDataGet(value);
  return brand in (state === undefined ? value : state.backing);
}

export function hasOwnPropertyBrand(value: object, brand: symbol): boolean {
  const object = Object;
  const hasOwn = object.hasOwn;
  // Preserve the observable receiver and this binding of replaced native hooks.
  // A getter supplying this method is read once before any presence query.
  if (hasOwn !== nativePropertyHasOwn)
    return nativePropertyApply(hasOwn, object, [value, brand]);
  const state = nativePropertyDataGet(value);
  return nativePropertyHasOwn(state === undefined ? value : state.backing, brand);
}

// Only SDK-owned, revision-tracked tables qualify. Restored tables and foreign
// proxies still capture fresh descriptors. Descendants/accessor adapters stay live.
export function trackedPropertyDataDescriptors(value: object): readonly (readonly [string, Readonly<PropertyDescriptor>])[] | undefined {
  const state = nativePropertyDataGet(value);
  if (state === undefined) return undefined;
  if (state.descriptors !== undefined) return state.descriptors;
  const keys = nativePropertyNames(state.backing);
  const entries: Array<readonly [string, Readonly<PropertyDescriptor>]> = [];
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    const descriptor = nativePropertyDescriptor(state.backing, key);
    if (descriptor === undefined) continue;
    const entry = nativePropertyFreeze([key, nativePropertyFreeze(descriptor)] as const);
    nativePropertyWrite(entries, entries.length, { value: entry, writable: true, enumerable: true, configurable: true });
  }
  return state.descriptors = nativePropertyFreeze(entries);
}

// Only privately owned tables can reuse key lists; foreign proxies stay fresh.
export function trackedPropertySymbols(value: object): readonly symbol[] | undefined {
  const state = nativePropertyDataGet(value);
  if (state === undefined) return undefined;
  return state.symbols ??= nativePropertyFreeze(nativePropertySymbols(state.backing));
}

function adjustScalarProperty(state: TrackedPropertyData, key: string, descriptor: PropertyDescriptor | undefined, direction: number): void {
  if (descriptor === undefined) return;
  if (state.array) {
    const index = +key;
    if (index < 0 || index >= 4294967295 || index % 1 !== 0 || `${index}` !== key) return;
  }
  const hasValue = nativePropertyHasOwn(descriptor, "value");
  const item = hasValue ? descriptor.value : undefined;
  const scalar = hasValue &&
    typeof item !== "bigint" && typeof item !== "symbol" && (typeof item !== "object" || item === null);
  if (!scalar) {
    state.nonScalarProperties += direction;
    state.strings = undefined;
  }
  // Array length is charged by the visitor; indexed scalar payloads add only
  // string units. Named array properties do not participate in this projection.
  const units = (state.array ? 0 : 1 + key.length) + (typeof item === "string" ? item.length : 0);
  state.allScalarUnits += direction * units;
  if (descriptor.enumerable) state.enumerableScalarUnits += direction * units;
}

const emptyPropertyReferences: readonly unknown[] = nativePropertyFreeze([]);

// Unmanaged arrays retain their indexed data, including hidden indices, but not
// named fields. Accessor descriptors keep the general path and its native reads.
// Capture before any prototype/symbol callback runs.
export function trackedArrayElementData(value: object): TrackedStringData | undefined {
  const state = nativePropertyDataGet(value);
  if (state === undefined || !state.array) return undefined;
  if (state.elements !== undefined) return state.elements;
  if (state.nonScalarProperties === 0)
    return state.elements = nativePropertyFreeze({ units: state.allScalarUnits, references: emptyPropertyReferences });
  const descriptors = trackedPropertyDataDescriptors(value)!;
  let units = 0;
  const references: unknown[] = [];
  for (let index = 0; index < descriptors.length; index++) {
    const entry = descriptors[index]!;
    if (entry[0] === "length") break;
    const descriptor = entry[1];
    if (!nativePropertyHasOwn(descriptor, "value")) return undefined;
    const item = descriptor.value;
    if (typeof item === "string") units += item.length;
    else if (typeof item === "bigint" || typeof item === "symbol" || (typeof item === "object" && item !== null))
      nativePropertyWrite(references, references.length, { value: item, writable: true, enumerable: true, configurable: true });
  }
  return state.elements = nativePropertyFreeze({ units, references: nativePropertyFreeze(references) });
}

// String/inert leaves have no volatile observations. Bigints, symbols and object
// descendants still enter the fresh walk. Private descriptor snapshots and adapter
// identities are immutable; accessor closures still collect fresh roots each walk.
export function trackedPropertyStringData(value: object, includeNonEnumerable: boolean): TrackedStringData | undefined {
  const state = nativePropertyDataGet(value);
  if (state === undefined || state.array) return undefined;
  // Scalar edits change only the totals. Preserve the immutable edge lists;
  // their descendants are still measured freshly on every walk.
  if (state.strings !== undefined && (state.strings.all.units !== state.allScalarUnits ||
      state.strings.enumerable.units !== state.enumerableScalarUnits)) {
    state.strings = nativePropertyFreeze({
      all: nativePropertyFreeze({ units: state.allScalarUnits, references: state.strings.all.references }),
      enumerable: nativePropertyFreeze({ units: state.enumerableScalarUnits, references: state.strings.enumerable.references })
    });
  }
  if (state.strings === undefined && state.nonScalarProperties === 0) {
    state.strings = nativePropertyFreeze({
      all: nativePropertyFreeze({ units: state.allScalarUnits, references: emptyPropertyReferences }),
      enumerable: nativePropertyFreeze({ units: state.enumerableScalarUnits, references: emptyPropertyReferences })
    });
  }
  if (state.strings === undefined) {
    const descriptors = trackedPropertyDataDescriptors(value)!;
    let allUnits = 0, enumerableUnits = 0;
    const allReferences: unknown[] = [], enumerableReferences: unknown[] = [];
    for (let index = 0; index < descriptors.length; index++) {
      const entry = descriptors[index]!;
      const key = entry[0], descriptor = entry[1];
      if (!nativePropertyHasOwn(descriptor, "value")) {
        const units = 1 + key.length;
        allUnits += units;
        if (descriptor.enumerable) enumerableUnits += units;
        const closures = retainedAccessorClosures(descriptor);
        for (let cursor = 0; cursor < closures.length; cursor++) {
          const item = closures[cursor]!;
          nativePropertyWrite(allReferences, allReferences.length, { value: item, writable: true, enumerable: true, configurable: true });
          if (descriptor.enumerable) nativePropertyWrite(enumerableReferences, enumerableReferences.length, { value: item, writable: true, enumerable: true, configurable: true });
        }
        continue;
      }
      const item = descriptor.value;
      const units = 1 + key.length + (typeof item === "string" ? item.length : 0);
      allUnits += units;
      if (descriptor.enumerable) enumerableUnits += units;
      if (typeof item === "bigint" || typeof item === "symbol" || (typeof item === "object" && item !== null)) {
        nativePropertyWrite(allReferences, allReferences.length, { value: item, writable: true, enumerable: true, configurable: true });
        if (descriptor.enumerable) nativePropertyWrite(enumerableReferences, enumerableReferences.length, { value: item, writable: true, enumerable: true, configurable: true });
      }
    }
    state.strings = nativePropertyFreeze({
      all: nativePropertyFreeze({ units: allUnits, references: nativePropertyFreeze(allReferences) }),
      enumerable: nativePropertyFreeze({ units: enumerableUnits, references: nativePropertyFreeze(enumerableReferences) })
    });
  }
  return includeNonEnumerable ? state.strings.all : state.strings.enumerable;
}

export function getGuestFunctionProperties(closure: SandboxClosure): SandboxObject | undefined {
  const properties = functionProperties.get(closure);
  return properties ?? (hasDeferredFunctionProperties(closure) ? materializeFunctionProperties(closure) : undefined);
}

// A nonconstructible method's default name/length table has no references.
// Charge its full layout immediately; only reflection needs the physical table.
// The accounting projection rereads materialization and reconciles late writes.
export function deferFunctionProperties(closure: SandboxClosure): boolean {
  if (!isGuestClosure(closure) || closure.construct !== undefined || closure.generator === true ||
      functionProperties.has(closure) || hasDeferredFunctionProperties(closure)) return false;
  const root = nativePropertyFreeze(nativePropertySetPrototype({}, null)) as SandboxObject;
  scopeDataRoots.set(root, { properties: {
    read: () => functionProperties.get(closure),
    units: 13 + (closure.name?.length ?? 0)
  } });
  registerDeferredClosureProperties(closure, root);
  addDeferredFunctionProperties(closure);
  return true;
}

export function intrinsicFunctionDataDescriptors(properties: SandboxObject): Array<[string, PropertyDescriptor]> {
  const state = nativePropertyStateGet(properties);
  if (state?.measuredDescriptors !== undefined && state.measuredRevision === state.revision)
    return state.measuredDescriptors;
  const descriptors = Object.entries(Object.getOwnPropertyDescriptors(properties))
    .filter(([key]) => key !== "prototype" && key !== "name" && key !== "length");
  if (state !== undefined) {
    state.measuredRevision = state.revision;
    state.measuredDescriptors = descriptors;
  }
  return descriptors;
}

export function materializeFunctionProperties(closure: SandboxClosure, initialProperties?: SandboxObject): SandboxObject {
  const existing = functionProperties.get(closure);
  if (existing !== undefined) return existing;
  if (initialProperties !== undefined) {
    // Restored graph roots may already alias this exact property table.
    descriptorObjects.add(initialProperties);
    if (!isGuestClosure(closure)) hostFunctionPropertyTables.add(initialProperties);
    functionProperties.set(closure, initialProperties);
    if (hasDeferredFunctionProperties(closure)) recordDeferredMaterialization();
    return initialProperties;
  }
  const properties = nativePropertyCreate(null) as SandboxObject;
  nativePropertyDefine(properties, {
    length: { value: closure.length ?? 0, configurable: true },
    name: { value: closure.name ?? "", configurable: true }
  });
  if (isGuestClosure(closure) && closure.construct !== undefined && closure.boundTarget === undefined) {
    // This newly owned table has no external backing alias. Track writes just
    // like ordinary guest objects so repeated accounting can reuse snapshots.
    const prototype = createIntrinsicObject();
    const parent = getFunctionRealmPrototype(closure, "Object", getSandboxPrototype(prototype));
    if (parent !== null) storePrototype(prototype, parent);
    nativePropertyDefineOne(prototype, "constructor", {
      value: closure,
      writable: true,
      configurable: true
    });
    descriptorObjects.add(prototype);
    nativePropertyDefineOne(properties, "prototype", { value: prototype, writable: true });
  }
  const tracked = trackPropertyTable(properties);
  descriptorObjects.add(tracked);
  if (!isGuestClosure(closure)) hostFunctionPropertyTables.add(tracked);
  functionProperties.set(closure, tracked);
  if (hasDeferredFunctionProperties(closure)) recordDeferredMaterialization();
  return tracked;
}

export function createIntrinsicObject(initial: SandboxObject = Object.create(null)): SandboxObject {
  // Copy first so no caller retains an untracked alias to the backing table.
  const tracked = trackPropertyTable(nativePropertyCreate(nativePropertyPrototype(initial), nativePropertyDescriptors(initial)));
  nativeIntrinsicObjectAdd(tracked);
  return tracked;
}

export function createIntrinsicArray(initial?: SandboxArray): SandboxArray {
  const properties: SandboxArray = [];
  if (initial !== undefined) {
    // Copy before tracking so callers cannot retain an alias to the backing array.
    nativePropertySetPrototype(properties, nativePropertyPrototype(initial));
    nativePropertyDefine(properties, nativePropertyDescriptors(initial as object));
  }
  const tracked = trackPropertyTable(properties as unknown as SandboxObject, true) as unknown as SandboxArray;
  nativeIntrinsicObjectAdd(tracked);
  return tracked;
}

export function createIntrinsicBox(value: string | number | boolean) {
  const tracked = createTrackedSandboxBox(value, trackPropertyTable);
  nativeIntrinsicObjectAdd(tracked);
  return tracked;
}

export function isTrackedIntrinsicObject(value: object): boolean {
  return nativeIntrinsicObjectHas(value);
}

function trackPropertyTable(properties: SandboxObject, array = false): SandboxObject {
  // Never expose the raw table: native callers must invalidate captures too.
  // Own cache slots from construction: inherited fields must neither replace
  // descriptor snapshots nor receive private state through prototype setters.
  const state: TrackedPropertyState = { revision: 0, measuredRevision: undefined, measuredDescriptors: undefined };
  const data: TrackedPropertyData = {
    backing: properties, array, allScalarUnits: 0, enumerableScalarUnits: 0,
    nonScalarProperties: 0, symbols: undefined, descriptors: undefined, strings: undefined, elements: undefined
  };
  const keys = nativePropertyNames(properties);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    adjustScalarProperty(data, key, nativePropertyDescriptor(properties, key), 1);
  }
  // Inherited traps could expose the private backing and bypass invalidation.
  // Clear the handler prototype after defining its own traps to keep fast fields.
  const tracked = new NativePropertyProxy(properties, nativePropertySetPrototype({
    defineProperty(target, key, descriptor) {
      // Proxy supplies a fresh descriptor record. Forward only its own fields;
      // inherited get/set fields would turn a data write into an invalid mix.
      const ownDescriptor = { __proto__: null, ...descriptor };
      const previous = typeof key === "string" ? nativePropertyDescriptor(target, key) : undefined;
      const previousLength = array && key === "length" ? (target as unknown as SandboxArray).length : undefined;
      const changed = nativePropertyWrite(target, key, ownDescriptor);
      // ArraySetLength can delete trailing elements before rejecting a shrink.
      // Array index writes also change length without a separate proxy trap.
      if (changed || array) {
        if (typeof key === "string") {
          if (previousLength !== undefined && (target as unknown as SandboxArray).length < previousLength) {
            // Even a rejected ArraySetLength may have removed trailing indices.
            // Recount only after a shrink; push's unchanged length write remains
            // constant work instead of scanning each growing prefix again.
            data.allScalarUnits = 0;
            data.enumerableScalarUnits = 0;
            data.nonScalarProperties = 0;
            const keys = nativePropertyNames(target);
            for (let index = 0; index < keys.length; index++) {
              const name = keys[index]!;
              adjustScalarProperty(data, name, nativePropertyDescriptor(target, name), 1);
            }
          } else {
            adjustScalarProperty(data, key, previous, -1);
            adjustScalarProperty(data, key, nativePropertyDescriptor(target, key), 1);
          }
        } else data.symbols = undefined;
        state.revision++;
        data.descriptors = undefined;
        data.elements = undefined;
        state.measuredDescriptors = undefined;
        if (intrinsicRetentionTables.has(tracked)) intrinsicMutationToken = {};
      }
      return changed;
    },
    deleteProperty(target, key) {
      const previous = typeof key === "string" ? nativePropertyDescriptor(target, key) : undefined;
      const changed = nativePropertyDelete(target, key);
      if (changed) {
        if (typeof key === "string") {
          adjustScalarProperty(data, key, previous, -1);
          adjustScalarProperty(data, key, nativePropertyDescriptor(target, key), 1);
        } else data.symbols = undefined;
        state.revision++;
        data.descriptors = undefined;
        data.elements = undefined;
        state.measuredDescriptors = undefined;
        if (intrinsicRetentionTables.has(tracked)) intrinsicMutationToken = {};
      }
      return changed;
    }
  } satisfies ProxyHandler<SandboxObject>, null));
  nativePropertyStateSet(tracked, state);
  nativePropertyDataSet(tracked, data);
  return tracked;
}

export function getGuestFunctionProperty(closure: SandboxClosure, key: PropertyKey): SandboxValue {
  let properties = functionProperties.get(closure);
  if (properties === undefined) {
    if (key === "length") return closure.length ?? 0;
    if (key === "name") return closure.name ?? "";
    if (
      key === "prototype" &&
      closure.construct !== undefined &&
      closure.boundTarget === undefined
    ) {
      properties = materializeFunctionProperties(closure);
    }
  }
  return properties === undefined
    ? undefined
    : Object.getOwnPropertyDescriptor(properties, key)?.value;
}

export function installObjectPrototype(budget: Budget, prototype: SandboxObject, constructor: SandboxClosure): void {
  storePrototype(prototype, null);
  intrinsicPrototypes.set(budget.realm, prototype);
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function installFunctionPrototype(budget: Budget, prototype: SandboxClosure): void {
  functionPrototypes.set(budget.realm, prototype);
  registerBuiltinIdentities(budget, { "%FunctionPrototype%": prototype });
  registerIntrinsicFunction(budget, prototype);
  registerIntrinsicObject(budget, materializeFunctionProperties(prototype));
}

export function installBoxedPrototype(budget: Budget, prototype: SandboxObject, constructor: SandboxClosure, kind: BoxedKind = typeof boxedValue(prototype) as BoxedKind): void {
  let state = boxedPrototypes.get(budget.realm);
  if (state === undefined) boxedPrototypes.set(budget.realm, state = new Map());
  state.set(kind, prototype);
  initialBoxedMethods.set(prototype, new Map(Object.entries(Object.getOwnPropertyDescriptors(prototype)).map(([key, descriptor]) => [key, descriptor.value])));
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function getBoxedPrototype(value: BoxedPrimitive, budget: Budget): SandboxObject | undefined {
  return boxedPrototypes.get(budget.realm)?.get(typeof value as BoxedKind);
}

export function installRegexPrototype(budget: Budget, prototype: SandboxObject, constructor: SandboxClosure): void {
  regexPrototypes.set(budget.realm, prototype);
  initialRegexDescriptors.set(budget.realm, Object.getOwnPropertyDescriptors(prototype));
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function installCollectionPrototype(budget: Budget, name: "Map" | "Set", prototype: SandboxObject, constructor: SandboxClosure): void {
  let state = collectionPrototypes.get(budget.realm);
  if (state === undefined) collectionPrototypes.set(budget.realm, state = new Map());
  state.set(name, prototype);
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function installPromisePrototype(budget: Budget, prototype: SandboxObject, constructor: SandboxClosure): void {
  promisePrototypes.set(budget.realm, prototype);
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function installDatePrototype(budget: Budget, prototype: SandboxObject, constructor: SandboxClosure): void {
  datePrototypes.set(budget.realm, prototype);
  registerIntrinsicPrototype(budget, prototype, constructor);
}

export function installArrayPrototype(budget: Budget, prototype: SandboxValue[], constructor: SandboxClosure): void {
  arrayPrototypes.set(budget.realm, prototype);
  storePrototype(prototype, intrinsicPrototypes.get(budget.realm) ?? null);
  initialArrayMethods.set(prototype, new Map(Object.entries(Object.getOwnPropertyDescriptors(prototype)).map(([key, descriptor]) => [key, descriptor.value])));
  registerIntrinsicPrototype(budget, prototype as unknown as SandboxObject, constructor);
}

export function getArrayValuesIntrinsic(budget: Budget): SandboxValue | undefined {
  const prototype = arrayPrototypes.get(budget.realm);
  return prototype === undefined ? undefined : initialArrayMethods.get(prototype)?.get("values");
}

export function isDefaultArrayMethod(value: SandboxValue[], key: string, budget: Budget): boolean {
  const prototype = arrayPrototypes.get(budget.realm);
  return prototype !== undefined && getSandboxPrototype(value, budget) === prototype &&
    !Object.hasOwn(value, key) && initialArrayMethods.get(prototype)?.has(key) === true &&
    Object.getOwnPropertyDescriptor(prototype, key)?.value === initialArrayMethods.get(prototype)?.get(key);
}

export function hasRegexPropertyOverride(value: SandboxValue, keys: readonly string[], budget: Budget): boolean {
  const initial = initialRegexDescriptors.get(budget.realm);
  const prototype = regexPrototypes.get(budget.realm);
  const defaultPrototype = isSandboxRegex(value) && prototype !== undefined && getSandboxPrototype(value, budget) === prototype;
  return keys.some(key => {
    const current = defaultPrototype
      ? Object.getOwnPropertyDescriptor(getRegexProperties(value), key) ?? Object.getOwnPropertyDescriptor(prototype, key)
      : getSandboxPropertyDescriptor(value, key, budget);
    const expected = initial?.[key];
    return expected === undefined ? current !== undefined : current === undefined ||
      current.value !== expected.value || current.get !== expected.get || current.set !== expected.set;
  });
}

export function isDefaultBoxedMethod(value: BoxedPrimitive, key: string, budget: Budget): boolean {
  const prototype = getBoxedPrototype(value, budget);
  return prototype !== undefined && initialBoxedMethods.get(prototype)?.has(key) === true &&
    Object.getOwnPropertyDescriptor(prototype, key)?.value === initialBoxedMethods.get(prototype)?.get(key);
}

export function isIntrinsicFunction(value: object): boolean {
  return intrinsicFunctions.has(value);
}

function registerIntrinsicPrototype(
  budget: Budget,
  prototype: SandboxObject,
  constructor: SandboxClosure
): void {
  if (constructor.name === undefined) throw new TypeError("Intrinsic constructors require an installation name.");
  const parent = intrinsicPrototypes.get(budget.realm);
  if (parent !== undefined && !hasExplicitSandboxPrototype(prototype)) storePrototype(prototype, parent);
  registerBuiltinIdentities(budget, { [constructor.name]: constructor });
  const methods = [prototype, materializeFunctionProperties(constructor)]
    .flatMap(owner => Reflect.ownKeys(owner).flatMap(key => {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key)!;
      return [descriptor.value, ...retainedAccessorClosures(descriptor)];
    }))
    .filter(isGuestClosure);
  trackIntrinsicState(budget, prototype, constructor, [prototype, constructor, ...methods]);
  intrinsicPrototypeOwners.set(prototype, constructor);
}

export function registerIntrinsicFunction(budget: Budget, closure: SandboxClosure): void {
  if (closure.name === undefined) throw new TypeError("Intrinsic functions require an installation name.");
  if (getIntrinsicIdentity(closure) === undefined)
    registerBuiltinIdentities(budget, { [closure.name]: closure });
  trackIntrinsicState(budget, closure, closure, [closure]);
}

export function registerIntrinsicObject(budget: Budget, value: SandboxObject, trackMethods = true): void {
  const methods = trackMethods ? Object.values(Object.getOwnPropertyDescriptors(value))
    .map(descriptor => descriptor.value).filter(isGuestClosure) : [];
  trackIntrinsicState(budget, value, value, [value, ...methods]);
}

// Only builtin installation may replace a partially initialized baseline.
// Ordinary repeated registration must keep charging earlier guest mutations.
export function completeIntrinsicObjectInitialization(budget: Budget, value: SandboxObject | SandboxClosure): void {
  for (const records of intrinsicRetentionGroups.get(budget.realm)?.values() ?? []) {
    const record = records.find(record => record.target === value);
    if (record === undefined) continue;
    Object.assign(record, captureIntrinsicRecords([value])[0]);
    intrinsicMutationToken = {};
    return;
  }
}

function captureIntrinsicRecords(targets: Array<SandboxObject | SandboxClosure>) {
  return [...new Set(targets)]
    .map((target) => {
      let tracked = trackedPrototypes.get(target);
      if (tracked === undefined) {
        tracked = { current: getSandboxPrototype(target) };
        trackedPrototypes.set(target, tracked);
      }
      return {
        target,
        value: isGuestClosure(target) ? materializeFunctionProperties(target) : target,
        prototype: tracked.current,
        tracked,
        explicit: hasExplicitSandboxPrototype(target)
      };
    })
    .map((record) => ({
      ...record,
      dataRoot: {},
      dataRootActive: false,
      revision: nativePropertyStateGet(record.value),
      capturedRevision: -1,
      captured: undefined as unknown[] | undefined,
      extensible: Object.isExtensible(record.value),
      descriptors: new Map(Reflect.ownKeys(record.value).map(key => [key, Object.getOwnPropertyDescriptor(record.value, key)!]))
    }));
}

function trackIntrinsicState(
  budget: Budget,
  root: object,
  owner: object,
  targets: Array<SandboxObject | SandboxClosure>
): void {
  let roots = intrinsicPrototypeRoots.get(budget.realm);
  if (roots === undefined) intrinsicPrototypeRoots.set(budget.realm, (roots = new Set()));
  roots.add(root);
  const records = captureIntrinsicRecords(targets);
  for (const { value } of records) intrinsicRetentionTables.add(value);
  for (const { target } of records)
    if (isGuestClosure(target)) intrinsicFunctions.add(target);
  const unchanged = (
    before: PropertyDescriptor | undefined,
    after: PropertyDescriptor | undefined
  ): boolean =>
    before !== undefined &&
    after !== undefined &&
    Object.is(before.value, after.value) &&
    before.get === after.get &&
    before.set === after.set &&
    before.writable === after.writable &&
    before.configurable === after.configurable &&
    before.enumerable === after.enumerable;
  intrinsicConstructors.set(owner, () =>
    records.every(({ target, value, descriptors, prototype: parent, explicit, extensible }) => {
      const current = Object.getOwnPropertyDescriptors(value);
      return (
        getSandboxPrototype(target) === parent &&
        Object.isExtensible(value) === extensible &&
        hasExplicitSandboxPrototype(target) === explicit &&
        Reflect.ownKeys(current).length === descriptors.size &&
        Reflect.ownKeys(value).every((key) => unchanged(descriptors.get(key), Object.getOwnPropertyDescriptor(value, key)))
      );
    })
  );
  let retainedTargets = intrinsicRetentionTargets.get(budget.realm);
  if (retainedTargets === undefined) intrinsicRetentionTargets.set(budget.realm, retainedTargets = new WeakSet());
  let groups = intrinsicRetentionGroups.get(budget.realm);
  if (groups === undefined) intrinsicRetentionGroups.set(budget.realm, groups = new Map());
  let retainedRecords = groups.get(root);
  if (retainedRecords === undefined) groups.set(root, retainedRecords = []);
  for (const record of records) {
    if (retainedTargets.has(record.target)) continue;
    retainedTargets.add(record.target);
    retainedRecords.push(record);
  }
  if (retainedRecords.length === 0) return;
  const cacheable = retainedRecords.every(record => record.revision !== undefined);
  let capturedToken: object | undefined;
  let capturedRoots: unknown[] | undefined;
  budget.setRetainedValues(root, () => {
    // O(1) root collection when tracked tables are unchanged. Only references
    // are reused: measurement still recursively visits their current contents.
    // Restored/untracked tables must always take the conservative scan below.
    if (cacheable && capturedToken === intrinsicMutationToken) return capturedRoots;
    // Capture every change before measurement invokes retained-value callbacks.
    let retained: unknown[] | undefined;
    for (const record of retainedRecords) {
      let contributions: unknown[] | undefined;
      const { value, descriptors, prototype: parent, revision } = record;
      const currentPrototype = record.tracked.current;
      if (currentPrototype !== parent) (contributions ??= []).push(currentPrototype);
      if (revision === undefined || revision.revision !== record.capturedRevision) {
        let captured: unknown[] | undefined;
        const owned = nativePropertyDataGet(value);
        const keys = owned === undefined ? Reflect.ownKeys(value) : nativePropertyKeys(owned.backing);
        for (let index = 0; index < keys.length; index++) {
          const key = keys[index]!;
          const descriptor = owned === undefined ? Object.getOwnPropertyDescriptor(value, key)!
            : nativePropertyDescriptor(owned.backing, key)!;
          if (unchanged(descriptors.get(key), descriptor)) continue;
          (captured ??= []).push(key, descriptor.value, ...retainedAccessorClosures(descriptor));
        }
        record.captured = captured;
        record.capturedRevision = revision?.revision ?? -1;
      }
      if (record.captured !== undefined) {
        for (const item of record.captured) (contributions ??= []).push(item);
      }
      if (contributions !== undefined) {
        // Box measurement traverses every mutable property. Other intrinsic
        // kinds may omit baseline fields, so their projections stay explicit.
        if (isSandboxBox(record.target)) {
          intrinsicDataRoots.set(record.dataRoot, { target: record.target, values: contributions });
          record.dataRootActive = true;
          (retained ??= []).push(record.dataRoot);
        } else {
          for (const item of contributions) (retained ??= []).push(item);
        }
      } else if (record.dataRootActive) {
        intrinsicDataRoots.delete(record.dataRoot);
        record.dataRootActive = false;
      }
    }
    if (cacheable) {
      capturedRoots = retained;
      capturedToken = intrinsicMutationToken;
    }
    return retained;
  });
}

export function releaseObjectPrototype(budget: Budget): void {
  // Escaped functions still use this realm's template identities after close.
  // Drop the run's accounting root; the weak budget key owns the cache lifetime.
  const templates = templateRealms.get(budget.realm);
  if (templates !== undefined) budget.setRetainedValues(templates, undefined);
  releaseIntrinsicIdentities(budget);
  for (const prototype of intrinsicPrototypeRoots.get(budget.realm) ?? []) budget.setRetainedValues(prototype, undefined);
  intrinsicPrototypeRoots.delete(budget.realm);
  intrinsicRetentionTargets.delete(budget.realm);
  intrinsicRetentionGroups.delete(budget.realm);
  // Keep object, array, collection, buffer, boxed, Date, RegExp, Error, Promise and generator lookups for live SDK closures
  // that create values in this realm. Weak budget keys bound their lifetimes;
  // accounting roots above are still released.
  functionPrototypes.delete(budget.realm);
  initialRegexDescriptors.delete(budget.realm);
}

export function getSandboxPrototype(value: object, budget?: Budget): object | null {
  const host = getHostObjectPrototype(value as SandboxObject);
  if (host !== undefined) return host;
  const explicit = prototypes.get(value);
  if (explicit !== undefined) return explicit;
  if (budget === undefined) return null;
  if (isSandboxTemporalInstant(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.Instant") ?? null;
  if (isSandboxTemporalDuration(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.Duration") ?? null;
  if (isSandboxTemporalPlainTime(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.PlainTime") ?? null;
  if (isSandboxTemporalPlainDateTime(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.PlainDateTime") ?? null;
  if (isSandboxTemporalPlainDate(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.PlainDate") ?? null;
  if (isSandboxTemporalPlainMonthDay(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.PlainMonthDay") ?? null;
  if (isSandboxTemporalPlainYearMonth(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.PlainYearMonth") ?? null;
  if (isSandboxTemporalZonedDateTime(value)) return activeFunctionRealmPrototypes.get(budget.realm)?.get("Temporal.ZonedDateTime") ?? null;
  if (isSandboxSharedArrayBuffer(value)) return sharedArrayBufferPrototypes.get(budget.realm) ?? null;
  if (isSandboxArrayBuffer(value)) return budget === undefined ? null : arrayBufferPrototypes.get(budget.realm) ?? null;
  if (isSandboxDataView(value)) return dataViewPrototypes.get(budget.realm) ?? null;
  if (isNumericTypedArray(value)) return budget === undefined ? null : typedArrayPrototypes.get(budget.realm)?.get(typedArrayStorage(value).Native) ?? null;
  // Host transport records are data-only. Resolve their default prototype in
  // the receiving realm without persisting executable intrinsic graphs.
  const errorType = sandboxErrorTypes.get(value);
  if (budget !== undefined && errorType !== undefined) {
    const prototype = errorPrototypes.get(budget.realm)?.get(errorType);
    if (prototype !== undefined) return prototype;
  }
  if (budget !== undefined && isSandboxClosure(value) && runResources.getStore()?.functionSourceText !== false) {
    const node = getClosureOrigin(value)?.node;
    if (node?.async && (node.type === "ArrowFunctionExpression" || !node.generator))
      return getFunctionRealmPrototype(value, "AsyncFunction", asyncFunctionPrototypes.get(budget.realm) ?? functionPrototypes.get(budget.realm) ?? null);
    return getFunctionRealmPrototype(value, "Function", functionPrototypes.get(budget.realm) ?? null);
  }
  if (budget !== undefined && Array.isArray(value)) return arrayPrototypes.get(budget.realm) ?? null;
  if (budget !== undefined && isSandboxDate(value)) return datePrototypes.get(budget.realm) ?? null;
  if (budget !== undefined && isSandboxPromise(value)) return promisePrototypes.get(budget.realm) ?? null;
  if (budget !== undefined && (isSandboxMap(value) || isSandboxSet(value)))
    return collectionPrototypes.get(budget.realm)?.get(isSandboxMap(value) ? "Map" : "Set") ?? null;
  if (budget !== undefined && isSandboxRegex(value)) return regexPrototypes.get(budget.realm) ?? null;
  if (budget !== undefined && isSandboxBox(value)) {
    const prototype = getBoxedPrototype(boxedValue(value), budget);
    if (prototype !== undefined && prototype !== value) return prototype;
  }
  return budget !== undefined && !isSandboxClosure(value) && isPrototypeRecord(value)
    ? intrinsicPrototypes.get(budget.realm) ?? null
    : null;
}

export function hasExplicitSandboxPrototype(value: object): boolean {
  return prototypes.has(value);
}

export function hasNullObjectPrototype(value: object): boolean {
  return prototypes.get(value) === null && !Array.isArray(value) && !isSandboxClosure(value) && !isSandboxRegex(value);
}

export function getSandboxPropertyDescriptor(
  value: SandboxValue,
  key: PropertyKey,
  budget?: Budget,
  onProxy?: (proxy: object) => void,
  onIntegerIndexed?: (target: object) => void,
  progress?: {value?: SandboxValue; depth?: number}
): PropertyDescriptor | undefined {
  let current = progress !== undefined && Object.hasOwn(progress, "value") ? progress.value : value;
  let depth = progress?.depth ?? 0;
  assertSandboxDataDepth(depth);
  while (
    typeof current === "object" &&
    current !== null &&
    (Array.isArray(current) || isSandboxGenerator(current) || isSandboxDate(current) || isSandboxPromise(current) || isSandboxRegex(current) || isSandboxMap(current) || isSandboxSet(current) || isPrototypeRecord(current))
  ) {
    // Callers with asynchronous property dispatch must resume at the exotic
    // boundary rather than inspect the Proxy carrier or skip its traps.
    if (onProxy !== undefined && guestProxyStates.has(current)) {
      onProxy(current);
      return undefined;
    }
    // An integer-indexed object stops numeric-key lookup even when it occurs
    // inside another object's prototype chain and the index is invalid.
    if (isNumericTypedArray(current) && typeof key !== "symbol" && isTypedArrayIndex(String(key))) {
      if (onIntegerIndexed !== undefined) {
        onIntegerIndexed(current);
        return undefined;
      }
      return Object.getOwnPropertyDescriptor(current, key);
    }
    const properties = isSandboxGenerator(current) ? getGeneratorProperties(current) : isSandboxPromise(current) ? getPromiseProperties(current) : isSandboxClosure(current)
      ? key === "prototype" && current.construct !== undefined && current.boundTarget === undefined
        ? materializeFunctionProperties(current) : getGuestFunctionProperties(current)
      : isSandboxRegex(current) ? getRegexProperties(current) : isSandboxMap(current) || isSandboxSet(current) ? getCollectionProperties(current) : current;
    if (properties === undefined && isSandboxClosure(current) && (key === "name" || key === "length"))
      return { value: key === "name" ? current.name ?? "" : current.length ?? 0,
        writable: false, enumerable: false, configurable: true };
    const descriptor =
      properties === undefined ? undefined : Object.getOwnPropertyDescriptor(properties, key);
    if (descriptor !== undefined) return descriptor;
    current = getSandboxPrototype(current, budget) as SandboxValue;
    if (current !== null) {
      depth++;
      if (progress !== undefined) {progress.value = current; progress.depth = depth;}
      budget?.visitNode();
      assertSandboxDataDepth(depth);
    }
  }
  return undefined;
}

export function getSandboxDataProperty(
  value: SandboxValue,
  key: PropertyKey,
  budget?: Budget
): SandboxValue {
  let current = value;
  let depth = 0;
  while (typeof current === "object" && current !== null) {
    if (isNumericTypedArray(current) && typeof key !== "symbol" && isTypedArrayIndex(String(key)))
      return Object.getOwnPropertyDescriptor(current, key)?.value;
    if (isGuestHostObject(current)) {
      const own = getHostObjectOwnMember(current, typeof key === "symbol" ? key : String(key));
      if (own !== noHostObjectMember) return own;
    }
    if (isSandboxRegex(current)) return Object.getOwnPropertyDescriptor(getRegexProperties(current), key)?.value;
    if (isSandboxPromise(current)) return Object.getOwnPropertyDescriptor(getPromiseProperties(current), key)?.value;
    if (isSandboxGenerator(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(getGeneratorProperties(current), key);
      if (descriptor !== undefined) return descriptor.value;
    }
    if (isSandboxMap(current) || isSandboxSet(current)) return Object.getOwnPropertyDescriptor(getCollectionProperties(current), key)?.value;
    if (isSandboxClosure(current)) {
      const entry = getGuestFunctionProperty(current, key);
      if (entry !== undefined || Object.hasOwn(current.properties ?? {}, key)) return entry;
    }
    if (
      isSandboxMap(current) ||
      isSandboxSet(current) ||
      isSandboxPromise(current) ||
      isSandboxRegex(current)
    )
      return undefined;
    if (!isSandboxClosure(current) && !isSandboxGenerator(current) && Object.hasOwn(current, key)) return (current as SandboxObject)[key];
    current = getSandboxPrototype(current, budget) as SandboxValue;
    if (current !== null) {
      budget?.visitNode();
      assertSandboxDataDepth(++depth);
    }
  }
  return undefined;
}

export function createOrdinaryObject(prototype: object | null, properties: SandboxObject = {}): SandboxObject {
  const value = nativeIntrinsicObjectHas(properties) && runResources.getStore()?.nativeDataResults !== true
    ? createIntrinsicObject({...properties}) : {...properties};
  storePrototype(value, prototype, true);
  return value;
}

export function setSandboxPrototype(
  value: object,
  prototype: object | null,
  budget?: Budget,
  throwOnFailure = true,
  progress?: {value?: SandboxValue; depth?: number}
): boolean {
  if (budget !== undefined && intrinsicPrototypes.get(budget.realm) === value && prototype !== null) {
    if (!throwOnFailure) return false;
    throw new TypeError("Object.prototype has an immutable null prototype.");
  }
  if (
    (!Array.isArray(value) && !isSandboxGenerator(value) && !isSandboxDate(value) && !isSandboxPromise(value) && !isSandboxRegex(value) && !isSandboxMap(value) && !isSandboxSet(value) && !isPrototypeRecord(value)) ||
    (prototype !== null && !Array.isArray(prototype) && !isSandboxGenerator(prototype) && !isSandboxDate(prototype) && !isSandboxPromise(prototype) && !isSandboxRegex(prototype) && !isSandboxMap(prototype) && !isSandboxSet(prototype) && !isPrototypeRecord(prototype))
  ) {
    throw new TypeError(
      "Prototype links require supported sandbox objects."
    );
  }
  if (getSandboxPrototype(value, budget) === prototype) {
    // Preserve the requested link beyond the lifetime of the realm fallback.
    if (prototype !== null && !prototypes.has(value)) defaultPrototypeLinks.set(value, prototype);
    storePrototype(value, prototype);
    return true;
  }
  if (!Object.isExtensible(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value)) {
    if (!throwOnFailure) return false;
    throw new TypeError("Cannot change the prototype of a non-extensible object.");
  }
  let depth = progress?.depth ?? 0;
  let current = progress !== undefined && Object.hasOwn(progress, "value") ? progress.value as object | null : prototype;
  while (current !== null) {
    budget?.visitNode();
    assertSandboxDataDepth(depth++);
    if (current === value) {
      if (!throwOnFailure) return false;
      throw new TypeError("Cyclic prototype value.");
    }
    current = getSandboxPrototype(current, budget);
    if (progress !== undefined) {progress.value = current as SandboxValue; progress.depth = depth;}
  }
  storePrototype(value, prototype);
  return true;
}

function isPrototypeRecord(value: object): boolean {
  if (isSandboxSharedArrayBuffer(value)) return true;
  if (isSandboxDataView(value)) return true;
  if (isSandboxArrayBuffer(value)) return true;
  if (isNumericTypedArray(value)) return true;
  if (isSandboxClosure(value)) return true;
  if (isGuestHostObject(value)) return false;
  if (
    isSandboxClosure(value) ||
    isSandboxGenerator(value) ||
    isSandboxMap(value) ||
    isSandboxPromise(value) ||
    isSandboxRegex(value) ||
    isSandboxSet(value)
  )
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

export function markDescriptorObject(value: object): void {
  descriptorObjects.add(value);
}

export function hasManagedDescriptors(value: object): boolean {
  return descriptorObjects.has(value);
}

export function hasGuestObjectState(value: object): boolean {
  const intrinsicUnchanged = intrinsicConstructors.get(value);
  if (intrinsicUnchanged !== undefined) return !intrinsicUnchanged();
  if (isLiveCapability(value)) return true;
  if (functionProperties.has(value) || hasDeferredFunctionProperties(value)) return true;
  if (prototypes.has(value) && !hasNullObjectPrototype(value)) {
    const prototype = prototypes.get(value);
    if (prototype === undefined || prototype === null || prototype !== defaultPrototypeLinks.get(value)) return true;
    // Data transport may omit only a pristine originating default chain. A
    // changed prototype or intrinsic method still requires guest graph state.
    for (let current: object | null = prototype; current !== null; current = getSandboxPrototype(current)) {
      const owner = intrinsicPrototypeOwners.get(current) ?? current;
      if (intrinsicConstructors.get(owner)?.() !== true) return true;
    }
  }
  // Arguments have their own descriptor-preserving data copier. Restoring their
  // non-enumerable intrinsic descriptors does not make them executable state.
  if (isSandboxArguments(value) || isSandboxBox(value) || isSandboxDate(value) || isSandboxTemporalInstant(value) || isSandboxTemporalDuration(value) || isSandboxTemporalPlainTime(value) || isSandboxTemporalPlainDateTime(value) || isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) || isSandboxTemporalZonedDateTime(value)) return false;
  if (Array.isArray(value) && descriptorObjects.has(value)) {
    return Object.getOwnPropertyNames(value).some(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value,key)!;
      // Every array has a non-enumerable, non-configurable length. Only its
      // writable flag can make that intrinsic descriptor non-default.
      return key === "length" ? descriptor.writable !== true
        : !descriptor.enumerable || !descriptor.configurable || !descriptor.writable;
    });
  }
  return (
    descriptorObjects.has(value) &&
    (isNumericTypedArray(value)
      ? typedArrayProperties(value).map(([, descriptor]) => descriptor)
      : Reflect.ownKeys(value)
        .filter(key => typeof key !== "symbol" || !internalSymbols.has(key))
        .map(key => Object.getOwnPropertyDescriptor(value, key)!)).some(
      (descriptor) => !descriptor.enumerable || !descriptor.configurable || !descriptor.writable
    )
  );
}
