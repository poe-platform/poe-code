import {isFatalHostError} from "./host-call.js";
import type {YieldExpression} from "../parse/parser.js";
import {TailCallHandoff, tailCallPositions, type InvocationResult} from "./tail-call.js";
import type {
  ArrowFunctionExpression,
  AwaitExpression,
  ForOfStatement,
  ReturnStatement,
  BlockStatement,
  FunctionDeclaration,
  FunctionExpression,
  ParseResult,
  SourceSpan
} from "../parse.js";
import { createGeneratorChannel, executionCheckpoint, type GeneratorCompletion } from "./generator.js";
import { asyncFunctionResultOwners, startAsyncFunction } from "./async-function-driver.js";
import { asyncGeneratorDrivers, bindAsyncGeneratorSignal } from "./async-generator-driver.js";
import { getBoundOtelSpan, type OtelSpan } from "../observability/otel.js";
import { isFatalSandboxError, type Budget } from "./budget.js";
import { createThrowCompletion, type EvaluationResult } from "./exceptions.js";
import type {
  InterpreterError,
  InterpreterSnapshot,
  LoopIterationSnapshot
} from "./interpreter.js";
import { bindPattern } from "./patterns.js";
import { createPendingPromiseCapability, prepareAwaitedPromise, requiresPromiseResolution, resolveSandboxValue } from "./promise.js";
import {promiseResolvingFunctions} from "./promise-resolvers.js";
import {promiseReplayContext} from "./promise-replay.js";
import {createReflectionFrame, type ReflectionFrame} from "./reflection-frame.js";
import type {GeneratorExpressionState} from "./generator-expression-state.js";
import { captureJobContext, runAsyncPrefix, suspendJob } from "./jobs.js";
import { CompileScope } from "./regex/compile-guard.js";
import { hasPromiseCancellation, awaitSandboxValue, awaitWithSignal } from "./cancel.js";
import { observeSandboxPromise } from "./promise-tracker.js";
import { captureScopeDataRoots, visitScopeDataRoots, type Scope } from "./scope.js";
import { appendScopeDataRoot } from "./scope-data-roots.js";
import { registerIndexedClosureCaptures } from "./indexed-closure-captures.js";
import { hoistVarDeclarations } from "./var-hoist.js";
import { prepareLegacyBlockFunctions } from "./legacy-block-functions.js";
import { createCoercionContext, createNativeCallContext, createPatternContext, suspendBudgetFailure } from "./interpreter.js";
import { createIntrinsicObject, getArrayValuesIntrinsic, getGuestFunctionProperty, getSandboxPrototype, markDescriptorObject, materializeFunctionProperties, setSandboxPrototype, storePrototype } from "./object-model.js";
import { getFunctionRealmPrototype, inheritExecution } from "./function-realm.js";
import { generatorPrototypes } from "./generator-prototypes.js";
import { retainValues, runResources } from "./resources.js";
import { functionSources, functionStrictness } from "../parse/function-source.js";
import { getRealmGlobalObject } from "./intrinsics.js";
import { restrictedArgumentsAccessors } from "./accessors.js";
import { createSandboxBox } from "./boxed.js";
import { createMappedSandboxArguments } from "./arguments.js";
import { getGeneratorOrigin, registerClosureOrigin, registerGeneratorOrigin, type GeneratorOrigin } from "./closure-origin.js";
import { constructionStates, type ConstructionState } from "./construction-state.js";
import {
  boundIdentifiers,
  containsParameterExpression,
  getFunctionLength,
  hoistedVarDeclarations
} from "../parse/bindings.js";
import {
  createSandboxArguments,
  createSandboxClosure,
  createSandboxGenerator,
  createSandboxPromise,
  allocateProducedSandboxValue,
  reconcileCompiledValues,
  isSandboxPromise,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxGenerator,
  type SandboxObject,
  type SandboxValue
} from "./values.js";

export type InterpreterYieldPoint = {
  kind: "await" | "generator-yield" | "loop-iteration" | "checkpoint";
  nodeId?: number;
  otelSpan?: OtelSpan;
  replayState?: unknown;
  snapshot: () => InterpreterSnapshot;
  span: SourceSpan;
};

type ResumeBreakpoint = Omit<InterpreterYieldPoint, "snapshot">;

export type AsyncInterpreterError = InterpreterError;

export type AsyncEvaluationResult = EvaluationResult<AsyncInterpreterError>;

export type AsyncEvaluationContext = {
  withJob?: ReturnType<typeof import("./jobs.js").captureJobContext>;
  resources?: import("./resources.js").RunResources;
  jobs?: import("./jobs.js").SandboxJobQueue;
  tailCalls?: ReadonlySet<import("../parse.js").CallExpression | import("../parse.js").TaggedTemplateExpression>;
  sourceReference?: Readonly<{ referrer: string }>;
  scriptScope?: Scope;
  evalCompletion?: boolean;
  callee?: SandboxClosure;
  strict?: boolean;
  inferredName?: string;
  functionEnvironment?: {
    argumentsAccessor?: SandboxClosure;
    classInitializer?: true;
    newTarget?: SandboxClosure;
    homeObject?: SandboxObject | SandboxClosure;
    construction?: {
      derived: boolean;
      initialize(scope: Scope, context: AsyncEvaluationContext): Promise<void>;
      superConstructor(): SandboxValue;
      initializeThis(receiver: SandboxValue, context: AsyncEvaluationContext, resumed: boolean): Promise<SandboxValue>;
    };
  };
  assertActive?: () => void;
  compilation?: CompileScope;
  activeLoopIterations: Map<number, LoopIterationSnapshot>;
  budget: Budget;
  callStack: string[];
  onYield?: (yieldPoint: InterpreterYieldPoint) => void;
  onSuspend?: () => void;
  onAwaitReady?: () => void;
  captureReplayState?: () => unknown;
  rootNode?: ParseResult;
  // Present only for source modules; functions hoisted during linking retain false.
  moduleInstantiated?: boolean;
  functionBody?: BlockStatement;
  restoredLoopIterations: Map<number, LoopIterationSnapshot>;
  resumeTarget?: { nodeId?: number };
  scope: Scope;
  signal?: AbortSignal;
  snapshot?: (scope: Scope) => InterpreterSnapshot;
  stats: {
    currentDataSize: number;
    nodeVisits: number;
    peakDataSize: number;
  };
  checkpointRoot?: ParseResult;
  shouldCheckpoint?: () => boolean;
  generatorYield?: (value?: SandboxValue, yieldNodeId?: number, yieldedResult?: SandboxValue) => Promise<GeneratorCompletion>;
  asyncGenerator?: boolean;
  asyncGeneratorFrame?: SandboxGenerator;
  asyncFunction?: boolean;
  captureGeneratorScope?: (scope: Scope, blocks?: ReadonlyMap<number, Scope>, completions?: ReadonlyMap<number, import("./exceptions.js").CompletionResult>, expressions?: ReadonlyMap<number, import("./generator-expression-state.js").GeneratorExpressionState>, statements?: ReadonlyMap<number, import("./statement-completion.js").StatementCompletionState>, completed?: {result: import("./exceptions.js").CompletionResult; reference?: import("./scope.js").BindingReference}) => void;
  restoredCompletedNode?: {result: import("./exceptions.js").CompletionResult; reference?: import("./scope.js").BindingReference};
  statementCompletions?: ReadonlyMap<number, import("./statement-completion.js").StatementCompletionState>;
  restoredStatementCompletions?: ReadonlyMap<number, import("./statement-completion.js").StatementCompletionState>;
  generatorExpressionStates?: ReadonlyMap<number, import("./generator-expression-state.js").GeneratorExpressionState>;
  restoredGeneratorExpressionStates?: ReadonlyMap<number, import("./generator-expression-state.js").GeneratorExpressionState>;
  finallyCompletions?: ReadonlyMap<number, import("./exceptions.js").CompletionResult>;
  restoredFinallyCompletions?: ReadonlyMap<number, import("./exceptions.js").CompletionResult>;
  generatorBlockScopes?: ReadonlyMap<number, Scope>;
  restoredGeneratorBlockScopes?: ReadonlyMap<number, Scope>;
  generatorResume?: {
    checkpoint?: boolean;
    completed?: boolean;
    sent: GeneratorCompletion[];
    yieldNodeId: number;
  };
};

export type EvaluateAsyncNode = (
  node: ParseResult,
  context: AsyncEvaluationContext
) => Promise<AsyncEvaluationResult>;

export function emitResumeBreakpoint(
  context: Pick<AsyncEvaluationContext, "onYield" | "snapshot" | "scope">,
  breakpoint: ResumeBreakpoint
): void {
  context.onYield?.({
    ...breakpoint,
    snapshot: () => context.snapshot?.(context.scope) ?? context.scope.snapshot()
  });
}

export async function evaluateArrowFunctionExpression(
  node: ArrowFunctionExpression,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode
): Promise<AsyncEvaluationResult> {
  return {
    kind: "normal",
    hasValue: true,
    value: createInterpretedClosure(node, context, evaluateNode)
  };
}

export async function evaluateFunctionExpression(
  node: FunctionExpression,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode
): Promise<AsyncEvaluationResult> {
  if (node.id === undefined) {
    return {
      kind: "normal",
      hasValue: true,
      value: createInterpretedClosure(
        node,
        context,
        evaluateNode,
        node.method === true ? context.functionEnvironment?.homeObject : undefined
      )
    };
  }

  const wrapperScope = context.scope.child();
  const closure = createInterpretedClosure(node, { ...context, scope: wrapperScope }, evaluateNode);
  wrapperScope.declare(node.id.name, "const", closure,
    functionStrictness.get(node) === false ? {silentImmutable: true} : undefined);

  return {
    kind: "normal",
    hasValue: true,
    value: closure
  };
}

const captureContextHasOwn = Object.hasOwn;

function createOwnedCaptureCollector(
  scope: Scope,
  sourceReference: AsyncEvaluationContext["sourceReference"],
  environment: AsyncEvaluationContext["functionEnvironment"],
  constructionState: ConstructionState | undefined
) {
  return (append: (value: SandboxValue) => void): void => {
    visitScopeDataRoots(scope, append);
    append(sourceReference);
    append(environment?.homeObject);
    append(environment?.newTarget);
    if (constructionState !== undefined) {
      append(constructionState.constructor);
      append(constructionState.newTarget);
      append(constructionState.prototype);
      append(constructionState.thisValue);
      if (constructionState.thisScope !== undefined)
        visitScopeDataRoots(constructionState.thisScope, append);
    }
  };
}

export function createInterpretedClosure(
  node: ArrowFunctionExpression | FunctionDeclaration | FunctionExpression,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  homeObject?: SandboxObject | SandboxClosure,
  initializeGeneratorPrototype = true
) {
  let ownsCaptureContext = false;
  // Calls install their own callee and suspension callbacks. Capturing the
  // creating frame would retain its callee outside the lexical environment.
  if (context.callee !== undefined || context.evalCompletion || context.checkpointRoot !== undefined || context.generatorYield !== undefined)
    context = {...context, callee: undefined, evalCompletion: undefined, checkpointRoot: undefined,
      generatorYield: undefined, captureGeneratorScope: undefined, asyncGeneratorFrame: undefined};
  if (node.type !== "ArrowFunctionExpression") {
    context = { ...context, functionEnvironment: { homeObject,
      argumentsAccessor: restrictedArgumentsAccessors.get(context.budget.realm) } };
    ownsCaptureContext = true;
  }
  if (node.type !== "ArrowFunctionExpression" && node.generator) {
    return createGeneratorClosure(node, context, evaluateNode, initializeGeneratorPrototype);
  }
  const construction = context.functionEnvironment?.construction;
  const constructionState = construction === undefined ? undefined : constructionStates.get(construction);

  const construct =
    node.type !== "ArrowFunctionExpression" &&
    !(node.type === "FunctionExpression" && node.method === true) &&
    !node.async
      ? async (args: readonly SandboxValue[], callContext?: SandboxCallContext) => {
          const invocationContext = inheritExecution(context, callContext?.execution);
          const frame = callContext?.reflectionFrame?.operation === "Function.construct" ? callContext.reflectionFrame : undefined;
          const progress = (frame?.state ?? {receiver: createIntrinsicObject({}), phase: "prototype", selected: undefined}) as {
            receiver: SandboxObject; phase: "prototype" | "install" | "body"; selected: SandboxValue
          };
          if (frame !== undefined) frame.state = progress;
          const thisValue = progress.receiver;
          const newTarget = callContext?.newTarget ?? closure;
          if (progress.phase === "prototype") {
            const prototype = callContext?.getProperty === undefined
              ? getGuestFunctionProperty(newTarget, "prototype")
              : await callContext.getProperty(newTarget, "prototype", callContext.sourceReference, frame?.property as import("./property-operation-state.js").PropertyOperationState);
            progress.selected = typeof prototype === "object" && prototype !== null ? prototype
              : getFunctionRealmPrototype(newTarget, "Object", getSandboxPrototype(thisValue, invocationContext.budget)) as SandboxValue;
            progress.phase = "install";
          }
          if (progress.phase === "install") {
            if (progress.selected !== null) storePrototype(thisValue, progress.selected as object);
            progress.phase = "body";
          }
          const result = await executeClosure(
            node,
            args,
            thisValue,
            {
              ...invocationContext,
              callee: closure,
              functionEnvironment: { newTarget, argumentsAccessor: context.functionEnvironment?.argumentsAccessor },
              compilation: callContext?.execution !== undefined || callContext?.compilation?.owner?.budget === invocationContext.budget ? callContext?.compilation : context.compilation,
              callStack: [...(callContext?.stack ?? context.callStack)]
            },
            evaluateNode,
            callContext
          );
          if (result instanceof TailCallHandoff) { result.constructThis = thisValue; return result; }
          return isConstructResult(result) ? result : thisValue;
        }
      : undefined;

  const appendCapturedValues = (append: (value: SandboxValue) => void): void => {
    append(context.sourceReference);
    append(context.functionEnvironment?.homeObject);
    append(context.functionEnvironment?.newTarget);
    if (constructionState !== undefined) {
      append(constructionState.constructor);
      append(constructionState.newTarget);
      append(constructionState.prototype);
      append(constructionState.thisValue);
      if (constructionState.thisScope !== undefined) {
        visitScopeDataRoots(constructionState.thisScope, append);
      }
    }
  };
  const appendCapturedRoots = (values: SandboxValue[]): void => {
    appendCapturedValues(value => appendScopeDataRoot(values, value));
  };
  const closure = createSandboxClosure({
    sourceRange: functionSources.get(node),
    guest: true,
    sandbox: true,
    length: getFunctionLength(node.params),
    ...(node.async ? { async: true } : {}),
    ...(node.type === "FunctionDeclaration" || node.type === "FunctionExpression"
      ? node.id === undefined
        ? { name: context.inferredName }
        : { name: node.id.name }
      : { name: context.inferredName }),
    ...(construct === undefined ? {} : { construct }),
    retainedValues: () => captureScopeDataRoots(context.scope, appendCapturedRoots),
    call: (args, callContext) => {
      const invocationContext = {
        ...inheritExecution(context, callContext?.execution),
        callee: closure,
        strict: functionStrictness.get(node) ?? true,
        compilation: callContext?.execution !== undefined || callContext?.compilation?.owner?.budget === context.budget ? callContext?.compilation : context.compilation,
        callStack: [...(callContext?.stack ?? context.callStack)]
      };
      if (!node.async)
        return executeClosure(node, args, callContext?.thisValue, invocationContext, evaluateNode, callContext);

      const initialize = async (onSuspend?: () => void) => {
        const parent = invocationContext.compilation;
        const operation = invocationContext.budget.acquireCompileOwner(false, parent?.owner);
        const compilation = new CompileScope(operation.owner, parent);
        const executionContext = {...invocationContext, compilation, onSuspend};
        const channel = createGeneratorChannel(async generatorYield => {
          try {
          const frameContext: AsyncEvaluationContext = {
            ...executionContext, withJob: executionContext.withJob?.(captureJobContext) ?? captureJobContext(), asyncFunction: true, asyncGenerator: false, asyncGeneratorFrame: undefined,
            ...(callContext?.executeSyncFrame === undefined ? {} : {
              rootNode: node.body, checkpointRoot: node.body, shouldCheckpoint: callContext.shouldCheckpoint
            }),
            functionBody: node.body.type === "BlockStatement" ? node.body : undefined,
            generatorResume: undefined, restoredGeneratorBlockScopes: undefined, restoredGeneratorExpressionStates: undefined,
            restoredFinallyCompletions: undefined, restoredStatementCompletions: undefined, restoredCompletedNode: undefined,
            finallyCompletions: undefined, statementCompletions: undefined,
            generatorBlockScopes: new Map(), generatorExpressionStates: new Map(),
            captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
              origin.completedNode = completed;
              origin.suspendedScope = current; origin.blockScopes = blocks;
              origin.finallyCompletions = completions; origin.expressionStates = expressions; origin.statementCompletions = statements;
            },
            generatorYield: (value, nodeId, yieldedResult) => {
              generator.state = "suspended";
              return generatorYield(value, nodeId, yieldedResult);
            }
          };
          const scope = await createClosureScope(node, args, callContext?.thisValue, frameContext, evaluateNode, origin);
          origin.scope = scope;
          const result = await evaluateNode(node.body, {...frameContext, scope, rootNode: node.body, checkpointRoot: node.body,
            shouldCheckpoint: callContext?.shouldCheckpoint ?? executionContext.shouldCheckpoint});
          const value = "hasValue" in result && result.hasValue ? result.value : undefined;
          if (invocationContext.budget.limits.dataSize !== undefined || compilation.tickets.size > 0) {
            reconcileCompiledValues(invocationContext.budget, [...scope.retainedDataRoots(), value], compilation, parent, [value]);
          }
          if (result.kind === "error") throw result.error;
          if (result.kind === "throw") throw result.value;
          return await prepareAsyncFunctionReturn(value, node.body, {...frameContext, scope}, origin);
          } finally {compilation.dispose(); operation.release();}
        });
        const generator = createSandboxGenerator(channel);
        const origin = registerGeneratorOrigin(generator, node, invocationContext.scope, invocationContext);
        origin.asyncFunction = true;
        if (callContext?.executeSyncFrame !== undefined) origin.syncFrame = {stack: [...invocationContext.callStack]};
        return generator;
      };
      return callContext?.executeSyncFrame === undefined
        ? startAsyncFunction(async onSuspend => ({generator: await initialize(onSuspend)}), invocationContext.budget, callContext, invocationContext.signal, invocationContext.onAwaitReady)
        : initialize().then(generator => callContext.executeSyncFrame!(generator));
    }
  });
  // Only a private context copy's own data fields have stable references.
  // Keep mutable payload reads and provider calls inside the collector; shared
  // contexts and missing fields retain their original, possibly inherited reads.
  registerIndexedClosureCaptures(closure,
    ownsCaptureContext && captureContextHasOwn(context, "scope") &&
    captureContextHasOwn(context, "sourceReference") && captureContextHasOwn(context, "functionEnvironment")
      ? createOwnedCaptureCollector(context.scope, context.sourceReference, context.functionEnvironment, constructionState)
      : append => {
    visitScopeDataRoots(context.scope, append);
    appendCapturedValues(append);
  });
  registerClosureOrigin(closure, node, context);
  return closure;
}

export async function prepareAsyncFunctionReturn(value: SandboxValue, body: ParseResult, context: AsyncEvaluationContext, origin: GeneratorOrigin): Promise<SandboxValue> {
  const restored = origin.returnResolution;
  if (restored !== undefined) value = "value" in restored ? restored.value : (restored.frame.state as {value: SandboxValue}).value;
  if (isSandboxPromise(value)) {
    const owner = asyncFunctionResultOwners.get(value)?.generator;
    if (owner !== undefined && getGeneratorOrigin(owner) === origin) throw new TypeError("Promise cannot resolve to itself.");
  }
  const anchor: ReturnStatement = {type: "ReturnStatement", nodeId: body.nodeId, span: body.span};
  try {
    if (restored !== undefined && ("value" in restored || restored.frame.call === undefined) &&
        context.generatorResume?.checkpoint && !context.generatorResume.completed && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, body.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (restored === undefined || "value" in restored) {
      const inspection = restored ?? {value};
      origin.returnResolution = inspection;
      if (!requiresPromiseResolution(value, context.budget, inspection.lookup ??= {})) return value;
    }
    const resolution = restored !== undefined && "resolve" in restored ? restored : {
      resolve: promiseReplayContext.exit(() => createPendingPromiseCapability(context.budget, createCoercionContext(context))).resolve,
      frame: createReflectionFrame("Promise.fulfill")
    };
    origin.returnResolution = resolution;
    await resolution.resolve.call([value], {...createCoercionContext(context), reflectionFrame: resolution.frame,
      ...createNativeCallContext(anchor, resolution.frame, context, context.callStack)});
    return promiseResolvingFunctions.get(resolution.resolve)!.promise;
  } catch (error) {
    try {await suspendBudgetFailure(error, body, context);}
    finally {delete origin.returnResolution;}
    throw error;
  }
}

export function executeAsyncFunction(
  execute: (onSuspend: () => void) => Promise<SandboxValue>,
  budget: Budget,
  signal?: AbortSignal,
  callContext?: SandboxCallContext
) {
  let completePrefix!: () => void;
  const synchronousPrefix = new Promise<void>((resolve) => {
    completePrefix = resolve;
  });
  const promise = new Promise<SandboxValue>((resolve, reject) => {
    runAsyncPrefix(async () => {
      try {
        const value = await execute(completePrefix);
        resolve(
          requiresPromiseResolution(value, budget)
            ? awaitSandboxValue(
                createSandboxPromise(resolveSandboxValue(value, { budget, context: callContext }), {
                  trackReplay: false
                }),
                signal,
                budget
              )
            : allocateProducedSandboxValue(value, budget)
        );
      } catch (error) {
        reject(isFatalSandboxError(error) || isFatalHostError(error) ? error
          : createThrowCompletion(error, budget, callContext?.stack ?? []).value);
      } finally {
        completePrefix();
      }
    }).catch((error: unknown) => {
      reject(error);
      completePrefix();
    });
  });
  return createSandboxPromise(promise, { synchronousPrefix });
}

function createGeneratorClosure(
  node: FunctionDeclaration | FunctionExpression,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  initializePrototype: boolean
) {
  const prototypes = !initializePrototype || runResources.getStore()?.functionSourceText === false ? undefined
    : generatorPrototypes.get(context.budget.realm)?.get(node.async === true);
  const appendCapturedValues = (append: (value: SandboxValue) => void): void => {
    append(context.sourceReference);
    append(context.functionEnvironment?.homeObject);
    append(context.functionEnvironment?.newTarget);
  };
  const appendCapturedRoots = (values: SandboxValue[]): void => {
    appendCapturedValues(value => appendScopeDataRoot(values, value));
  };
  const closure = createSandboxClosure({
    sourceRange: functionSources.get(node),
    guest: true,
    generator: true,
    sandbox: true,
    length: getFunctionLength(node.params),
    ...(node.id === undefined ? { name: context.inferredName } : { name: node.id.name }),
    retainedValues: () => captureScopeDataRoots(context.scope, appendCapturedRoots),
    call: async (args, callContext) => {
      // Parameter initializers may replace the prototype before instance creation.
      const release = prototypes === undefined ? undefined
        : retainValues(context.budget, () => [getGuestFunctionProperty(closure, "prototype")]);
      try {
        return await executeClosure(node, args, callContext?.thisValue, {
          ...inheritExecution(context, callContext?.execution), callee: closure,
          compilation: callContext?.execution !== undefined || callContext?.compilation?.owner?.budget === context.budget ? callContext?.compilation : context.compilation,
          callStack: [...(callContext?.stack ?? context.callStack)]
        }, evaluateNode, callContext);
      } finally {release?.();}
    }
  });
  if (prototypes !== undefined) {
    const prototype: SandboxObject = Object.create(null);
    markDescriptorObject(prototype);
    setSandboxPrototype(prototype, prototypes.instancePrototype);
    Object.defineProperty(materializeFunctionProperties(closure), "prototype", { value: prototype, writable: true });
    setSandboxPrototype(closure, prototypes.functionPrototype);
  }
  registerIndexedClosureCaptures(closure, append => {
    visitScopeDataRoots(context.scope, append);
    appendCapturedValues(append);
  });
  registerClosureOrigin(closure, node, context);
  return closure;
}

export function createGeneratorInstance(
  node: FunctionDeclaration | FunctionExpression,
  closure: SandboxClosure,
  scope: Scope,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode
): SandboxGenerator {
  // Legacy functions may lack the native nonconfigurable prototype property.
  const prototypes = Object.getOwnPropertyDescriptor(materializeFunctionProperties(closure), "prototype")?.configurable !== false
    ? undefined : generatorPrototypes.get(context.budget.realm)?.get(node.async === true);
  const candidate = prototypes === undefined ? undefined : getGuestFunctionProperty(closure, "prototype");
  const prototype = typeof candidate === "object" && candidate !== null ? candidate : prototypes?.instancePrototype;
  context = {...context, checkpointRoot: undefined, generatorResume: undefined,
    restoredGeneratorBlockScopes: undefined, restoredGeneratorExpressionStates: undefined,
    restoredFinallyCompletions: undefined, restoredStatementCompletions: undefined, restoredCompletedNode: undefined,
    finallyCompletions: undefined, statementCompletions: undefined};
  const channel = createGeneratorChannel(async generatorYield => {
    const result = await evaluateNode(node.body, {
      ...context, withJob: context.withJob?.(captureJobContext) ?? captureJobContext(), scope, asyncFunction: false, functionBody: node.body,
      rootNode: node.body, checkpointRoot: node.body,
      asyncGenerator: node.async, asyncGeneratorFrame: node.async ? generator : undefined,
      onSuspend: undefined, generatorBlockScopes: new Map(), generatorExpressionStates: new Map(),
      captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
        origin.completedNode = completed;
        origin.suspendedScope = current; origin.blockScopes = blocks;
        origin.finallyCompletions = completions; origin.expressionStates = expressions; origin.statementCompletions = statements;
      },
      generatorYield: (value, nodeId, yieldedResult) => {
        generator.state = "suspended";
        return generatorYield(value, nodeId, yieldedResult).then(completion => {
          generator.state = "running";
          return completion;
        });
      }
    });
    if (result.kind === "error") throw result.error;
    if (result.kind === "throw") throw result.value;
    return result.hasValue ? result.value : undefined;
  });
  const generator = createSandboxGenerator(channel, {async: node.async});
  if (node.async) bindAsyncGeneratorSignal(generator, context.signal, context.budget);
  if (prototype !== undefined) storePrototype(generator, prototype);
  const origin = registerGeneratorOrigin(generator, node, scope, context);
  return generator;
}

function isConstructResult(value: SandboxValue): boolean {
  return typeof value === "object" && value !== null;
}

export async function evaluateAwaitExpression(
  node: AwaitExpression,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode
): Promise<AsyncEvaluationResult> {
  const restored = context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId && node.nodeId !== undefined
    ? context.restoredGeneratorExpressionStates?.get(node.nodeId) : undefined;
  if (restored !== undefined && restored.kind !== "await") throw new TypeError("Invalid await preparation continuation.");
  if (restored === undefined && (context.asyncFunction || context.asyncGeneratorFrame !== undefined) && context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId) {
    return {kind: "normal", hasValue: true, value: await suspendAsyncFunctionValue(undefined, node, context)};
  }
  const replayState = context.captureReplayState?.();
  const argument = restored === undefined ? await evaluateNode(node.argument, context)
    : {kind: "normal" as const, value: restored.value};
  if (argument.kind !== "normal") return argument;

  if (context.asyncFunction || context.asyncGeneratorFrame !== undefined) {
    return {kind: "normal", hasValue: true, value: await suspendAwaitedExpression(argument.value, node, context, replayState)};
  }

  context.onSuspend?.();

  emitResumeBreakpoint(context, {
    kind: "await",
    replayState,
    nodeId: node.nodeId,
    ...(getBoundOtelSpan(argument.value) === undefined
      ? {}
      : { otelSpan: getBoundOtelSpan(argument.value) }),
    span: node.span
  });

  const leaveAwait = context.budget.enterAwait();

  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await suspendJob(awaitSandboxValue(argument.value, context.signal, context.budget, createCoercionContext(context)))
    };
  } finally {
    leaveAwait();
  }
}

export async function suspendAwaitedExpression(value: SandboxValue, node: AwaitExpression | ReturnStatement | YieldExpression,
  context: AsyncEvaluationContext, replayState = context.captureReplayState?.(), phase: "await" | "yield" | "return" | "resume-return" = "await"): Promise<SandboxValue> {
  const restored = context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId && node.nodeId !== undefined
    ? context.restoredGeneratorExpressionStates?.get(node.nodeId) : undefined;
  if (restored !== undefined && restored.kind !== "await") throw new TypeError("Invalid await preparation continuation.");
  if (restored !== undefined) value = restored.value;
  const frame = restored?.frame as unknown as ReflectionFrame | undefined ?? createReflectionFrame("Promise.resolve");
  const state: Extract<GeneratorExpressionState, {kind: "await"}> = {kind: "await", value, frame: frame as unknown as SandboxValue,
    ...(phase === "await" ? {} : {phase})};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {...context,
    generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])};
  const services = {...createCoercionContext(context), reflectionFrame: frame,
    ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, frame, context, context.callStack))};
  const release = retainValues(context.budget, () => [state.value, state.frame]);
  try {
    if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    return await suspendAsyncFunctionValue(value, node, context, replayState, services, phase);
  } catch(error) {await suspendBudgetFailure(error, node, context);throw error;}
  finally {release();}
}

export async function prepareIteratorValue(value: SandboxValue, node: ForOfStatement | YieldExpression,
  context: AsyncEvaluationContext, state: Extract<GeneratorExpressionState, {kind: "for-of-iterator" | "yield-delegate"}>) {
  const restored = context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId && node.nodeId !== undefined
    ? context.restoredGeneratorExpressionStates?.get(node.nodeId) : undefined;
  const preparing = restored !== undefined && (restored.kind === "for-of-iterator" || restored.kind === "yield-delegate") &&
    restored.kind === state.kind && restored.phase === state.phase && restored.frame !== undefined ? restored : undefined;
  state.awaited = preparing === undefined ? value : preparing.awaited;
  const frame = (preparing?.frame ?? createReflectionFrame("Promise.resolve")) as unknown as ReflectionFrame;
  state.frame = frame as unknown as SandboxValue;
  const services = {...createCoercionContext(context), reflectionFrame: frame,
    ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, frame, context, context.callStack))};
  const release = retainValues(context.budget, () => [state.awaited, state.frame]);
  try {
    if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    return await prepareAwaitedPromise(state.awaited, context.budget, services);
  } catch (error) {await suspendBudgetFailure(error, node, context); throw error;}
  finally {delete state.frame; delete state.awaited; release();}
}

export async function suspendIteratorValue(value: SandboxValue, node: ForOfStatement | YieldExpression,
  context: AsyncEvaluationContext, state: Extract<GeneratorExpressionState, {kind: "for-of-iterator" | "yield-delegate"}>,
  phase: "await" | "resume-return" = "await"): Promise<SandboxValue> {
  const restored = context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId && node.nodeId !== undefined
    ? context.restoredGeneratorExpressionStates?.get(node.nodeId) : undefined;
  const preparing = restored !== undefined && (restored.kind === "for-of-iterator" || restored.kind === "yield-delegate") &&
    restored.kind === state.kind && restored.phase === state.phase && restored.frame !== undefined ? restored : undefined;
  state.awaited = preparing === undefined ? value : preparing.awaited;
  const frame = (preparing?.frame ?? createReflectionFrame("Promise.resolve")) as unknown as ReflectionFrame;
  state.frame = frame as unknown as SandboxValue;
  const services = {...createCoercionContext(context), reflectionFrame: frame,
    ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, frame, context, context.callStack))};
  const release = retainValues(context.budget, () => [state.awaited, state.frame]);
  try {
    if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    return await suspendAsyncFunctionValue(state.awaited, node, context, undefined, services, phase);
  } catch (error) {await suspendBudgetFailure(error, node, context); throw error;}
  finally {delete state.frame; delete state.awaited; release();}
}

export type AsyncSuspensionContext = Pick<AsyncEvaluationContext, "scope" | "captureGeneratorScope" | "generatorBlockScopes" |
  "statementCompletions" | "restoredStatementCompletions" | "finallyCompletions" | "generatorExpressionStates" | "generatorYield" | "generatorResume" | "asyncFunction" | "asyncGeneratorFrame" |
  "budget" | "onYield" | "snapshot" | "onSuspend" | "captureReplayState" | "signal">;

export async function suspendAsyncFunctionValue(value: SandboxValue, node: ParseResult, context: AsyncSuspensionContext, replayState = context.captureReplayState?.(), callContext?: SandboxCallContext, phase: "await" | "yield" | "return" | "resume-return" = "await"): Promise<SandboxValue> {
  if (context.generatorYield === undefined) throw new TypeError("Missing async function suspension identity.");
  const prepared = prepareAwaitedPromise(value, context.budget, callContext);
  const awaited = prepared instanceof Promise ? await prepared : prepared;
  if (context.scope.resourceState?.awaitFrame !== undefined && context.scope.resourceState.awaitFrame === callContext?.reflectionFrame)
    delete context.scope.resourceState.awaitFrame;
  if (node.nodeId !== undefined && context.generatorExpressionStates?.get(node.nodeId)?.kind === "await") {
    const expressions = new Map(context.generatorExpressionStates);
    expressions.delete(node.nodeId);
    context = {...context, generatorExpressionStates: expressions};
  }
  const iteratorState = node.nodeId === undefined ? undefined : context.generatorExpressionStates?.get(node.nodeId);
  if (iteratorState?.kind === "for-of-iterator" || iteratorState?.kind === "yield-delegate") {delete iteratorState.frame; delete iteratorState.awaited;}
  const restoring = context.generatorResume !== undefined && context.generatorResume.completed !== true && context.generatorResume.yieldNodeId === node.nodeId;
  const cancelled = !restoring && context.signal?.aborted && !hasPromiseCancellation(awaited, context.signal);
  context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions, context.generatorExpressionStates, context.statementCompletions);
  context.onSuspend?.();
  const otelSpan = getBoundOtelSpan(value);
  if (!restoring) emitResumeBreakpoint(context, {kind: "await", nodeId: node.nodeId, span: node.span, replayState,
    ...(otelSpan === undefined ? {} : {otelSpan})});
  const leaveAwait = context.budget.enterAwait();
  const generator = context.asyncGeneratorFrame;
  const origin = generator === undefined ? undefined : getGeneratorOrigin(generator);
  if (generator !== undefined) {
    const driver = asyncGeneratorDrivers.get(generator);
    if (driver === undefined || origin === undefined) throw new TypeError("Missing async generator suspension owner.");
    driver.suspension = "await";
    origin.awaitPhase = phase;
  }
  // The channel's native continuation retains this invocation scope while it
  // is suspended. Keep its real roots visible to sibling realm reconciliation.
  const releaseScope = retainValues(context.budget, () => context.scope.retainedDataRoots());
  try {
    const completion = await context.generatorYield!(awaited, node.nodeId);
    if (context.generatorResume !== undefined) context.generatorResume.completed = true;
    // Record the await frame before cancellation unwinds it, including a
    // settled promise whose value would otherwise win the driver's race.
    if (cancelled && !(completion.type === "throw" && (isFatalSandboxError(completion.value) || isFatalHostError(completion.value)))) {
      observeSandboxPromise(awaited, true);
      await awaitWithSignal(awaited.promise, context.signal);
    }
    if (completion.type === "throw") throw completion.value;
    return completion.value as SandboxValue;
  } finally {releaseScope(); if (origin !== undefined) origin.awaitPhase = undefined; leaveAwait();}
}

export async function executeClosure(
  node: ArrowFunctionExpression | FunctionDeclaration | FunctionExpression,
  args: readonly SandboxValue[],
  thisValue: SandboxValue,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  callContext?: SandboxCallContext
): Promise<InvocationResult> {
  const parent = context.compilation;
  const operation = context.budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner, parent);
  context = { ...context, checkpointRoot: undefined, compilation, strict: functionStrictness.get(node) ?? true, tailCalls: tailCallPositions(node) };
  try {
    const execute = async (frameContext: AsyncEvaluationContext, origin?: GeneratorOrigin) => {
      const scope = await createClosureScope(node, args, thisValue, frameContext, evaluateNode, origin);
      const result: AsyncEvaluationResult = "generator" in node && node.generator
        ? {kind: "normal", hasValue: true, value: createGeneratorInstance(node, context.callee!, scope,
          {...frameContext, compilation: parent}, evaluateNode)}
        : await evaluateNode(node.body, {
        ...frameContext,
        asyncGenerator: false,
        asyncFunction: false,
        asyncGeneratorFrame: undefined,
        functionBody: node.body.type === "BlockStatement" ? node.body : undefined,
        scope
      });

      const tailCall = result.kind === "error" ? undefined : result.tailCall;
      const value = "hasValue" in result && result.hasValue ? result.value : undefined;
      const escaping = tailCall === undefined ? [value] : [tailCall.callee, tailCall.thisValue, ...tailCall.args];
      if (context.budget.limits.dataSize !== undefined || compilation.tickets.size > 0) {
        reconcileCompiledValues(
          context.budget,
          [...scope.retainedDataRoots(), ...escaping],
          compilation,
          parent,
          escaping
        );
      }

      if (result.kind === "error") {
        throw result.error;
      }

      if (result.kind === "throw") {
        throw result.value;
      }

      if (tailCall !== undefined) return tailCall;

      if (isBlockBody(node.body)) {
        return result.hasValue ? result.value : undefined;
      }

      return result.value;
    };
    if (callContext?.executeSyncFrame === undefined) return await execute(context);
    const channel = createGeneratorChannel(generatorYield => execute({
      ...context, rootNode: node.body, checkpointRoot: node.body, shouldCheckpoint: callContext.shouldCheckpoint,
      generatorResume: undefined, restoredGeneratorBlockScopes: undefined, restoredGeneratorExpressionStates: undefined,
      restoredFinallyCompletions: undefined, restoredStatementCompletions: undefined, restoredCompletedNode: undefined,
      generatorBlockScopes: new Map(), generatorExpressionStates: new Map(),
      finallyCompletions: undefined, statementCompletions: undefined,
      captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
        origin.completedNode = completed;
        origin.suspendedScope = current; origin.blockScopes = blocks;
        origin.finallyCompletions = completions; origin.expressionStates = expressions; origin.statementCompletions = statements;
      },
      generatorYield: (value, nodeId, yieldedResult) => {
        generator.state = "suspended";
        return generatorYield(value, nodeId, yieldedResult);
      }
    }, origin));
    const generator = createSandboxGenerator(channel);
    const origin = registerGeneratorOrigin(generator, node, context.scope, context);
    origin.syncFrame = {stack: [...context.callStack], ...("generator" in node && node.generator ? {callee: context.callee} : {})};
    return await callContext.executeSyncFrame(generator);
  } finally {
    compilation.dispose();
    operation.release();
  }
}

export async function createClosureScope(
  node: ArrowFunctionExpression | FunctionDeclaration | FunctionExpression,
  args: readonly SandboxValue[],
  thisValue: SandboxValue,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  origin?: GeneratorOrigin
): Promise<Scope> {
  const resumed = origin?.syncFrame?.parameters;
  const functionScope = resumed === undefined ? context.scope.child({}, { functionBoundary: true }) : origin!.scope;
  const hasParameterExpressions = node.params.some(containsParameterExpression);
  const separateParameters = hasParameterExpressions && functionStrictness.get(node) === false;
  const scope = separateParameters && resumed === undefined ? functionScope.child() : functionScope;
  const needsArguments = node.type !== "ArrowFunctionExpression"
    && !node.params.some(param => [...boundIdentifiers(param)].some(identifier => identifier.name === "arguments"))
    && (hasParameterExpressions || !isBlockBody(node.body) || !node.body.body.some(statement => {
      if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration")
        return statement.id?.name === "arguments";
      return statement.type === "VariableDeclaration" && statement.kind !== "var"
        && statement.declarations.some(declaration => [...boundIdentifiers(declaration.id)].some(identifier => identifier.name === "arguments"));
    }));
  const mapped = needsArguments && functionStrictness.get(node) === false
    && node.params.every(param => param.type === "Identifier");
  const argumentsPrototype = needsArguments
    ? getFunctionRealmPrototype(context.callee, "Object", getSandboxPrototype({}, context.budget)) : undefined;
  if (resumed === undefined && node.type !== "ArrowFunctionExpression") {
    if (functionStrictness.get(node) === false) {
      if (thisValue === null || thisValue === undefined)
        thisValue = getRealmGlobalObject(context.budget);
      else if (typeof thisValue !== "object") {
        thisValue = createSandboxBox(thisValue);
        const prototype = getSandboxPrototype(thisValue, context.budget);
        if (prototype !== null) setSandboxPrototype(thisValue, prototype, context.budget);
      }
    }
    const construction = context.functionEnvironment?.construction;
    if (construction?.derived === true) scope.predeclare("this", "const");
    else scope.declare("this", "const", thisValue);
    if (needsArguments) {
      context.budget.allocateArrayLength(args.length);
      if (!mapped) {
        const kind = functionStrictness.get(node) === false && !separateParameters ? "var" : "let";
        const restricted = context.functionEnvironment?.argumentsAccessor ?? restrictedArgumentsAccessors.get(context.budget.realm);
        if (context.scriptScope !== undefined || context.moduleInstantiated !== undefined)
          scope.declareDeferredArguments("arguments", kind, args, getArrayValuesIntrinsic(context.budget), restricted, argumentsPrototype);
        else scope.declare("arguments", kind, createSandboxArguments(args, undefined, getArrayValuesIntrinsic(context.budget), restricted, argumentsPrototype));
      }
    }
  }
  const parameters = resumed ?? {args, index: 0, ...(node.type === "ArrowFunctionExpression" || context.functionEnvironment?.construction === undefined ? {} : {initialize: true as const})};
  if (origin?.syncFrame !== undefined) {
    origin.scope = scope;
    origin.syncFrame.parameters = parameters;
  }
  const resumingParameters = resumed !== undefined && !parameters.initialize;
  if (parameters.initialize) {
    await context.functionEnvironment!.construction!.initialize(scope, context);
    delete parameters.initialize;
  }
  await bindParameters(node.params, args, scope, context, evaluateNode, separateParameters ? "let" : "var", parameters, resumingParameters);
  if (mapped) {
    const names = node.params.map(param => {if (param.type !== "Identifier") throw new TypeError("Invalid mapped parameter."); return param.name;});
    if (context.scriptScope !== undefined || context.moduleInstantiated !== undefined)
      scope.declareDeferredArguments("arguments", "var", args, getArrayValuesIntrinsic(context.budget), undefined, argumentsPrototype,
        {scope, names, callee: context.callee});
    else scope.declare("arguments", "var", createMappedSandboxArguments(
      args, names, scope, context.callee, getArrayValuesIntrinsic(context.budget), argumentsPrototype
    ));
  }
  const bodyScope = hasParameterExpressions
    ? scope.child({}, { functionBoundary: true })
    : scope;
  hoistVarDeclarations(node.body, bodyScope);
  prepareLegacyBlockFunctions(node, bodyScope);
  if (bodyScope !== scope) {
    for (const declaration of hoistedVarDeclarations([node.body])) {
      for (const declarator of declaration.declarations) {
        for (const identifier of boundIdentifiers(declarator.id)) {
          if (!scope.hasOwnBinding(identifier.name)) continue;
          const parameter = scope.lookup(identifier.name);
          if (parameter.found) bodyScope.assign(identifier.name, parameter.value);
        }
      }
    }
  }
  if (origin?.syncFrame !== undefined) {
    origin.scope = bodyScope;
    origin.syncFrame.parameters = undefined;
  }
  return bodyScope;
}

function isBlockBody(
  body: BlockStatement | ArrowFunctionExpression["body"]
): body is BlockStatement {
  return body.type === "BlockStatement";
}

async function bindParameters(
  params: ArrowFunctionExpression["params"],
  args: readonly SandboxValue[],
  scope: Scope,
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  kind: "let" | "var",
  progress: {index: number; rest?: SandboxValue[]},
  resumed: boolean
): Promise<void> {
  const names = new Set<string>();
  for (const param of params) {
    for (const identifier of boundIdentifiers(param)) {
      if (names.has(identifier.name)) continue;
      if (!resumed) scope.predeclare(identifier.name, kind);
      names.add(identifier.name);
    }
  }

  names.clear();
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index];
    if (index < progress.index) {
      if (param.type === "Identifier") names.add(param.name);
      continue;
    }
    progress.index = index;
    if (param.type === "Identifier") {
      if (names.has(param.name)) {
        await scope.assign(param.name, args[index]);
        continue;
      }
      names.add(param.name);
    }
    if (param.type === "RestElement") {
      const rest = progress.rest ?? args.slice(index);
      if (progress.rest === undefined) {
        const prototype = getSandboxPrototype(rest, context.budget);
        if (prototype !== null) setSandboxPrototype(rest, prototype, context.budget);
        context.budget.allocateArrayLength(rest.length);
        progress.rest = rest;
      }
      const binding = await bindPattern(param, rest, { kind, initialize: true }, scope, createPatternContext(context, scope, evaluateNode));
      if (!binding.ok) {
        if (binding.result.kind === "error") {
          throw binding.result.error;
        }
        if (binding.result.kind === "throw") {
          throw binding.result.value;
        }
      }
      return;
    }

    const binding = await bindPattern(
      param,
      args[index],
      { kind, initialize: true },
      scope,
      createPatternContext(context, scope, evaluateNode)
    );
    if (!binding.ok) {
      if (binding.result.kind === "error") {
        throw binding.result.error;
      }
      if (binding.result.kind === "throw") {
        throw binding.result.value;
      }
    }
  }
}

export function normalizeClosureResult(
  result: SandboxValue | Promise<SandboxValue> | PromiseLike<SandboxValue>,
  budget?: Budget
): SandboxValue {
  if (
    isSandboxPromise(result) &&
    (result.synchronousPrefix !== undefined || result.hostCall !== undefined)
  ) {
    return result;
  }

  return createSandboxPromise(resolveSandboxValue(result, { budget }), {
    ...(isSandboxPromise(result) ? { synchronousPrefix: Promise.resolve() } : {})
  });
}
