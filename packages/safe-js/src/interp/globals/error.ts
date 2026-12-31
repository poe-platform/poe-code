import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { types } from "#safe-js-platform";
import { formatErrorStack, sandboxErrorTypes } from "../../error/shape.js";
import { errorPrototypes } from "../error-prototypes.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { sandboxHasProperty } from "../guest-proxy-has.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { objectToPrimitive, type PrimitiveConversionState } from "../string-coercion.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { retainValues } from "../resources.js";
import { readPropertyDescriptor } from "../accessors.js";
import { acquireSandboxIterator, getSandboxIterator, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import {
  createSubsetErrorValue,
  isSandboxErrorConstructorInstance as isNamedSandboxErrorConstructorInstance
} from "../exceptions.js";
import {
  createSandboxClosure,
  isSandboxClosure,
  type SandboxArray,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "../values.js";
import type { SandboxCallContext } from "../values.js";

const errorConstructorNames = new WeakMap<SandboxClosure, ErrorName>();

const errorNames = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "SuppressedError"
] as const;

export type ErrorName = (typeof errorNames)[number];

export type ErrorGlobals = Record<ErrorName, ReturnType<typeof createSandboxClosure>>;

export function createErrorGlobals(options: { budget: Budget; errorPrototypes?: boolean }): ErrorGlobals {
  return Object.fromEntries(
    errorNames.map((name) => [name, createErrorConstructor(name, options.budget, options.errorPrototypes === true)])
  ) as ErrorGlobals;
}

export function isSandboxErrorConstructorInstance(
  value: SandboxValue,
  constructor: SandboxValue
): boolean {
  if (!isSandboxClosure(constructor)) {
    throw new TypeError("Right-hand side of 'instanceof' is not a function.");
  }

  const name = errorConstructorNames.get(constructor);
  if (name === undefined) {
    return false;
  }

  return isNamedSandboxErrorConstructorInstance(value, name);
}

export function isSandboxErrorConstructor(value: SandboxValue): value is SandboxClosure {
  return isSandboxClosure(value) && errorConstructorNames.has(value);
}

function createErrorConstructor(name: ErrorName, realmBudget: Budget, guest: boolean): SandboxClosure {
  const call = (args: readonly SandboxValue[], context?: Parameters<SandboxClosure["call"]>[1]) => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    return errorPrototypes.has(budget.realm) ? createNativeError(name, args, budget, context, closure)
      : createSubsetError(name, args, context?.stack ?? [], budget);
  };
  const closure = createSandboxClosure({ guest, sandbox: true, call, construct: call, name, length: name === "SuppressedError" ? 3 : name === "AggregateError" ? 2 : 1 });

  errorConstructorNames.set(closure, name);
  reflectionMethods.set(closure, `${name}.create`);
  return closure;
}

export function createErrorPrototypes(realmBudget: Budget, constructors: ErrorGlobals): void {
  const prototypes = new Map<ErrorName, SandboxObject>();
  for (const name of errorNames) prototypes.set(name, createIntrinsicObject());
  errorPrototypes.set(realmBudget.realm, prototypes);
  for (const name of errorNames) {
    const constructor = constructors[name];
    const prototype = prototypes.get(name)!;
    Object.defineProperties(prototype, {
      name: { value: name, writable: true, configurable: true },
      message: { value: "", writable: true, configurable: true },
      constructor: { value: constructor, writable: true, configurable: true }
    });
    Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
    setSandboxPrototype(prototype, name === "Error" ? getSandboxPrototype(Object.create(null), realmBudget) : prototypes.get("Error")!);
    if (name !== "Error") setSandboxPrototype(constructor, constructors.Error);
  }
  Object.defineProperty(prototypes.get("Error")!, "toString", {
    writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "toString", length: 0,
      call: async (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        if (receiver === null || typeof receiver !== "object") throw new TypeError("Error.prototype.toString requires an object.");
        const frame = context?.reflectionFrame?.operation === "Error.toString" ? context.reflectionFrame : undefined;
        const progress = (frame?.state ?? {phase: "name"}) as {
          phase: "name" | "name-string" | "name-admit" | "message" | "message-string" | "message-admit" | "finish";
          value?: SandboxValue; name?: string; property?: PropertyOperationState; conversion?: PrimitiveConversionState;
        };
        if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
        const release = retainValues(budget, () => [receiver, progress as unknown as SandboxValue]);
        try {
          for (;;) {
            switch (progress.phase) {
              case "name": case "message": {
                const key = progress.phase;
                progress.value = await readErrorProperty(receiver, key, budget, context, progress.property ??= {phase: "init"});
                delete progress.property;
                progress.phase = key === "name" ? "name-string" : "message-string";
                break;
              }
              case "name-string": case "message-string": {
                if (progress.phase === "name-string" && progress.value === undefined) {
                  progress.name = "Error";
                  delete progress.value;
                  progress.phase = "message";
                  break;
                }
                const value = progress.value;
                const primitive = value !== null && typeof value === "object"
                  ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                    progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
                if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
                if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
                progress.value = value === undefined ? "" : String(primitive);
                delete progress.conversion;
                progress.phase = progress.phase === "name-string" ? "name-admit" : "message-admit";
                break;
              }
              case "name-admit":
                progress.name = budget.allocateString(progress.value as string);
                delete progress.value;
                progress.phase = "message";
                break;
              case "message-admit": {
                const message = budget.allocateString(progress.value as string), name = progress.name!;
                progress.value = name === "" ? message : message === "" ? name : `${name}: ${message}`;
                delete progress.name;
                progress.phase = "finish";
                break;
              }
              case "finish": return budget.allocateString(progress.value as string);
            }
          }
        } catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength" &&
              ["name-admit", "message-admit", "finish"].includes(progress.phase)) resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    })
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototypes.get("Error")!, "toString")!.value, "Error.toString");
  const isError = createSandboxClosure({
    guest: true, sandbox: true, name: "isError", length: 1,
    call: ([value]) => typeof value === "object" && value !== null &&
      (sandboxErrorTypes.has(value) || types.isNativeError(value))
  });
  Object.defineProperty(materializeFunctionProperties(constructors.Error), "isError", {
    value: isError, writable: true, configurable: true
  });
  registerBuiltinIdentities(realmBudget, Object.fromEntries(errorNames.map(name => [name, constructors[name]])));
  registerIntrinsicFunction(realmBudget, isError);
  for (const name of errorNames) {
    registerIntrinsicFunction(realmBudget, constructors[name]);
    registerIntrinsicObject(realmBudget, prototypes.get(name)!);
  }
}

async function readErrorProperty(value: SandboxValue, key: PropertyKey, budget: Budget, context?: SandboxCallContext, progress?: PropertyOperationState): Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference, progress);
  const descriptor = getSandboxPropertyDescriptor(value, key, budget);
  return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
}

async function createNativeError(name: ErrorName, args: readonly SandboxValue[], budget: Budget, context: SandboxCallContext | undefined, constructor: SandboxClosure): Promise<SandboxObject> {
  budget = budget.forExecution(context?.execution?.budget ?? budget);
  const newTarget = context?.newTarget ?? constructor;
  const frame = context?.reflectionFrame?.operation === `${name}.create` ? context.reflectionFrame : undefined;
  const progress = (frame?.state ?? {phase: "prototype"}) as {
    phase: "prototype" | "message" | "message-admit" | "create" | "cause-has" | "cause" | "errors" | "acquire" | "step" | "next" | "done" | "value" | "append" | "finish";
    prototype?: SandboxValue; text?: string; stack?: string; error?: SandboxObject; errors?: SandboxValue[];
    acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot; result?: SandboxValue; value?: SandboxValue;
    property?: PropertyOperationState; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
  const message = name === "SuppressedError" ? args[2] : name === "AggregateError" ? args[1] : args[0];
  const options = name === "SuppressedError" ? undefined : name === "AggregateError" ? args[2] : args[1];
  let iterator: SandboxIterator | undefined;
  const release = retainValues(budget, () => [progress as unknown as SandboxValue, iterator?.retainedValue, ...args]);
  try {
    if (progress.iterator !== undefined) iterator = await restoreSandboxIterator(progress.iterator, budget, context!);
    for (;;) switch (progress.phase) {
      case "prototype": {
        const candidate = await readErrorProperty(newTarget, "prototype", budget, context, progress.property ??= {phase: "init"});
        progress.prototype = candidate !== null && typeof candidate === "object" ? candidate
          : getFunctionRealmPrototype(newTarget, name, errorPrototypes.get(budget.realm)!.get(name)!) as SandboxValue;
        delete progress.property; progress.phase = "message";
        break;
      }
      case "message": {
        const primitive = message !== null && typeof message === "object"
          ? await objectToPrimitive(message, budget, context, new Set(), "string", false,
            progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : message;
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
        progress.text = message === undefined ? undefined : String(primitive);
        delete progress.conversion; progress.phase = "message-admit";
        break;
      }
      case "message-admit":
        if (progress.text !== undefined) budget.allocateString(progress.text);
        progress.phase = "create";
        break;
      case "create":
        progress.stack ??= formatErrorStack(name, progress.text ?? "", [...(context?.stack ?? [])].reverse());
        progress.error = createSubsetErrorValue(name, progress.text, context?.stack ?? [], budget, {stack: progress.stack});
        storePrototype(progress.error, progress.prototype as object | null);
        delete progress.text; delete progress.stack; delete progress.prototype; progress.phase = "cause-has";
        break;
      case "cause-has": {
        const hasCause = options !== null && typeof options === "object" &&
          await sandboxHasProperty(options, "cause", budget, context, progress.property ??= {phase: "init"});
        delete progress.property; progress.phase = hasCause ? "cause" : "errors";
        break;
      }
      case "cause": {
        const cause = await readErrorProperty(options, "cause", budget, context, progress.property ??= {phase: "init"});
        Object.defineProperty(progress.error, "cause", {value: cause, writable: true, configurable: true});
        delete progress.property; progress.phase = "errors";
        break;
      }
      case "errors":
        if (name !== "AggregateError") {progress.phase = "finish"; break;}
        progress.errors = [];
        setSandboxPrototype(progress.errors, getSandboxPrototype(progress.errors, budget), budget);
        progress.acquisition = {}; progress.phase = "acquire";
        break;
      case "acquire":
        iterator = context === undefined ? getSandboxIterator(args[0], budget) : await acquireSandboxIterator(args[0], budget, context, false, undefined, progress.acquisition);
        if (iterator === undefined) throw new TypeError("AggregateError errors must be iterable.");
        progress.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
        delete progress.acquisition; progress.phase = "step";
        break;
      case "step":
        budget.visitNode(); progress.phase = "next";
        break;
      case "next": {
        const result = await iterator!.next();
        if (result === null || typeof result !== "object") throw new TypeError("Iterator result must be an object.");
        progress.result = result as unknown as SandboxValue;
        progress.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"}; progress.phase = "done";
        break;
      }
      case "done": {
        const done = await readErrorProperty(progress.result, "done", budget, context, progress.property ??= {phase: "init"});
        delete progress.property;
        if (done) {delete progress.result; progress.phase = "finish";}
        else progress.phase = "value";
        break;
      }
      case "value":
        progress.value = await readErrorProperty(progress.result, "value", budget, context, progress.property ??= {phase: "init"});
        delete progress.property; delete progress.result; progress.phase = "append";
        break;
      case "append":
        budget.allocateArrayLength(progress.errors!.length + 1);
        progress.errors!.push(progress.value);
        delete progress.value; progress.phase = "step";
        break;
      case "finish":
        if (name === "AggregateError") Object.defineProperty(progress.error, "errors", {value: progress.errors, writable: true, configurable: true});
        if (name === "SuppressedError") Object.defineProperties(progress.error, {
          error: {value: args[0], writable: true, configurable: true},
          suppressed: {value: args[1], writable: true, configurable: true}
        });
        return progress.error!;
    }
  } catch (error) {
    if (frame !== undefined && isFatalSandboxError(error) &&
        (error.budget === "stringLength" && (progress.phase === "message-admit" || progress.phase === "create") ||
          error.budget === "arrayLength" && progress.phase === "append")) resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

function createSubsetError(
  name: ErrorName,
  args: readonly SandboxValue[],
  stackFrames: readonly string[],
  budget: Budget
): SandboxObject {
  const message = name === "SuppressedError" ? args[2] : name === "AggregateError" ? args[1] : args[0];
  const options = name === "SuppressedError" ? undefined : name === "AggregateError" ? args[2] : args[1];
  const error = createSubsetErrorValue(name, message, stackFrames, budget);

  if (name === "SuppressedError") {
    error.error = args[0];
    error.suppressed = args[1];
  }

  if (name === "AggregateError") {
    const errors = Array.isArray(args[0]) ? ([...args[0]] as SandboxArray) : [];
    budget.allocateArrayLength(errors.length);
    error.errors = errors;
  }

  if (isObjectLike(options) && Object.prototype.hasOwnProperty.call(options, "cause")) {
    error.cause = (options as SandboxObject).cause;
  }

  return error;
}

function isObjectLike(value: SandboxValue): value is SandboxArray | SandboxObject {
  return typeof value === "object" && value !== null;
}
