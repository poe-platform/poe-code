import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionKey, reflectionMethods, reflectionPaths, type ReflectionOperation} from "../reflection-frame.js";
import {createNativeStringFrame, nativeStringMethods} from "../native-string-frame.js";
import { assertSandboxDataDepth } from "../../graph-depth.js";
import { getGeneratorProperties } from "../generator-properties.js";
import { guestProxyStates, requireActiveGuestProxy } from "../guest-proxy.js";
import { sandboxGetOwnPropertyDescriptor } from "../guest-proxy-descriptor.js";
import { sandboxGetPrototypeOf, sandboxSetPrototypeOf } from "../guest-proxy-prototype.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { accessorAdapter, accessorClosure, readPropertyDescriptor } from "../accessors.js";
import { isSandboxArguments } from "../arguments.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { isSandboxDate } from "../date.js";
import { boxedValue, createSandboxBox, isSandboxBox } from "../boxed.js";
import { isSandboxErrorConstructorInstance } from "../exceptions.js";
import { hasHostObjectMember, isGuestHostObject } from "../host-capabilities.js";
import { collectionIteratorState, isSandboxCollectionIterator } from "../collection-iterator.js";
import { isSandboxRegExpIterator } from "../regexp-iterator.js";
import {
  createIntrinsicObject,
  createOrdinaryObject,
  storePrototype,
  getBoxedPrototype,
  getSandboxPropertyDescriptor,
  hasExplicitSandboxPrototype,
  installObjectPrototype,
  markDescriptorObject,
  materializeFunctionProperties,
  setSandboxPrototype
} from "../object-model.js";
import {
  createSandboxClosure,
  isSandboxClosure,
  isSandboxGenerator,
  isSandboxMap,
  getCollectionProperties,
  isSandboxPromise,
  getPromiseProperties,
  isSandboxRegex,
  getRegexProperties,
  isSandboxSet,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "../values.js";
import { measureSandboxData } from "../values.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { retainValues } from "../resources.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { defineDataProperty, objectProperties } from "./object-array.js";

export function createObjectGlobal(methods: SandboxObject, realmBudget: Budget): SandboxClosure {
  for(const [name,method] of Object.entries(methods)) {
    const operation=`Object.${name}`;
    if(Object.hasOwn(reflectionPaths,operation) && isSandboxClosure(method))reflectionMethods.set(method,operation as ReflectionOperation);
  }
  const construct = ([value]: readonly SandboxValue[], context?: SandboxCallContext): SandboxValue => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    if (value === null || value === undefined) {
      budget.chargeDataUsage(1);
      return createOrdinaryObject(prototype);
    }
    if (typeof value !== "object") {
      const box = createSandboxBox(value);
      budget.chargeDataUsage(measureSandboxData([box]));
      const boxedPrototype = getBoxedPrototype(value, budget);
      if (boxedPrototype !== undefined) setSandboxPrototype(box, boxedPrototype, budget);
      return box;
    }
    return value;
  };
  const constructor = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: "Object",
    length: 1,
    call: construct,
    construct: (args, context) => {
      if (context?.newTarget === undefined || context.newTarget === constructor)
        return construct(args, context);
      const value = construct([], context) as SandboxObject;
      const candidate = context.getProperty!(context.newTarget, "prototype");
      const finish = (selected: SandboxValue) => {
        storePrototype(value, typeof selected === "object" && selected !== null ? selected
          : getFunctionRealmPrototype(context.newTarget, "Object", prototype));
        return value;
      };
      return candidate instanceof Promise ? candidate.then(finish) : finish(candidate);
    }
  });
  const properties = materializeFunctionProperties(constructor);
  const prototype = createIntrinsicObject(properties.prototype as SandboxObject);
  properties.prototype = prototype;
  Object.defineProperty(properties, "prototype", { writable: false });
  for (const [name, method] of Object.entries(methods)) {
    Object.defineProperty(properties, name, { value: method, writable: true, configurable: true });
  }
  const prototypeMethods: SandboxObject = {
    toLocaleString: createSandboxClosure({
      guest: true, sandbox: true, name: "toLocaleString", length: 0,
      call: async (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame?.operation === "Object.toLocaleString" ? context.reflectionFrame : undefined;
        const state = (frame?.state ?? {receiver: requireReceiver(context?.thisValue), phase: "method", property: {phase: "init"}}) as {
          receiver: SandboxValue; phase: "method" | "call"; property?: PropertyOperationState; method?: SandboxValue;
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [state.receiver, state.method]);
        try {
          if (state.phase === "method") {
            if (context?.getProperty !== undefined)
              state.method = await context.getProperty(state.receiver, "toString", context.sourceReference, state.property);
            else {
              const descriptor = getSandboxPropertyDescriptor(construct([state.receiver], context), "toString", budget);
              state.method = descriptor === undefined ? undefined : await readPropertyDescriptor(descriptor, state.receiver, context);
            }
            if (!isSandboxClosure(state.method)) throw new TypeError("toString must be callable.");
            delete state.property; state.phase = "call";
          }
          return await invokeBuiltinClosure(state.method as SandboxClosure, [], budget, context, state.receiver);
        } finally { release(); }
      }
    }),
    toString: createSandboxClosure({
      sandbox: true,
      name: "toString",
      length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const state = context?.nativeStringFrame ?? createNativeStringFrame("object-to-string", context?.thisValue);
        const admit = () => {
          try {return budget.allocateString(state.text);}
          catch (error) {
            if (context?.nativeStringFrame === state && isFatalSandboxError(error) && error.budget === "stringLength")
              resumableBudgetErrors.add(error);
            throw error;
          }
        };
        const finish = (tag: SandboxValue) => {
          state.text = `[object ${typeof tag === "string" ? tag : state.text}]`;
          delete state.property;
          state.phase = "finish";
          return admit();
        };
        if (state.phase === "finish") return admit();
        if (state.phase === "init") {
          const receiver = state.receiver;
          if (receiver === undefined || receiver === null) return finish(typeTag(receiver));
          state.receiver = construct([receiver], context);
          state.phase = guestProxyStates.has(state.receiver as object) ? "array" : "probe";
          if (state.phase === "array") state.value = state.receiver;
        }
        if (state.phase === "array") {
          while (typeof state.value === "object" && state.value !== null && guestProxyStates.has(state.value)) {
            budget.visitNode();
            state.value = requireActiveGuestProxy(state.value).target;
          }
          state.text = Array.isArray(state.value) ? "Array" : isSandboxClosure(state.receiver) ? "Function" : "Object";
          state.value = undefined;
          state.phase = "tag";
        }
        if (state.phase === "probe") {
          const object = state.receiver;
          let proxyBoundary: object | undefined;
          const descriptor = isGuestHostObject(object) ? undefined : getSandboxPropertyDescriptor(
            object, Symbol.toStringTag, budget, proxy => {proxyBoundary = proxy;}, undefined,
            (state.property ??= {}) as {value?: SandboxValue; depth?: number});
          delete state.property;
          state.text = typeTag(object, descriptor !== undefined || hasExplicitSandboxPrototype(object as object));
          if (descriptor === undefined && proxyBoundary === undefined) return finish(undefined);
          state.phase = "tag";
        }
        const property = (state.property ??= {phase: "init"}) as PropertyOperationState;
        const tag = context?.getProperty !== undefined ? context.getProperty(state.receiver, Symbol.toStringTag, context.sourceReference, property)
          : sandboxGetProperty(state.receiver, Symbol.toStringTag, state.receiver, budget, context, undefined, property);
        return tag instanceof Promise ? tag.then(finish) : finish(tag);
      }
    }),
    valueOf: createSandboxClosure({
      sandbox: true,
      name: "valueOf",
      length: 0,
      call: (_args, context) => {
        const value = requireReceiver(context?.thisValue);
        return construct([value], context);
      }
    }),
    hasOwnProperty: createSandboxClosure({
      sandbox: true,
      name: "hasOwnProperty",
      length: 1,
      call: async ([key], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const property = await reflectionKey(key, budget, context);
        const receiver = context?.thisValue;
        if (typeof receiver === "object" && receiver !== null && guestProxyStates.has(receiver))
          return (await sandboxGetOwnPropertyDescriptor(receiver, property, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined)) !== undefined;
        return hasOwnSandboxProperty(context?.thisValue, property, false);
      }
    }),
    propertyIsEnumerable: createSandboxClosure({
      sandbox: true,
      name: "propertyIsEnumerable",
      length: 1,
      call: async ([key], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const property = await reflectionKey(key, budget, context);
        const receiver = context?.thisValue;
        if (typeof receiver === "object" && receiver !== null && guestProxyStates.has(receiver))
          return (await sandboxGetOwnPropertyDescriptor(receiver, property, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined))?.enumerable === true;
        return hasOwnSandboxProperty(context?.thisValue, property, true);
      }
    }),
    isPrototypeOf: createSandboxClosure({
      sandbox: true,
      name: "isPrototypeOf",
      length: 1,
      call: async ([value], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        if (typeof value !== "object" || value === null) return false;
        const receiver = requireReceiver(context?.thisValue);
        const frame = context?.reflectionFrame;
        const initial = {phase: "step", receiver, current: value, depth: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; receiver: SandboxValue; current: SandboxValue; depth: number; property?: PropertyOperationState;
        };
        const release = retainValues(budget, () => [state as SandboxValue]);
        try {
          while (state.current !== null) {
            if (state.phase === "step") {
              budget.visitNode();
              assertSandboxDataDepth(state.depth++);
              state.phase = "prototype";
            }
            const next = sandboxGetPrototypeOf(state.current, budget, context, state.property ??= {phase: "init"});
            state.current = next instanceof Promise ? await next : next;
            delete state.property;
            state.phase = "step";
            if (state.current === state.receiver) return true;
          }
          return false;
        } finally {
          release();
        }
      }
    })
  };
  for (const [name, kind, define] of [
    ["__defineGetter__", "get", true],
    ["__defineSetter__", "set", true],
    ["__lookupGetter__", "get", false],
    ["__lookupSetter__", "set", false]
  ] as const) {
    prototypeMethods[name] = createSandboxClosure({
      guest: true, sandbox: true, name, length: define ? 2 : 1,
      call: async ([key, accessor], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame;
        let state = frame?.state as {phase: string; target: SandboxValue; current: SandboxValue; depth: number; property?: PropertyOperationState} | undefined;
        if (state === undefined) {
          const target = construct([requireReceiver(context?.thisValue)], context);
          state = {phase: "key", target, current: target, depth: 0};
          if (frame !== undefined) frame.state = state;
        }
        const release = retainValues(budget, () => [state as SandboxValue, key, accessor]);
        try {
          if (define && !isSandboxClosure(accessor)) throw new TypeError("Accessor must be callable.");
          const property = await reflectionKey(key, budget, context);
          if (state.phase === "key") state.phase = define ? "define" : "step";
          if (define) {
            await defineDataProperty(state.target, property, {
              [kind]: accessorAdapter(accessor as SandboxClosure, kind),
              enumerable: true,
              configurable: true
            }, budget, context, true, state.property ??= {phase: "init"});
            return undefined;
          }
          while (state.current !== null) {
            if (state.phase === "step") {
              budget.visitNode();
              assertSandboxDataDepth(state.depth++);
              state.phase = "descriptor";
            }
            if (state.phase === "descriptor") {
              const own = sandboxGetOwnPropertyDescriptor(state.current, property, budget, context, state.property ??= {phase: "init"});
              const descriptor = own instanceof Promise ? await own : own;
              if (descriptor !== undefined) return accessorClosure(descriptor[kind], budget);
              delete state.property;
              state.phase = "prototype";
            }
            if (state.phase === "prototype") {
              const next = sandboxGetPrototypeOf(state.current, budget, context, state.property ??= {phase: "init"});
              state.current = next instanceof Promise ? await next : next;
              delete state.property;
              state.phase = "step";
            }
          }
          return undefined;
        } finally { release(); }
      }
    });
  }
  nativeStringMethods.set(Object.getOwnPropertyDescriptor(prototypeMethods, "toString")!.value, "object-to-string");
  for (const [name, method] of Object.entries(prototypeMethods)) {
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    const operation = `Object.${name}`;
    if (Object.hasOwn(reflectionPaths, operation) && isSandboxClosure(method)) reflectionMethods.set(method, operation as ReflectionOperation);
  }
  Object.defineProperty(prototype, "__proto__", {
    configurable: true,
    get: accessorAdapter(createSandboxClosure({
      guest: true, sandbox: true, name: "get __proto__", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = construct([requireReceiver(context?.thisValue)], context);
        objectProperties(target);
        return sandboxGetPrototypeOf(target, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined);
      }
    }), "get"),
    set: accessorAdapter(createSandboxClosure({
      guest: true, sandbox: true, name: "set __proto__", length: 1,
      call: ([parent], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = requireReceiver(context?.thisValue);
        if (parent !== null && typeof parent !== "object") return undefined;
        if (typeof target !== "object") return undefined;
        objectProperties(target, true);
        if (parent !== null) objectProperties(parent);
        if (guestProxyStates.has(target)) {
          const result = sandboxSetPrototypeOf(target, parent, budget, context, context?.reflectionFrame?.property as PropertyOperationState | undefined);
          return Promise.resolve(result).then(success => {
            if (!success) throw new TypeError("Proxy refused setPrototypeOf.");
            return undefined;
          });
        }
        const progress = context?.reflectionFrame?.property as PropertyOperationState | undefined;
        setSandboxPrototype(target, parent, budget, true, progress === undefined ? undefined : progress.lookup ??= {});
        return undefined;
      }
    }), "set")
  });
  const legacyPrototype = Object.getOwnPropertyDescriptor(prototype, "__proto__")!;
  reflectionMethods.set(accessorClosure(legacyPrototype.get)!, "Object.__proto__.get");
  reflectionMethods.set(accessorClosure(legacyPrototype.set)!, "Object.__proto__.set");
  markDescriptorObject(prototype);
  installObjectPrototype(realmBudget, prototype, constructor);
  return constructor;
}

function requireReceiver(value: SandboxValue): Exclude<SandboxValue, null | undefined> {
  if (value === null || value === undefined)
    throw new TypeError("Object method requires a non-null receiver.");
  return value;
}

export function hasOwnSandboxProperty(
  value: SandboxValue,
  key: PropertyKey,
  enumerable: boolean
): boolean {
  requireReceiver(value);
  if (isGuestHostObject(value)) return hasHostObjectMember(value, typeof key === "symbol" ? key : String(key), enumerable);
  let properties: object;
  if (isSandboxClosure(value)) properties = materializeFunctionProperties(value);
  else if (isSandboxMap(value) || isSandboxSet(value)) properties = getCollectionProperties(value);
  else if (isSandboxPromise(value)) properties = getPromiseProperties(value);
  else if (isSandboxGenerator(value)) properties = getGeneratorProperties(value);
  else if (isSandboxRegex(value)) properties = getRegexProperties(value);
  else properties = Object(value) as object;
  const descriptor = Object.getOwnPropertyDescriptor(properties, key);
  return descriptor !== undefined && (!enumerable || descriptor.enumerable === true);
}

function typeTag(value: SandboxValue, builtinOnly = false): string {
  if (isSandboxBox(value)) value = boxedValue(value);
  if (value === undefined) return "Undefined";
  if (value === null) return "Null";
  if (typeof value === "string") return "String";
  if (typeof value === "number") return "Number";
  if (typeof value === "boolean") return "Boolean";
  if (isSandboxArguments(value)) return "Arguments";
  if (isSandboxClosure(value)) return "Function";
  if (Array.isArray(value)) return "Array";
  if (isSandboxDate(value)) return "Date";
  if (isSandboxErrorConstructorInstance(value, "Error")) return "Error";
  if (isSandboxRegex(value)) return "RegExp";
  if (builtinOnly) return "Object";
  if (isSandboxRegExpIterator(value)) return "RegExp String Iterator";
  if (isSandboxCollectionIterator(value)) return collectionIteratorState(value).collectionKind === "map" ? "Map Iterator" : "Set Iterator";
  if (isSandboxGenerator(value)) return "Generator";
  return "Object";
}
