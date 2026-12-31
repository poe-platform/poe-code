import {reflectionKey, reflectionMethods, reflectionPaths, type ReflectionOperation} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {createNativeStringFrame, nativeStringMethods} from "../native-string-frame.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget, type CompileOwner } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { guestProxyStates } from "../guest-proxy.js";
import { sandboxIsArray } from "../guest-proxy-array.js";
import { sandboxIsExtensible, sandboxPreventExtensions } from "../guest-proxy-extensibility.js";
import { sandboxGetPrototypeOf, sandboxSetPrototypeOf } from "../guest-proxy-prototype.js";
import { sandboxGetOwnPropertyDescriptor } from "../guest-proxy-descriptor.js";
import { sandboxHasProperty } from "../guest-proxy-has.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { sandboxDeleteProperty } from "../guest-proxy-delete.js";
import { sandboxOwnKeys } from "../guest-proxy-own-keys.js";
import { setGuestProxyIntegrity, testGuestProxyIntegrity } from "../guest-proxy-integrity.js";
import { defineGuestProxyProperty } from "../guest-proxy-define.js";
import { getGeneratorProperties } from "../generator-properties.js";
import { accessorAdapter, accessorClosure, readPropertyDescriptor } from "../accessors.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { restoreSandboxArrayIterator } from "../array-iterator.js";
import { nextArrayIterator } from "../methods/array-iterator.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { retainValues, runResources } from "../resources.js";
import { createCapturedException, createThrowCompletion, isCapturedException } from "../exceptions.js";
import { isFatalHostError } from "../host-call.js";
import { isSandboxDate } from "../date.js";
import { createSandboxBox } from "../boxed.js";
import { createObjectGlobal, hasOwnSandboxProperty } from "./object.js";
import { isGuestHostObject } from "../host-capabilities.js";
import { isNumericTypedArray, isTypedArrayIndex, typedArrayStorage } from "../typed-array.js";
import { budgetedBigInt } from "./bigint.js";
import { setSandboxProperty } from "../interpreter.js";
import { acquireSandboxIterator, closeIterator, getSandboxIterator, getSandboxIteratorFromMethod, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import { createGroupBy } from "./group-by.js";
import { createNumericParsers } from "./numeric-parsers.js";
import { createPrimitiveConstructor } from "./primitives.js";
import { arrayMethodLengths, arrayMethodNames, callArrayMethod } from "../methods/array.js";
import {
  createIntrinsicArray,
  createIntrinsicObject,
  getSandboxDataProperty,
  getSandboxPropertyDescriptor,
  getBoxedPrototype,
  createOrdinaryObject,
  getSandboxPrototype,
  installArrayPrototype,
  markDescriptorObject,
  materializeFunctionProperties,
  registerIntrinsicObject,
  registerIntrinsicFunction,
  setSandboxPrototype
} from "../object-model.js";
import {
  allocateProducedSandboxValue,
  createSandboxClosure,
  defineOwnDataProperty,
  isSandboxClosure,
  isSandboxGenerator,
  isSandboxMap,
  isSandboxPromise,
  getPromiseProperties,
  isSandboxRegex,
  getRegexProperties,
  getCollectionProperties,
  isSandboxSet,
  measureSandboxData,
  ownEnumerableSandboxKeys as getOwnEnumerableKeys,
  ownSandboxSymbolKeys,
  ownEnumerableSandboxEntries as getDirectEntries,
  type SandboxArray,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxPrimitive,
  type SandboxValue
} from "../values.js";

export type ObjectArrayGlobals = {
  Object: SandboxClosure;
  Array: SandboxClosure;
  String: SandboxClosure;
  Number: SandboxClosure;
  Boolean: SandboxClosure;
};

export function createObjectArrayGlobals(options: {
  budget: Budget;
  compileOwner?: CompileOwner;
  numericParsers?: ReturnType<typeof createNumericParsers>;
}): ObjectArrayGlobals {
  return {
    Object: createObjectGlobal(
      {
        keys: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return typeof value === "object" && value !== null && guestProxyStates.has(value)
              ? getOwnEnumerableProperties(value, "key", budget, context).then(keys =>
                  allocateReflectionResult(keys, budget))
              : allocateReflectionResult(getOwnEnumerableKeys(value), budget);
          },
          name: "keys",
          length: 1
        }),
        values: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return context === undefined && !(typeof value === "object" && value !== null && guestProxyStates.has(value))
              ? allocateReflectionResult(
                  getDirectEntries(value).map(([, entry]) => entry),
                  budget
                )
              : getOwnEnumerableProperties(value, "value", budget, context).then((values) =>
                  allocateReflectionResult(values, budget)
                );
          },
          name: "values",
          length: 1
        }),
        entries: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return context === undefined && !(typeof value === "object" && value !== null && guestProxyStates.has(value))
              ? allocateReflectionResult(getDirectEntries(value), budget, true)
              : getOwnEnumerableProperties(value, "key+value", budget, context).then((entries) =>
                  allocateReflectionResult(entries, budget, true)
                );
          },
          name: "entries",
          length: 1
        }),
        hasOwn: createSandboxClosure({
          sandbox: true,
          call: ([value, key], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (value === null || value === undefined)
              throw new TypeError("Cannot convert undefined or null to object.");
            const name = reflectionKey(key, budget, context);
            const finish = (property: PropertyKey) => {
              if (typeof value === "object" && guestProxyStates.has(value))
                return Promise.resolve(sandboxGetOwnPropertyDescriptor(value, property, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined))
                  .then(descriptor => descriptor !== undefined);
              return hasOwnSandboxProperty(value, property, false);
            };
            return typeof name === "string" || typeof name === "symbol"
              ? finish(name)
              : name.then(finish);
          },
          name: "hasOwn",
          length: 2
        }),
        getOwnPropertyDescriptor: createSandboxClosure({
          sandbox: true,
          call: async ([value, key], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            const properties = reflectionProperties(value);
            const property = await reflectionKey(key, budget, context);
            const descriptor = typeof value === "object" && value !== null && guestProxyStates.has(value)
              ? await sandboxGetOwnPropertyDescriptor(value, property, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)
              : Object.getOwnPropertyDescriptor(properties, property);
            if (descriptor === undefined) return undefined;
            return allocateProducedSandboxValue(
              exposePropertyDescriptor(descriptor, budget),
              budget
            );
          },
          name: "getOwnPropertyDescriptor",
          length: 2
        }),
        getOwnPropertyDescriptors: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            const frame=context?.reflectionFrame;
            const state=(frame===undefined?{}:frame.state ??= {}) as {descriptors?:SandboxObject;keys?:Array<string|symbol>;index?:number;property?:PropertyOperationState};
            const descriptors=state.descriptors ??= Object.create(null) as SandboxObject;
            const prototype=getSandboxPrototype(descriptors,budget);
            if(prototype!==null)setSandboxPrototype(descriptors,prototype,budget);
            const properties=reflectionProperties(value);
            if(typeof value==="object" && value!==null && guestProxyStates.has(value))return (async()=>{
              const release=retainValues(budget,()=>[value,descriptors,state.keys,state.property]);
              try {
                state.keys ??= await sandboxOwnKeys(value,budget,context,frame?.property as PropertyOperationState|undefined);
                if(state.index===undefined){state.index=0;if(frame!==undefined)frame.property={phase:"init"};}
                for(;state.index<state.keys.length;state.index++) {
                  if(state.property===undefined)budget.visitNode();
                  const key=state.keys[state.index];
                  const descriptor=await sandboxGetOwnPropertyDescriptor(value,key,budget,context,state.property ??= {phase:"init"});
                  delete state.property;
                  if(descriptor!==undefined)defineOwnDataProperty(descriptors,key,exposePropertyDescriptor(descriptor,budget));
                }
                return allocateProducedSandboxValue(descriptors,budget);
              }finally{release();}
            })();
            for(const key of [...Object.getOwnPropertyNames(properties),...ownSandboxSymbolKeys(value)])
              defineOwnDataProperty(descriptors,key,exposePropertyDescriptor(Object.getOwnPropertyDescriptor(properties,key)!,budget));
            return allocateProducedSandboxValue(descriptors,budget);
          },name:"getOwnPropertyDescriptors",length:1
        }),
        getOwnPropertyNames: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (typeof value === "object" && value !== null && guestProxyStates.has(value))
              return Promise.resolve(sandboxOwnKeys(value, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)).then(keys =>
                allocateReflectionResult(keys.filter(key => typeof key === "string"), budget));
            return allocateReflectionResult(Object.getOwnPropertyNames(reflectionProperties(value)), budget);
          },
          name: "getOwnPropertyNames",
          length: 1
        }),
        getOwnPropertySymbols: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (typeof value === "object" && value !== null && guestProxyStates.has(value))
              return Promise.resolve(sandboxOwnKeys(value, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)).then(keys =>
                allocateReflectionResult(keys.filter(key => typeof key === "symbol"), budget));
            return allocateReflectionResult(ownSandboxSymbolKeys(value), budget);
          },
          name: "getOwnPropertySymbols",
          length: 1
        }),
        defineProperty: createSandboxClosure({
          sandbox: true,
          call: async ([value, key, descriptor], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            objectProperties(value, true);
            const property = await reflectionKey(key, budget, context);
            const frame = context?.reflectionFrame;
            await defineDataProperty(
              value,
              property,
              await propertyDescriptor(descriptor, budget, context, frame === undefined ? undefined : (frame.state ??= {phase:"has"}) as PropertyOperationState),
              budget,
              context, true, frame?.property as PropertyOperationState | undefined
            );
            return value;
          },
          name: "defineProperty",
          length: 3
        }),
        defineProperties: createSandboxClosure({
          sandbox: true,
          call: async ([value, descriptors], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            await definePropertiesFromObject(value, descriptors, budget, context);
            return value;
          },
          name: "defineProperties",
          length: 2
        }),
        getPrototypeOf: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (isGuestHostObject(value)) return getSandboxPrototype(value, budget) as SandboxValue;
            if (typeof value === "object" && value !== null && guestProxyStates.has(value))
              return sandboxGetPrototypeOf(value, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined);
            if (isSandboxMap(value) || isSandboxSet(value))
              return getSandboxPrototype(value, budget) as SandboxValue;
            if (value !== null && value !== undefined && typeof value !== "object")
              value = createSandboxBox(value);
            objectProperties(value);
            return getSandboxPrototype(value as object, budget) as SandboxValue;
          },
          name: "getPrototypeOf",
          length: 1
        }),
        setPrototypeOf: createSandboxClosure({
          sandbox: true,
          call: ([value, prototype], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (value === null || value === undefined)
              throw new TypeError("Cannot set the prototype of null or undefined.");
            if (prototype !== null && typeof prototype !== "object")
              throw new TypeError("Prototype must be an object or null.");
            if (typeof value !== "object") return value;
            if (guestProxyStates.has(value)) {
              return Promise.resolve(sandboxSetPrototypeOf(value, prototype, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)).then(success => {
                if (!success) throw new TypeError("Proxy refused setPrototypeOf.");
                return value;
              });
            }
            objectProperties(value, true);
            if (prototype !== null) objectProperties(prototype);
            const progress = context?.reflectionFrame?.property as PropertyOperationState | undefined;
            setSandboxPrototype(value as object, prototype as object | null, budget, true, progress === undefined ? undefined : progress.lookup ??= {});
            return value;
          },
          name: "setPrototypeOf",
          length: 2
        }),
        create: createSandboxClosure({
          sandbox: true,
          call: async ([prototype, descriptors], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (prototype !== null) objectProperties(prototype);
            const value = (context?.reflectionFrame?.state as {target: SandboxValue} | undefined)?.target
              ?? createOrdinaryObject(prototype as object | null, createIntrinsicObject());
            if (descriptors !== undefined) {
              await definePropertiesFromObject(value, descriptors, budget, context);
            }
            return allocateProducedSandboxValue(value, budget);
          },
          name: "create",
          length: 2
        }),
        is: createSandboxClosure({
          sandbox: true,
          call: ([left, right]) => Reflect.apply(Object.is, Object, [left, right]),
          name: "is",
          length: 2
        }),
        groupBy: createGroupBy(options.budget, "property"),
        fromEntries: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (context !== undefined) return objectFromSandboxEntries(value, budget, context);
            const iterator = getSandboxIterator(value, budget, context);
            if (iterator === undefined) {
              throw new TypeError("Object.fromEntries requires an iterable.");
            }
            if (context === undefined && !iterator.generator && !iterator.asynchronous) {
              // The direct host adapter preserves synchronous results and native hooks.
              const object = allocateProducedSandboxValue(
                Object.setPrototypeOf(
                  Reflect.apply(Object.fromEntries, Object, [
                    { [Symbol.iterator]: () => iterator }
                  ]),
                  null
                ),
                budget
              );
              const prototype = getSandboxPrototype(object as object, budget);
              if (prototype !== null) setSandboxPrototype(object as object, prototype, budget);
              return object;
            }
            return objectFromSandboxEntries(value, budget, context, iterator);
          },
          name: "fromEntries",
          length: 1
        }),
        preventExtensions: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (typeof value === "object" && value !== null && (guestProxyStates.has(value) || isNumericTypedArray(value))) {
              return Promise.resolve(sandboxPreventExtensions(value, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)).then(success => {
                if (!success) throw new TypeError("Proxy refused preventExtensions.");
                return value;
              });
            }
            if (isGuestHostObject(value))
              throw new TypeError("Live host objects cannot be made non-extensible.");
            Object.preventExtensions(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
            return value;
          },
          name: "preventExtensions",
          length: 1
        }),
        isExtensible: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return typeof value === "object" && value !== null && guestProxyStates.has(value)
              ? sandboxIsExtensible(value, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined) :
            Object.isExtensible(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
          },
          name: "isExtensible",
          length: 1
        }),
        seal: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (typeof value === "object" && value !== null && (guestProxyStates.has(value) || isNumericTypedArray(value)))
              return setGuestProxyIntegrity(value, "sealed", budget, context);
            if (isGuestHostObject(value))
              throw new TypeError("Live host objects cannot be sealed.");
            Object.seal(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
            return value;
          },
          name: "seal",
          length: 1
        }),
        isSealed: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return typeof value === "object" && value !== null && (guestProxyStates.has(value) || isNumericTypedArray(value))
              ? testGuestProxyIntegrity(value, "sealed", budget, context) :
            Object.isSealed(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
          },
          name: "isSealed",
          length: 1
        }),
        freeze: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            if (typeof value === "object" && value !== null && (guestProxyStates.has(value) || isNumericTypedArray(value)))
              return setGuestProxyIntegrity(value, "frozen", budget, context);
            if (isGuestHostObject(value))
              throw new TypeError("Live host objects cannot be frozen.");
            if (typeof value === "object" && value !== null) {
            Object.freeze(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
            }

            return value;
          },
          name: "freeze",
          length: 1
        }),
        isFrozen: createSandboxClosure({
          sandbox: true,
          call: ([value], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return typeof value === "object" && value !== null && (guestProxyStates.has(value) || isNumericTypedArray(value))
              ? testGuestProxyIntegrity(value, "frozen", budget, context) :
            Object.isFrozen(isSandboxGenerator(value) ? getGeneratorProperties(value) : isSandboxPromise(value) ? getPromiseProperties(value) : isSandboxClosure(value) ? materializeFunctionProperties(value) : isSandboxRegex(value) ? getRegexProperties(value) : isSandboxMap(value) || isSandboxSet(value) ? getCollectionProperties(value) : value);
          },
          name: "isFrozen",
          length: 1
        }),
        assign: createSandboxClosure({
          sandbox: true,
          call: ([target, ...sources], context) => {
            const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
            return assignSandboxValues(target, sources, budget, context);
          },
          name: "assign",
          length: 2
        })
      },
      options.budget
    ),
    Array: createArrayGlobal(options.budget),
    String: createPrimitiveConstructor(
      {
        call: (args, context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          const frame = context?.reflectionFrame;
          const state = (frame?.state ?? {phase: "value"}) as {phase: "value" | "admit"; value?: string};
          if (frame !== undefined) frame.state = state;
          const admit = () => {
            try {return budget.allocateString(state.value!);}
            catch (error) {
              if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
              throw error;
            }
          };
          if (state.phase === "admit") return admit();
          const value = args.length === 0 ? "" : args[0];
          const converted = (primitive: SandboxPrimitive) => {
            if (typeof primitive === "symbol" && typeof value !== "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            state.value = String(primitive);
            if (frame !== undefined) delete frame.conversion;
            state.phase = "admit";
            return admit();
          };
          if (typeof value === "function") throw new TypeError("Expected a sandbox value.");
          return value !== null && typeof value === "object"
            ? objectToPrimitive(value, budget, context, new Set(), "string", false,
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(converted)
            : converted(value);
        },
        name: "String",
        properties: {
          raw: createSandboxClosure({
            sandbox: true,
            call: (args, context) => {
              const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
              return stringRaw(args, budget, context);
            },
            name: "raw",
            length: 1
          }),
          fromCharCode: createSandboxClosure({
            sandbox: true,
            call: (args, context) => {
              const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
              return stringFromCodes(args, String.fromCharCode, budget, context);
            },
            name: "fromCharCode",
            length: 1
          }),
          fromCodePoint: createSandboxClosure({
            sandbox: true,
            call: (args, context) => {
              const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
              return stringFromCodes(args, String.fromCodePoint, budget, context);
            },
            name: "fromCodePoint",
            length: 1
          })
        }
      },
      options.budget
    ),
    Number: createPrimitiveConstructor(
      {
        call: (args, context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          const frame = context?.reflectionFrame;
          if (frame !== undefined) frame.state ??= {phase: "value"};
          return sandboxNumber(args.length === 0 ? 0 : args[0], budget, context, true,
            frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        },
        name: "Number",
        properties: {
          isFinite: createSandboxClosure({
            guest: true,
            sandbox: true,
            call: ([value]) => typeof value === "number" && Number.isFinite(value),
            name: "isFinite",
            length: 1
          }),
          isNaN: createSandboxClosure({
            guest: true,
            sandbox: true,
            call: ([value]) => typeof value === "number" && Number.isNaN(value),
            name: "isNaN",
            length: 1
          }),
          isInteger: createSandboxClosure({
            guest: true,
            sandbox: true,
            call: ([value]) => typeof value === "number" && Number.isInteger(value),
            name: "isInteger",
            length: 1
          }),
          ...(options.numericParsers ?? createNumericParsers(options.budget)),
          isSafeInteger: createSandboxClosure({
            guest: true,
            sandbox: true,
            call: ([value]) => typeof value === "number" && Number.isSafeInteger(value),
            name: "isSafeInteger",
            length: 1
          }),
          MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
          MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
          EPSILON: Number.EPSILON,
          MAX_VALUE: Number.MAX_VALUE,
          MIN_VALUE: Number.MIN_VALUE,
          NaN: Number.NaN,
          NEGATIVE_INFINITY: Number.NEGATIVE_INFINITY,
          POSITIVE_INFINITY: Number.POSITIVE_INFINITY
        }
      },
      options.budget
    ),
    Boolean: createPrimitiveConstructor(
      {
        call: ([value]) => Boolean(value),
        name: "Boolean"
      },
      options.budget
    )
  };
}

function createArrayGlobal(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicArray();
  const objectToString = Object.getOwnPropertyDescriptor(getSandboxPrototype(Object.create(null), realmBudget)!, "toString")!.value as SandboxClosure;
  const create = (args: readonly SandboxValue[], context?: SandboxCallContext): SandboxValue | Promise<SandboxValue> => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    const target = context?.newTarget, frame = context?.reflectionFrame;
    const initial = {phase: "prototype"};
    const state = (frame === undefined ? initial : frame.state ??= initial) as {
      phase: string; prototype?: SandboxValue; result?: SandboxArray;
      property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
    };
    const release = retainValues(budget, () => [target, ...args, state as unknown as SandboxValue]);
    const finish = (): SandboxArray => {
      if (state.phase === "allocate") {
        try {state.result = createArrayFromConstructorArgs(args, budget);}
        catch (error) {
          if (isFatalSandboxError(error) && (error.budget === "arrayLength" || error.budget === "dataSize")) resumableBudgetErrors.add(error);
          throw error;
        }
        state.phase = "install";
      }
      setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
      return state.result!;
    };
    const select = (parent: SandboxValue): SandboxArray => {
      state.prototype = typeof parent === "object" && parent !== null ? parent : getFunctionRealmPrototype(target, "Array", prototype);
      delete state.property;
      state.phase = "allocate";
      return finish();
    };
    try {
      let result: SandboxValue | Promise<SandboxValue>;
      if (state.phase !== "prototype") result = finish();
      else if (target === undefined || target === constructor) result = select(prototype);
      else {
        const parent = context?.getProperty === undefined ? readPropertyDescriptor(
          getSandboxPropertyDescriptor(target, "prototype", budget) ?? {value: undefined}, target, context)
          : context.getProperty(target, "prototype", context.sourceReference, state.property ??= {phase: "init"});
        result = parent instanceof Promise ? parent.then(select) : select(parent);
      }
      if (result instanceof Promise) return result.finally(release);
      release();
      return result;
    } catch (error) {release(); throw error;}
  };
  const constructor = createSandboxClosure({guest: true, sandbox: true, call: create, construct: create, name: "Array", length: 1});
  reflectionMethods.set(constructor, "Array.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false });
  Object.defineProperty(properties, Symbol.species, {
    get: accessorAdapter(createSandboxClosure({ guest: true, sandbox: true,
      name: "get [Symbol.species]", length: 0, call: (_args, context) => context?.thisValue
    }), "get"), configurable: true
  });
  Object.defineProperty(prototype, "constructor", { value: constructor, writable: true, configurable: true });
  const iteratorPrototype: SandboxObject = createIntrinsicObject();
  const iterablePrototype: SandboxObject = createIntrinsicObject();
  Object.defineProperty(iterablePrototype, Symbol.iterator, { value: createSandboxClosure({
    guest: true, sandbox: true, name: "[Symbol.iterator]", length: 0,
    call: (_args, context) => context?.thisValue
  }), writable: true, configurable: true });
  const iteratorTagGetter = createSandboxClosure({ guest: true, sandbox: true,
    name: "get [Symbol.toStringTag]", length: 0, call: () => "Iterator" });
  const iteratorTagSetter = createSandboxClosure({ guest: true, sandbox: true,
    name: "set [Symbol.toStringTag]", length: 1, call: async ([value], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      if (receiver === iterablePrototype || receiver === null || typeof receiver !== "object")
        throw new TypeError("Iterator tag setter requires a distinct object receiver.");
      const descriptor = await sandboxGetOwnPropertyDescriptor(receiver, Symbol.toStringTag, budget, context);
      if (descriptor === undefined) await defineDataProperty(receiver, Symbol.toStringTag, {
        value, writable: true, enumerable: true, configurable: true
      }, budget, context);
      else await setSandboxProperty(receiver, Symbol.toStringTag, value, budget, true, context);
      createDataCheckpoint(budget, context)(receiver, 0, true);
      return undefined;
    }
  });
  Object.defineProperty(iterablePrototype, Symbol.toStringTag, {
    get: accessorAdapter(iteratorTagGetter, "get"), set: accessorAdapter(iteratorTagSetter, "set"), configurable: true
  });
  setSandboxPrototype(iterablePrototype, getSandboxPrototype(Object.create(null), realmBudget));
  setSandboxPrototype(iteratorPrototype, iterablePrototype);
  Object.defineProperties(iteratorPrototype, {
    next: { value: createSandboxClosure({ guest: true, sandbox: true, name: "next", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return nextArrayIterator(context?.thisValue, budget, context);
      }
    }), writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Array Iterator", configurable: true }
  });
  registerBuiltinIdentities(realmBudget, { "%ArrayIteratorPrototype%": iteratorPrototype, "%IteratorPrototype%": iterablePrototype });
  reflectionMethods.set(iteratorPrototype.next as SandboxClosure, "ArrayIterator.next");
  registerIntrinsicFunction(realmBudget, iterablePrototype[Symbol.iterator] as SandboxClosure);
  registerIntrinsicFunction(realmBudget, iteratorTagGetter);
  registerIntrinsicFunction(realmBudget, iteratorTagSetter);
  registerIntrinsicObject(realmBudget, iterablePrototype);
  registerIntrinsicObject(realmBudget, iteratorPrototype);
  for (const method of ["keys", "values", "entries"] as const) {
    const closure = createSandboxClosure({ guest: true, sandbox: true, name: method, length: 0,
      call: (_args, context) => {
        const receiver = context?.thisValue;
        if (receiver === null || receiver === undefined) throw new TypeError("Array iterator method requires a receiver.");
        const source = typeof receiver === "object" ? receiver : createSandboxBox(receiver);
        return restoreSandboxArrayIterator({source, index: 0, method}, createOrdinaryObject(iteratorPrototype));
      }
    });
    Object.defineProperty(prototype, method, { value: closure, writable: true, configurable: true });
    if (method === "values") Object.defineProperty(prototype, Symbol.iterator, { value: closure, writable: true, configurable: true });
  }
  for (const name of arrayMethodNames) {
    const method = createSandboxClosure({
      guest: true, sandbox: true, name,
      length: arrayMethodLengths[name],
      call: (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return callArrayMethod(context?.thisValue, name, args, {
          budget, context,
          hasProperty: (value, key, progress) => sandboxHasProperty(value, key, budget, context, progress),
          deleteProperty: (value, key, progress) => sandboxDeleteProperty(value, String(key), budget, context, progress),
          setProperty: (value, key, entry, progress) => setSandboxProperty(value, key, entry, budget, true, context, true, progress),
          callClosure: (closure, values, _stack, receiver) => invokeBuiltinClosure(closure, values, budget, context, receiver)
        }, context?.stack ?? []);
      }
    });
    if (name === "join") nativeStringMethods.set(method, "array-join");
    const operation = `Array.${name}`;
    if (Object.hasOwn(reflectionPaths, operation)) reflectionMethods.set(method, operation as ReflectionOperation);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
  }
  Object.defineProperty(prototype, "toString", {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "toString", length: 0,
      call: async (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const state = context?.nativeStringFrame ?? createNativeStringFrame("array-to-string", context?.thisValue);
        if (state.phase === "init") {
          const receiver = state.receiver;
          if (receiver === null || receiver === undefined) throw new TypeError("Array toString requires a receiver.");
          state.receiver = typeof receiver === "object" ? receiver : createSandboxBox(receiver);
          state.phase = "method";
        }
        if (state.phase === "method") {
          state.value = context?.getProperty === undefined ? getSandboxDataProperty(state.receiver, "join", budget)
            : await context.getProperty(state.receiver, "join");
          if (!isSandboxClosure(state.value)) state.value = objectToString;
          state.phase = "invoke";
        }
        return invokeBuiltinClosure(state.value as SandboxClosure, [], budget, context, state.receiver);
      }
    }), writable: true, configurable: true
  });
  nativeStringMethods.set(Object.getOwnPropertyDescriptor(prototype, "toString")!.value, "array-to-string");
  const unscopables = createIntrinsicObject();
  for (const name of ["at", "copyWithin", "entries", "fill", "find", "findIndex",
    "findLast", "findLastIndex", "flat", "flatMap", "includes", "keys",
    "toReversed", "toSorted", "toSpliced", "values"]) unscopables[name] = true;
  setSandboxPrototype(unscopables, null);
  registerIntrinsicObject(realmBudget, unscopables);
  Object.defineProperty(prototype, Symbol.unscopables, { value: unscopables, configurable: true });
  const statics = {
    isArray: createSandboxClosure({ sandbox: true, name: "isArray", length: 1, call: ([value], executionContext) => {
      const budget = realmBudget.forExecution(executionContext?.execution?.budget ?? realmBudget);
      return sandboxIsArray(value, budget);
    } }),
    from: createSandboxClosure({ sandbox: true, name: "from", length: 1, call: (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return arrayFromSandboxValues(args, budget, context);
    } }),
    // Installed after the remaining realm intrinsics are available.
    fromAsync: undefined,
    of: createSandboxClosure({ guest: true, sandbox: true, name: "of", length: 0,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = context?.thisValue, frame = context?.reflectionFrame;
        const initial = {phase: "construct", index: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; index: number; result?: SandboxValue; property?: PropertyOperationState;
        };
        const release = retainValues(budget, () => [...args, target, state as unknown as SandboxValue]);
        const checkData = createDataCheckpoint(budget, context);
        try {
          for (;;) {
            switch (state.phase) {
              case "construct":
                state.result = isSandboxClosure(target) && target.construct !== undefined
                  ? await invokeBuiltinClosure(target, [args.length], budget, context, undefined, true)
                  : createArrayFromConstructorArgs([args.length], budget);
                state.phase = "step";
                checkData(state.result, 0, true);
                break;
              case "step":
                if (state.index === args.length) {state.phase = "length"; break;}
                budget.visitNode();
                if (Array.isArray(state.result)) budget.allocateArrayLength(state.index + 1);
                state.phase = "define";
                break;
              case "define": {
                const result = state.result;
                if (isNumericTypedArray(result) || typeof result === "object" && result !== null && guestProxyStates.has(result))
                  await defineDataProperty(result, String(state.index), {
                    value: args[state.index], writable: true, enumerable: true, configurable: true
                  }, budget, context, true, state.property ??= {phase: "init"});
                else defineOwnDataProperty(objectProperties(result, true), String(state.index), args[state.index]);
                delete state.property;
                state.phase = "check";
                break;
              }
              case "check":
                checkData(state.result, 0, true);
                state.index++;
                state.phase = "step";
                break;
              case "length":
                await setSandboxProperty(state.result, "length", args.length, budget, true, context, true,
                  Array.isArray(state.result) ? undefined : state.property ??= {phase: "init"});
                delete state.property;
                state.phase = "finish";
                break;
              case "finish":
                checkData(state.result, 0, true);
                return allocateProducedSandboxValue(state.result, budget);
              default: throw new TypeError("Invalid Array.of phase.");
            }
          }
        } finally {release();}
      }
    })
  };
  reflectionMethods.set(statics.from, "Array.from");
  reflectionMethods.set(statics.of, "Array.of");
  for (const [name, value] of Object.entries(statics))
    Object.defineProperty(properties, name, { value, writable: true, configurable: true });
  installArrayPrototype(realmBudget, prototype, constructor);
  return constructor;
}

async function objectFromSandboxEntries(
  items: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  iterator?: SandboxIterator
): Promise<SandboxValue> {
  const frame = context?.reflectionFrame;
  const initial = {phase: "init"};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: string; object?: SandboxObject; entry?: SandboxValue; key?: SandboxValue; value?: SandboxValue;
    iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; property?: PropertyOperationState;
    conversion?: PrimitiveConversionState; growth?: number; failure?: SandboxValue; closeMethod?: SandboxClosure;
  };
  const callerContext: SandboxCallContext = {
    ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
    getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
  };
  const bridge: SandboxCallContext = {
    ...callerContext,
    getProperty: async (value, key, source, progress) => {
      const result = await callerContext.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: callerContext.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
  };
  let originalFailure: {error: unknown} | undefined;
  const release = retainValues(budget, () => [items, iterator?.retainedValue, state.object, state.entry, state.key, state.value,
    state.failure, state.closeMethod, state.property as SandboxValue, state.conversion as unknown as SandboxValue,
    state.acquisition as unknown as SandboxValue]);
  const checkData = createDataCheckpoint(budget, bridge);
  try {
    if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
    for (;;) {
      try {
        switch (state.phase) {
          case "init": {
            const object = Object.create(null) as SandboxObject;
            const prototype = getSandboxPrototype(object, budget);
            if (prototype !== null) setSandboxPrototype(object, prototype, budget);
            state.object = object;
            if (iterator !== undefined) state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
            state.phase = iterator === undefined ? "acquire" : "step";
            checkData(state.object, 0, true);
            break;
          }
          case "acquire":
            iterator = await acquireSandboxIterator(items, budget, bridge, false, undefined, state.acquisition ??= {});
            if (iterator === undefined) throw new TypeError("Object.fromEntries requires an iterable.");
            state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
            delete state.acquisition;
            state.phase = "step";
            break;
          case "step":
            budget.visitNode();
            state.phase = "next";
            break;
          case "next": {
            const result = await iterator!.next();
            if (typeof result !== "object" || result === null) throw new TypeError("Iterator result must be an object.");
            state.entry = result as unknown as SandboxValue;
            state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
            state.phase = "done";
            break;
          }
          case "done": {
            const done = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
            delete state.property;
            if (done) {delete state.entry; delete state.iterator; state.phase = "finish";}
            else state.phase = "value";
            break;
          }
          case "value":
            state.entry = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
            delete state.property;
            state.phase = "key";
            break;
          case "key":
            if (typeof state.entry !== "object" || state.entry === null) throw new TypeError("Object.fromEntries requires entry objects.");
            state.key = await bridge.getProperty!(state.entry, 0);
            state.phase = "entry-value";
            break;
          case "entry-value":
            state.value = await bridge.getProperty!(state.entry, 1);
            state.phase = "convert";
            break;
          case "convert":
            if (typeof state.key === "string" || typeof state.key === "symbol") {state.phase = "define"; break;}
            if (state.key !== null && typeof state.key === "object")
              state.key = await objectToPrimitive(state.key, budget, bridge, new Set(), "string", false,
                state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            delete state.conversion;
            state.phase = "key-admit";
            break;
          case "key-admit":
            state.key = typeof state.key === "symbol" ? state.key : await sandboxString(state.key, budget, bridge);
            state.phase = "define";
            break;
          case "define": {
            const key = state.key as string | symbol;
            budget.visitNode();
            state.growth = (typeof key === "symbol" ? key.description?.length ?? 0 : key.length) + 1
              + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.value]));
            defineOwnDataProperty(state.object!, key, state.value);
            delete state.entry; delete state.key; delete state.value;
            state.phase = "check";
            break;
          }
          case "check":
            checkData(state.object, state.growth);
            delete state.growth;
            state.phase = "step";
            break;
          case "finish":
            checkData(state.object, 0, true);
            return allocateProducedSandboxValue(state.object!, budget);
          case "close-method":
            if (state.iterator?.kind === "guest") {
              const method = await bridge.getProperty!(state.iterator.value, "return");
              if (method === null || method === undefined) state.phase = "throw";
              else {
                if (!isSandboxClosure(method)) throw new TypeError("Iterator return must be callable.");
                state.closeMethod = method;
                state.phase = "close";
              }
            } else {await closeIterator(iterator!, true); state.phase = "throw";}
            break;
          case "close":
            await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, (state.iterator as Extract<IteratorSnapshot, {kind: "guest"}>).value);
            delete state.closeMethod;
            state.phase = "throw";
            break;
          case "throw":
            throw originalFailure === undefined ? createCapturedException(state.failure, context?.stack ?? [], true) : originalFailure.error;
          default: throw new TypeError("Invalid Object.fromEntries phase.");
        }
      } catch (caught) {
        const error = isCapturedException(caught) && (isFatalSandboxError(caught.reason) || isFatalHostError(caught.reason)) ? caught.reason : caught;
        if (frame !== undefined && state.phase === "key-admit" && isFatalSandboxError(error) && error.budget === "stringLength") {
          resumableBudgetErrors.add(error);
          throw error;
        }
        if (state.phase === "throw" || frame !== undefined && isFatalSandboxError(error) && error.budget === "steps") throw error;
        if (state.phase === "close-method" || state.phase === "close") {
          if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
          delete state.property; delete state.closeMethod;
          state.phase = "throw";
          continue;
        }
        if (iterator === undefined || !["step", "key", "entry-value", "convert", "key-admit", "define", "check"].includes(state.phase)) throw error;
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          try {await closeIterator(iterator, true);} catch { /* Preserve the original fatal error. */ }
          throw error;
        }
        originalFailure = {error};
        state.failure = createThrowCompletion(error, budget, context?.stack ?? []).value;
        delete state.property; delete state.entry; delete state.key; delete state.value; delete state.conversion; delete state.growth;
        state.phase = "close-method";
      }
    }
  } finally {release();}
}

function assignSandboxValues(
  target: SandboxValue,
  sources: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  if (target === null || target === undefined) {
    throw new TypeError("Object.assign(target, ...sources) requires a non-null target.");
  }

  const frame = context?.reflectionFrame;
  if (frame?.state !== undefined) target = (frame.state as {target: SandboxValue}).target;
  if (typeof target !== "object") {
    target = createSandboxBox(target);
    budget.chargeDataUsage(measureSandboxData([target]));
  }

  if (!isGuestHostObject(target)) objectProperties(target, true);

  if (context === undefined && ![target, ...sources].some(value =>
    typeof value === "object" && value !== null && guestProxyStates.has(value))) {
    for (const source of sources) {
      if (source === null || source === undefined) continue;
      const properties = isGuestHostObject(source) ? undefined : reflectionProperties(source);
      const keys = properties === undefined ? getOwnEnumerableKeys(source, true)
        : [...Object.getOwnPropertyNames(properties), ...ownSandboxSymbolKeys(source)];
      for (const key of keys) {
        if (!hasOwnSandboxProperty(source, key, true)) continue;
        const value = properties === undefined ? getSandboxDataProperty(source, key, budget)
          : Reflect.get(properties, key, source) as SandboxValue;
        setSandboxProperty(target, key, value, budget);
      }
    }
    return target;
  }
  return (async () => {
    const initial = {target, phase: "source", sourceIndex: 0, index: 0, keys: [], value: undefined};
    const state = (frame === undefined ? initial : frame.state ??= initial) as {
      target: SandboxValue; phase: "source" | "descriptor" | "value" | "set";
      sourceIndex: number; index: number; keys: PropertyKey[]; value: SandboxValue; property?: PropertyOperationState;
    };
    const release = retainValues(budget, () => [target, ...sources, state.keys, state.value, state.property]);
    try {
      for (; state.sourceIndex < sources.length; state.sourceIndex++) {
        const source = sources[state.sourceIndex];
        if (source === null || source === undefined) continue;
        const proxy = typeof source === "object" && guestProxyStates.has(source);
        const properties = isGuestHostObject(source) ? undefined : reflectionProperties(source);
        if (state.phase === "source") {
          state.keys = proxy ? await sandboxOwnKeys(source, budget, context, state.property ??= {phase: "init"})
            : properties === undefined ? getOwnEnumerableKeys(source, true)
              : [...Object.getOwnPropertyNames(properties), ...ownSandboxSymbolKeys(source)];
          delete state.property;
          state.index = 0;
          state.phase = "descriptor";
        }
        for (; state.index < state.keys.length; state.index++) {
          const key = state.keys[state.index];
          if (state.phase === "descriptor") {
            if (state.property === undefined) budget.visitNode();
            const enumerable = proxy
              ? (await sandboxGetOwnPropertyDescriptor(source, key, budget, context, state.property ??= {phase: "init"}))?.enumerable
              : hasOwnSandboxProperty(source, key, true);
            delete state.property;
            if (!enumerable) continue;
            state.phase = "value";
          }
          if (state.phase === "value") {
            state.value = await (context?.getProperty !== undefined
              ? context.getProperty(source, key, context.sourceReference, state.property ??= {phase: "init"})
              : isGuestHostObject(source) ? getSandboxDataProperty(source, key, budget)
                : readPropertyDescriptor(Object.getOwnPropertyDescriptor(properties!, key)!, source, context, true));
            delete state.property;
            state.phase = "set";
          }
          await setSandboxProperty(target, key, state.value, budget, true, context, true, state.property ??= {phase: "init"});
          delete state.property;
          state.value = undefined;
          state.phase = "descriptor";
        }
        state.keys = [];
        state.index = 0;
        state.phase = "source";
      }
      return target;
    } finally {
      release();
    }
  })();
}

export function reflectionProperties(value: SandboxValue): SandboxObject | SandboxArray {
  if (value !== null && value !== undefined && typeof value !== "object")
    value = createSandboxBox(value);
  return objectProperties(value);
}

export function objectProperties(value: SandboxValue, _mutable = false): SandboxObject | SandboxArray {
  if (isSandboxGenerator(value)) return getGeneratorProperties(value);
  if (isSandboxPromise(value)) return getPromiseProperties(value);
  if (isSandboxMap(value) || isSandboxSet(value)) return getCollectionProperties(value);
  if (isSandboxRegex(value)) return getRegexProperties(value);
  if (isSandboxDate(value)) {
    return value as unknown as SandboxObject;
  }
  if (isGuestHostObject(value))
    throw new TypeError("Live host object descriptors are not supported.");
  if (isSandboxClosure(value)) return materializeFunctionProperties(value);
  if (!isAssignableSandboxTarget(value))
    throw new TypeError("Expected a sandbox object or function.");
  return value;
}

export function exposePropertyDescriptor(descriptor: PropertyDescriptor, budget: Budget): SandboxObject {
  const properties = (
    "value" in descriptor
      ? descriptor
      : {
          get: accessorClosure(descriptor.get, budget),
          set: accessorClosure(descriptor.set, budget),
          enumerable: descriptor.enumerable,
          configurable: descriptor.configurable
        }
  ) as SandboxObject;
  // Internal results own tracked storage. Public run() data stays natively
  // cloneable; a tracking proxy must not escape through that result boundary.
  const result = runResources.getStore()?.nativeDataResults === true
    ? properties : createIntrinsicObject(properties);
  const prototype = getSandboxPrototype(result, budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, budget);
  return result;
}

export async function propertyDescriptor(
  input: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  progress: PropertyOperationState = {phase:"has",index:0,fields:Object.create(null)}
): Promise<PropertyDescriptor> {
  objectProperties(input);
  const fields=progress.fields ??= Object.create(null);
  const release=retainValues(budget,()=>[input,progress]);
  try {
    const names=["enumerable","configurable","value","writable","get","set"] as const;
    for(progress.index ??= 0;progress.index<names.length;progress.index++) {
      const field=names[progress.index];
      if(progress.phase!=="get") {
        const present=await sandboxHasProperty(input,field,budget,context,progress.child ??= {phase:"init"});
        delete progress.child;
        if(!present)continue;
        progress.phase="get";
      }
      const value=await (context?.getProperty!==undefined
        ?context.getProperty(input,field,context.sourceReference,progress.child ??= {phase:"init"})
        :getSandboxDataProperty(input,field,budget));
      if((field==="get" || field==="set") && value!==undefined && !isSandboxClosure(value))
        throw new TypeError("Accessor must be a function or undefined.");
      fields[field]=field==="enumerable" || field==="configurable" || field==="writable"?Boolean(value):value;
      delete progress.child;progress.phase="has";
    }
    if(("get" in fields || "set" in fields) && ("value" in fields || "writable" in fields))
      throw new TypeError("A property cannot be both a data property and an accessor.");
    const descriptor:PropertyDescriptor={...fields};
    for(const field of ["get","set"] as const)if(fields[field]!==undefined)
      descriptor[field]=accessorAdapter(fields[field] as SandboxClosure,field) as () => unknown;
    return descriptor;
  } finally {release();}
}

async function definePropertiesFromObject(
  target: SandboxValue,
  descriptors: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<void> {
  objectProperties(target, true);
  const frame = context?.reflectionFrame;
  const initial = {target, phase: "keys", keys: [], properties: [], index: 0};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    target: SandboxValue; phase: string; keys: PropertyKey[]; properties: Array<[PropertyKey, SandboxObject]>;
    index: number; current?: SandboxValue; property?: PropertyOperationState; descriptor?: PropertyOperationState;
  };
  const proxy = typeof descriptors === "object" && descriptors !== null && guestProxyStates.has(descriptors);
  const release = retainValues(budget, () => [state.target, descriptors, state.properties, state.keys, state.current, state.property, state.descriptor]);
  try {
    for (;;) {
      switch (state.phase) {
        case "keys":
          state.keys = proxy ? await sandboxOwnKeys(descriptors, budget, context, state.property ??= {phase: "init"})
            : isGuestHostObject(descriptors) ? getOwnEnumerableKeys(descriptors, true)
              : [...Object.getOwnPropertyNames(reflectionProperties(descriptors)), ...ownSandboxSymbolKeys(descriptors)];
          delete state.property;
          state.phase = "step";
          break;
        case "step":
          if (state.index === state.keys.length) {state.index = 0; state.phase = "define"; break;}
          budget.visitNode();
          state.phase = "enumerable";
          break;
        case "enumerable": {
          const key = state.keys[state.index];
          const enumerable = proxy
            ? (await sandboxGetOwnPropertyDescriptor(descriptors, key, budget, context, state.property ??= {phase: "init"}))?.enumerable
            : hasOwnSandboxProperty(descriptors, key, true);
          delete state.property;
          if (enumerable) state.phase = "value";
          else {state.index++; state.phase = "step";}
          break;
        }
        case "value":
          state.current = await (context?.getProperty !== undefined
            ? context.getProperty(descriptors, state.keys[state.index], context.sourceReference, state.property ??= {phase: "init"})
            : getSandboxDataProperty(descriptors, state.keys[state.index], budget));
          delete state.property;
          state.phase = "convert";
          break;
        case "convert":
          await propertyDescriptor(state.current, budget, context, state.descriptor ??= {phase: "has", index: 0, fields: Object.create(null)});
          // Retain guest accessor closures; native accessor adapters are recreated at definition.
          state.properties.push([state.keys[state.index], state.descriptor!.fields!]);
          delete state.descriptor; delete state.current;
          state.index++;
          state.phase = "step";
          break;
        case "define": {
          if (state.index === state.properties.length) return;
          const [key, fields] = state.properties[state.index];
          const descriptor: PropertyDescriptor = {...fields};
          for (const field of ["get", "set"] as const) if (fields[field] !== undefined)
            descriptor[field] = accessorAdapter(fields[field] as SandboxClosure, field) as () => unknown;
          await defineDataProperty(state.target, key, descriptor, budget, context, true, state.property ??= {phase: "init"});
          delete state.property;
          state.index++;
          break;
        }
        default: throw new TypeError("Invalid property definitions phase.");
      }
    }
  } finally {release();}
}

export function defineDataProperty(
  target: SandboxValue,
  key: PropertyKey,
  descriptor: PropertyDescriptor,
  budget: Budget,
  context?: SandboxCallContext,
  throwOnFailure = true,
  progress: PropertyOperationState = {phase:"init"}
): undefined | boolean | Promise<undefined | boolean> {
  if (progress.proxy === undefined && !progress.writeVisited) {
    budget.visitNode();
    progress.writeVisited = true;
  }
  if (typeof target === "object" && target !== null && guestProxyStates.has(target)) {
    return defineGuestProxyProperty(target, key, descriptor, budget, context, progress).then(success => {
      if (!success && throwOnFailure) throw new TypeError("Proxy refused defineProperty.");
      return throwOnFailure ? undefined : success;
    });
  }
  const conversionContext = context?.getProperty === undefined || descriptor.value === null || typeof descriptor.value !== "object" ? context : {...context,
    getProperty: async (value: SandboxValue, property: PropertyKey, sourceReference?: SandboxCallContext["sourceReference"]) => {
      const result = await context.getProperty!(value, property, sourceReference, progress.child ??= {phase:"init"});
      delete progress.child;
      return result;
    }
  };
  if (isNumericTypedArray(target) && typeof key !== "symbol" && isTypedArrayIndex(String(key)) && "value" in descriptor) {
    const { value, ...attributes } = descriptor;
    // Validates index and descriptor restrictions without writing an element.
    if (progress.phase === "init") {
      if (throwOnFailure) Object.defineProperty(target, key, attributes);
      else if (!Reflect.defineProperty(target, key, attributes)) return false;
      progress.phase = "element";
    }
    return (async () => {
      const release = retainValues(budget, () => [target, value, progress as unknown as SandboxValue]);
      try {
        const Native = typedArrayStorage(target).Native;
        let number: number | bigint;
        if (Native === BigInt64Array || Native === BigUint64Array) {
          if (progress.phase === "element") {
            const conversion = progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined};
            progress.result = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, conversionContext, new Set(), "number", false, conversion) : value;
            delete progress.conversion;
            progress.index = 0;
            progress.phase = "element-bigint";
          }
          number = budgetedBigInt(progress.result, budget, false, progress as {index: number});
        } else {
          number = await sandboxNumber(value, budget, conversionContext, false,
            progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
        }
        // Conversion may detach or shrink storage; TypedArraySetElement then
        // succeeds without writing, rather than revalidating the definition.
        Reflect.set(target, key, number);
        markDescriptorObject(target);
        return throwOnFailure ? undefined : true;
      } finally { release(); }
    })();
  }
  const properties = objectProperties(target, true);
  if (Array.isArray(properties)) {
    if (key === "length" && "value" in descriptor) {
      const applyLength = (first: number, second: number): undefined | boolean => {
        const length = first >>> 0;
        if (length !== second) throw new RangeError("Invalid array length.");
        budget.allocateArrayLength(length);
        const normalized = {...descriptor,value:length};
        if (throwOnFailure) Object.defineProperty(properties,key,normalized);
        else {
          const success = Reflect.defineProperty(properties,key,normalized);
          markDescriptorObject(properties);
          return success;
        }
        markDescriptorObject(properties);
        return undefined;
      };
      if (typeof descriptor.value === "number") return applyLength(descriptor.value,descriptor.value);
      return (async () => {
        const release = retainValues(budget, () => [target,descriptor.value]);
        try {
          // ArraySetLength intentionally converts object inputs twice.
          if (progress.phase === "init") {
            progress.result = await sandboxNumber(descriptor.value,budget,conversionContext,false,
              progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            delete progress.conversion;
            progress.phase = "length-second";
          }
          const second = await sandboxNumber(descriptor.value,budget,conversionContext,false,
            progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
          return applyLength(progress.result as number,second);
        } finally { release(); }
      })();
    } else if (typeof key !== "symbol") {
      const index = Number(key);
      if (Number.isInteger(index) && index >= 0 && index < 0xffffffff && String(index) === key) {
        budget.allocateArrayLength(index + 1);
      }
    }
  }
  if (throwOnFailure) Object.defineProperty(properties, key, descriptor);
  else if (!Reflect.defineProperty(properties, key, descriptor)) return false;
  markDescriptorObject(properties);
  return throwOnFailure ? undefined : true;
}

function isAssignableSandboxTarget(
  value: SandboxValue
): value is
  | (SandboxObject & Record<string, SandboxValue>)
  | (SandboxValue[] & Record<string, SandboxValue>) {
  return (
    typeof value === "object" &&
    value !== null &&
    !isSandboxClosure(value) &&
    !isSandboxGenerator(value) &&
    !isSandboxMap(value) &&
    !isSandboxSet(value) &&
    !isSandboxPromise(value) &&
    !isSandboxRegex(value)
  );
}

async function arrayFromSandboxValues(
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): Promise<SandboxValue> {
  budget = budget.forExecution(context?.execution?.budget ?? budget);
  const [items, mapFn, thisValue] = args;
  if (mapFn !== undefined && !isSandboxClosure(mapFn)) throw new TypeError("Array.from mapping callback must be a function.");
  if (items === null || items === undefined) throw new TypeError("Array.from requires a non-null input.");
  const frame = context?.reflectionFrame;
  const initial = {phase: "lookup", index: 0};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: string; index: number; length?: number; observable?: boolean; iterable?: boolean;
    method?: SandboxValue; result?: SandboxValue; current?: SandboxValue; nextResult?: SandboxValue;
    lookup?: {value?: SandboxValue; depth?: number}; acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot;
    property?: PropertyOperationState; conversion?: PrimitiveConversionState;
    growth?: number; failure?: SandboxValue; closeMethod?: SandboxClosure;
  };
  const callerContext: SandboxCallContext = {
    ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
    getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
  };
  const bridge: SandboxCallContext = {
    ...callerContext,
    getProperty: async (value, key, source, progress) => {
      const result = await callerContext.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: callerContext.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
  };
  let iterator: SandboxIterator | undefined;
  let originalFailure: {error: unknown} | undefined;
  const release = retainValues(budget, () => [iterator?.retainedValue === undefined ? items : undefined, mapFn, thisValue, context?.thisValue,
    state as unknown as SandboxValue, state.iterator?.kind === "unsupported" ? iterator?.retainedValue : undefined]);
  const checkData = createDataCheckpoint(budget, bridge);
  try {
    if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
    for (;;) {
      try {
        switch (state.phase) {
          case "lookup": {
            let proxy = false;
            const descriptor = context?.getProperty === undefined || isGuestHostObject(items) ? undefined : getSandboxPropertyDescriptor(
              typeof items === "object" ? items : getBoxedPrototype(items, budget), Symbol.iterator, budget,
              () => {proxy = true;}, undefined, state.lookup ??= {});
            state.observable = descriptor !== undefined || proxy;
            delete state.lookup;
            state.phase = state.observable ? "method" : "acquire";
            break;
          }
          case "method":
            state.method = await bridge.getProperty!(items, Symbol.iterator);
            if (state.method !== null && state.method !== undefined && !isSandboxClosure(state.method) && typeof state.method !== "function")
              throw new TypeError("Iterator method must be callable.");
            state.iterable = state.method !== null && state.method !== undefined;
            state.phase = state.iterable ? "construct" : "length";
            break;
          case "acquire":
            iterator = state.observable ? await getSandboxIteratorFromMethod(items, state.method, budget, bridge, false, undefined, state.acquisition ??= {})
              : context === undefined ? getSandboxIterator(items, budget) : await acquireSandboxIterator(items, budget, bridge, false, undefined, state.acquisition ??= {});
            delete state.acquisition;
            state.iterable = iterator !== undefined;
            if (iterator !== undefined) state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
            state.phase = state.result !== undefined ? "step" : state.iterable ? "construct" : "length";
            break;
          case "length":
            state.current = await bridge.getProperty!(items, "length");
            state.phase = "length-number";
            break;
          case "length-number": {
            const number = await sandboxNumber(state.current, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
            delete state.conversion; delete state.current;
            state.phase = "construct";
            break;
          }
          case "construct": {
            const constructor = context?.thisValue;
            state.result = isSandboxClosure(constructor) && constructor.construct !== undefined
              ? await invokeBuiltinClosure(constructor, state.iterable ? [] : [state.length!], budget, bridge, undefined, true)
              : createArrayFromConstructorArgs([state.length ?? 0], budget);
            state.phase = "constructed";
            break;
          }
          case "constructed":
            checkData(state.result, 0, true);
            state.phase = state.observable && state.iterable ? "acquire" : "step";
            break;
          case "step":
            if (!state.iterable && state.index >= state.length!) {state.phase = "length-set"; break;}
            budget.visitNode();
            if (state.index >= Number.MAX_SAFE_INTEGER) throw new TypeError("Array.from input is too long.");
            state.phase = state.iterable ? "next" : "element";
            break;
          case "next": {
            const next = await iterator!.next();
            if (typeof next !== "object" || next === null) throw new TypeError("Iterator result must be an object.");
            state.nextResult = next as unknown as SandboxValue;
            state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
            state.phase = "done";
            break;
          }
          case "done": {
            const done = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
            delete state.property;
            if (done) {delete state.nextResult; delete state.iterator; state.phase = "length-set";}
            else state.phase = "value";
            break;
          }
          case "value":
            state.current = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
            delete state.property; delete state.nextResult;
            state.phase = "map";
            break;
          case "element":
            state.current = await bridge.getProperty!(items, String(state.index));
            state.phase = "map";
            break;
          case "map":
            if (Array.isArray(state.result)) budget.allocateArrayLength(state.index + 1);
            if (mapFn !== undefined) state.current = await invokeBuiltinClosure(mapFn, [state.current, state.index], budget, bridge, thisValue);
            state.phase = "charge";
            break;
          case "charge": {
            budget.visitNode();
            const key = String(state.index);
            state.growth = key.length + 1 + (Array.isArray(state.result) ? Math.max(0, state.index + 1 - state.result.length) : 0)
              + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.current]));
            state.phase = "define";
            break;
          }
          case "define": {
            const result = state.result, key = String(state.index);
            if (isNumericTypedArray(result) || typeof result === "object" && result !== null && guestProxyStates.has(result))
              await defineDataProperty(result, key, {value: state.current, writable: true, enumerable: true, configurable: true}, budget, bridge, true, state.property ??= {phase: "init"});
            else defineOwnDataProperty(objectProperties(result, true), key, state.current);
            delete state.property; delete state.current;
            state.phase = "check";
            break;
          }
          case "check":
            checkData(state.result, state.growth, isSandboxClosure(state.result));
            delete state.growth;
            state.index++;
            state.phase = "step";
            break;
          case "length-set":
            // An array's own numeric length write cannot invoke guest code.
            await setSandboxProperty(state.result, "length", state.index, budget, true, bridge, true,
              Array.isArray(state.result) ? undefined : state.property ??= {phase: "init"});
            delete state.property;
            state.phase = "finish";
            break;
          case "finish":
            checkData(state.result, 0, true);
            return allocateProducedSandboxValue(state.result, budget);
          case "close-method":
            if (state.iterator?.kind === "guest") {
              const method = await bridge.getProperty!(state.iterator.value, "return");
              if (method === null || method === undefined) state.phase = "throw";
              else {
                if (!isSandboxClosure(method)) throw new TypeError("Iterator return must be callable.");
                state.closeMethod = method;
                state.phase = "close";
              }
            } else {await closeIterator(iterator!, true); state.phase = "throw";}
            break;
          case "close":
            await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, (state.iterator as Extract<IteratorSnapshot, {kind: "guest"}>).value);
            delete state.closeMethod;
            state.phase = "throw";
            break;
          case "throw":
            throw originalFailure === undefined ? createCapturedException(state.failure, context?.stack ?? [], true) : originalFailure.error;
          default: throw new TypeError("Invalid Array.from phase.");
        }
      } catch (caught) {
        const error = isCapturedException(caught) && (isFatalSandboxError(caught.reason) || isFatalHostError(caught.reason)) ? caught.reason : caught;
        if (frame !== undefined && isFatalSandboxError(error) && error.budget === "dataSize" &&
            ["constructed", "check", "finish"].includes(state.phase)) resumableBudgetErrors.add(error);
        if (state.phase === "throw" || frame !== undefined && isFatalSandboxError(error) &&
            (error.budget === "steps" || resumableBudgetErrors.has(error))) throw error;
        if (state.phase === "close-method" || state.phase === "close") {
          if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
          delete state.property; delete state.closeMethod;
          state.phase = "throw";
          continue;
        }
        if (iterator === undefined || !["step", "map", "charge", "define", "check"].includes(state.phase)) throw error;
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          try {await closeIterator(iterator, true);} catch { /* Preserve the original fatal error. */ }
          throw error;
        }
        originalFailure = {error};
        state.failure = createThrowCompletion(error, budget, context?.stack ?? []).value;
        delete state.property; delete state.current; delete state.growth;
        state.phase = "close-method";
      }
    }
  } finally {release();}
}

function createArrayFromConstructorArgs(
  args: readonly SandboxValue[],
  budget: Budget
): SandboxArray {
  let value: SandboxArray;
  if (args.length !== 1 || typeof args[0] !== "number") {
    value = allocateProducedSandboxValue([...args], budget) as SandboxArray;
  } else {
    const lengthOrValue = args[0];
    if (!Number.isInteger(lengthOrValue) || lengthOrValue < 0 || lengthOrValue > 0xffffffff) {
      throw new RangeError("Invalid array length.");
    }
    budget.allocateArrayLength(lengthOrValue);
    const release = budget.provisionDataUsage(lengthOrValue + 1);
    try {
      value = new Array(lengthOrValue) as SandboxArray;
    } finally {
      release();
    }
  }
  const prototype = getSandboxPrototype(value, budget);
  if (prototype !== null) setSandboxPrototype(value, prototype, budget);
  return value;
}

export async function getOwnEnumerableProperties(
  value: SandboxValue,
  kind: "key" | "value" | "key+value",
  budget: Budget,
  context?: SandboxCallContext
): Promise<SandboxArray> {
  if (value !== null && value !== undefined && typeof value !== "object")
    value = createSandboxBox(value);
  const frame=context?.reflectionFrame;
  const initial={phase:"keys",keys:[],entries:[],index:0};
  const state=(frame===undefined?initial:frame.state ??= initial) as {
    phase:"keys"|"descriptor"|"value";keys:Array<string|symbol>;entries:SandboxArray;index:number;property?:PropertyOperationState
  };
  const proxy=typeof value==="object" && value!==null && guestProxyStates.has(value);
  const release=retainValues(budget,()=>[value,state.entries,state.keys,state.property]);
  try {
    if(state.phase==="keys") {
      state.keys=proxy?await sandboxOwnKeys(value,budget,context,state.property ??= {phase:"init"})
        :isGuestHostObject(value)?getOwnEnumerableKeys(value):Object.getOwnPropertyNames(reflectionProperties(value));
      delete state.property;state.phase="descriptor";
    }
    for(;state.index<state.keys.length;state.index++) {
      if(state.phase==="descriptor" && state.property===undefined)budget.visitNode();
      const key=state.keys[state.index];
      if(typeof key!=="string")continue;
      if(state.phase==="descriptor") {
        const enumerable=proxy?(await sandboxGetOwnPropertyDescriptor(value,key,budget,context,state.property ??= {phase:"init"}))?.enumerable
          :hasOwnSandboxProperty(value,key,true);
        delete state.property;
        if(!enumerable)continue;
        if(kind==="key"){state.entries.push(key);continue;}
        state.phase="value";
      }
      const entry=await(context?.getProperty!==undefined
        ?context.getProperty(value,key,context.sourceReference,state.property ??= {phase:"init"}):getSandboxDataProperty(value,key,budget));
      state.entries.push(kind==="value"?entry:[key,entry]);
      delete state.property;state.phase="descriptor";
    }
    return state.entries;
  } finally {release();}
}

export function allocateReflectionResult(value: SandboxArray, budget: Budget, entries = false): SandboxValue {
  const prototype = getSandboxPrototype(value, budget);
  if (prototype !== null) {
    setSandboxPrototype(value, prototype, budget);
    if (entries) {
      for (const pair of value) {
        if (Array.isArray(pair)) setSandboxPrototype(pair, prototype, budget);
      }
    }
  }
  return allocateProducedSandboxValue(value, budget);
}

function stringFromCodes(
  args: readonly SandboxValue[],
  convert: (value: number) => string,
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "String.fromCharCode" || frame?.operation === "String.fromCodePoint" ? frame : undefined;
  const state = (saved?.state ?? {phase: "step", index: 0, result: ""}) as {
    phase: "step" | "convert" | "append"; index: number; result: string;
    conversion?: PrimitiveConversionState; value?: number; part?: string;
  };
  if (saved !== undefined) saved.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [...args, state]);
  try {
    const output = advance();
    if (typeof output !== "string") return output.finally(release);
    release();
    return output;
  } catch (error) {
    release();
    throw error;
  }

  function converted(value: number): void {
    state.value = value;
    state.part = convert(value);
    delete state.conversion;
    state.phase = "append";
  }

  function advance(): string | Promise<string> {
    while (state.index < args.length) {
      if (state.phase === "step") {budget.visitNode(); state.phase = "convert";}
      if (state.phase === "convert") {
        const number = sandboxNumber(args[state.index], budget, context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        if (number instanceof Promise) return number.then(value => {converted(value); return advance();});
        converted(number);
      }
      try {budget.allocateStringLength(state.result.length + state.part!.length);}
      catch (error) {
        if (saved?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      state.result += state.part!;
      delete state.value;
      delete state.part;
      state.index++;
      state.phase = "step";
    }
    return state.result;
  }
}

async function stringRaw(
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  const template = args[0];
  if (template === null || template === undefined)
    throw new TypeError("String.raw requires a template object.");
  const frame = context?.reflectionFrame?.operation === "String.raw" ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? {
    phase: "raw", cooked: typeof template === "object" ? template : createSandboxBox(template),
    index: 0, result: "", substitution: false
  }) as {
    phase: "raw" | "length" | "length-number" | "step" | "element" | "primitive" | "string" | "append";
    cooked: SandboxValue; raw?: SandboxValue; length?: number; index: number; result: string; substitution: boolean;
    value?: SandboxValue; part?: string; property?: PropertyOperationState; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [...args, state as unknown as SandboxValue]);
  const read = (value: SandboxValue, key: string) => context?.getProperty !== undefined
    ? context.getProperty(value, key, context.sourceReference, state.property ??= {phase: "init"})
    : sandboxGetProperty(value, key, value, budget, context, undefined, state.property ??= {phase: "init"});
  try {
    for (;;) {
      switch (state.phase) {
        case "raw": {
          const raw = await read(state.cooked, "raw");
          if (raw === null || raw === undefined) throw new TypeError("String.raw requires raw strings.");
          state.raw = typeof raw === "object" ? raw : createSandboxBox(raw);
          delete state.property;
          state.phase = "length";
          break;
        }
        case "length":
          state.value = await read(state.raw!, "length");
          delete state.property;
          state.phase = "length-number";
          break;
        case "length-number": {
          const number = await sandboxNumber(state.value, budget, context, false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
          delete state.conversion; delete state.value;
          state.phase = "step";
          break;
        }
        case "step":
          if (state.index >= state.length!) return state.result;
          budget.visitNode();
          state.phase = "element";
          break;
        case "element":
          state.value = await read(state.raw!, String(state.index));
          delete state.property;
          state.phase = "primitive";
          break;
        case "primitive":
          if (state.value !== null && typeof state.value === "object") state.value = await objectToPrimitive(
            state.value, budget, context, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete state.conversion;
          state.phase = "string";
          break;
        case "string":
          try {state.part = await sandboxString(state.value, budget, context);}
          catch (error) {
            if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          delete state.value;
          state.phase = "append";
          break;
        case "append":
          try {budget.allocateStringLength(state.result.length + state.part!.length);}
          catch (error) {
            if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          state.result += state.part!;
          delete state.part;
          if (!state.substitution && state.index + 1 < state.length! && state.index + 1 < args.length) {
            state.substitution = true;
            state.value = args[state.index + 1];
            state.phase = "primitive";
          } else {
            state.substitution = false;
            state.index++;
            state.phase = "step";
          }
          break;
      }
    }
  } finally {release();}
}
