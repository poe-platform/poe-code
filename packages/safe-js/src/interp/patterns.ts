import {isFatalHostError} from "./host-call.js";
import type {
  ArrayPattern,
  AssignmentPattern,
  AssignmentProperty,
  Identifier,
  MemberExpression,
  ObjectPattern,
  ParseResult,
  RestElement,
  VariableDeclarationKind,
  VariableDeclarator
} from "../parse.js";
import type { AsyncEvaluationResult } from "./async.js";
import {createThrowCompletion, referenceErrorDiagnostics} from "./exceptions.js";
import type { BindingOperations, Scope } from "./scope.js";
import { Budget, isFatalSandboxError } from "./budget.js";
import { retainValues } from "./resources.js";
import { getSandboxPrototype, setSandboxPrototype } from "./object-model.js";
import { hasOwnSandboxProperty } from "./globals/object.js";
import { reflectionProperties } from "./globals/object-array.js";
import { isGuestHostObject } from "./host-capabilities.js";
import { guestProxyStates } from "./guest-proxy.js";
import { sandboxOwnKeys } from "./guest-proxy-own-keys.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { finishProxyGet } from "./guest-proxy-get.js";
import { acquireSandboxIterator, closeIterator, readIteratorResult, restoreSandboxIterator } from "./iteration.js";
import type { GeneratorExpressionState } from "./generator-expression-state.js";
import {
  type SandboxCallContext,
  ownEnumerableSandboxKeys,
  ownSandboxSymbolKeys,
  type SandboxArray,
  type SandboxObject,
  type SandboxValue
} from "./values.js";

type Pattern = VariableDeclarator["id"] | AssignmentPattern | MemberExpression | RestElement;
export type AssignmentReference = { object: SandboxValue; key: SandboxValue; superReceiver?: SandboxValue; privateName?: string; scope?: Scope; unresolvable?: true };

export type PatternTarget = { kind: VariableDeclarationKind; initialize?: true } | { assign: true };

export type PatternContext = {
  strict?: boolean;
  bindingOperations?: BindingOperations;
  unresolvableAssignmentTarget?: SandboxObject;
  restoredPatternState?(id: number): GeneratorExpressionState | undefined;
  withPatternState?(id: number, state: GeneratorExpressionState): PatternContext;
  readProperty?(node: ObjectPattern, state: Extract<GeneratorExpressionState, {kind: "object-pattern"}>, value: SandboxValue, key: PropertyKey): Promise<SandboxValue>;
  copyRest?(node: RestElement, value: Exclude<SandboxValue, null | undefined>, excludedKeys: ReadonlySet<PropertyKey>): Promise<SandboxObject>;
  acquireIterator?(node: ArrayPattern, value: SandboxValue): Promise<import("./iteration.js").SandboxIterator | undefined>;
  closeIterator?(node: ArrayPattern, state: Extract<GeneratorExpressionState, {kind: "array-pattern"}>, iterator: import("./iteration.js").SandboxIterator, preserveThrow: boolean): Promise<void>;
  readIteratorResult?(node: ArrayPattern, state: Extract<GeneratorExpressionState, {kind: "array-pattern"}>, iterator: import("./iteration.js").SandboxIterator, result: IteratorResult<SandboxValue>, property: "done" | "value"): Promise<{value: SandboxValue}>;
  invokeIterator?(node: ArrayPattern, state: Extract<GeneratorExpressionState, {kind: "array-pattern"}>, callee: SandboxValue, receiver: SandboxValue, args: readonly SandboxValue[], getter?: true, proxyTarget?: SandboxValue): Promise<SandboxValue>;
  assignMember?(pattern: MemberExpression, reference: AssignmentReference, value: SandboxValue): Promise<void>;
  prepareMemberReference?(pattern: MemberExpression): Promise<
    { ok: true; reference: AssignmentReference } | { ok: false; result: AsyncEvaluationResult }
  >;
  budget?: Budget;
  callContext?: SandboxCallContext;
  evaluate(node: ParseResult, inferredName?: string): Promise<AsyncEvaluationResult>;
  toPropertyKey(value: SandboxValue): string | symbol | Promise<string | symbol>;
  getProperty(value: SandboxValue, key: PropertyKey): SandboxValue | Promise<SandboxValue>;
  setProperty(target: SandboxValue, key: PropertyKey, value: SandboxValue): void | Promise<void>;
  setSuperProperty?(base: SandboxValue, receiver: SandboxValue, key: PropertyKey, value: SandboxValue): void | Promise<void>;
  setPrivateProperty?(target: SandboxValue, name: string, value: SandboxValue): void | Promise<void>;
};

export type BindPatternResult =
  | { ok: true }
  | {
      ok: false;
      result: AsyncEvaluationResult;
    };

export async function bindPattern(
  pattern: Pattern,
  value: SandboxValue,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext,
  reference?: AssignmentReference
): Promise<BindPatternResult> {
  switch (pattern.type) {
    case "Identifier":
      await bindIdentifier(pattern, value, target, scope, context, reference);
      return { ok: true };
    case "MemberExpression":
      if ("kind" in target) {
        throw new TypeError("Destructuring declarations cannot bind to member expressions.");
      }
      return bindMemberExpression(pattern, value, context, reference);
    case "AssignmentPattern":
      return bindAssignmentPattern(pattern, value, target, scope, context, reference);
    case "ArrayPattern":
      return bindArrayPattern(pattern, value, target, scope, context);
    case "ObjectPattern":
      return bindObjectPattern(pattern, value, target, scope, context);
    case "RestElement":
      return bindPattern(pattern.argument, value, target, scope, context, reference);
  }
}

async function bindIdentifier(
  pattern: Identifier,
  value: SandboxValue,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext,
  prepared?: AssignmentReference
): Promise<void> {
  if ("assign" in target || (target.kind === "var" && target.initialize !== true)) {
    if (prepared !== undefined) {
      if (prepared.scope !== undefined) return prepared.scope.assignOwnBinding(pattern.name, value, context.strict !== false);
      if (prepared.unresolvable !== true) {
        if (context.strict !== false && context.bindingOperations !== undefined &&
            !await context.bindingOperations.has(prepared.object as SandboxObject, pattern.name))
          throw new ReferenceError(`Cannot assign to undeclared binding '${pattern.name}'.`);
        return context.setProperty(prepared.object, pattern.name, value);
      }
      if (context.unresolvableAssignmentTarget !== undefined)
        return context.setProperty(context.unresolvableAssignmentTarget, pattern.name, value);
      throw new ReferenceError(`Cannot assign to undeclared binding '${pattern.name}'.`);
    }
    if (context.bindingOperations !== undefined) {
      const reference = await scope.resolveBinding(pattern.name, context.bindingOperations);
      if (reference.kind === "binding") return reference.scope.assignOwnBinding(reference.name, value, context.strict !== false);
      if (reference.kind === "object") {
        if (context.strict !== false && !await context.bindingOperations.has(reference.object, reference.name))
          throw new ReferenceError(`Cannot assign to undeclared binding '${pattern.name}'.`);
        return context.setProperty(reference.object, reference.name, value);
      }
      if (context.unresolvableAssignmentTarget !== undefined)
        return context.setProperty(context.unresolvableAssignmentTarget, pattern.name, value);
      throw new ReferenceError(`Cannot assign to undeclared binding '${pattern.name}'.`);
    }
    if ("assign" in target) {
      const binding = scope.lookup(pattern.name);
      if (!binding.found) {
        if (context.unresolvableAssignmentTarget !== undefined)
          return context.setProperty(context.unresolvableAssignmentTarget, pattern.name, value);
        throw new ReferenceError(`Cannot assign to undeclared binding '${pattern.name}'.`);
      }
      if (binding.kind === "const" && (context.strict !== false || !binding.silentImmutable)) {
        throw new TypeError(`Cannot assign to const '${pattern.name}'`);
      }
    }
    return scope.assign(pattern.name, value, context.setProperty, context.strict !== false);
  }

  scope.declare(pattern.name, target.kind, value);
}

async function bindAssignmentPattern(
  pattern: AssignmentPattern,
  value: SandboxValue,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext,
  reference?: AssignmentReference
): Promise<BindPatternResult> {
  const saved = pattern.nodeId === undefined ? undefined : context.restoredPatternState?.(pattern.nodeId);
  if (saved !== undefined && saved.kind !== "pattern-source") throw new TypeError("Invalid pattern default continuation.");
  if (saved !== undefined) value = saved.value;
  else if (value === undefined) {
    const defaultValue = await context.evaluate(
      pattern.right,
      pattern.left.type === "Identifier" ? pattern.left.name : undefined
    );
    if (defaultValue.kind !== "normal") return { ok: false, result: defaultValue };
    value = defaultValue.value;
  }

  const bindingContext = pattern.nodeId === undefined ||
    (pattern.left.type !== "ArrayPattern" && pattern.left.type !== "ObjectPattern" && pattern.left.type !== "MemberExpression") ? context
    : context.withPatternState?.(pattern.nodeId, { kind: "pattern-source", value }) ?? context;
  const release = context.budget === undefined ? () => undefined : retainValues(context.budget, () => [value]);
  try {
    return await bindPattern(pattern.left, value, target, scope, bindingContext, reference);
  } finally {
    release();
  }
}

async function bindPatternValue(
  pattern: Pattern,
  readValue: (reference?: AssignmentReference) => Promise<{ value: SandboxValue }>,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext,
  onRead?: (value: SandboxValue, reference?: AssignmentReference) => void,
  reference?: AssignmentReference
): Promise<BindPatternResult> {
  let member = pattern;
  while (member.type === "AssignmentPattern" || member.type === "RestElement")
    member = member.type === "AssignmentPattern" ? member.left : member.argument;
  if (reference === undefined && ("assign" in target || (target.kind === "var" && target.initialize !== true)) &&
      member.type === "Identifier" && context.bindingOperations !== undefined) {
    const binding = await scope.resolveBinding(member.name, context.bindingOperations);
    reference = {object: binding.kind === "object" ? binding.object : undefined, key: member.name,
      ...(binding.kind === "binding" ? {scope: binding.scope} : {}),
      ...(binding.kind === "unresolvable" ? {unresolvable: true as const} : {})};
  }
  if (reference === undefined && "assign" in target && member.type === "MemberExpression") {
    const prepared = await prepareMemberReference(member, context);
    if (!prepared.ok) return prepared;
    reference = prepared.reference;
  }
  let value: SandboxValue;
  const release =
    context.budget === undefined
      ? () => undefined
      : retainValues(context.budget, () => [reference?.object, reference?.key, reference?.superReceiver, value, ...(reference?.scope?.retainedDataRoots() ?? [])]);
  try {
    value = (await readValue(reference)).value;
    onRead?.(value, reference);
    return await bindPattern(pattern, value, target, scope, context, reference);
  } finally {
    release();
  }
}

async function bindArrayPattern(
  pattern: ArrayPattern,
  value: SandboxValue,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext
): Promise<BindPatternResult> {
  const budget = context.budget ?? new Budget();
  const resumed = pattern.nodeId === undefined ? undefined : context.restoredPatternState?.(pattern.nodeId);
  const saved = resumed?.kind === "iterator-acquire" ? undefined : resumed;
  if (saved !== undefined && saved.kind !== "array-pattern") throw new TypeError("Invalid array pattern continuation.");
  const callContext = context.callContext ?? { stack: [], thisValue: undefined, getProperty: context.getProperty };
  const iterator = saved === undefined ? context.acquireIterator === undefined
    ? await acquireSandboxIterator(value, budget, callContext) : await context.acquireIterator(pattern, value)
    : "kind" in saved.iterator ? await restoreSandboxIterator(saved.iterator, budget, callContext, undefined,
      saved.phase === "close" && saved.call !== undefined ? {method: "return", callee: saved.call.callee, getter: saved.call.getter} : undefined) : saved.iterator;
  if (iterator === undefined) throw new TypeError("Array destructuring requires an iterable.");
  const state: Extract<GeneratorExpressionState, {kind: "array-pattern"}> = saved === undefined
    ? {kind: "array-pattern", phase: "reference", index: 0, done: false, current: undefined, iterator}
    : {...saved, iterator};
  const elementContext = pattern.nodeId === undefined ? context : context.withPatternState?.(pattern.nodeId, state) ?? context;
  if (context.invokeIterator !== undefined && pattern.nodeId !== undefined)
    iterator.invokeOperation = (callee, receiver, args, getter, proxyTarget) => context.invokeIterator!(pattern, state, callee, receiver, args, getter, proxyTarget);
  const next = async (readValue = true): Promise<{ value: SandboxValue }> => {
    if (state.done) return {value: undefined};
    try {
      const result = state.iteration === undefined ? await iterator.next() : state.iteration as unknown as IteratorResult<SandboxValue>;
      if ((typeof result !== "object" && typeof result !== "function") || result === null)
        throw new TypeError("Iterator result must be an object.");
      state.iteration = result as unknown as SandboxValue;
      const read = async (property: "done" | "value"): Promise<{value: SandboxValue}> => {
        state.read = property;
        if (context.readIteratorResult !== undefined && (state.readProperty !== undefined || state.call === undefined))
          return context.readIteratorResult(pattern, state, iterator, result, property);
        if (state.call?.getter && context.invokeIterator !== undefined) {
          const call = state.call;
          if (!Array.isArray(call.args)) throw new TypeError("Invalid iterator getter arguments.");
          const value = await context.invokeIterator(pattern, state, call.callee, call.thisValue, call.args, true, call.proxyTarget);
          return {value: call.proxyTarget === undefined ? value : await finishProxyGet(call.proxyTarget, property, value, budget, callContext)};
        }
        return readIteratorResult(iterator, result, property, context.invokeIterator === undefined ? undefined
          : (callee, args, receiver) => context.invokeIterator!(pattern, state, callee, receiver, args, true),
          context.invokeIterator === undefined ? undefined : (callee, args, receiver) => context.invokeIterator!(pattern, state, callee, receiver, args, true, args[0]));
      };
      if (state.read !== "value") state.done = Boolean((await read("done")).value);
      return state.done || !readValue ? {value: undefined} : await read("value");
    } catch (error) {state.done = true; throw error;}
    finally {delete state.iteration; delete state.read;}
  };
  const clearReference = () => {
    delete state.referenceObject; delete state.referenceKey; delete state.superReceiver;
    delete state.privateName; delete state.referenceScope; delete state.referenceUnresolvable;
  };
  const close = async (completion: AsyncEvaluationResult): Promise<BindPatternResult> => {
    if (completion.kind === "error" && referenceErrorDiagnostics.has(completion.error))
      completion = createThrowCompletion(completion.error, budget, callContext.stack, completion.error.span);
    state.done = true;
    if (completion.kind === "error") {
      await closeIterator(iterator);
      return {ok: false, result: completion};
    }
    const {node: ignoredNode, tailCall: ignoredTail, stackFrames, ...metadata} = completion;
    state.phase = "close";
    state.closeCompletion = {...metadata, ...(stackFrames === undefined ? {} : {stackFrames: [...stackFrames]})};
    state.current = undefined; delete state.values; clearReference();
    if (context.closeIterator === undefined) await closeIterator(iterator, completion.kind === "throw");
    else await context.closeIterator(pattern, state, iterator, completion.kind === "throw");
    return completion.kind === "normal" ? {ok: true} : {ok: false, result: completion};
  };
  const release = retainValues(budget, () => [value, iterator.retainedValue, state.current, state.values, state.iteration,
    state.closeCompletion?.value, state.closeProperty, state.readProperty, state.referenceObject, state.referenceKey, state.superReceiver,
    ...(state.referenceScope?.retainedDataRoots() ?? [])]);
  try {
    if (state.phase === "close") {
      if (state.closeCompletion === undefined) throw new TypeError("Missing pattern close completion.");
      return await close(state.closeCompletion);
    }
    for (; state.index < pattern.elements.length; state.index++) {
      const element = pattern.elements[state.index];
      if (element === null) {
        state.phase = "value";
        await next(false);
      } else {
        const readValue = async (reference?: AssignmentReference): Promise<{value: SandboxValue}> => {
          state.phase = "value";
          if (reference !== undefined) {
            state.referenceObject = reference.object; state.referenceKey = reference.key;
            if (Object.hasOwn(reference, "superReceiver")) state.superReceiver = reference.superReceiver;
            state.referenceScope = reference.scope; state.referenceUnresolvable = reference.unresolvable;
            if (reference.privateName !== undefined) state.privateName = reference.privateName;
          }
          if (element.type !== "RestElement") return next();
          if (state.values === undefined) {
            state.values = [];
            const prototype = getSandboxPrototype(state.values, budget);
            if (prototype !== null) setSandboxPrototype(state.values, prototype, budget);
          }
          const rest = state.values as SandboxValue[];
          for (let entry = await next(); !state.done; entry = await next()) {
            budget.allocateArrayLength(rest.length + 1);
            rest.push(entry.value);
          }
          return {value: rest};
        };
        let binding: BindPatternResult;
        if (state.phase === "binding" || state.phase === "value") {
          const reference = Object.hasOwn(state, "referenceObject") ? {
            object: state.referenceObject, key: state.referenceKey,
            ...(Object.hasOwn(state, "superReceiver") ? {superReceiver: state.superReceiver} : {}),
            privateName: state.privateName, scope: state.referenceScope, unresolvable: state.referenceUnresolvable
          } : undefined;
          if (state.phase === "value") {state.current = (await readValue(reference)).value; state.phase = "binding"; delete state.values;}
          binding = await bindPattern(element, state.current, target, scope, elementContext, reference);
        } else binding = await bindPatternValue(element, readValue, target, scope, elementContext, current => {
          state.phase = "binding"; state.current = current; delete state.values;
        });
        if (!binding.ok) return state.done ? binding : await close(binding.result);
      }
      state.phase = "reference"; state.current = undefined; delete state.values; clearReference();
    }
    return state.done ? {ok: true} : await close({kind: "normal", hasValue: false, value: undefined});
  } catch (error) {
    if (!state.done && !isFatalSandboxError(error) && !isFatalHostError(error))
      await close(createThrowCompletion(error, budget, callContext.stack));
    throw error;
  } finally {release(); delete iterator.invokeOperation;}
}

async function bindObjectPattern(
  pattern: ObjectPattern,
  value: SandboxValue,
  target: PatternTarget,
  scope: Scope,
  context: PatternContext
): Promise<BindPatternResult> {
  if (value === undefined || value === null) {
    throw new TypeError("Object destructuring requires a non-nullish value.");
  }

  const saved = pattern.nodeId === undefined ? undefined : context.restoredPatternState?.(pattern.nodeId);
  if (saved !== undefined && saved.kind !== "object-pattern") throw new TypeError("Invalid object pattern continuation.");
  const excludedKeys = new Set<PropertyKey>(saved?.excludedKeys as PropertyKey[] | undefined);
  const excludedKeyValues = [...excludedKeys] as SandboxValue[];
  let state: Extract<GeneratorExpressionState, { kind: "object-pattern" }> | undefined;
  const release = context.budget === undefined ? () => undefined : retainValues(context.budget,
    () => [value, state?.property, state?.current, state?.key, state?.referenceObject, state?.referenceKey, state?.superReceiver, ...(state?.excludedKeys ?? []), ...(state?.referenceScope?.retainedDataRoots() ?? [])]);
  try {
    for (let index = saved?.index ?? 0; index < pattern.properties.length; index++) {
      const property = pattern.properties[index];
      state = saved !== undefined && index === saved.index ? { ...saved, excludedKeys: excludedKeyValues } : {
        kind: "object-pattern", phase: property.type === "RestElement" ? "reference" : "key",
        index, excludedKeys: excludedKeyValues, key: undefined, current: undefined
      };
      const currentState = state;
      const propertyContext = pattern.nodeId === undefined ? context : context.withPatternState?.(pattern.nodeId, state) ?? context;
      if (property.type !== "RestElement" && state.phase === "key") {
        const key = await evaluatePatternKey(property, propertyContext);
        if (!key.ok) return key;
        state.key = typeof key.value === "symbol" ? key.value : String(key.value);
        if (!excludedKeys.has(state.key)) excludedKeyValues.push(state.key);
        excludedKeys.add(state.key);
        state.phase = "reference";
      }
      const element = property.type === "RestElement" ? property : property.value;
      const binding = state.phase === "binding"
        ? await bindPattern(element, state.current, target, scope, propertyContext,
          Object.hasOwn(state, "referenceObject") ? { object: state.referenceObject, key: state.referenceKey, ...(Object.hasOwn(state, "superReceiver") ? {superReceiver: state.superReceiver} : {}), privateName: state.privateName, scope: state.referenceScope, unresolvable: state.referenceUnresolvable } : undefined)
        : await bindPatternValue(element,
          async reference => {
            currentState.phase = "value";
            if (reference !== undefined) {
              currentState.referenceObject = reference.object;
              currentState.referenceKey = reference.key;
              if (Object.hasOwn(reference, "superReceiver")) currentState.superReceiver = reference.superReceiver;
              currentState.referenceScope = reference.scope; currentState.referenceUnresolvable = reference.unresolvable;
              if (reference.privateName !== undefined) currentState.privateName = reference.privateName;
            }
            return {value: property.type === "RestElement"
              ? await (propertyContext.copyRest?.(property, value, excludedKeys) ?? copyObjectRestValue(value, excludedKeys, propertyContext))
              : await (propertyContext.readProperty?.(pattern, currentState, value, currentState.key as PropertyKey) ?? propertyContext.getProperty(value, currentState.key as PropertyKey))};
          },
          target, scope, propertyContext,
          current => {
            currentState.current = current;
            currentState.phase = "binding";
          }, Object.hasOwn(state, "referenceObject") ? {object: state.referenceObject, key: state.referenceKey,
            ...(Object.hasOwn(state, "superReceiver") ? {superReceiver: state.superReceiver} : {}),
            privateName: state.privateName, scope: state.referenceScope, unresolvable: state.referenceUnresolvable} : undefined);
      if (!binding.ok) return binding;
    }
    return { ok: true };
  } finally {
    release();
  }
}

async function bindMemberExpression(
  pattern: MemberExpression,
  value: SandboxValue,
  context: PatternContext,
  reference?: AssignmentReference
): Promise<BindPatternResult> {
  if (reference === undefined) {
    const prepared = await prepareMemberReference(pattern, context);
    if (!prepared.ok) return prepared;
    reference = prepared.reference;
  }
  if (!Object.hasOwn(reference, "superReceiver") && (reference.object === null || reference.object === undefined)) {
    throw new TypeError("Cannot assign properties of null or undefined.");
  }
  if (context.assignMember !== undefined) {
    await context.assignMember(pattern, reference, value);
    return {ok: true};
  }
  if (reference.privateName !== undefined) {
    if (context.setPrivateProperty === undefined) throw new TypeError("Private assignment context is unavailable.");
    await context.setPrivateProperty(reference.object, reference.privateName, value);
  } else {
    const key = await context.toPropertyKey(reference.key);
    if (Object.hasOwn(reference, "superReceiver")) {
      if (context.setSuperProperty === undefined) throw new TypeError("Super assignment context is unavailable.");
      await context.setSuperProperty(reference.object, reference.superReceiver, key, value);
    } else await context.setProperty(reference.object, key, value);
  }
  return { ok: true };
}

async function prepareMemberReference(
  pattern: MemberExpression,
  context: PatternContext
): Promise<
  { ok: true; reference: AssignmentReference } | { ok: false; result: AsyncEvaluationResult }
> {
  if (context.prepareMemberReference !== undefined) return context.prepareMemberReference(pattern);
  const object = await context.evaluate(pattern.object);
  if (object.kind !== "normal") {
    return { ok: false, result: object };
  }
  const property = pattern.computed
    ? await context.evaluate(pattern.property)
    : { kind: "normal" as const, value: getStaticPropertyName(pattern.property) };
  if (property.kind !== "normal") {
    return { ok: false, result: property };
  }
  return {
    ok: true,
    reference: { object: object.value, key: property.value }
  };
}

async function evaluatePatternKey(
  property: AssignmentProperty,
  context: PatternContext
): Promise<{ ok: true; value: PropertyKey } | { ok: false; result: AsyncEvaluationResult }> {
  return property.computed
    ? evaluateProperty(property.key, context)
    : { ok: true, value: getStaticPropertyName(property.key) };
}

async function evaluateProperty(
  property: MemberExpression["property"],
  context: PatternContext
): Promise<{ ok: true; value: PropertyKey } | { ok: false; result: AsyncEvaluationResult }> {
  const result = await context.evaluate(property);
  if (result.kind !== "normal") {
    return { ok: false, result };
  }
  return { ok: true, value: await context.toPropertyKey(result.value) };
}

function getStaticPropertyName(property: MemberExpression["property"]): string | number {
  if (property.type === "Identifier") {
    return property.name;
  }
  if (property.type === "StringLiteral" || property.type === "NumericLiteral") {
    return property.value;
  }
  if (property.type === "BigIntLiteral") {
    return BigInt(property.value).toString();
  }
  throw new TypeError(`Unsupported static property node '${property.type}'.`);
}

async function copyObjectRestValue(
  value: Exclude<SandboxValue, null | undefined>,
  excludedKeys: ReadonlySet<PropertyKey>,
  context: PatternContext
): Promise<SandboxObject> {
  const rest = Object.create(null) as SandboxObject;
  const budget = context.budget ?? new Budget();
  const callContext = context.callContext ?? { stack: [], thisValue: undefined, getProperty: context.getProperty };
  const proxy = typeof value === "object" && guestProxyStates.has(value);
  const prototype = getSandboxPrototype(rest, budget);
  if (prototype !== null) setSandboxPrototype(rest, prototype, budget);
  let keys: PropertyKey[] = [];
  const release = retainValues(budget, () => [value, rest, keys]);
  try {
    keys = proxy ? await sandboxOwnKeys(value, budget, callContext)
      : isGuestHostObject(value) ? ownEnumerableSandboxKeys(value, true)
        : [...Object.getOwnPropertyNames(reflectionProperties(value)), ...ownSandboxSymbolKeys(value)];
    for (const key of keys) {
      budget.visitNode();
      if (excludedKeys.has(key)) continue;
      const enumerable = proxy
        ? (await sandboxGetOwnPropertyDescriptor(value, key, budget, callContext))?.enumerable
        : hasOwnSandboxProperty(value, key, true);
      if (!enumerable) continue;
      defineProperty(rest, key, await context.getProperty(value, key));
    }
    return rest;
  } finally {
    release();
  }
}

function defineProperty(
  target: SandboxArray | SandboxObject,
  key: PropertyKey,
  value: SandboxValue
): void {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true
  });
}
