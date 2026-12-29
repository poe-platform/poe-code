import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionMethods} from "../reflection-frame.js";
import {TailCallHandoff} from "../tail-call.js";
import type { Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { callFunctionMethod } from "../methods/function.js";
import { completeIntrinsicObjectInitialization, createIntrinsicObject, getSandboxPrototype, installFunctionPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { ordinaryHasInstance } from "../instanceof.js";
import { sandboxString } from "../string-coercion.js";
import { retainValues } from "../resources.js";
import type { DynamicFunctionKind, DynamicCompilationProgress } from "../../parse/parser.js";
import { asyncFunctionPrototypes, generatorPrototypes } from "../generator-prototypes.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { accessorAdapter, restrictedArgumentsAccessors } from "../accessors.js";

export function createFunctionPrototype(realmBudget: Budget, installHasInstance = true) {
  const prototype = createSandboxClosure({ guest: true, sandbox: true, name: "", length: 0, call: () => undefined });
  const properties = materializeFunctionProperties(prototype);
  const restricted = createSandboxClosure({ guest: true, sandbox: true, name: "", length: 0,
    call: () => { throw new TypeError("Restricted function property."); }
  });
  restrictedArgumentsAccessors.set(realmBudget.realm, restricted);
  const restrictedProperties = materializeFunctionProperties(restricted);
  Object.defineProperties(restrictedProperties, {
    length: { configurable: false }, name: { configurable: false }
  });
  setSandboxPrototype(restricted, prototype);
  Object.preventExtensions(restrictedProperties);
  for (const name of ["arguments", "caller"]) Object.defineProperty(properties, name, {
    get: accessorAdapter(restricted, "get"), set: accessorAdapter(restricted, "set"), configurable: true
  });
  for (const [name, length] of [["call", 1], ["apply", 2], ["bind", 1], ["toString", 0]] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length,
        call: (args, context) => callFunctionMethod(context?.thisValue, name, args, {
          budget: realmBudget.forExecution(context?.execution?.budget ?? realmBudget),
          callClosure: (target, values, stack, thisValue, construct, newTarget, invocation = context) =>
            !construct ? new TailCallHandoff(target, thisValue, values) : invocation?.invokeClosure !== undefined
              ? invocation.invokeClosure(target, values, thisValue, construct, newTarget)
              : invokeBuiltinClosure(target, values, invocation?.execution === undefined ? realmBudget : realmBudget.forExecution(invocation.execution.budget),
                { ...invocation, stack, thisValue, newTarget }, thisValue, construct, newTarget)
        }, context?.stack ?? [], context)
      });
    if (name === "apply" || name === "bind") reflectionMethods.set(method, name === "apply" ? "Function.apply" : "Function.bind");
    Object.defineProperty(properties, name, {value: method, writable: true, configurable: true});
  }
  const hasInstance = installHasInstance ? createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.hasInstance]", length: 1,
    call: ([value], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return ordinaryHasInstance(value, context?.thisValue, budget, context);
    }
  }) : undefined;
  if (hasInstance !== undefined) {
    Object.defineProperty(properties, Symbol.hasInstance, { value: hasInstance });
    reflectionMethods.set(hasInstance, "Function.hasInstance");
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  installFunctionPrototype(realmBudget, prototype);
  registerBuiltinIdentities(realmBudget, { "%ThrowTypeError%": restricted });
  registerIntrinsicFunction(realmBudget, restricted);
  if (hasInstance !== undefined) registerIntrinsicFunction(realmBudget, hasInstance);
  return createDynamicConstructor(realmBudget, "normal", "Function", prototype);
}

export function installDynamicFunctionConstructors(budget: Budget, functionConstructor: SandboxClosure): void {
  const asyncPrototype = createIntrinsicObject();
  Object.defineProperty(asyncPrototype, Symbol.toStringTag, {value: "AsyncFunction", configurable: true});
  setSandboxPrototype(asyncPrototype, getSandboxPrototype(functionConstructor, budget));
  asyncFunctionPrototypes.set(budget.realm, asyncPrototype);
  registerIntrinsicObject(budget, asyncPrototype);
  registerBuiltinIdentities(budget, {"%AsyncFunctionPrototype%": asyncPrototype});
  for (const [kind, name, prototype] of [
    ["async", "AsyncFunction", asyncPrototype],
    ["generator", "GeneratorFunction", generatorPrototypes.get(budget.realm)!.get(false)!.functionPrototype],
    ["async-generator", "AsyncGeneratorFunction", generatorPrototypes.get(budget.realm)!.get(true)!.functionPrototype]
  ] as const) {
    const constructor = createDynamicConstructor(budget, kind, name, prototype);
    setSandboxPrototype(constructor, functionConstructor);
    completeIntrinsicObjectInitialization(budget, constructor);
    registerBuiltinIdentities(budget, {[`%${name}%`]: constructor});
  }
}

function createDynamicConstructor(realmBudget: Budget, kind: DynamicFunctionKind, name: "Function" | "AsyncFunction" | "GeneratorFunction" | "AsyncGeneratorFunction", prototype: SandboxObject | SandboxClosure): SandboxClosure {
  const invoke = async (args: readonly SandboxValue[], context?: SandboxCallContext) => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    if (context?.createDynamicFunction === undefined) throw new TypeError("Dynamic functions require a guest execution context.");
    const frame = context.reflectionFrame;
    const progress = (frame?.state ?? {phase: "arguments", strings: [], compilation: {index: 0}}) as {
      phase: "arguments" | "compile" | "prototype"; strings?: string[]; parameters?: string; body?: string; compilation: DynamicCompilationProgress; closure?: SandboxClosure
    };
    if (frame !== undefined) frame.state = progress;
    const release = retainValues(budget, () => [...args, progress]);
    try {
      if (progress.phase === "arguments") {
        const strings = progress.strings!;
        while (strings.length < args.length) {
          strings.push(await sandboxString(args[strings.length], budget, context, new Set(),
            frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
          if (frame !== undefined) {delete frame.conversion; frame.property = {phase: "init"};}
        }
        progress.body = strings.pop() ?? "";
        progress.parameters = strings.join(",");
        delete progress.strings;
        progress.phase = "compile";
      }
      if (progress.phase === "compile") {
        progress.closure = context.createDynamicFunction(kind, progress.parameters!, progress.body!, constructor, context.sourceReference, progress.compilation);
        progress.phase = "prototype";
      }
      const target = context.newTarget ?? constructor;
      const targetPrototype = context.getProperty === undefined
        ? materializeFunctionProperties(target).prototype
        : await context.getProperty(target, "prototype", context.sourceReference, frame?.property as PropertyOperationState);
      // The fresh closure cannot occur in its selected prototype chain.
      storePrototype(progress.closure!, typeof targetPrototype === "object" && targetPrototype !== null ? targetPrototype
        : getFunctionRealmPrototype(target, name, prototype));
      return progress.closure!;
    } finally { release(); }
  };
  const constructor = createSandboxClosure({guest: true, sandbox: true, name, length: 1, call: invoke, construct: invoke});
  reflectionMethods.set(constructor, `${name}.create`);
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", {value: prototype, writable: false});
  Object.defineProperty(isSandboxClosure(prototype) ? materializeFunctionProperties(prototype) : prototype, "constructor", {
    value: constructor, writable: kind === "normal", configurable: true
  });
  completeIntrinsicObjectInitialization(realmBudget, prototype);
  if (isSandboxClosure(prototype)) completeIntrinsicObjectInitialization(realmBudget, materializeFunctionProperties(prototype));
  registerIntrinsicFunction(realmBudget, constructor);
  return constructor;
}
