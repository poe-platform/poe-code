import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import {isFatalHostError} from "../host-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createCapturedException, createThrowCompletion, isCapturedException } from "../exceptions.js";
import {reflectionMethods} from "../reflection-frame.js";
import {
  acquireSandboxIterator,
  closeIterator,
  getSandboxIterator,
  restoreSandboxIterator,
  type IteratorAcquisition,
  type IteratorSnapshot,
  type SandboxIterator
} from "../iteration.js";
import { getSandboxPropertyDescriptor, getSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { getIntrinsicIdentity } from "../intrinsics.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { createWeakCollection } from "../weak-collection.js";
import { installCollectionPrototypes } from "./collection-prototypes.js";
import { createGroupBy } from "./group-by.js";
import { materializeFunctionProperties } from "../object-model.js";
import {
  createSandboxClosure,
  createSandboxMap,
  createSandboxSet,
  allocateProducedSandboxValue,
  isSandboxClosure,
  measureSandboxData,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxMap,
  type SandboxObject,
  type SandboxSet,
  type SandboxValue
} from "../values.js";

export type CollectionGlobals = {
  Map: SandboxClosure;
  Set: SandboxClosure;
};

const mapConstructors = new WeakSet<SandboxClosure>();
const setConstructors = new WeakSet<SandboxClosure>();

export function createCollectionGlobals(options: { budget: Budget }): CollectionGlobals {
  const mapConstructor = createSandboxClosure({
    sandbox: true,
    guest: true,
    length: 0,
    call: () => {
      throw new TypeError("Constructor Map requires 'new'.");
    },
    construct: ([source], context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      return populateCollection(source, "Map", budget, context);
    },
    name: "Map"
  });
  const setConstructor = createSandboxClosure({
    sandbox: true,
    guest: true,
    length: 0,
    call: () => {
      throw new TypeError("Constructor Set requires 'new'.");
    },
    construct: ([source], context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      return populateCollection(source, "Set", budget, context);
    },
    name: "Set"
  });

  reflectionMethods.set(mapConstructor, "Map.create");
  reflectionMethods.set(setConstructor, "Set.create");
  mapConstructors.add(mapConstructor);
  Object.defineProperty(materializeFunctionProperties(mapConstructor), "groupBy", {
    value: createGroupBy(options.budget, "identity"), writable: true, configurable: true
  });
  setConstructors.add(setConstructor);
  installCollectionPrototypes(options.budget, mapConstructor, setConstructor);
  return { Map: mapConstructor, Set: setConstructor };
}

export function isSandboxMapConstructor(value: unknown): value is SandboxClosure {
  return (
    typeof value === "object" && value !== null && mapConstructors.has(value as SandboxClosure)
  );
}

export function isSandboxSetConstructor(value: unknown): value is SandboxClosure {
  return (
    typeof value === "object" && value !== null && setConstructors.has(value as SandboxClosure)
  );
}

export function populateCollection(source: SandboxValue, name: "Map" | "Set" | "WeakMap" | "WeakSet", budget: Budget, context?: SandboxCallContext, defaultPrototype?: SandboxObject): SandboxValue | Promise<SandboxValue> {
  const weak = name === "WeakMap" || name === "WeakSet";
  const map = name === "Map" || name === "WeakMap";
  const frame = context?.reflectionFrame?.operation === `${name}.create` ? context.reflectionFrame : undefined;
  const progress = (frame?.state ?? {phase: "prototype", collection: weak ? createWeakCollection(map ? "map" : "set") : map ? createSandboxMap([]) : createSandboxSet([])}) as {
    phase: "prototype" | "install" | "adder" | "acquire" | "acquired" | "next" | "done" | "value" | "charge" | "key" | "entry-value" | "append" | "check" | "finish" | "close-method" | "close" | "throw";
    collection: SandboxMap | SandboxSet | SandboxObject; prototype?: SandboxValue; adder?: SandboxClosure;
    acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot; result?: SandboxValue;
    entry?: SandboxValue; key?: SandboxValue; value?: SandboxValue; growth?: number;
    failure?: SandboxValue; closeMethod?: SandboxClosure;
  };
  if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
  const collection = progress.collection;
  const method = map ? "set" : "add";
  let iterator: SandboxIterator | undefined;
  let originalFailure: {error: unknown} | undefined;
  const retained = {};
  budget.setRetainedValues(retained, () => [source, progress as unknown as SandboxValue, iterator?.retainedValue]);
  const checkData = createDataCheckpoint(budget, context);
  const read = (value: SandboxValue, key: PropertyKey): SandboxValue | Promise<SandboxValue> => {
    if (context?.getProperty !== undefined) return context.getProperty(value, key);
    const descriptor = getSandboxPropertyDescriptor(value, key, budget);
    return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context, true);
  };
  const fail = (error: unknown): SandboxValue | Promise<SandboxValue> => {
    if (isCapturedException(error) && (isFatalSandboxError(error.reason) || isFatalHostError(error.reason))) error = error.reason;
    if (frame !== undefined && isFatalSandboxError(error) &&
        (error.budget === "dataSize" && ["acquired", "check", "finish"].includes(progress.phase) ||
         error.budget === "arrayLength" && progress.phase === "append" && progress.adder === undefined)) resumableBudgetErrors.add(error);
    if (progress.phase === "throw" || frame !== undefined && isFatalSandboxError(error) &&
        (error.budget === "steps" || resumableBudgetErrors.has(error))) throw error;
    if (progress.phase === "close-method" || progress.phase === "close") {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      progress.phase = "throw";
      return execute();
    }
    if (!["charge", "key", "entry-value", "append", "check"].includes(progress.phase)) throw error;
    originalFailure = {error};
    if (isFatalSandboxError(error) || isFatalHostError(error)) {
      const rethrow = (): never => {throw error;};
      if (iterator!.getOperation !== undefined || iterator!.generator || iterator!.asynchronous)
        return closeIterator(iterator!, true).then(rethrow, rethrow);
      try {iterator!.return?.();} catch { /* The resource limit remains the failure. */ }
      throw error;
    }
    progress.failure = frame === undefined ? undefined : createThrowCompletion(error, budget, context?.stack ?? []).value;
    delete progress.result; delete progress.entry; delete progress.key; delete progress.value; delete progress.growth;
    progress.phase = "close-method";
    return execute();
  };
  const execute = (): SandboxValue | Promise<SandboxValue> => {
    for (;;) {
      try {
        let pending: unknown;
        let accept: (value: any) => void;
        switch (progress.phase) {
          case "prototype":
            budget.allocateCollectionEntries(0);
            pending = context?.newTarget === undefined ? defaultPrototype : read(context.newTarget, "prototype");
            accept = value => {progress.prototype = value; progress.phase = "install";};
            break;
          case "install": {
            let prototype = progress.prototype;
            if (typeof prototype !== "object" || prototype === null)
              prototype = getFunctionRealmPrototype(context?.newTarget, name, defaultPrototype ?? getSandboxPrototype(collection, budget)) as SandboxValue;
            if (typeof prototype === "object" && prototype !== null) setSandboxPrototype(collection, prototype, budget);
            if (weak) allocateProducedSandboxValue(collection, budget);
            delete progress.prototype;
            progress.phase = source === undefined || source === null ? "finish" : "adder";
            continue;
          }
          case "adder":
            pending = read(collection, method);
            accept = value => {
              if (!isSandboxClosure(value)) throw new TypeError(`${name} constructor adder must be callable.`);
              if (weak || getIntrinsicIdentity(value) !== JSON.stringify([name, "prototype", method])) progress.adder = value;
              progress.acquisition = {}; progress.phase = "acquire";
            };
            break;
          case "acquire":
            pending = context === undefined ? getSandboxIterator(source, budget) : acquireSandboxIterator(source, budget, context, false, undefined, progress.acquisition);
            accept = value => {
              if (value === undefined) throw new TypeError(`${name} constructor requires an iterable.`);
              iterator = value;
              progress.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
              delete progress.acquisition; progress.phase = "acquired";
            };
            break;
          case "acquired":
            checkData(collection, 0, true);
            progress.phase = "next";
            continue;
          case "next":
            pending = iterator!.next();
            accept = value => {
              if (typeof value !== "object" || value === null) throw new TypeError("Iterator result must be an object.");
              progress.result = value; progress.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"}; progress.phase = "done";
            };
            break;
          case "done":
          case "value": {
            const property = progress.phase;
            pending = iterator!.readResultProperty === undefined
              ? (progress.result as unknown as IteratorResult<SandboxValue>)[property]
              : iterator!.readResultProperty(progress.result as unknown as IteratorResult<SandboxValue>, property).then(result => result.value);
            accept = value => {
              if (property === "done") {
                progress.phase = value ? "finish" : "value";
                if (value) delete progress.result;
              }
              else {progress.entry = value; delete progress.result; progress.phase = "charge";}
            };
            break;
          }
          case "charge":
            budget.visitNode();
            if (map && (typeof progress.entry !== "object" || progress.entry === null)) throw new TypeError(`${name} constructor requires entry objects.`);
            progress.phase = map ? "key" : "append";
            continue;
          case "key":
            pending = read(progress.entry, 0);
            accept = value => {progress.key = value; progress.phase = "entry-value";};
            break;
          case "entry-value":
            pending = read(progress.entry, 1);
            accept = value => {progress.value = value; progress.phase = "append";};
            break;
          case "append": {
            if (progress.adder !== undefined) {
              pending = invokeBuiltinClosure(progress.adder, map ? [progress.key, progress.value] : [progress.entry], budget, context, collection);
            } else if (name === "Map") {
              const map = collection as SandboxMap;
              const added = map.entries.has(progress.key) ? 0 : 1;
              budget.allocateCollectionEntries(map.entries.size + added);
              progress.growth = added + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([progress.key, progress.value]));
              map.entries.set(progress.key, progress.value);
            } else {
              const set = collection as SandboxSet;
              const added = set.values.has(progress.entry) ? 0 : 1;
              budget.allocateCollectionEntries(set.values.size + added);
              progress.growth = added + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([progress.entry]));
              set.values.add(progress.entry);
            }
            accept = () => {delete progress.entry; delete progress.key; delete progress.value; progress.phase = "check";};
            break;
          }
          case "check":
            checkData(collection, progress.growth ?? 0);
            delete progress.growth; progress.phase = "next";
            continue;
          case "finish":
            checkData(collection, 0, true);
            return collection;
          case "close-method":
            if (progress.iterator?.kind === "guest") {
              pending = read(progress.iterator.value, "return");
              accept = value => {
                if (value === null || value === undefined) {progress.phase = "throw"; return;}
                if (!isSandboxClosure(value)) throw new TypeError("Iterator return must be callable.");
                progress.closeMethod = value; progress.phase = "close";
              };
            } else {
              pending = iterator!.getOperation !== undefined || iterator!.generator || iterator!.asynchronous ? closeIterator(iterator!, true) : iterator!.return?.();
              accept = () => {progress.phase = "throw";};
            }
            break;
          case "close":
            pending = invokeBuiltinClosure(progress.closeMethod!, [], budget, context, (progress.iterator as Extract<IteratorSnapshot,{kind:"guest"}>).value);
            accept = () => {delete progress.closeMethod; progress.phase = "throw";};
            break;
          case "throw":
            throw originalFailure === undefined ? createCapturedException(progress.failure, context?.stack ?? [], true) : originalFailure.error;
        }
        if (pending instanceof Promise) return pending.then(value => {
          try {accept(value);} catch(error) {return fail(error);}
          return execute();
        }, fail);
        accept(pending);
      } catch(error) {return fail(error);}
    }
  };
  try {
    const result = progress.iterator === undefined ? execute() : restoreSandboxIterator(progress.iterator, budget, context!).then(value => {iterator = value; return execute();});
    if (result instanceof Promise) return result.finally(() => budget.setRetainedValues(retained, undefined));
    budget.setRetainedValues(retained, undefined);
    return result;
  } catch(error) {budget.setRetainedValues(retained, undefined);throw error;}
}
