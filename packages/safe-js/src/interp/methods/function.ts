import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import {runCallTrampoline, type InvocationResult} from "../tail-call.js";
import {
  createSandboxClosure,
  isSandboxClosure,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxValue
} from "../values.js";
import {
  getGuestFunctionProperty,
  getSandboxPropertyDescriptor,
  getSandboxPrototype,
  hasExplicitSandboxPrototype,
  isGuestClosure,
  storePrototype
} from "../object-model.js";
import { assertSandboxDataDepth } from "../../graph-depth.js";
import { Budget, isFatalSandboxError, resumableBudgetErrors } from "../budget.js";
import { functionString } from "../function-string.js";
import { retainValues, runResources } from "../resources.js";
import { createBoundFunction } from "../bound-function.js";
import { sandboxNumber } from "../string-coercion.js";
import { readPropertyDescriptor } from "../accessors.js";
import { guestProxyStates } from "../guest-proxy.js";
import { sandboxGetPrototypeOf } from "../guest-proxy-prototype.js";
import { sandboxGetOwnPropertyDescriptor } from "../guest-proxy-descriptor.js";

export type FunctionMethodOptions = {
  budget?: Budget;
  callClosure: (
    closure: SandboxClosure,
    args: readonly SandboxValue[],
    stack: readonly string[],
    thisValue: SandboxValue,
    construct?: boolean,
    newTarget?: SandboxClosure,
    context?: SandboxCallContext
  ) => Promise<InvocationResult> | InvocationResult;
};

type FunctionMethodName = "apply" | "bind" | "call" | "toString";

const functionMethodNames = new Set<FunctionMethodName>(["apply", "bind", "call", "toString"]);

export function getFunctionMember(
  target: SandboxClosure,
  property: string | number,
  options: FunctionMethodOptions
): SandboxValue | undefined {
  let current: object | null = target;
  let depth = 0;
  while (current !== null) {
    if (isSandboxClosure(current)) {
      const value = getGuestFunctionProperty(current, String(property));
      if (value !== undefined || Object.hasOwn(current.properties ?? {}, String(property)))
        return value;
    } else if (Object.hasOwn(current, String(property))) {
      return (current as Record<string, SandboxValue>)[String(property)];
    }
    if (isSandboxClosure(current) && !hasExplicitSandboxPrototype(current) && getSandboxPrototype(current, options.budget) === null) break;
    current = getSandboxPrototype(current, options.budget);
    if (current !== null) {
      options.budget?.visitNode();
      assertSandboxDataDepth(++depth);
    }
  }
  if (current === null) return undefined;

  if (property === "toString" && runResources.getStore()?.functionSourceText === false)
    return undefined;

  if (!isFunctionMethodName(property)) {
    return undefined;
  }

  return createSandboxClosure({
    sandbox: true,
    name: `Function#${property}`,
    ...(property === "toString" ? { length: 0 } : {}),
    call: (args, context) =>
      callFunctionMethod(context?.thisValue, property, args, options, context?.stack ?? [], context)
  });
}

function isFunctionMethodName(property: string | number): property is FunctionMethodName {
  return typeof property === "string" && functionMethodNames.has(property as FunctionMethodName);
}

type FunctionMethodState = {
  phase: "prototype" | "descriptor" | "length" | "name" | "name-read" | "create" | "length-number" | "items" | "item" | "call";
  property: PropertyOperationState; prototype?: object | null; raw?: SandboxValue; length?: number; name?: string;
  values?: SandboxValue[]; index?: number; conversion?: PrimitiveConversionState;
};

export function callFunctionMethod(
  target: SandboxValue,
  methodName: FunctionMethodName,
  args: readonly SandboxValue[],
  options: FunctionMethodOptions,
  stack: readonly string[],
  context?: SandboxCallContext
): Promise<InvocationResult> | InvocationResult {
  if (!isSandboxClosure(target)) {
    throw new TypeError(`Function#${methodName} requires a callable receiver.`);
  }
  if (methodName === "toString") {
    const frame = context?.reflectionFrame;
    const saved = frame?.state as {text: string} | undefined;
    const text = saved?.text ?? functionString(target);
    if (frame !== undefined) frame.state ??= {text};
    try {return options.budget?.allocateString(text) ?? text;}
    catch (error) {
      if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  }
  const thisValue = args[0];

  if (methodName === "bind") {
    const boundArgs = args.slice(1);
    const proxy = guestProxyStates.has(target);
    const state: FunctionMethodState = context?.reflectionFrame?.state as unknown as FunctionMethodState | undefined
      ?? {phase: "prototype", property: {phase: "init"}};
    if (context?.reflectionFrame !== undefined) context.reflectionFrame.state = state as unknown as SandboxValue;
    const bind = (length: number | undefined, name: string) => {
      const bound = createBoundFunction({ target, thisValue, args: boundArgs }, `bound ${name}`, length, options.callClosure);
      if (proxy || state.prototype !== null || hasExplicitSandboxPrototype(target)) storePrototype(bound, state.prototype!);
      return bound;
    };
    if (context?.getProperty === undefined && !proxy) {
      state.prototype = getSandboxPrototype(target, options.budget);
      return bind(target.length === undefined ? undefined : Math.max(0, target.length - boundArgs.length), target.name ?? "");
    }
    return (async () => {
      const budget = options.budget ?? new Budget();
      const release = retainValues(budget, () => [target, state as unknown as SandboxValue, ...boundArgs]);
      try {
        if (state.phase === "prototype") {
          state.prototype = proxy ? await sandboxGetPrototypeOf(target, budget, context, state.property) as object | null : getSandboxPrototype(target, budget);
          state.property = {phase: "init"}; state.phase = "descriptor";
        }
        if (state.phase === "descriptor") {
          const hasLength = proxy ? await sandboxGetOwnPropertyDescriptor(target, "length", budget, context, state.property) !== undefined
            : !isGuestClosure(target) || target.properties === undefined || Object.hasOwn(target.properties, "length");
          state.property = {phase: "init"}; state.length = 0; state.phase = hasLength ? "length" : "name";
        }
        if (state.phase === "length") {
          const length = await context!.getProperty!(target, "length", context!.sourceReference, state.property);
          state.length = typeof length === "number" && !Number.isNaN(length) ? Math.max(0, Math.trunc(length) - boundArgs.length) : 0;
          state.property = {phase: "init"}; state.phase = "name";
        }
        if (state.phase === "name") {
          const properties = target.properties;
          const defaultName = target.name;
          if (!isGuestClosure(target) && !Object.hasOwn(properties ?? {}, "name")) {
            state.name = defaultName ?? ""; state.phase = "create";
          } else state.phase = "name-read";
        }
        if (state.phase === "name-read") {
          const name = await context!.getProperty!(target, "name", context!.sourceReference, state.property);
          state.name = typeof name === "string" ? name : ""; state.phase = "create";
        }
        return bind(state.length, state.name!);
      } finally { release(); }
    })();
  }

  if (methodName === "call") {
    return options.callClosure(target, args.slice(1), stack, thisValue);
  }

  const applyArgs = args[1];
  if (applyArgs === null || applyArgs === undefined) {
    return options.callClosure(target, [], stack, thisValue);
  }
  if (typeof applyArgs !== "object") {
    throw new TypeError("Function#apply requires an object or nullish arguments value.");
  }

  // Preserve immediate low-level calls for plain data arrays, but still copy
  // their argument list and check its allocation before invoking the target.
  if (context?.getProperty === undefined && Array.isArray(applyArgs)) {
    const budget = options.budget ?? new Budget();
    const length = applyArgs.length;
    budget.allocateArrayLength(length);
    const values: SandboxValue[] = [];
    for (let index = 0; index < length; index++) {
      const descriptor = getSandboxPropertyDescriptor(applyArgs, String(index), budget);
      if (descriptor !== undefined && !("value" in descriptor)) break;
      values.push(descriptor?.value);
    }
    if (values.length === length) {
      for (let index = 0; index < length; index++) budget.visitNode();
      return options.callClosure(target, values, stack, thisValue);
    }
  }

  return (async () => {
    const budget = options.budget ?? new Budget();
    const state: FunctionMethodState = context?.reflectionFrame?.state as unknown as FunctionMethodState | undefined
      ?? {phase: "length", property: {phase: "init"}, values: [], index: 0};
    if (context?.reflectionFrame !== undefined) context.reflectionFrame.state = state as unknown as SandboxValue;
    const invocationContext: SandboxCallContext = {
      ...context,
      stack,
      thisValue: context?.thisValue,
      invokeClosure: context?.invokeClosure ?? ((callee, values, receiver) =>
        Promise.resolve(runCallTrampoline({callee, args: values, thisValue: receiver}, target => options.callClosure(target.callee, target.args, stack, target.thisValue), budget)))
    };
    const read = (value: SandboxValue, key: PropertyKey) => {
      if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference, state.property);
      const descriptor = getSandboxPropertyDescriptor(value, key, budget);
      return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, invocationContext);
    };
    const release = retainValues(budget, () => [applyArgs, state as unknown as SandboxValue]);
    try {
      if (state.phase === "length") {
        state.raw = await read(applyArgs, "length"); state.property = {phase: "init"}; state.phase = "length-number";
      }
      if (state.phase === "length-number") {
        const number = await sandboxNumber(state.raw, budget, invocationContext, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
        budget.allocateArrayLength(state.length); delete state.raw; delete state.conversion; state.phase = "items";
      }
      if (state.phase === "items" || state.phase === "item") {
        while (state.index! < state.length!) {
          if (state.phase === "items") {budget.visitNode(); state.phase = "item";}
          state.values!.push(await read(applyArgs, String(state.index)));
          state.property = {phase: "init"}; state.index!++; state.phase = "items";
        }
        state.phase = "call";
      }
      return await options.callClosure(target, state.values!, stack, thisValue);
    } finally {
      release();
    }
  })();
}
