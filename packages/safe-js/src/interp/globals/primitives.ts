import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionMethods, reflectionPaths, type ReflectionOperation} from "../reflection-frame.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import {
  createSandboxBox,
  primitiveReceiver,
  type BoxedKind,
  type BoxedPrimitive
} from "../boxed.js";
import { createIntrinsicBox, createIntrinsicObject, createOrdinaryObject, getSandboxPrototype, installBoxedPrototype, materializeFunctionProperties, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { registerBuiltinIdentities, resolveIntrinsicIdentity } from "../intrinsics.js";
import { nextStringIterator, restoreSandboxStringIterator } from "../string-iterator.js";
import { sandboxString } from "../string-coercion.js";
import { getNumberMember, numberMethodNames } from "../methods/number.js";
import { getStringMember, stringMethodNames } from "../methods/string.js";
import {
  createSandboxClosure,
  isSandboxClosure,
  measureSandboxData,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "../values.js";

export function createPrimitiveConstructor(
  options: {
    name: "Number" | "String" | "Boolean";
    call(
      args: readonly SandboxValue[],
      context?: SandboxCallContext
    ): BoxedPrimitive | Promise<BoxedPrimitive>;
    properties?: SandboxObject;
  },
  realmBudget: Budget
): SandboxClosure {
  const initial: BoxedPrimitive = { Number: 0, String: "", Boolean: false }[options.name];
  const kind = typeof initial as BoxedKind;
  const prototype = createIntrinsicBox(initial);
  const allocate = (value: BoxedPrimitive, context?: SandboxCallContext) => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    const frame = context?.reflectionFrame;
    if (frame !== undefined) {frame.state = {phase: "prototype", value}; delete frame.conversion;}
    const finish = (selectedPrototype: SandboxValue) => {
      const box = createSandboxBox(value);
      budget.chargeDataUsage(measureSandboxData([box]));
      const parent = typeof selectedPrototype === "object" && selectedPrototype !== null ? selectedPrototype
        : getFunctionRealmPrototype(context?.newTarget, options.name, prototype);
      // A fresh box cannot occur in its prototype chain. Keep the default-link
      // marker used when exporting ordinary wrappers to the host.
      if (parent === getSandboxPrototype(box, budget)) setSandboxPrototype(box, parent, budget);
      else storePrototype(box, parent);
      return box;
    };
    if (context?.newTarget !== undefined && context.newTarget !== constructor) {
      const prototype = context.getProperty!(context.newTarget, "prototype", context.sourceReference, frame?.property as PropertyOperationState);
      return prototype instanceof Promise ? prototype.then(finish) : finish(prototype);
    }
    return finish(undefined);
  };
  const constructor = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: options.name,
    length: 1,
    call: options.call,
    construct: (args, context) => {
      if (options.name === "String" && typeof args[0] === "symbol")
        throw new TypeError("Cannot convert a Symbol value to a string");
      const saved = context?.reflectionFrame?.state as {phase: string; value: BoxedPrimitive} | undefined;
      const value = saved?.phase === "prototype" ? saved.value : options.call(args, context);
      return value instanceof Promise
        ? value.then((result) => allocate(result, context))
        : allocate(value, context);
    }
  });
  reflectionMethods.set(constructor, `${options.name}.create`);
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false });
  Object.defineProperty(prototype, "constructor", {
    value: constructor,
    writable: true,
    configurable: true
  });
  for (const [name, value] of Object.entries(options.properties ?? {})) {
    Object.defineProperty(properties, name, {
      value,
      writable: isSandboxClosure(value),
      configurable: isSandboxClosure(value)
    });
    const operation = `${options.name}.${name}`;
    if (isSandboxClosure(value) && Object.hasOwn(reflectionPaths, operation)) reflectionMethods.set(value, operation as ReflectionOperation);
  }
  const methods = new Map<string, SandboxValue>([
    [
      "valueOf",
      createSandboxClosure({
        sandbox: true,
        guest: true,
        name: "valueOf",
        length: 0,
        call: (_args, context) => primitiveReceiver(context?.thisValue, kind)
      })
    ]
  ]);
  if (kind === "number") {
    for (const name of numberMethodNames) methods.set(name, getNumberMember(name, realmBudget));
  } else {
    methods.set(
      "toString",
      createSandboxClosure({
        sandbox: true,
        guest: true,
        name: "toString",
        length: 0,
        call: (_args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const frame = kind === "boolean" ? context?.reflectionFrame : undefined;
          const saved = frame?.state as {text: string} | undefined;
          const text = saved?.text ?? String(primitiveReceiver(context?.thisValue, kind));
          if (frame !== undefined) frame.state ??= {text};
          try {return budget.allocateString(text);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        }
      })
    );
    if (kind === "boolean") reflectionMethods.set(methods.get("toString") as SandboxClosure, "Boolean.toString");
    if (kind === "string") {
      for (const name of stringMethodNames) methods.set(name, getStringMember("", name, realmBudget));
      methods.set("trimLeft", methods.get("trimStart")!);
      methods.set("trimRight", methods.get("trimEnd")!);
    }
  }
  for (const [name, value] of methods)
    Object.defineProperty(prototype, name, { value, writable: true, configurable: true });
  if (kind === "string") {
    const iteratorPrototype: SandboxObject = createIntrinsicObject();
    setSandboxPrototype(iteratorPrototype, resolveIntrinsicIdentity(realmBudget, '["%IteratorPrototype%"]'));
    Object.defineProperties(iteratorPrototype, {
      next: { value: createSandboxClosure({ guest: true, sandbox: true, name: "next", length: 0,
        call: (_args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          return nextStringIterator(context?.thisValue, budget);
        }
      }), writable: true, configurable: true },
      [Symbol.toStringTag]: { value: "String Iterator", configurable: true }
    });
    registerBuiltinIdentities(realmBudget, { "%StringIteratorPrototype%": iteratorPrototype });
    reflectionMethods.set(iteratorPrototype.next as SandboxClosure, "StringIterator.next");
    registerIntrinsicObject(realmBudget, iteratorPrototype);
    const iterator = createSandboxClosure({
      guest: true, sandbox: true, name: "[Symbol.iterator]", length: 0,
      call: async (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        if (receiver === null || receiver === undefined) throw new TypeError("String iterator requires a receiver.");
        const frame = context?.reflectionFrame;
        const input = await sandboxString(receiver, budget, context, new Set(),
          frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        return restoreSandboxStringIterator({ input, index: 0 }, createOrdinaryObject(iteratorPrototype));
      }
    });
    reflectionMethods.set(iterator, "String.iterator");
    Object.defineProperty(prototype, Symbol.iterator, { value: iterator, writable: true, configurable: true });
  }
  installBoxedPrototype(realmBudget, prototype, constructor);
  return constructor;
}
