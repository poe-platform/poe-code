import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { readPropertyDescriptor } from "./accessors.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { isNumericTypedArray, typedArrayStorage } from "./typed-array.js";
import { numericTypedArrayConstructor } from "./globals/numeric-typed-array.js";
import { isSandboxErrorConstructorInstance } from "./globals/error.js";
import { getSandboxPropertyDescriptor, hasExplicitSandboxPrototype, isGuestClosure } from "./object-model.js";
import { sandboxGetPrototypeOf } from "./guest-proxy-prototype.js";
import { retainValues } from "./resources.js";
import { isSandboxClosure, type SandboxCallContext, type SandboxValue } from "./values.js";

type InstanceofState = {
  phase: "method" | "call" | "ordinary" | "prototype" | "chain" | "advance";
  constructor: SandboxValue; method?: SandboxValue; prototype?: SandboxValue; current?: SandboxValue;
  depth: number; property: PropertyOperationState;
};

export async function evaluateInstanceof(
  value: SandboxValue, constructor: SandboxValue, budget: Budget, context?: SandboxCallContext, progress?: InstanceofState
): Promise<boolean> {
  const frame = context?.reflectionFrame?.operation === "instanceof" ? context.reflectionFrame : undefined;
  const state = progress ?? (frame?.state as unknown as InstanceofState | undefined) ?? {
    phase: "method", constructor, depth: 0, property: {phase: "init"}
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [state.constructor, state.method, state.prototype, state.current]);
  try {
    constructor = state.constructor;
    if (state.phase === "method") {
      if (constructor === null || typeof constructor !== "object")
        throw new TypeError("Right-hand side of 'instanceof' must be an object.");
      state.method = await readInstanceProperty(constructor, Symbol.hasInstance, budget, context, state.property);
      state.property = {phase: "init"};
      state.phase = "call";
    }
    if (state.phase === "call") {
      const method = state.method;
      if (method !== undefined && method !== null) {
        if (!isSandboxClosure(method)) throw new TypeError("Symbol.hasInstance must be callable.");
        return Boolean(await invokeBuiltinClosure(method, [value], budget, context, constructor));
      }
      if (!isSandboxClosure(constructor)) throw new TypeError("Right-hand side of 'instanceof' is not a function.");
      state.phase = "ordinary";
    }
    return await ordinaryHasInstance(value, constructor, budget, context, state);
  } finally { release(); }
}

export async function ordinaryHasInstance(
  value: SandboxValue, constructor: SandboxValue, budget: Budget, context?: SandboxCallContext, progress?: InstanceofState
): Promise<boolean> {
  const frame = context?.reflectionFrame?.operation === "Function.hasInstance" ? context.reflectionFrame : undefined;
  const state = progress ?? (frame?.state as unknown as InstanceofState | undefined) ?? {
    phase: "ordinary", constructor, depth: 0, property: {phase: "init"}
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [state.constructor, state.method, state.prototype, state.current]);
  try {
    constructor = state.constructor;
    if (state.phase === "method" || state.phase === "call") return await evaluateInstanceof(value, constructor, budget, context, state);
    if (state.phase === "ordinary") {
      if (!isSandboxClosure(constructor)) return false;
      if (constructor.boundTarget !== undefined) {
        budget.visitNode();
        state.constructor = constructor.boundTarget;
        state.phase = "method";
        return await evaluateInstanceof(value, state.constructor, budget, context, state);
      }
      // These existing built-ins do not yet have ordinary prototype graphs.
      if (numericTypedArrayConstructor(constructor) !== undefined && !isGuestClosure(constructor))
        return isNumericTypedArray(value) && typedArrayStorage(value).Native === numericTypedArrayConstructor(constructor);
      if ((!isGuestClosure(constructor) || (value !== null && typeof value === "object" && !hasExplicitSandboxPrototype(value))) &&
          isSandboxErrorConstructorInstance(value, constructor)) return true;
      if (!isGuestClosure(constructor) || typeof value !== "object" || value === null) return false;
      state.phase = "prototype";
    }
    if (state.phase === "prototype") {
      const prototype = await readInstanceProperty(constructor, "prototype", budget, context, state.property);
      if (typeof prototype !== "object" || prototype === null)
        throw new TypeError("Function has a non-object prototype in instanceof check.");
      state.prototype = prototype;
      state.current = value;
      state.property = {phase: "init"};
      state.phase = "chain";
    }
    while (state.current !== null) {
      if (state.phase === "chain") {
        budget.visitNode();
        assertSandboxDataDepth(state.depth++);
        state.phase = "advance";
      }
      const next = sandboxGetPrototypeOf(state.current, budget, context, state.property);
      state.current = next instanceof Promise ? await next : next;
      state.property = {phase: "init"};
      state.phase = "chain";
      if (state.current === state.prototype) return true;
    }
    return false;
  } finally { release(); }
}

async function readInstanceProperty(value: SandboxValue, key: PropertyKey, budget: Budget, context?: SandboxCallContext, progress?: PropertyOperationState): Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference, progress);
  const descriptor = getSandboxPropertyDescriptor(value, key, budget);
  if (descriptor === undefined) return undefined;
  return readPropertyDescriptor(descriptor, value, {
    ...context, stack: context?.stack ?? [], thisValue: value,
    invokeClosure: context?.invokeClosure ?? ((closure, args, receiver) => invokeBuiltinClosure(closure, args, budget, context, receiver))
  });
}
