import {executionCheckpoint} from "./generator.js";
import {classConstructorNode} from "../parse/class-constructor.js";
import {TailCallHandoff} from "./tail-call.js";
import {isFatalSandboxError, resumableBudgetErrors} from "./budget.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import {objectToPrimitive} from "./string-coercion.js";
import type { ClassElement, ClassNode } from "../parse.js";
import { getFunctionRealmPrototype, registerFunctionRealm, inheritExecution } from "./function-realm.js";
import { getFunctionLength } from "../parse/bindings.js";
import { functionSources } from "../parse/function-source.js";
import { dynamicNodeSources, dynamicValueSources } from "../parse/function-source.js";
import { accessorAdapter, restrictedArgumentsAccessors } from "./accessors.js";
import { createInterpretedClosure, executeClosure, type AsyncEvaluationContext, type AsyncEvaluationResult, type EvaluateAsyncNode } from "./async.js";
import { createReflectionFrame, type ReflectionFrame } from "./reflection-frame.js";
import { retainValues } from "./resources.js";
import { deferFunctionProperties, getSandboxPrototype, materializeFunctionProperties, storePrototype } from "./object-model.js";
import { defineDataProperty } from "./globals/object-array.js";
import { createCoercionContext, createNativeCallContext, suspendBudgetFailure } from "./interpreter.js";
import { captureScopeDataRoots, visitScopeDataRoots, type Scope } from "./scope.js";
import { appendScopeDataRoot } from "./scope-data-roots.js";
import { registerIndexedClosureCaptures } from "./indexed-closure-captures.js";
import { addPrivateElement, type PrivateName, type PrivateElement } from "./private-state.js";
import { hoistVarDeclarations } from "./var-hoist.js";
import { propertyFunctionName } from "./property-key.js";
import { constructionFrames, constructionStates, finishClassConstruction, type ConstructionState } from "./construction-state.js";
import type { GeneratorExpressionState } from "./generator-expression-state.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue, isSandboxClosure } from "./values.js";

export type Field = { element: Extract<ClassElement, { type: "PropertyDefinition" }>; key: string | symbol; privateName?: PrivateName };
type StaticElement = Field | { element: Extract<ClassElement, { type: "StaticBlock" }> };

export async function evaluateClass(
  node: ClassNode,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  callContext: SandboxCallContext
): Promise<AsyncEvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "class") throw new TypeError("Invalid class continuation.");
  const scope = restored?.scope ?? context.scope.child();
  if (restored === undefined && node.id !== undefined) scope.predeclare(node.id.name, "const");
  const progress: Extract<GeneratorExpressionState, {kind: "class"}> = restored === undefined
    ? {kind: "class", phase: "heritage", scope, parent: undefined, prototypeParent: undefined, keys: [], index: 0}
    : {...restored, keys: [...restored.keys]};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, progress]])
  };
  let classContext = { ...context, scope: progress.privateScope ?? scope, inferredName: undefined, strict: true };
  let parent = progress.parent;
  let prototypeParent = progress.prototypeParent;
  const fields: Field[] = [];
  const statics: StaticElement[] = [];
  let constructor: SandboxClosure | undefined;
  const release = retainValues(context.budget, () => [parent, prototypeParent, constructor, ...progress.keys, ...fields.map(field => field.key), ...statics.flatMap(field => "key" in field ? [field.key] : [])]);
  try {
    if (progress.phase === "heritage" && node.superClass !== undefined) {
      const result = await evaluateNode(node.superClass, classContext);
      if (result.kind !== "normal") return result;
      parent = result.value;
      if (parent !== null && (!isSandboxClosure(parent) || parent.construct === undefined))
        throw new TypeError("Class extends value is not a constructor or null.");
      progress.parent = parent;
      progress.phase = "prototype";
    }
    if (progress.phase === "prototype") {
      const frame = (progress.frame ??= createReflectionFrame("Class.heritage")) as ReflectionFrame;
      const native = {...callContext, ...createNativeCallContext(node, frame, classContext, context.callStack), reflectionFrame: frame};
      prototypeParent = parent === null ? null : await native.getProperty!(parent, "prototype");
      if (prototypeParent !== null && typeof prototypeParent !== "object")
        throw new TypeError("Class extends value has an invalid prototype.");
      delete progress.frame;
    }
    const derived = node.superClass !== undefined;
    if (progress.phase === "heritage" || progress.phase === "prototype") {
      for (const element of node.body.body) {
        if (element.type === "StaticBlock" || element.key.type !== "PrivateIdentifier") continue;
        progress.privateScope ??= scope.child();
        progress.privateScope.declarePrivateName(element.key.name);
      }
      if (progress.privateScope !== undefined) classContext = {...classContext, scope: progress.privateScope};
      progress.parent = parent;
      progress.prototypeParent = prototypeParent;
      progress.phase = "keys";
    }
    // Admit names and retain computed keys before assembling the inaccessible class.
    for (; progress.phase !== "static" && progress.index < node.body.body.length; progress.index++) {
      const element = node.body.body[progress.index]!;
      if (progress.phase === "keys" && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(classContext.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
        if (completion.type === "return") return {kind: "return", hasValue: true, value: completion.value as SandboxValue};
      }
      if (progress.phase === "keys" && !(context.generatorResume !== undefined &&
          context.generatorResume.completed !== true && context.generatorResume.yieldNodeId !== node.nodeId)) {
        try {context.budget.visitNode();}
        catch (error) {await suspendBudgetFailure(error, node, classContext);}
      }
      if (element.type === "StaticBlock" || element.type === "MethodDefinition" && element.kind === "constructor") continue;
      if (!element.computed) {
        const key = element.key.type === "PrivateIdentifier" ? `#${element.key.name}`
          : element.key.type === "Identifier" ? element.key.name : String((element.key as {value: string | number}).value);
        try {context.budget.allocateString(key);}
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          await suspendBudgetFailure(error, node, classContext);
        }
        continue;
      }
      if (progress.phase !== "key") {
        const result = await evaluateNode(element.key, classContext);
        if (result.kind !== "normal") return result;
        const frame = createReflectionFrame("Class.key");
        frame.state = result.value;
        progress.frame = frame;
        progress.phase = "key";
      }
      const frame = progress.frame as ReflectionFrame;
      let key: string | symbol;
      if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(classContext.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
        if (completion.type === "return") return {kind: "return", hasValue: true, value: completion.value as SandboxValue};
      }
      try {
        if (frame.phase === "key") {
          const native = {...callContext, ...createNativeCallContext(node, frame, classContext, context.callStack), reflectionFrame: frame};
          const value = frame.state;
          const primitive = value !== null && typeof value === "object"
            ? await objectToPrimitive(value, context.budget, {...native, getProperty: async (receiver, name) => {
              const result = await native.getProperty!(receiver, name, native.sourceReference, frame.property as PropertyOperationState);
              frame.property = {phase: "init"};
              return result;
            }}, new Set(), "string", false, frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
          frame.key = typeof primitive === "symbol" ? primitive : String(primitive);
          frame.state = undefined;
          frame.property = {phase: "init"};
          delete frame.conversion;
          frame.phase = "read";
        }
        key = frame.key as string | symbol;
        if (typeof key === "string") context.budget.allocateString(key);
      } catch (error) {
        if (frame.phase === "read" && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, classContext);
        throw error;
      }
      if (element.static && key === "prototype") throw new TypeError("Invalid static class property prototype.");
      progress.keys.push(key);
      delete progress.frame;
      progress.phase = "keys";
    }
    constructor = progress.classValue as SandboxClosure | undefined ?? createClassConstructor(node, { ...classContext, inferredName: context.inferredName }, evaluateNode, fields);
    const instancePrivate = classOrigins.get(constructor)!.privateMethods;
    const staticPrivate = new Map<PrivateName, PrivateElement>();
    const properties = materializeFunctionProperties(constructor);
    const prototype = properties.prototype as SandboxObject;
    if (progress.phase !== "static") {
      Object.defineProperty(properties, "prototype", { writable: false });
      if (derived) storePrototype(prototype, prototypeParent as object | null);
      if (isSandboxClosure(parent)) storePrototype(constructor, parent);
    }

    let keyIndex = 0;
    for (const element of node.body.body) {
      if (element.type === "StaticBlock") {
        statics.push({ element });
        continue;
      }
      if (element.type === "MethodDefinition" && element.kind === "constructor") continue;
      let key: string | symbol;
      const privateName = element.key.type === "PrivateIdentifier" ? classContext.scope.resolvePrivateName(element.key.name) : undefined;
      if (element.computed) {
        key = progress.keys[keyIndex++] as string | symbol;
      } else {
        key = privateName !== undefined ? `#${privateName.description}` : element.key.type === "Identifier" ? element.key.name : String((element.key as { value: string | number }).value);
      }
      if (element.type === "PropertyDefinition") {
        (element.static ? statics : fields).push({ element, key, ...(privateName === undefined ? {} : { privateName }) });
      } else if (progress.phase !== "static") {
        const home = element.static ? constructor : prototype;
        const accessor = element.kind === "get" || element.kind === "set" ? element.kind : undefined;
        const name = accessor === undefined ? propertyFunctionName(key) : `${accessor} ${propertyFunctionName(key)}`;
        const method = createInterpretedClosure(element.value, { ...classContext, inferredName: name }, evaluateNode, home);
        if (!deferFunctionProperties(method))
          Object.defineProperty(materializeFunctionProperties(method), "name", { value: name });
        if (privateName !== undefined) {
          const entries = element.static ? staticPrivate : instancePrivate;
          if (accessor === undefined) entries.set(privateName, { kind: "method", value: method });
          else {
            let entry = entries.get(privateName);
            if (entry === undefined) { entry = { kind: "accessor" }; entries.set(privateName, entry); }
            if (entry.kind !== "accessor") throw new TypeError("Invalid private accessor declaration.");
            entry[accessor] = method;
          }
          continue;
        }
        Object.defineProperty(
          element.static ? properties : prototype,
          key,
          accessor === undefined
            ? { value: method, configurable: true, writable: true, enumerable: false }
            : { [accessor]: accessorAdapter(method, accessor), configurable: true, enumerable: false }
        );
      }
    }
    if (progress.phase !== "static") {
      if (node.id !== undefined) scope.declare(node.id.name, "const", constructor);
      for (const [name, element] of staticPrivate) addPrivateElement(constructor, name, element);
      progress.classValue = constructor;
      progress.phase = "static";
      progress.index = 0;
    }
    for (; progress.index < statics.length; progress.index++) {
      const definition = statics[progress.index]!;
      if (progress.initializerScope === undefined) {
        progress.initializerScope = classContext.scope.child({}, {functionBoundary: true});
        progress.initializerScope.declare("this", "const", constructor);
        if (definition.element.type === "StaticBlock") hoistVarDeclarations(definition.element.body, progress.initializerScope);
      }
      await initializeElement(definition, constructor, constructor, classContext, evaluateNode, progress.initializerScope);
      delete progress.initializerScope;
    }
    if (node.type === "ClassDeclaration") {
      context.scope.declare(node.id.name, "let", constructor);
      return { kind: "normal", hasValue: false, value: undefined };
    }
    return { kind: "normal", hasValue: true, value: constructor };
  } finally {
    release();
  }
}

export type ClassOrigin = { node: ClassNode; scope: Scope; fields: Field[]; privateMethods: Map<PrivateName, PrivateElement>; sourceReference?: AsyncEvaluationContext["sourceReference"] };
export const classOrigins = new WeakMap<object, ClassOrigin>();

export function createClassConstructor(
  node: ClassNode,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  fields: Field[]
): SandboxClosure {
  const scope = context.scope;
  const classContext = { ...context, inferredName: undefined, strict: true };
  const constructorNode = classConstructorNode(node);
  const argumentsAccessor = restrictedArgumentsAccessors.get(context.budget.realm);
  const derived = node.superClass !== undefined;
  const appendCapturedValues = (append: (value: SandboxValue) => void): void => {
    if (classContext.sourceReference !== undefined) append(classContext.sourceReference);
    // Snapshot every field/method before descendants run. Native array hooks
    // must never receive the private vector or strip its retained captures.
    const length = fields.length;
    for (let index = 0; index < length; index++) {
      if (!(index in fields)) continue;
      const field = fields[index]!;
      if (field.privateName === undefined) append(field.key);
      else { append(field.key); append(field.privateName); }
    }
    for (const [name, element] of classOrigins.get(constructor)?.privateMethods ?? []) {
      append(name);
      if (element.kind === "accessor") { append(element.get); append(element.set); }
      else append(element.value);
    }
  };
  const constructor = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: node.id?.name ?? context.inferredName ?? "",
    length: getFunctionLength(constructorNode.params),
    sourceRange: functionSources.get(node),
    retainedValues: () => captureScopeDataRoots(scope, values => {
      appendCapturedValues(value => appendScopeDataRoot(values, value));
    }),
    call: () => { throw new TypeError("Class constructor cannot be invoked without 'new'."); },
    construct: async (args, invocation) => {
      const invocationContext = inheritExecution(classContext, invocation?.execution);
      const prototype = materializeFunctionProperties(constructor).prototype as SandboxObject;
      const newTarget = invocation?.newTarget ?? constructor!;
      const frame = invocation?.reflectionFrame?.operation === "Class.construct" ? invocation.reflectionFrame : undefined;
      const progress = (frame?.state ?? {receiver: {}, phase: "prototype", selected: undefined}) as {
        receiver: SandboxObject; phase: "prototype" | "install" | "body"; selected: SandboxValue
      };
      if (frame !== undefined) frame.state = progress;
      const state: ConstructionState = {constructor, newTarget, prototype, thisValue: undefined,
        thisScope: undefined, initialized: !derived, activeCalls: 1};
      try {
        const construction = createConstructionEnvironment(state, invocationContext, evaluateNode);
        if (!derived) {
          state.thisValue = progress.receiver;
          if (progress.phase === "prototype") {
            const targetPrototype = await invocation!.getProperty!(newTarget, "prototype");
            progress.selected = typeof targetPrototype === "object" && targetPrototype !== null ? targetPrototype
              : getFunctionRealmPrototype(newTarget, "Object", getSandboxPrototype(state.thisValue, invocationContext.budget)) as SandboxObject | null;
            progress.phase = "install";
          }
          if (progress.phase === "install") {
            if (progress.selected !== null) storePrototype(state.thisValue, progress.selected as object);
            progress.phase = "body";
          }
        }
        const result = await executeClosure(constructorNode, args, state.thisValue, {
          ...invocationContext,
          callee: constructor,
          compilation: invocation?.compilation ?? context.compilation,
          callStack: [...(invocation?.stack ?? context.callStack)],
          functionEnvironment: {newTarget, homeObject: prototype, construction, argumentsAccessor}
        }, evaluateNode, invocation?.executeSyncFrame === undefined ? invocation : {
          ...invocation,
          executeSyncFrame: async frame => {
            constructionFrames.set(state, frame);
            try {return await invocation.executeSyncFrame!(frame);}
            finally {constructionFrames.delete(state);}
          }
        });
        if (result instanceof TailCallHandoff) { result.construction = construction as unknown as SandboxValue; return result; }
        return finishClassConstruction(state, derived, result, invocation?.execution?.budget ?? context.budget, invocation?.stack ?? context.callStack);
      } finally {
        state.activeCalls--;
      }
    }
  });

  registerIndexedClosureCaptures(constructor, append => {
    visitScopeDataRoots(scope, append);
    appendCapturedValues(append);
  });
  classOrigins.set(constructor, { node, scope, fields, privateMethods: new Map(), sourceReference: classContext.sourceReference });
  registerFunctionRealm(constructor, context.budget);
  const dynamicSource = dynamicNodeSources.get(node);
  if (dynamicSource !== undefined) dynamicValueSources.set(constructor, dynamicSource);
  return constructor;
}

export function createConstructionEnvironment(
  state: ConstructionState,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode
): NonNullable<NonNullable<AsyncEvaluationContext["functionEnvironment"]>["construction"]> {
  const derived = classOrigins.get(state.constructor)!.node.superClass !== undefined;
  const construction = {
    derived,
    initialize: async (scope: Scope, execution: AsyncEvaluationContext) => {
      state.thisScope = scope;
      if (!derived) await initializeConstructionFields(state, execution, evaluateNode);
    },
    superConstructor: () => getSandboxPrototype(state.constructor, context.budget) as SandboxValue,
    initializeThis: async (receiver: SandboxValue, execution: AsyncEvaluationContext, resumed: boolean) => {
      const represented = execution.checkpointRoot !== undefined && execution.generatorYield !== undefined;
      if (!represented) state.activeCalls++;
      try {
        if (!resumed) {
          if (state.initialized) throw new ReferenceError("Super constructor may only initialize this once.");
          state.initialized = true;
          state.thisValue = receiver;
          state.thisScope?.declare("this", "const", receiver);
        }
        await initializeConstructionFields(state, execution, evaluateNode);
        return receiver;
      } finally {
        if (!represented) state.activeCalls--;
      }
    }
  };
  constructionStates.set(construction, state);
  return construction;
}

async function initializeConstructionFields(state: ConstructionState, context: AsyncEvaluationContext, evaluateNode: EvaluateAsyncNode): Promise<void> {
  const origin = classOrigins.get(state.constructor)!;
  if (state.fields === undefined) {
    for (const [name, element] of origin.privateMethods) addPrivateElement(state.thisValue, name, element);
    state.fields = {index: 0};
  }
  const progress = state.fields;
  try {
    for (; progress.index < origin.fields.length; progress.index++) {
      if (progress.scope === undefined) {
        progress.scope = origin.scope.child({}, {functionBoundary: true});
        progress.scope.declare("this", "const", state.thisValue);
      }
      await initializeElement(origin.fields[progress.index]!, state.thisValue, state.prototype, context, evaluateNode, progress.scope);
      progress.scope = undefined;
    }
  } finally {delete state.fields;}
}

async function initializeElement(
  definition: StaticElement,
  receiver: SandboxValue,
  homeObject: SandboxObject | SandboxClosure,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  scope: Scope
): Promise<void> {
  const element = definition.element;
  const initializer = element.type === "StaticBlock" ? element.body : element.value;
  const restored = element.nodeId === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(element.nodeId);
  let value: SandboxValue = restored?.kind === "field" ? restored.value : undefined;
  if (restored?.kind !== "field" && initializer !== undefined) {
    const result = await evaluateNode(initializer, { ...context,
      scope, functionEnvironment: { homeObject, classInitializer: true }, inferredName: "key" in definition ? propertyFunctionName(definition.key) : undefined });
    if (result.kind === "error") throw result.error;
    if (result.kind === "throw") throw result.value;
    value = result.hasValue ? result.value : undefined;
  }
  if ("key" in definition) {
    if (definition.privateName !== undefined) addPrivateElement(receiver, definition.privateName, { kind: "field", value });
    else {
      const frame = (restored?.kind === "field" ? restored.frame as unknown as ReflectionFrame : undefined) ?? createReflectionFrame("Reflect.defineProperty");
      const progress: GeneratorExpressionState = {kind: "field", value, frame: frame as unknown as SandboxValue};
      const fieldContext = context.checkpointRoot === undefined || element.nodeId === undefined ? context : {...context, scope,
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [element.nodeId, progress]])};
      const callContext = {...createCoercionContext(fieldContext), ...(fieldContext.checkpointRoot === undefined ? {} :
        createNativeCallContext(definition.element, frame, fieldContext, fieldContext.callStack))};
      try {
        if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === element.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
            fieldContext.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, element.nodeId, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        await defineDataProperty(receiver, definition.key, {value, configurable: true, writable: true, enumerable: true}, context.budget, callContext, true,
          frame.property as import("./property-operation-state.js").PropertyOperationState);
      } catch (error) {await suspendBudgetFailure(error, element, fieldContext);}
    }
  }
}
