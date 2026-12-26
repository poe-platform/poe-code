import { isFatalSandboxError, type Budget } from "../budget.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { isCapturedException } from "../exceptions.js";
import {
  acquireSandboxIterator,
  closeIterator,
  getSandboxIterator,
  readIteratorResult,
  type SandboxIterator
} from "../iteration.js";
import { getSandboxDataProperty, getSandboxPropertyDescriptor, getSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { getIntrinsicIdentity } from "../intrinsics.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { installCollectionPrototypes } from "./collection-prototypes.js";
import { createGroupBy } from "./group-by.js";
import { materializeFunctionProperties } from "../object-model.js";
import {
  createSandboxClosure,
  createSandboxMap,
  createSandboxSet,
  isSandboxClosure,
  measureSandboxData,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxMap,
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
      const map = createSandboxMap([]);
      let key: SandboxValue;
      let value: SandboxValue;
      return populateCollection(source, map, {
        name: "Map",
        budget,
        context,
        retainedValues: () => [key, value],
        append: (entry, adder) => {
          if (typeof entry !== "object" || entry === null)
            throw new TypeError("Map constructor requires entry objects.");
          const store = (entryValue: SandboxValue) => {
            value = entryValue;
            if (adder !== undefined)
              return invokeBuiltinClosure(adder, [key, value], budget, context, map).then(() => {
                key = value = undefined;
                return 0;
              });
            const added = map.entries.has(key) ? 0 : 1;
            const growth =
              added +
              (budget.limits.dataSize === undefined ? 0 : measureSandboxData([key, value]));
            budget.allocateCollectionEntries(map.entries.size + added);
            map.entries.set(key, value);
            key = value = undefined;
            return growth;
          };
          const readValue = (entryKey: SandboxValue) => {
            key = entryKey;
            const result =
              context?.getProperty !== undefined
                ? context.getProperty(entry, 1)
                : getSandboxDataProperty(entry, 1, budget);
            return result instanceof Promise ? result.then(store) : store(result);
          };
          const result =
            context?.getProperty !== undefined
              ? context.getProperty(entry, 0)
              : getSandboxDataProperty(entry, 0, budget);
          return result instanceof Promise ? result.then(readValue) : readValue(result);
        }
      });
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
      const set = createSandboxSet([]);
      return populateCollection(source, set, {
        name: "Set",
        budget,
        context,
        append: (value, adder) => {
          if (adder !== undefined)
            return invokeBuiltinClosure(adder, [value], budget, context, set).then(() => 0);
          const added = set.values.has(value) ? 0 : 1;
          const growth =
            added +
            (budget.limits.dataSize === undefined ? 0 : measureSandboxData([value]));
          budget.allocateCollectionEntries(set.values.size + added);
          set.values.add(value);
          return growth;
        }
      });
    },
    name: "Set"
  });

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

function populateCollection<T extends SandboxMap | SandboxSet>(
  source: SandboxValue,
  collection: T,
  {
    name,
    budget,
    context,
    append,
    retainedValues
  }: {
    name: "Map" | "Set";
    budget: Budget;
    context?: SandboxCallContext;
    append: (value: SandboxValue, adder?: SandboxClosure) => number | Promise<number>;
    retainedValues?: () => Iterable<SandboxValue>;
  }
): T | Promise<T> {
  budget.allocateCollectionEntries(0);
  let adder: SandboxClosure | undefined;
  const populate = (iterator: SandboxIterator | undefined): T | Promise<T> => {
    if (iterator === undefined) throw new TypeError(`${name} constructor requires an iterable.`);
    let entry: SandboxValue;
    let failure: unknown;
    const retained = {};
    budget.setRetainedValues(retained, () => [
      source,
      iterator.retainedValue,
      collection,
      adder,
      entry,
      failure,
      ...(retainedValues?.() ?? [])
    ]);
    const checkData = createDataCheckpoint(budget, context);
    const closeOnThrow = (error: unknown): never | Promise<never> => {
      failure = isCapturedException(error) ? error.reason : error;
      const rethrow = (closeError?: unknown): never => {
        if (!isFatalSandboxError(error) && isFatalSandboxError(closeError)) throw closeError;
        throw error;
      };
      if (iterator.getOperation !== undefined)
        return closeIterator(iterator, true).then(() => {
          throw error;
        }, rethrow);
      try {
        const closing = iterator.return?.();
        if (iterator.generator || iterator.asynchronous)
          return Promise.resolve(closing).then(() => {
            throw error;
          }, rethrow);
      } catch (closeError) {
        return rethrow(closeError);
      }
      throw error;
    };
    const consume = (result: IteratorResult<SandboxValue>): boolean | Promise<boolean> => {
      if (typeof result !== "object" || result === null)
        throw new TypeError("Iterator result must be an object.");
      if (result.done) return true;
      entry = result.value;
      try {
        budget.visitNode();
        const growth = append(entry, adder);
        if (growth instanceof Promise)
          return growth
            .then((size) => {
              entry = undefined;
              checkData(collection, size);
              return false;
            })
            .catch(closeOnThrow);
        entry = undefined;
        checkData(collection, growth);
      } catch (error) {
        return closeOnThrow(error);
      }
      return false;
    };
    if (iterator.generator || iterator.asynchronous || context !== undefined || adder !== undefined) {
      return (async () => {
        try {
          checkData(collection, 0, true);
          while (true) {
            const result = await iterator.next();
            if (typeof result !== "object" || result === null)
              throw new TypeError("Iterator result must be an object.");
            if ((await readIteratorResult(iterator, result, "done")).value) break;
            const value = (await readIteratorResult(iterator, result, "value")).value;
            await consume({ done: false, value });
          }
          checkData(collection, 0, true);
          return collection;
        } finally {
          budget.setRetainedValues(retained, undefined);
        }
      })();
    }
    try {
      checkData(collection, 0, true);
      while (!consume(iterator.next() as IteratorResult<SandboxValue>)) {
        /* Synchronous inputs stay synchronous. */
      }
      checkData(collection, 0, true);
      return collection;
    } finally {
      budget.setRetainedValues(retained, undefined);
    }
  };
  const method = name === "Map" ? "set" : "add";
  const start = (candidate: SandboxValue): T | Promise<T> => {
    if (!isSandboxClosure(candidate)) throw new TypeError(`${name} constructor adder must be callable.`);
    if (getIntrinsicIdentity(candidate) !== JSON.stringify([name, "prototype", method])) adder = candidate;
    const iterator = context === undefined
      ? getSandboxIterator(source, budget)
      : acquireSandboxIterator(source, budget, context);
    return iterator instanceof Promise ? iterator.then(populate) : populate(iterator);
  };
  const initialize = (prototype: SandboxValue): T | Promise<T> => {
    if (typeof prototype !== "object" || prototype === null)
      prototype = getFunctionRealmPrototype(context?.newTarget, name, getSandboxPrototype(collection, budget)) as SandboxValue;
    if (typeof prototype === "object" && prototype !== null)
      setSandboxPrototype(collection, prototype, budget);
    if (source === undefined || source === null) return collection;
    const descriptor = getSandboxPropertyDescriptor(collection, method, budget);
    const candidate = context?.getProperty !== undefined
      ? context.getProperty(collection, method)
      : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, collection, context);
    return candidate instanceof Promise ? candidate.then(start) : start(candidate);
  };
  if (context?.newTarget === undefined) return initialize(undefined);
  const prototype = context.getProperty !== undefined
    ? context.getProperty(context.newTarget, "prototype")
    : getSandboxDataProperty(context.newTarget, "prototype", budget);
  return prototype instanceof Promise ? prototype.then(initialize) : initialize(prototype);
}
