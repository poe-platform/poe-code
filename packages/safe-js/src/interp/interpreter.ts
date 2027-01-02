import {resumableBudgetErrors} from "./budget.js";
import {boundFunctionStates} from "./bound-function-state.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import {budgetCheckpointOperations, createReflectionFrame, reflectionKey, reflectionMethods, reflectionPaths, reflectionFrames, type ReflectionOperation, type ReflectionFrame} from "./reflection-frame.js";
import {iteratorHelperStates} from "./iterator-helper.js";
import {createIteratorHelperFrame, iteratorHelperMethods, iteratorHelperPaths, type IteratorHelperFrame} from "./iterator-helper-frame.js";
import {createPromiseThenFrame,promiseThenMethods,type PromiseThenFrame} from "./promise-then-frame.js";
import type {SavedCall} from "./iterator-consumer-state.js";
import {createNativeStringFrame, nativeStringMethods, type NativeStringFrame} from "./native-string-frame.js";
import {createIteratorConsumerState, iteratorConsumerMethods, type IteratorConsumerState} from "./iterator-consumer-state.js";
import {classConstructorNode, implicitConstructorCalls} from "../parse/class-constructor.js";
import {invokeRawClosure} from "./values.js";
import {TailCallHandoff, runCallTrampoline, type InvocationResult} from "./tail-call.js";
import { asyncFunctionResultOwners, asyncFunctionSuspensionNotifications, startAsyncFunction } from "./async-function-driver.js";
import { createGeneratorChannel, executionAwait, executionCheckpoint } from "./generator.js";
import { generatorMethods } from "./generator-prototypes.js";
import { advanceAsyncGenerator, asyncGeneratorDrivers } from "./async-generator-driver.js";
import { activePromiseTracker, observeSandboxPromise } from "./promise-tracker.js";
import { assertGuestStringCompilation } from "./string-compilation.js";
import { promiseReplayContext } from "./promise-replay.js";
import { createSandboxBox } from "./boxed.js";
import { legacyBlockFunctions, prepareLegacyEvalFunctions } from "./legacy-block-functions.js";
import { compileDynamicFunction } from "./dynamic-function.js";
import { activeFunctionRealmPrototypes, functionRealms, functionRealmBudgets, getFunctionRealm, intrinsicRealmContexts, inheritExecution } from "./function-realm.js";
import { getRealmGlobalObject, isRealmEval } from "./intrinsics.js";
import { createEvalSource } from "../parse/dynamic-source.js";
import { evalFunctionDeclarations } from "../parse/function-source.js";
import { hoistedVarDeclarations } from "../parse/bindings.js";
import { StatementCompletion } from "./statement-completion.js";
import { findPrivateElement, type PrivateName } from "./private-state.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { isSandboxModuleNamespace } from "./module-namespace.js";
import { bigIntOperation, type BigIntOperator } from "./bigint-operators.js";
import { accessorAdapter, readPropertyDescriptor, writePropertyDescriptor } from "./accessors.js";
import { hostObjectPrototypeRoot, getHostObjectOwnMember, noHostObjectMember, getHostObjectSymbolKeys, deleteHostObjectMember, getHostObjectKeys, getHostObjectMember, hasHostObjectMember, isGuestHostObject, setHostObjectMember } from "./host-capabilities.js";
import { propertyFunctionName, toPropertyKey } from "./property-key.js";
import { assertPromiseExecutionAllowed } from "./promise-tracker.js";
import { SandboxJobQueue, captureJobContext, runAsyncPrefix, suspendJob } from "./jobs.js";
import { awaitSandboxValue, withCancellationSignal } from "./cancel.js";
import { evaluateResourceScope, registerScopeResource, resourceSuspension } from "./resource-management.js";
import { getClosureOrigin, getGeneratorOrigin, registerGeneratorOrigin } from "./closure-origin.js";
import { retainValues, runResources } from "./resources.js";
import { templateObject, templateRawArrays } from "./template-objects.js";
import { classOrigins, evaluateClass } from "./classes.js";
import { constructionStates, finishClassConstruction } from "./construction-state.js";
import { defineDataProperty, getOwnEnumerableProperties, reflectionProperties } from "./globals/object-array.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "./string-coercion.js";
import type {
  ArrayExpression,
  ArrayPattern,
  AssignmentPattern,
  AssignmentExpression,
  ArrowFunctionExpression,
  AwaitExpression,
  BinaryExpression,
  BlockStatement,
  BooleanLiteral,
  CallExpression,
  ClassElement,
  ConditionalExpression,
  ContinueStatement,
  DoWhileStatement,
  EmptyStatement,
  Expression,
  Identifier,
  ExportDefaultDeclaration,
  ExportNamedDeclaration,
  ForInStatement,
  ForOfStatement,
  ForStatement,
  FunctionDeclaration,
  FunctionExpression,
  IfStatement,
  ImportExpression,
  LogicalExpression,
  MemberExpression,
  MetaProperty,
  NewExpression,
  NullLiteral,
  NumericLiteral,
  ObjectExpression,
  ObjectPattern,
  ParseResult,
  Property,
  RegexLiteral,
  BreakStatement,
  ReturnStatement,
  SequenceExpression,
  SourceSpan,
  SpreadElement,
  StringLiteral,
  SwitchStatement,
  TaggedTemplateExpression,
  TemplateLiteral,
  ThrowStatement,
  ThisExpression,
  TryStatement,
  UnaryExpression,
  UndefinedLiteral,
  UpdateExpression,
  ExpressionStatement,
  VariableDeclaration,
  VariableDeclarator,
  RestElement,
  WhileStatement
} from "../parse.js";
import type { YieldExpression } from "../parse/parser.js";
import {
  attachErrorSpan,
  formatErrorStack,
  replaceErrorStack
} from "../error/shape.js";
import {
  evaluateArrowFunctionExpression,
  evaluateFunctionExpression,
  evaluateAwaitExpression,
  emitResumeBreakpoint,
  suspendAsyncFunctionValue,
  suspendAwaitedExpression,
  suspendIteratorValue,
  prepareIteratorValue,
  createInterpretedClosure,
  normalizeClosureResult,
  type AsyncEvaluationContext,
  type AsyncEvaluationResult,
  type InterpreterYieldPoint
} from "./async.js";
import type { GeneratorCompletion } from "./generator.js";
import { isFatalHostError } from "./host-call.js";
import { Budget, isFatalSandboxError, SandboxError, type CompileOwner } from "./budget.js";
import {createRegexParseState, type RegexParseState} from "./regex/parse.js";
import { CompileScope, RegexCompileGuard } from "./regex/compile-guard.js";
import { containsResumeTarget } from "./resume-target.js";
import {
  createCapturedException,
  coerceThrownValue,
  createThrowCompletion,
  evaluateThrowStatement as evaluateThrowStatementResult,
  evaluateTryStatement as evaluateTryStatementResult,
  isCapturedException,
  isInterpreterError,
  referenceErrorDiagnostics,
  surfaceThrownValue
} from "./exceptions.js";
import {
  callArrayMethod,
  getArrayMember,
  isArrayMethodName,
  type ArrayMethodName,
  type ArrayMethodOptions
} from "./methods/array.js";
import { getFunctionMember, type FunctionMethodOptions } from "./methods/function.js";
import { createIntrinsicArray, createIntrinsicObject, getBoxedPrototype, getSandboxPropertyDescriptor, getSandboxPrototype, hasExplicitSandboxPrototype, isDefaultArrayMethod, isDefaultBoxedMethod, isGuestClosure, isTrackedIntrinsicObject, materializeFunctionProperties, setSandboxPrototype } from "./object-model.js";
import { guestProxyStates } from "./guest-proxy.js";
import { prepareGuestProxyCall } from "./guest-proxy-call.js";
import { constructGuestProxy } from "./guest-proxy-construct.js";
import { sandboxDeleteProperty } from "./guest-proxy-delete.js";
import { sandboxHasProperty } from "./guest-proxy-has.js";
import { finishProxyGet, sandboxGetProperty } from "./guest-proxy-get.js";
import { sandboxSetProperty } from "./guest-proxy-set.js";
import { sandboxOwnKeys } from "./guest-proxy-own-keys.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { sandboxGetPrototypeOf } from "./guest-proxy-prototype.js";
import { getStringIndex } from "./methods/string.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import {
  callMapMethod,
  getMapMember,
  isMapMethodName,
  type MapMethodName,
  type MapMethodOptions
} from "./methods/map.js";
import { callNumberMethod, getNumberMember, isNumberMethodName } from "./methods/number.js";
import { createPendingPromiseCapability, getPromiseMember, pendingPromiseRejectors } from "./promise.js";
import { importModuleNamespace } from "../modules/registry.js";
import { acquireSandboxIterator, closeIterator, readIteratorResult, restoreSandboxIterator } from "./iteration.js";
import { createIteratorResult } from "./iterator-result.js";
import type { BinaryConversionState, GeneratorExpressionState } from "./generator-expression-state.js";
import { assertCollectionMutable } from "./running-state.js";
import { getGeneratorMember } from "./methods/generator.js";
import { getGeneratorProperties } from "./generator-properties.js";
import { getRegexMember, setRegexMember } from "./methods/regex.js";
import { bindPattern, type BindPatternResult, type PatternContext } from "./patterns.js";
import {
  callStringMethod,
  getStringMember,
  isStringMethodName,
  validateStringMethodArguments
} from "./methods/string.js";
import {
  callSetMethod,
  getSetMember,
  isSetMethodName,
  type SetMethodName,
  type SetMethodOptions
} from "./methods/set.js";
import { evaluateInstanceof } from "./instanceof.js";
import { hasOwnSandboxProperty } from "./globals/object.js";
import { collectionIteratorState, isSandboxCollectionIterator } from "./collection-iterator.js";
import { getCollectionIteratorMember } from "./methods/collection-iterator.js";
import { isSandboxRegExpIterator, regexpIteratorState } from "./regexp-iterator.js";
import { isSandboxArguments } from "./arguments.js";
import { getRegExpIteratorMember } from "./methods/regexp-iterator.js";
import {
  getTypedArrayMember,
  setTypedArrayMember
} from "./globals/numeric-typed-array.js";
import { isNumericTypedArray } from "./typed-array.js";
import { dateString, dateTime, isSandboxDate } from "./date.js";
import {
  createSandboxGenerator,
  createSandboxRegex,
  createSandboxPromise,
  allocateProducedSandboxValue,
  ownSandboxSymbolKeys,
  isSandboxClosure,
  isSandboxGenerator,
  isSandboxMap,
  isSandboxPromise,
  getPromiseProperties,
  isSandboxRegex,
  getRegexProperties,
  getCollectionProperties,
  isSandboxSet,
  reconcileCompiledValues,
  type SandboxArray,
  type SandboxClosure,
  type SandboxCallContext,
  type SandboxGenerator,
  type SandboxMap,
  type SandboxObject,
  type SandboxPrimitive,
  type SandboxPromise,
  type SandboxSet,
  type SandboxValue
} from "./values.js";
import { Scope, visitScopeDataRoots, type BindingReference } from "./scope.js";
import { hoistVarDeclarations } from "./var-hoist.js";

export type InterpreterValue = SandboxValue;

export type InterpreterStats = {
  nodeVisits: number;
  currentDataSize: number;
  peakDataSize: number;
};

export type InterpreterSnapshot = {
  execution?: import("./values.js").SandboxPromise;
  bindings: Record<string, InterpreterValue>;
  loopIterations?: Record<string, LoopIterationSnapshot>;
  resumeNodeId?: number;
};

export type LoopIterationSnapshot =
  | number
  | {
      index: number;
      values: InterpreterValue[];
    };

export type InterpreterErrorCode = "LABEL_NOT_FOUND" | "UNBOUND_IDENTIFIER" | "UNSUPPORTED_NODE" | "UNCAUGHT_EXCEPTION";

export type InterpreterError = {
  code: InterpreterErrorCode;
  message: string;
  name: string;
  nodeId?: number;
  nodeType: ParseResult["type"];
  span: SourceSpan;
  stack: string;
};

export type InterpreterResult =
  | {
      ok: true;
      returnValue?: InterpreterValue;
      snapshot: InterpreterSnapshot;
      stats: InterpreterStats;
    }
  | {
      ok: false;
      error: InterpreterError;
      snapshot: InterpreterSnapshot;
      stats: InterpreterStats;
    };

export type InterpretOptions = {
  resources?: import("./resources.js").RunResources;
  shouldCheckpoint?: () => boolean;
  entryPointArgs?: number;
  sourceReference?: AsyncEvaluationContext["sourceReference"];
  modulePhase?: "link" | "evaluate";
  /** Skip unused public bindings; retained data is still reconciled. */
  captureSnapshot?: boolean;
  script?: { strict: boolean };
  assertActive?: () => void;
  onSuspend?: () => void;
  jobs?: SandboxJobQueue;
  nested?: boolean;
  compilation?: CompileScope;
  compileOwner?: CompileOwner;
  captureReplayState?: () => unknown;
  bindings?: Record<string, InterpreterValue>;
  budget?: Budget;
  onYield?: (yieldPoint: InterpreterYieldPoint) => void;
  onExecution?: (execution: import("./values.js").SandboxPromise) => void;
  scope?: Scope;
  signal?: AbortSignal;
  surfaceUnhandledThrows?: boolean;
  reportUnhandledThrows?: boolean;
  useScopeDirectly?: boolean;
  generatorYield?: (value?: SandboxValue, yieldNodeId?: number, yieldedResult?: SandboxValue) => Promise<GeneratorCompletion>;
  asyncGenerator?: boolean;
  generatorResume?: {
    sent: GeneratorCompletion[];
    yieldNodeId: number;
  };
  snapshot?: InterpreterSnapshot;
};

type EvaluationContext = AsyncEvaluationContext;

type EvaluationResult = AsyncEvaluationResult;
type MemberReference = { kind: "nullish" } | {
  kind: "resolved"; object: InterpreterValue; property: SandboxValue; privateName?: PrivateName; superReceiver?: { value: SandboxValue };
};

type HelperResult<TValue> =
  | {
      ok: true;
      value: TValue;
    }
  | {
      ok: false;
      result: EvaluationResult;
    };

type NodeHandler<TNode extends ParseResult> = (
  node: TNode,
  context: EvaluationContext
) => Promise<EvaluationResult>;

type DispatchTable = Partial<{
  [K in ParseResult["type"]]: NodeHandler<Extract<ParseResult, { type: K }>>;
}>;

const dispatchTable: DispatchTable = {
  ArrayExpression: evaluateArrayExpression,
  AssignmentExpression: evaluateAssignmentExpression,
  ArrowFunctionExpression: evaluateArrowFunction,
  AwaitExpression: evaluateAwait,
  BinaryExpression: evaluateBinaryExpression,
  BigIntLiteral: async (node, context) => {
    const saved = context.generatorResume === undefined || node.nodeId === undefined
      ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
    if (saved !== undefined && saved.kind !== "bigint-literal") throw new TypeError("Invalid BigInt literal continuation.");
    const state = {kind: "bigint-literal" as const, index: saved?.index ?? 0};
    if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
      ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
    };
    if (saved !== undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    try {
      while (state.index < node.value.length) {
        const units = Math.min(node.value.length - state.index,
          Math.max(1, (context.budget.limits.maxSteps ?? Infinity) - context.budget.stepsUsed));
        context.budget.visitNode(units);
        state.index += units;
      }
    } catch (error) { await suspendBudgetFailure(error, node, context); }
    const allocation = {};
    try { context.budget.setRetainedDataUsage(allocation, node.value.length); }
    catch (error) {
      if (isFatalSandboxError(error) && error.budget === "dataSize") resumableBudgetErrors.add(error);
      await suspendBudgetFailure(error, node, context);
    }
    try {
      return { kind: "normal", hasValue: true, value: BigInt(node.value) };
    } finally {
      context.budget.setRetainedDataUsage(allocation, 0);
    }
  },
  BlockStatement: evaluateBlockStatement,
  BooleanLiteral: evaluatePrimitiveLiteral,
  CallExpression: evaluateCallExpression,
  ClassDeclaration: (node, context) => evaluateClass(node, context, evaluateNode, createCoercionContext(context)),
  ClassExpression: (node, context) => evaluateClass(node, context, evaluateNode, createCoercionContext(context)),
  NewTargetExpression: async (_node, context) => ({ kind: "normal", hasValue: true, value: context.functionEnvironment?.newTarget }),
  Super: async (_node, context) => {
    const home = context.functionEnvironment?.homeObject;
    if (home === undefined) throw new ReferenceError("Super binding is unavailable.");
    return { kind: "normal", hasValue: true, value: getSandboxPrototype(home, context.budget) as SandboxValue };
  },
  ConditionalExpression: evaluateConditionalExpression,
  ContinueStatement: evaluateContinueStatement,
  DoWhileStatement: evaluateDoWhileStatement,
  EmptyStatement: evaluateEmptyStatement,
  ExportDefaultDeclaration: evaluateExportDefaultDeclaration,
  ExportNamedDeclaration: evaluateExportNamedDeclaration,
  ExpressionStatement: evaluateExpressionStatement,
  ForInStatement: evaluateForInStatement,
  ForOfStatement: evaluateForOfStatement,
  ForStatement: evaluateForStatement,
  FunctionDeclaration: evaluateFunctionDeclaration,
  FunctionExpression: evaluateFunction,
  IfStatement: evaluateIfStatement,
  Identifier: evaluateIdentifier,
  WithStatement: evaluateWithStatement,
  LogicalExpression: evaluateLogicalExpression,
  MemberExpression: evaluateMemberExpression,
  MetaProperty: evaluateMetaProperty,
  ImportExpression: async (node, context) => {
    const restored = context.generatorResume === undefined || node.nodeId === undefined
      ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
    if (restored !== undefined && restored.kind !== "dynamic-import") throw new TypeError("Invalid dynamic import continuation.");
    const source = restored === undefined ? await evaluateNode(node.source, context)
      : {kind:"normal" as const,hasValue:true,value:restored.source};
    if (source.kind !== "normal") return source;
    const state: Extract<import("./generator-expression-state.js").GeneratorExpressionState, {kind: "dynamic-import"}> =
      {...restored, kind: "dynamic-import", source: source.value};
    if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
      ...context,generatorExpressionStates:new Map([...(context.generatorExpressionStates ?? []), [node.nodeId,state]])
    };
    const retained: SandboxValue[] = [];
    const release = retainValues(context.budget,()=>[state.source,state.options,state.specifier,state.attributes,state.frame,
      state.capability?.promise,state.capability?.resolve,state.capability?.reject,state.entries,...retained]);
    try {
    if (state.phase === undefined) {
      const options = node.options === undefined ? {kind:"normal" as const,value:undefined}
        : await evaluateNode(node.options, context);
      if (options.kind !== "normal") return options;
      state.options = options.value;
      const {promise,resolve,reject} = createPendingPromiseCapability(context.budget,createCoercionContext(context));
      state.capability = {promise,resolve,reject};
      state.frame = createReflectionFrame("Import") as unknown as SandboxValue;
      state.phase = "specifier";
    }
    const frame = state.frame as unknown as ReflectionFrame;
    const callContext = {...createCoercionContext(context),reflectionFrame:frame,
      ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node,frame,context,context.callStack))};
    const capability = state.capability as import("../modules/registry.js").SourceImportCapability;
    const rejectNative = pendingPromiseRejectors.get(capability.promise)!;
    try {
      const importAttributes: Array<[string, string]> = state.entries ?? [];
      let namespace!: ReturnType<typeof importModuleNamespace>;
      try {
        if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            context.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        if (state.phase === "specifier") {
          state.specifier = await sandboxString(state.source,context.budget,callContext,new Set(),
            frame.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
          delete frame.conversion;
          state.phase = "with";
        }
        if (state.phase === "with") {
          if (state.options !== undefined) {
            if (typeof state.options !== "object" || state.options === null) throw new TypeError("Import options must be an object.");
            state.attributes = await callContext.getProperty!(state.options,"with",callContext.sourceReference,frame.property as PropertyOperationState);
          }
          state.phase = "attributes";
        }
        if (state.phase === "attributes" && state.attributes !== undefined) {
          if (typeof state.attributes !== "object" || state.attributes === null) throw new TypeError("Import attributes must be an object.");
          const values = await getOwnEnumerableProperties(state.attributes,"key+value",context.budget,callContext);
          retained.push(values);
          for (const [key,value] of values as Array<[string,SandboxValue]>) {
            if (typeof value !== "string") throw new TypeError("Import attribute values must be strings.");
            importAttributes.push([key,value]);
          }
          for (const [key] of importAttributes) {
            if (key !== "type") throw new TypeError(`Unsupported import attribute '${key}'.`);
          }
        }
        state.entries = importAttributes;
        state.phase = "load";
        const specifier = state.specifier!;
        const environment = context.scope.lookupModuleEnvironment();
        if (environment === undefined) throw new Error(`Unknown module '${specifier}'. No modules are registered.`);
        const load = () => importModuleNamespace(environment,specifier,context.sourceReference?.referrer ?? context.scope.lookupModuleId(),capability,importAttributes);
        namespace = context.withJob === undefined ? load() : context.withJob(load);
      } catch (error) {await suspendBudgetFailure(error, node, context);}
      if (namespace instanceof Promise) {
        void namespace.then(
          value => invokeBuiltinClosure(capability.resolve,[value],context.budget,callContext,undefined),
          error => {
            if (isFatalSandboxError(error) || isFatalHostError(error)) {
              const tracker = activePromiseTracker.getStore();
              if (isFatalSandboxError(error) && error.code === "budgetExceeded" && tracker !== undefined)
                tracker.recordFatalRejection(error);
              else rejectNative(error);
              return;
            }
            const value = coerceThrownValue(error,context.budget,context.callStack,node.span,true);
            return invokeBuiltinClosure(capability.reject,[value],context.budget,callContext,undefined);
          }
        ).catch(rejectNative);
      } else await invokeBuiltinClosure(capability.resolve,[namespace],context.budget,callContext,undefined);
    } catch (error) {
      const captured = isCapturedException(error) ? error : undefined;
      const reason = captured === undefined ? error : captured.reason;
      if (isFatalSandboxError(reason) || isFatalHostError(reason)) throw error;
      const value = coerceThrownValue(reason,context.budget,captured?.stackFrames ?? context.callStack,node.span,captured?.sandbox ?? true);
      await invokeBuiltinClosure(capability.reject,[value],context.budget,callContext,undefined);
    }
    return {kind:"normal",hasValue:true,value:capability.promise};
    } finally { release(); }
  },
  NewExpression: evaluateNewExpression,
  NullLiteral: evaluatePrimitiveLiteral,
  NumericLiteral: evaluatePrimitiveLiteral,
  RegexLiteral: evaluateRegexLiteral,
  ObjectExpression: evaluateObjectExpression,
  BreakStatement: evaluateBreakStatement,
  ReturnStatement: evaluateReturnStatement,
  SequenceExpression: evaluateSequenceExpression,
  StringLiteral: evaluatePrimitiveLiteral,
  SwitchStatement: evaluateSwitchStatement,
  TaggedTemplateExpression: evaluateTaggedTemplateExpression,
  TemplateLiteral: evaluateTemplateLiteral,
  ThrowStatement: evaluateThrowStatement,
  ThisExpression: evaluateThisExpression,
  TryStatement: evaluateTryStatement,
  UnaryExpression: evaluateUnaryExpression,
  UpdateExpression: evaluateUpdateExpression,
  VariableDeclaration: evaluateVariableDeclaration,
  WhileStatement: evaluateWhileStatement,
  YieldExpression: evaluateYieldExpression,
  UndefinedLiteral: evaluatePrimitiveLiteral
};

export async function interpret(
  node: ParseResult,
  options: InterpretOptions = {}
): Promise<InterpreterResult> {
  const budget = options.budget ?? new Budget();
  const operation = budget.acquireCompileOwner(
    false,
    options.compileOwner ?? options.compilation?.owner
  );
  const compilation = new CompileScope(operation.owner, options.compilation);
  try {
    const scope =
      options.scope === undefined
        ? new Scope(
            options.bindings,
            undefined,
            undefined,
            {
              chargeData: false
            },
            options.snapshot?.bindings
          ).child({}, { functionBoundary: true })
        : options.useScopeDirectly === true && options.bindings === undefined
          ? options.scope
          : options.scope.child(options.bindings ?? {}, {
              functionBoundary: true
            });
    const stats = { nodeVisits: 0 } as InterpreterStats;
    Object.defineProperties(stats, {
      currentDataSize: { enumerable: false, value: 0, writable: true },
      peakDataSize: { enumerable: false, value: 0, writable: true }
    });
    const activeLoopIterations = new Map<number, LoopIterationSnapshot>();
    const jobs = options.jobs ?? new SandboxJobQueue();
    if (options.script !== undefined && options.snapshot?.execution === undefined) {
      if (node.type !== "BlockStatement") throw new TypeError("Script execution requires a Script statement list.");
      const lexical = new Set<string>();
      const names = new Set<string>();
      const functions = new Set<string>();
      for (const declaration of hoistedVarDeclarations(node.body))
        for (const name of getDeclarationBindingNames(declaration)) names.add(name);
      for (const statement of node.body) {
        if (statement.type === "FunctionDeclaration" && statement.id !== undefined) {
          names.add(statement.id.name);
          functions.add(statement.id.name);
        } else if (statement.type === "ClassDeclaration") lexical.add(statement.id.name);
        else if (statement.type === "VariableDeclaration" && statement.kind !== "var")
          for (const name of getDeclarationBindingNames(statement)) lexical.add(name);
      }
      try {
        scope.validateScriptDeclarations(lexical, names, functions);
      } catch (error) {
        if (isFatalSandboxError(error)) throw error;
        const value = coerceThrownValue(error, budget, [], node.span, true);
        throw options.surfaceUnhandledThrows === true
          ? surfaceThrownValue(value, budget, [], node.span) : value;
      }
    }
    if (options.modulePhase !== "evaluate" && options.snapshot?.execution === undefined) hoistVarDeclarations(node, scope);
    if (options.script?.strict === false && node.type === "BlockStatement")
      prepareLegacyEvalFunctions(node.body, scope, { deletable: false });
    let execution = options.snapshot?.execution;
    const pendingYields: InterpreterYieldPoint[] = [];
    const reportYield = (point: InterpreterYieldPoint) => options.onYield?.({...point,
      snapshot: () => ({...point.snapshot(), ...(execution === undefined ? {} : {execution})})});
    const context: EvaluationContext = {
      withJob: captureJobContext(),
      resources: options.resources ?? runResources.getStore(), jobs,
      shouldCheckpoint: options.shouldCheckpoint,
      sourceReference: options.sourceReference,
      strict: options.script?.strict,
      evalCompletion: options.script !== undefined,
      scriptScope: options.script === undefined ? undefined : scope,
      assertActive: options.assertActive,
      compilation,
      budget,
      callStack: [],
      onYield: point => {
        if (options.onYield === undefined) return;
        if ((point.kind === "await" || point.kind === "checkpoint") && options.generatorYield === undefined) pendingYields.push(point);
        else reportYield(point);
      },
      onAwaitReady: () => {
        if (execution !== undefined && asyncFunctionResultOwners.get(execution)?.phase !== "running") {
          for (const point of pendingYields.splice(0)) reportYield(point);
        }
      },
      onSuspend: options.onSuspend,
      captureReplayState: options.captureReplayState,
      rootNode: node,
      moduleInstantiated: options.modulePhase === undefined ? undefined : options.modulePhase === "evaluate",
      scope,
      signal: options.signal,
      stats,
      activeLoopIterations,
      restoredLoopIterations: new Map(
        Object.entries(options.snapshot?.loopIterations ?? {}).map(([nodeId, iteration]) => [
          Number(nodeId),
          iteration
        ])
      ),
      generatorResume: options.generatorResume,
      generatorYield: options.generatorYield,
      asyncGenerator: options.asyncGenerator,
      resumeTarget: { nodeId: options.snapshot?.resumeNodeId }
    };
    // Foreign eval and dynamic constructors need this realm's global scope, not the private
    // lexical scope of either the owner script or its eventual caller.
    const realm = activeFunctionRealmPrototypes.get(budget.realm);
    if (realm !== undefined && !intrinsicRealmContexts.has(realm))
      intrinsicRealmContexts.set(realm, { ...context, scope: scope.globalScope() });
    if (options.modulePhase === "link") {
      if (node.type !== "BlockStatement") throw new TypeError("Module linking requires a statement list.");
      predeclareBlockBindings(node, context, true);
      return {ok: true, snapshot: {bindings: {}}, stats};
    }
    const evaluate = (context: EvaluationContext) => node.type === "VariableDeclaration" && node.disposal !== undefined
      ? evaluateResourceScope(scope, budget, {...createCoercionContext(context), ...resourceSuspension(context, node), onSuspend: context.onSuspend, signal: context.signal}, () => evaluateNode(node, context))
      : evaluateNode(node, context);
    const execute = async () => {
      const withJob = captureJobContext();
      context.withJob = withJob;
      if (options.generatorYield !== undefined) return evaluate(context);
      if (execution !== undefined && options.onSuspend !== undefined) {
        const driver = asyncFunctionResultOwners.get(execution);
        if (driver !== undefined) {
          const notify = asyncFunctionSuspensionNotifications.get(driver);
          asyncFunctionSuspensionNotifications.set(driver, checkpoint => {
            if (!checkpoint) options.onSuspend?.();
            notify?.(checkpoint);
          });
          if (driver.phase === "waiting" && driver.generator !== undefined &&
            getGeneratorOrigin(driver.generator)?.checkpoint !== true) options.onSuspend();
        }
      }
      execution ??= startAsyncFunction(async () => {
        const channel = createGeneratorChannel(generatorYield => evaluate({...context, withJob: context.withJob?.(captureJobContext) ?? captureJobContext(),
          checkpointRoot: node, asyncFunction: true, onSuspend: undefined, generatorYield, generatorBlockScopes: new Map(), generatorExpressionStates: new Map(),
          captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
            origin.completedNode = completed;
            origin.suspendedScope = current; origin.blockScopes = blocks;
            origin.finallyCompletions = completions; origin.expressionStates = expressions; origin.statementCompletions = statements;
          }
        }));
        const generator = createSandboxGenerator(channel);
        const origin = registerGeneratorOrigin(generator, node, scope, context);
        origin.asyncFunction = true;
        origin.executionRoot = {
          ...(options.entryPointArgs === undefined ? {} : {entryPointArgs: options.entryPointArgs}),
          ...(context.strict === undefined ? {} : {strict: context.strict}),
          ...(context.evalCompletion ? {script: true} : {}),
          ...(context.moduleInstantiated === undefined ? {} : {moduleInstantiated: context.moduleInstantiated})
        };
        return {generator};
      }, budget, undefined, options.signal, checkpoint => {
        if (!checkpoint) options.onSuspend?.();
        context.onAwaitReady?.();
      }, false);
      options.onExecution?.(execution);
      observeSandboxPromise(execution, true);
      await execution.synchronousPrefix;
      return await (asyncFunctionResultOwners.get(execution)?.phase === "waiting"
        ? withJob(() => suspendJob(execution!.promise)) : execution.promise) as unknown as EvaluationResult;
    };
    let evaluation = await withCancellationSignal(options.signal, () =>
      // A reported async prefix must suspend its own job, not release its caller.
      // Joined host operations without a prefix still share the caller's token.
      options.nested ? runAsyncPrefix(execute, options.onSuspend === undefined) : jobs.run(execute)
    );
    if (!options.nested) await jobs.drain();
    context.onAwaitReady?.();
    if ((options.script !== undefined || options.modulePhase === "evaluate") && evaluation.kind === "error" && referenceErrorDiagnostics.has(evaluation.error)) {
      evaluation = createThrowCompletion(evaluation.error, budget, context.callStack, evaluation.error.span);
    }
    const snapshot = options.captureSnapshot === false ? {bindings: {}} : {...scope.snapshot(), execution};
    reconcileDataBudget(
      budget,
      stats,
      scope,
      "hasValue" in evaluation && evaluation.hasValue ? evaluation.value : undefined,
      compilation,
      options.compilation
    );

    if (evaluation.kind === "error") {
      return {
        ok: false,
        error: evaluation.error,
        snapshot,
        stats
      };
    }

    if (evaluation.kind === "throw") {
      if (options.reportUnhandledThrows === true) {
        const surfaced = surfaceThrownValue(evaluation.value, budget, evaluation.stackFrames, evaluation.span);
        return {
          ok: false,
          error: {
            code: "UNCAUGHT_EXCEPTION",
            name: surfaced.name as string,
            message: surfaced.message as string,
            stack: surfaced.stack as string,
            span: evaluation.span ?? node.span,
            nodeType: node.type
          },
          snapshot,
          stats
        };
      }
      if (options.surfaceUnhandledThrows === true) {
        throw surfaceThrownValue(evaluation.value, budget, evaluation.stackFrames, evaluation.span);
      }

      throw evaluation.value;
    }

    if (
      (evaluation.kind === "break" || evaluation.kind === "continue") &&
      evaluation.label !== undefined
    ) {
      return {
        ok: false,
        error: createError(
          "LABEL_NOT_FOUND",
          evaluation.node ?? node,
          `Label '${evaluation.label}' not found`
        ),
        snapshot,
        stats
      };
    }

    if (evaluation.hasValue) {
      return {
        ok: true,
        returnValue: evaluation.value,
        snapshot,
        stats
      };
    }

    return {
      ok: true,
      snapshot,
      stats
    };
  } catch (error) {
    if (isFatalSandboxError(error)) attachErrorSpan(error, node.span);
    throw error;
  } finally {
    compilation.dispose();
    operation.release();
  }
}

export { Scope } from "./scope.js";

// A failed child call cannot be resumed by repeating its enclosing native operation.
const failedNativeCalls = new WeakSet<SandboxError>();

export async function suspendBudgetFailure(error: unknown, node: Pick<ParseResult, "nodeId" | "span">, context: EvaluationContext, completed?: AsyncEvaluationContext["restoredCompletedNode"]): Promise<void> {
  if (isFatalSandboxError(error) && failedNativeCalls.has(error)) throw error;
  if (context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined &&
      (context.generatorResume === undefined || context.generatorResume.completed) &&
      isFatalSandboxError(error) && (error.budget === "steps" || resumableBudgetErrors.has(error))) {
    resumableBudgetErrors.delete(error);
    context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
      context.generatorExpressionStates, context.statementCompletions, completed);
    if (context.withJob === undefined) SandboxJobQueue.requestFailureCheckpoint();
    else context.withJob(() => SandboxJobQueue.requestFailureCheckpoint());
    emitResumeBreakpoint(context, {kind: "checkpoint", nodeId: node.nodeId, span: node.span});
    await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
  }
  throw error;
}

export async function evaluateNode(
  node: ParseResult,
  context: EvaluationContext,
  onReference?: (reference: BindingReference) => void
): Promise<EvaluationResult> {
  const checkpointRoot = context.checkpointRoot;
  const canCheckpoint = checkpointRoot !== undefined && checkpointRoot === context.rootNode;
  const resumedExpression = node.nodeId === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  const resourceScope = (node.nodeId === undefined ? undefined : context.restoredGeneratorBlockScopes?.get(node.nodeId)) ??
    (resumedExpression?.kind === "for" ? resumedExpression.loopScope :
      resumedExpression !== undefined && "scope" in resumedExpression ? resumedExpression.scope as Scope : context.scope);
  const resumingCleanup = context.generatorResume?.yieldNodeId === node.nodeId &&
    (resourceScope.resourceState?.cleanup?.frame?.operation === "Scope.dispose" || resourceScope.resourceState?.awaitFrame !== undefined);
  const resumingCall = resumingCleanup || resumedExpression !== undefined && (
    "enter" in resumedExpression && resumedExpression.enter === true ||
    "conversion" in resumedExpression && resumedExpression.conversion !== undefined ||
    "phase" in resumedExpression && resumedExpression.phase === "compute" ||
    (resumedExpression.kind === "template" || resumedExpression.kind === "object") && resumedExpression.phase !== undefined ||
    resumedExpression.kind === "declaration" && resumedExpression.property !== undefined ||
    resumedExpression.kind === "for-of-iterator" && (resumedExpression.closeProperty !== undefined || resumedExpression.readProperty !== undefined ||
      "kind" in resumedExpression.iterator && resumedExpression.iterator.kind === "async-from-sync" && resumedExpression.iterator.read?.lookup !== undefined) ||
    resumedExpression.kind === "yield-delegate" && (resumedExpression.property !== undefined || "kind" in resumedExpression.iterator &&
      resumedExpression.iterator.kind === "async-from-sync" &&
      (resumedExpression.iterator.operation !== undefined || resumedExpression.iterator.read?.lookup !== undefined)) ||
    "phase" in resumedExpression && resumedExpression.phase === "admit" ||
    resumedExpression.kind === "bigint-literal" || resumedExpression.kind === "regex-literal" || resumedExpression.kind === "class" || resumedExpression.kind === "iterator-acquire" ||
    resumedExpression.kind === "for-in" && (resumedExpression.phase === "keys" || resumedExpression.phase === "check") ||
    "call" in resumedExpression && (resumedExpression.call?.frame !== undefined || resumedExpression.call?.consumer !== undefined) ||
    "fieldYield" in resumedExpression && resumedExpression.fieldYield !== undefined || "frame" in resumedExpression && resumedExpression.frame !== undefined || "consumer" in resumedExpression && resumedExpression.consumer !== undefined);
  const checkpoint = context.generatorResume !== undefined && !context.generatorResume.completed
    ? undefined : context.withJob === undefined ? SandboxJobQueue.checkpoint(!canCheckpoint)
      : context.withJob(() => SandboxJobQueue.checkpoint(!canCheckpoint));
  if (checkpoint !== undefined) {
    try {await checkpoint;}
    catch (error) {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      return createThrowCompletion(error, context.budget, context.callStack, node.span);
    }
  }
  // Accounting can stop after evaluation has already performed observable work.
  const completed = context.generatorResume !== undefined && !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId
    ? context.restoredCompletedNode : undefined;
  const resumingCheckpoint = (completed !== undefined || !resumingCall) && context.generatorResume?.checkpoint === true && !context.generatorResume.completed &&
    context.generatorResume.yieldNodeId === node.nodeId;
  if (canCheckpoint && context.generatorYield !== undefined && node.nodeId !== undefined &&
      (resumingCheckpoint || ((context.generatorResume === undefined || context.generatorResume.completed === true) && (context.shouldCheckpoint?.() || (context.withJob?.(() => SandboxJobQueue.pauseRequested) ?? SandboxJobQueue.pauseRequested))))) {
    context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
      context.generatorExpressionStates, context.statementCompletions, completed);
    if (!resumingCheckpoint) emitResumeBreakpoint(context, {kind: "checkpoint", nodeId: node.nodeId, span: node.span});
    const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
    if (context.generatorResume !== undefined) context.generatorResume.completed = true;
    if (completion.type === "throw") {
      if (isFatalSandboxError(completion.value) || isFatalHostError(completion.value)) throw completion.value;
      return createThrowCompletion(completion.value, context.budget, context.callStack, node.span);
    }
    if (completion.type === "return") return {kind: "return", hasValue: true, value: completion.value as SandboxValue};
  }
  context.assertActive?.();
  if (context.generatorResume?.completed === true) context.generatorResume = undefined;
  if (context.inferredName !== undefined && node.type !== "ClassExpression" &&
      node.type !== "FunctionExpression" && node.type !== "ArrowFunctionExpression") context = { ...context, inferredName: undefined };
  const replayWait = promiseReplayContext.getStore()?.beforeNode(node.nodeId);
  if (replayWait !== undefined) await suspendJob(replayWait);
  if (completed === undefined && (context.generatorResume === undefined || context.generatorResume.completed)) {
    try { assertPromiseExecutionAllowed(); context.budget.visitNode(); }
    catch (error) {
      if (isFatalSandboxError(error) && error.budget === "deadline") resumableBudgetErrors.add(error);
      await suspendBudgetFailure(error, node, context);
    }
    context.stats.nodeVisits += 1;
  }

  if (node.nodeId !== undefined && context.resumeTarget?.nodeId === node.nodeId) {
    context.resumeTarget.nodeId = undefined;
  }

  const handler = dispatchTable[node.type];
  if (handler === undefined) {
    return {
      kind: "error",
      error: createError("UNSUPPORTED_NODE", node, `Unsupported AST node type '${node.type}'.`)
    };
  }

  // Primitive literals never compile source or regexes. Keep their await and
  // data checkpoint, but avoid an empty scope and a copied context.
  const compilation = handler === evaluatePrimitiveLiteral
    ? undefined : new CompileScope(context.compilation?.owner, context.compilation);
  // Only a restored frame needs to share writes to its resume state.
  const evaluationContext = compilation === undefined ? context
    : context.generatorResume === undefined ? {...context, compilation} : {
    ...context,
    compilation,
    get generatorResume() {
      return context.generatorResume;
    },
    set generatorResume(value) {
      context.generatorResume = value;
    }
  };
  let reference = completed?.reference;
  const reconcile = (result: EvaluationResult): void | Promise<void> => {
    const tail = result.kind === "error" ? undefined : result.tailCall;
    const transient = tail === undefined ? ("hasValue" in result && result.hasValue ? result.value : undefined)
      : [tail.callee, tail.thisValue, ...tail.args];
    try {
      reconcileDataBudget(context.budget, context.stats, context.scope, transient, compilation, context.compilation, true,
        handler === evaluatePrimitiveLiteral ? typeof transient === "string" ? transient.length : 8 : undefined);
    } catch (error) {
      if (result.kind !== "error" && isFatalSandboxError(error) && error.budget === "dataSize") {
        resumableBudgetErrors.add(error);
        return suspendBudgetFailure(error, node, context, {result, ...(reference === undefined ? {} : {reference})});
      }
      throw error;
    }
  };
  try {
    if (completed?.reference !== undefined) onReference?.(completed.reference);
    const result = completed?.result ?? (node.type === "Identifier" && onReference !== undefined
      ? await evaluateIdentifier(node, evaluationContext, value => {reference = value; onReference(value);})
      : await handler(node as never, evaluationContext));
    const reconciliation = reconcile(result);
    if (reconciliation !== undefined) await reconciliation;
    if (result.kind === "break" && result.label !== undefined && "labels" in node && node.labels?.includes(result.label))
      return { kind: "normal", hasValue: context.evalCompletion === true && result.hasValue, value: context.evalCompletion ? result.value : undefined };
    return result;
  } catch (error) {
    if (isFatalHostError(error)) {
      throw error;
    }

    if (isFatalSandboxError(error)) {
      attachFatalSandboxErrorContext(error, node, context.callStack);
      if (node.type === "StringLiteral" && error.budget === "stringLength") {
        resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, context);
      }
      throw error;
    }

    if (isInterpreterError(error)) {
      return {
        kind: "error",
        error
      };
    }

    const completion = createThrowCompletion(error, context.budget, context.callStack, node.span);

    const reconciliation = reconcile(completion);
    if (reconciliation !== undefined) await reconciliation;

    return completion;
  } finally {
    compilation?.dispose();
  }
}

function reconcileDataBudget(
  budget: Budget,
  stats: InterpreterStats,
  scope: Scope,
  transient: SandboxValue | undefined,
  compilation?: CompileScope,
  parent?: CompileScope,
  nodeCheckpoint = false,
  growth?: number
): void {
  if (nodeCheckpoint && (compilation?.tickets.size ?? 0) === 0) {
    const limit = budget.limits.dataSize;
    // Exact accounting remains at execution/call boundaries and before ticket
    // disposal. Unlimited AST nodes have no data constraint to reconcile.
    if (limit === undefined || limit === Infinity) return;
    // Literals cannot mutate the retained graph. Its last exact measurement
    // plus the transient is an upper bound, without walking unrelated roots.
    if (growth !== undefined && budget.currentDataSize + growth <= limit) return;
  }
  reconcileCompiledValues(
    budget,
    [...scope.retainedDataRoots(), transient],
    compilation,
    parent,
    [transient]
  );
  stats.currentDataSize = budget.currentDataSize;
  stats.peakDataSize = budget.peakDataSize;
}

async function evaluatePrimitiveLiteral(
  node: BooleanLiteral | NullLiteral | NumericLiteral | StringLiteral | UndefinedLiteral,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const value =
    typeof node.value === "string" ? context.budget.allocateString(node.value) : node.value;

  return {
    kind: "normal",
    hasValue: true,
    value
  };
}

async function evaluateRegexLiteral(
  node: RegexLiteral,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const saved = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (saved !== undefined && saved.kind !== "regex-literal") throw new TypeError("Invalid RegExp literal continuation.");
  const state = saved ?? {kind: "regex-literal" as const, index: 0, parser: createRegexParseState() as unknown as SandboxValue};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  if (saved !== undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
      context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
    context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
      context.generatorExpressionStates, context.statementCompletions);
    const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
    context.generatorResume.completed = true;
    if (completion.type === "throw") throw completion.value;
  }
  const lastSlash = node.raw.lastIndexOf("/");
  const units = Math.max(0, node.raw.length - 2);
  const guard = new RegexCompileGuard(context.compilation, {allocations: 0, depth: 0, work: 0});
  const retained = retainValues(context.budget, () => [state.parser]);
  try {
    guard.checkLength(Math.max(0, lastSlash - 1));
    guard.checkLength(node.raw.length - lastSlash - 1, true);
    guard.allocate(units);
    // Source allocation and copying each consume one step per code unit.
    while (state.index < units * 2) {
      context.budget.visitNode();
      state.index++;
    }
    const value = createSandboxRegex(node.raw.slice(1, lastSlash), node.raw.slice(lastSlash + 1),
      0, context.compilation, state.parser as unknown as RegexParseState);
    const prototype = getSandboxPrototype(value, context.budget);
    if (prototype !== null) setSandboxPrototype(value, prototype, context.budget);
    return {kind: "normal", hasValue: true, value};
  } catch (error) {
    await suspendBudgetFailure(error, node, context);
    throw error;
  } finally {
    retained();
    guard.close();
  }
}

async function evaluateEmptyStatement(
  _node: EmptyStatement,
  _context: EvaluationContext
): Promise<EvaluationResult> {
  return {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
}

async function evaluateArrayExpression(
  node: ArrayExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && (restored.kind !== "array" || !Array.isArray(restored.values)))
    throw new TypeError("Invalid array expression continuation.");
  const values: SandboxArray = restored?.kind === "array" ? restored.values as SandboxArray
    : context.scriptScope !== undefined || context.moduleInstantiated !== undefined ? createIntrinsicArray() : [];
  if (restored === undefined) {
    const prototype = getSandboxPrototype(values, context.budget);
    if (prototype !== null) setSandboxPrototype(values, prototype, context.budget);
  }
  const expressionState = { kind: "array" as const, values, index: restored?.index ?? 0, phase: restored?.phase, current: restored?.current };
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, expressionState]])
  };
  const release = retainValues(context.budget, () => [values, expressionState.current]);
  try {
    if (expressionState.phase === "admit" && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    for (let index = expressionState.index; index < node.elements.length; index++) {
      expressionState.index = index;
      const element = node.elements[index];
      if (expressionState.phase !== "admit") {
        if (element.type === "UndefinedLiteral" && element.elision === true) {
          expressionState.current = undefined;
        } else if (element.type === "SpreadElement") {
          const spreadValues = await evaluateSpreadElement(element, context);
          if (!spreadValues.ok) return spreadValues.result;
          expressionState.current = spreadValues.value;
        } else {
          const result = await evaluateNode(element, context);
          if (result.kind !== "normal") return result;
          expressionState.current = result.value;
        }
        expressionState.phase = "admit";
      }
      const count = element.type === "SpreadElement" ? (expressionState.current as SandboxArray).length : 1;
      try { context.budget.allocateArrayLength(values.length + count); }
      catch (error) {
        if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, context);
      }
      if (element.type === "SpreadElement") appendArrayValues(values, expressionState.current as SandboxArray);
      else if (element.type === "UndefinedLiteral" && element.elision === true) values.length++;
      else values.push(expressionState.current);
      delete expressionState.current;
      delete expressionState.phase;
    }

    return {
      kind: "normal",
      hasValue: true,
      value: values
    };
  } finally {
    release();
  }
}

async function evaluateObjectExpression(
  node: ObjectExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && (restored.kind !== "object" || restored.value === null ||
      typeof restored.value !== "object" || Array.isArray(restored.value)))
    throw new TypeError("Invalid object expression continuation.");
  // Own fixed-key classic and source module records before they escape. Their
  // property revisions replace repeated capture; public runner results stay native.
  let trackRecord = context.scriptScope !== undefined || context.moduleInstantiated !== undefined;
  if (trackRecord) for (let index = 0; index < node.properties.length; index++) {
    const property = node.properties[index]!;
    if (property.type !== "Property" || property.computed || property.kind !== undefined) {
      trackRecord = false; break;
    }
  }
  const object = restored?.kind === "object" ? restored.value as SandboxObject
    : trackRecord ? createIntrinsicObject() : Object.create(null) as SandboxObject;
  if (restored === undefined) {
    const prototype = getSandboxPrototype(object, context.budget);
    if (prototype !== null) setSandboxPrototype(object, prototype, context.budget);
  }
  const state: Extract<GeneratorExpressionState, {kind: "object"}> = {...restored,
    kind: "object", value: object, index: restored?.index ?? 0,
    ...(restored?.lookup === undefined ? {} : {lookup: {...restored.lookup}})};
  if (state.phase === undefined && Object.hasOwn(state, "key") &&
      typeof state.key !== "string" && typeof state.key !== "number" && typeof state.key !== "symbol")
    throw new TypeError("Invalid object expression key.");
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  const release = retainValues(context.budget, () => [object, state.key, state.conversion?.hook, state.conversion?.property, state.current, state.lookup?.value]);
  try {
    const startIndex = state.index;
    for (let index = startIndex; index < node.properties.length; index++) {
      state.index = index;
      if (index !== startIndex) { delete state.key; delete state.current; delete state.lookup; }
      const property = node.properties[index];
      if (property.type === "SpreadElement") {
        const saved = context.generatorResume === undefined || property.nodeId === undefined ? undefined
          : context.restoredGeneratorExpressionStates?.get(property.nodeId);
        if (saved !== undefined && saved.kind !== "object-spread") throw new TypeError("Invalid object spread continuation.");
        const source = saved === undefined ? await evaluateNode(property.argument, context)
          : {kind: "normal" as const, value: saved.value};
        if (source.kind !== "normal") return source;
        await copyObjectProperties(property, source.value, object, undefined, context);
        continue;
      }

      if (!Object.hasOwn(state, "key")) {
        if (property.computed) {
          const key = await evaluateNode(property.key, context);
          if (key.kind !== "normal") return key;
          state.key = key.value;
          state.phase = "key-convert";
        } else state.key = getStaticPropertyName(property.key);
      }
      if (state.phase !== undefined) {
        const callContext = {...createCoercionContext(context),
          ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, state, context, context.callStack))};
        try {
          if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
              context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
            context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
              context.generatorExpressionStates, context.statementCompletions);
            const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
            context.generatorResume.completed = true;
            if (completion.type === "throw") throw completion.value;
          }
          if (state.phase === "key-convert" && state.key !== null && typeof state.key === "object") {
            state.key = await objectToPrimitive(state.key, context.budget, callContext, new Set(), "string", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            delete state.conversion;
            state.phase = "key-admit";
          }
          state.key = state.phase === "key-admit" && typeof state.key !== "symbol"
            ? await sandboxString(state.key, context.budget, callContext) : await toPropertyKey(state.key, context.budget, callContext);
          delete state.phase;
        } catch (error) {
          if (state.conversion === undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          await suspendBudgetFailure(error, node, context);throw error;
        }
      }
      const key = state.key as PropertyKey;

      const releaseKey = retainValues(context.budget, () => [key]);
      let value: EvaluationResult;
      try {
        value = Object.hasOwn(state, "current") ? {kind: "normal", hasValue: true, value: state.current}
          : await evaluateNode(property.value, {
          ...context,
          inferredName: isObjectPrototypeSetterProperty(property, key)
            ? undefined : propertyFunctionName(key),
          ...(property.value.type === "FunctionExpression" && property.value.method === true
            ? { functionEnvironment: { homeObject: object } }
            : {})
        });
      } finally {
        releaseKey();
      }
      if (value.kind !== "normal") {
        return value;
      }

      const prototypeSetter = isObjectPrototypeSetterProperty(property, key);
      if (property.kind !== undefined || prototypeSetter && (value.value === null || typeof value.value === "object")) {
        state.current = value.value;
        try {
          if (context.generatorResume?.checkpoint && !context.generatorResume.completed &&
              context.generatorResume.yieldNodeId === property.value.nodeId && context.generatorYield !== undefined) {
            context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
              context.generatorExpressionStates, context.statementCompletions);
            const completion = await context.generatorYield(undefined, property.value.nodeId, executionCheckpoint);
            context.generatorResume.completed = true;
            if (completion.type === "throw") throw completion.value;
          }
          if (property.kind !== undefined) {
            if (!isSandboxClosure(value.value)) throw new TypeError("An accessor must be callable.");
            Object.defineProperty(materializeFunctionProperties(value.value), "name", {
              value: `${property.kind} ${propertyFunctionName(key)}`
            });
            await defineDataProperty(object, key, {
              [property.kind]: accessorAdapter(value.value, property.kind),
              configurable: true,
              enumerable: true
            }, context.budget, createCoercionContext(context));
          } else {
            setSandboxPrototype(object, value.value as object | null, context.budget, true, state.lookup ??= {});
          }
        } catch (error) { await suspendBudgetFailure(error, property.value, context); }
        continue;
      }
      if (prototypeSetter) continue;

      defineSandboxProperty(object, key, value.value);
    }

    return {
      kind: "normal",
      hasValue: true,
      value: object
    };
  } finally {
    release();
  }
}

function isObjectPrototypeSetterProperty(property: Property, key: PropertyKey): boolean {
  return !property.computed && !property.shorthand && key === "__proto__" &&
    !(property.value.type === "FunctionExpression" && property.value.method === true);
}

async function evaluateTemplateLiteral(
  node: TemplateLiteral,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "template") throw new TypeError("Invalid template continuation.");
  const state: Extract<GeneratorExpressionState, {kind: "template"}> = restored === undefined
    ? {kind: "template", prefix: node.quasis[0]?.value.cooked ?? "", index: 0} : {...restored};
  context.budget.allocateString(state.prefix);
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  const release = retainValues(context.budget, () => [state.prefix, state.value]);
  try {
    for (; state.index < node.expressions.length; state.index++) {
      if (state.phase === undefined) {
        const expression = await evaluateNode(node.expressions[state.index], context);
        if (expression.kind !== "normal") return expression;
        state.value = expression.value; state.phase = "string";
      }
      const callContext = {...createCoercionContext(context),
        ...(context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
          ? createNativeCallContext(node, state, context, context.callStack) : {})};
      try {
        if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            context.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        if (state.phase === "string") {
          if (state.value !== null && typeof state.value === "object") state.value = await objectToPrimitive(
            state.value, context.budget, callContext, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete state.conversion;
          state.phase = "append";
        }
        const text = await sandboxString(state.value, context.budget, callContext);
        const value = context.budget.allocateString(state.prefix + text);
        const quasi = context.budget.allocateString(node.quasis[state.index + 1]?.value.cooked ?? "");
        state.prefix = context.budget.allocateString(value + quasi);
      } catch (error) {
        if (state.phase === "append" && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, context); throw error;
      }
      delete state.value; delete state.phase; delete state.conversion;
    }
    return {kind: "normal", hasValue: true, value: state.prefix};
  } finally {release();}
}

async function evaluateTaggedTemplateExpression(
  node: TaggedTemplateExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const invokeTag = async (tag: SandboxValue, receiver: SandboxValue): Promise<EvaluationResult> => {
    const call = createCallContinuation(node, tag, context, receiver);
    context = call.context;
    const release = retainValues(context.budget, () => [tag, receiver]);
    try {
      const values = await evaluateCallArguments(node, context, call.state);
      if (!values.ok) return values.result;
      if (!isSandboxClosure(tag)) throw new TypeError("Tagged template tag must be a function.");
      if (context.tailCalls?.has(node) && call.state.frame === undefined)
        return {kind: "return", hasValue: false, value: undefined,
          tailCall: new TailCallHandoff(tag, receiver, [templateObject(node.quasi, context.budget), ...values.value], node,
            context.sourceReference ?? (context.scope.lookupModuleEnvironment() === undefined ? undefined : {referrer: context.scope.lookupModuleId()}))};
      return {
        kind: "normal", hasValue: true,
        value: await invokeSandboxClosure(tag,
          (call.state.tail ? values.value : [templateObject(node.quasi, context.budget), ...values.value]), context,
          [...context.callStack, formatStackFrame(node, tag.name)], node.span, receiver, false, undefined, false,
          call.executeSyncFrame, call.state.frame, node, call.state)
      };
    } finally { release(); }
  };
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined) {
    if (restored.kind !== "tagged") throw new TypeError("Invalid tagged template continuation.");
    return invokeTag(restored.callee, restored.thisValue);
  }
  const tagNode = node.tag;
  if (tagNode.type === "MemberExpression") return evaluateMemberAccess(tagNode, context, async member => {
    if (member.kind === "nullish") throw new TypeError("Tagged template tag must be a function.");
    const read = createMemberOperationContinuation(tagNode, member, context);
    if (member.privateName !== undefined) return invokeTag(await readPrivateValue(member.object, member.privateName, read.context, read.callContext), member.object);
    const key = await read.key(member.property);
    const receiver = member.superReceiver === undefined ? member.object : member.superReceiver.value;
    return invokeTag(await read.get(key, receiver), receiver);
  });
  const tag = await evaluateNode(node.tag, context);
  return tag.kind === "normal" ? invokeTag(tag.value, undefined) : tag;
}

async function evaluateArrowFunction(
  node: ArrowFunctionExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateArrowFunctionExpression(node, context, evaluateNode);
}

async function evaluateFunctionDeclaration(
  node: FunctionDeclaration,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.id === undefined) throw new Error("An anonymous declaration requires a default export.");
  if (context.evalCompletion && evalFunctionDeclarations.has(node)) return normalEmptyResult();
  if (!context.scope.hasOwnBinding(node.id.name)) {
    context.scope.declare(
      node.id.name,
      "const",
      createInterpretedClosure(node, context, evaluateNode)
    );
  }
  if (legacyBlockFunctions.has(node)) {
    const binding = context.scope.lookup(node.id.name);
    if (binding.found) {
      const assigned = context.scope.assignVar(node.id.name, binding.value, (object, key, value) =>
        setSandboxProperty(object, key, value, context.budget, true, createCoercionContext(context), false));
      if (assigned !== undefined) await assigned;
    }
  }

  return {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
}

async function evaluateFunction(
  node: FunctionExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateFunctionExpression(node, context, evaluateNode);
}

async function evaluateAwait(
  node: AwaitExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateAwaitExpression(node, context, evaluateNode);
}

async function evaluateBinaryExpression(
  node: BinaryExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.left.type === "PrivateIdentifier" && node.operator === "in") {
    const name = context.scope.resolvePrivateName(node.left.name);
    const right = await evaluateNode(node.right, context);
    if (right.kind !== "normal") return right;
    return { kind: "normal", hasValue: true, value: findPrivateElement(right.value, name) !== undefined };
  }
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "binary") throw new TypeError("Invalid binary expression continuation.");
  const left = restored?.kind === "binary"
    ? { kind: "normal" as const, hasValue: true, value: restored.left }
    : await evaluateNode(node.left, context);
  if (left.kind !== "normal") {
    return left;
  }

  const leftValue = left.value;
  const state: Extract<GeneratorExpressionState, {kind: "binary"}> = {...restored, kind: "binary", left: leftValue};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  let rightValue: SandboxValue;
  const release = retainValues(context.budget, () => [leftValue, rightValue]);
  try {
    const right = restored?.frame === undefined && restored?.phase === undefined ? await evaluateNode(node.right, context)
      : {kind: "normal" as const, value: restored.right};
    if (right.kind !== "normal") {
      return right;
    }

    rightValue = right.value;
    const resumedFrame = state.frame as unknown as ReflectionFrame | undefined;
    if (resumedFrame !== undefined && resumedFrame.call === undefined && context.generatorResume?.checkpoint &&
        !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (node.operator === "in") {
      if (typeof right.value !== "object" || right.value === null) {
        throw new TypeError("Right-hand side of 'in' must be an object.");
      }
      const frame = state.frame as unknown as ReflectionFrame | undefined ?? createReflectionFrame("Reflect.has");
      state.right = rightValue;
      state.frame = frame as unknown as SandboxValue;
      const continuable = context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined;
      const callContext = {...createCoercionContext(context),
        ...(continuable ? createNativeCallContext(node, frame, context, context.callStack) : {}), reflectionFrame: frame};
      const key = await reflectionKey(leftValue, context.budget, callContext);
      return {kind: "normal", hasValue: true, value: await sandboxHasProperty(rightValue, key, context.budget,
        callContext, frame.property as PropertyOperationState)};
    }
    if (node.operator === "instanceof") {
      const frame = state.frame as unknown as ReflectionFrame | undefined ?? createReflectionFrame("instanceof");
      state.right = rightValue;
      state.frame = frame as unknown as SandboxValue;
      const continuable = context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined;
      const callContext = {...createCoercionContext(context), reflectionFrame: frame,
        ...(continuable ? createNativeCallContext(node, frame, context, context.callStack) : {})};
      return {kind: "normal", hasValue: true, value: await evaluateInstanceof(leftValue, rightValue, context.budget, callContext)};
    }
    const value = await evaluateBinaryOperation(node, leftValue, rightValue, context, state);

    return {
      kind: "normal",
      hasValue: true,
      value
    };
  } catch (error) {
    if (state.frame !== undefined) await suspendBudgetFailure(error, node, context);
    throw error;
  } finally {
    release();
  }
}

async function evaluateAssignmentExpression(
  node: AssignmentExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.left.type === "CallExpression") {
    const result = await evaluateNode(node.left, context);
    if (result.kind !== "normal") return result;
    throw new ReferenceError("Invalid assignment target.");
  }
  if (node.left.type === "ArrayPattern" || node.left.type === "ObjectPattern") {
    const restored = context.generatorResume === undefined || node.nodeId === undefined
      ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
    if (restored !== undefined && restored.kind !== "pattern-source") throw new TypeError("Invalid pattern source continuation.");
    const right = restored === undefined ? await evaluateNode(node.right, context)
      : { kind: "normal" as const, hasValue: true as const, value: restored.value };
    if (right.kind !== "normal") {
      return right;
    }

    if (context.generatorYield !== undefined && node.nodeId !== undefined) {
      context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
        [node.nodeId, { kind: "pattern-source", value: right.value }]]) };
    }
    const release = retainValues(context.budget, () => [right.value]);
    try {
      const binding = await bindPattern(node.left, right.value, { assign: true }, context.scope, createPatternContext(context));
      if (!binding.ok) return binding.result;
      return { kind: "normal", hasValue: true, value: right.value };
    } finally {
      release();
    }
  }

  if (node.left.type === "MemberExpression") {
    return evaluateMemberAssignmentExpression(node, context);
  }

  if (node.left.type !== "Identifier") {
    return {
      kind: "error",
      error: createError(
        "UNSUPPORTED_NODE",
        node,
        `Unsupported assignment target '${node.left.type}'.`
      )
    };
  }

  return evaluateIdentifierAssignment(node, node.left, node.right, node.operator, context);
}

async function evaluateIdentifierAssignment(
  node: AssignmentExpression | VariableDeclarator,
  left: Identifier,
  rightNode: Expression,
  operator: AssignmentExpression["operator"],
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "identifier-assignment") throw new TypeError("Invalid identifier assignment continuation.");
  const binding = restored === undefined ? await evaluateBinding(left, context, operator === "=" ? "resolve" : "get") : undefined;
  const reference: BindingReference = restored?.referenceKind === "object"
    ? {kind: "object", name: left.name, object: restored.referenceObject as SandboxObject, withEnvironment: false}
    : restored?.referenceKind === "binding"
      ? {kind: "binding", name: left.name, scope: restored.referenceScope!}
      : restored?.referenceKind === "unresolvable" ? {kind: "unresolvable", name: left.name}
        : binding!.reference;
  if (reference.kind === "unresolvable" && operator !== "=")
    throw new ReferenceError(`Cannot assign to undeclared binding '${left.name}'.`);
  const current = restored === undefined
    ? binding!.value
    : restored.current;

  if (operator === "&&=" && !isTruthy(current)) {
    return {
      kind: "normal",
      hasValue: true,
      value: current
    };
  }

  if (operator === "||=" && isTruthy(current)) {
    return {
      kind: "normal",
      hasValue: true,
      value: current
    };
  }

  if (operator === "??=" && current !== null && current !== undefined) {
    return {
      kind: "normal",
      hasValue: true,
      value: current
    };
  }

  const state: Extract<GeneratorExpressionState, {kind: "identifier-assignment"}> = {
    ...restored, kind: "identifier-assignment", current, referenceKind: reference.kind,
    ...(reference.kind === "object" ? {referenceObject: reference.object} : {}),
    ...(reference.kind === "binding" ? {referenceScope: reference.scope} : {}) };
  if (context.generatorYield !== undefined && node.nodeId !== undefined) {
    context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]]) };
  }
  let value: SandboxValue;
  const release = retainValues(context.budget, () => [current, value,
    ...(reference.kind === "object" ? [reference.object] : reference.kind === "binding" ? reference.scope.retainedDataRoots() : [])]);
  try {
    if (state.frame !== undefined && (state.frame as unknown as ReflectionFrame).call === undefined &&
        context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    const restoredValue = node.type === "VariableDeclarator" && restored === undefined
      ? context.scope.consumeRestoredBinding(left.name) : {found: false as const};
    const right = state.frame !== undefined ? {kind: "normal" as const, value: state.value}
      : restoredValue.found && isRestorableBindingValue(restoredValue.value)
      ? {kind: "normal" as const, value: restoredValue.value} : state.phase === undefined ? await evaluateNode(rightNode, {
      ...context, inferredName: node.type === "AssignmentExpression" && node.parenthesizedLeft ? undefined : left.name
    }) : {kind: "normal" as const, value: state.right};
    if (right.kind !== "normal") {
      return right;
    }

    value = right.value;
    if (node.type === "AssignmentExpression" && state.frame === undefined && operator !== "=" && operator !== "&&=" && operator !== "||=" && operator !== "??=")
      value = await evaluateBinaryOperation(node, current, value, context, state);

    if (reference.kind === "object" || reference.kind === "unresolvable" && context.strict === false) {
      state.value = value;
      delete state.phase; delete state.right; delete state.conversion; delete state.index;
      const frame = (state.frame ??= createReflectionFrame("Reflect.set") as unknown as SandboxValue) as unknown as ReflectionFrame;
      const callContext = {...createCoercionContext(context), reflectionFrame: frame,
        ...(context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
          ? createNativeCallContext(node, frame, context, context.callStack) : {})};
      if (reference.kind === "object") await setObjectReferenceValue(reference, value, context, callContext, frame);
      else await setSandboxProperty(getRealmGlobalObject(context.budget), left.name, value, context.budget, true, callContext, false,
        frame.property as PropertyOperationState);
    } else if (reference.kind === "binding") {
      reference.scope.assignOwnBinding(reference.name, value, context.strict !== false);
    } else throw new ReferenceError(`Cannot assign to undeclared binding '${left.name}'.`);

    return {
      kind: "normal",
      hasValue: true,
      value
    };
  } catch (error) {
    if (state.frame !== undefined) await suspendBudgetFailure(error, node, context);
    throw error;
  } finally {
    release();
  }
}

async function evaluateMemberAssignmentExpression(
  node: AssignmentExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.left.type !== "MemberExpression") {
    throw new TypeError("Expected member assignment target.");
  }

  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "member-assignment") throw new TypeError("Invalid assignment continuation.");
  const assign = async (member: MemberReference): Promise<EvaluationResult> => {
    if (member.kind === "nullish") {
      throw new TypeError("Cannot assign properties of null or undefined.");
    }
    let property = restored?.key as PropertyKey | undefined;
    let current: SandboxValue = restored?.current;
    if (node.operator !== "=" && restored === undefined) {
      if (member.superReceiver === undefined && (member.object === null || member.object === undefined)) {
        throw new TypeError("Cannot assign properties of null or undefined.");
      }
      const read = createMemberOperationContinuation(node.left as MemberExpression, member, context);
      property = member.privateName === undefined
        ? await read.key(member.property) : undefined;
      current = member.privateName !== undefined
        ? await readPrivateValue(member.object, member.privateName, read.context, read.callContext)
        : await read.get(property!, member.superReceiver === undefined ? member.object : member.superReceiver.value);
    }

    if (node.operator === "&&=" && !isTruthy(current)) {
      return {
        kind: "normal",
        hasValue: true,
        value: current
      };
    }

    if (node.operator === "||=" && isTruthy(current)) {
      return {
        kind: "normal",
        hasValue: true,
        value: current
      };
    }

    if (node.operator === "??=" && current !== null && current !== undefined) {
      return {
        kind: "normal",
        hasValue: true,
        value: current
      };
    }

    const state: Extract<GeneratorExpressionState, {kind: "member-assignment"}> = {
      ...restored, kind: "member-assignment", object: member.object, property: member.property, current,
      ...(member.privateName === undefined ? {} : { privateName: member.privateName.description }),
      ...(property === undefined ? {} : { key: property }),
      ...(member.superReceiver === undefined ? {} : { superReceiver: member.superReceiver.value }) };
    if (context.generatorYield !== undefined && node.nodeId !== undefined) {
      context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]]) };
    }
    let operands: SandboxValue[] = [current, property, member.object, member.property, member.superReceiver?.value];
    const release = retainValues(context.budget, () => operands);
    try {
      if (state.frame === undefined) {
        const right = state.phase === undefined ? await evaluateNode(node.right, context) : {kind: "normal" as const, value: state.right};
        if (right.kind !== "normal") return right;
        operands.push(right.value);
        state.value = node.operator === "=" || node.operator === "&&=" || node.operator === "||=" || node.operator === "??="
          ? right.value : await evaluateBinaryOperation(node, current, right.value, context, state);
        delete state.phase;
        delete state.right;
        delete state.conversion;
        delete state.index;
        state.frame = createReflectionFrame("Reflect.set") as unknown as SandboxValue;
      }
      const value = state.value;
      const frame = state.frame as unknown as ReflectionFrame;
      if (property !== undefined && frame.phase === "key") {frame.key = property; frame.phase = "read";}
      if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      const callContext = {...createCoercionContext(context), reflectionFrame: frame,
        ...(context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
          ? createNativeCallContext(node, frame, context, context.callStack) : {})};

      if (member.superReceiver === undefined && (member.object === null || member.object === undefined)) {
        throw new TypeError("Cannot assign properties of null or undefined.");
      }
      operands = [value, member.object, member.property, member.superReceiver?.value];
      if (member.privateName === undefined) property ??= await reflectionKey(member.property, context.budget, callContext);
      if (member.privateName !== undefined) await writePrivateValue(member.object, member.privateName, value, context, callContext);
      else if (member.superReceiver === undefined)
        await setSandboxProperty(member.object, property!, value, context.budget, true, callContext,
          context.strict !== false, frame.property as PropertyOperationState);
      else
        await setSuperProperty(member.object, member.superReceiver.value, property!, value, context, callContext,
          frame.property as PropertyOperationState);

      return {
        kind: "normal",
        hasValue: true,
        value
      };
    } catch (error) {
      if (state.frame !== undefined) await suspendBudgetFailure(error, node, context);
      throw error;
    } finally {
      release();
    }
  };
  if (restored !== undefined) return assign({ kind: "resolved", object: restored.object, property: restored.property,
    ...(restored.privateName === undefined ? {} : { privateName: context.scope.resolvePrivateName(restored.privateName) }),
    ...(Object.hasOwn(restored, "superReceiver") ? { superReceiver: { value: restored.superReceiver } } : {}) });
  return evaluateMemberAccess(node.left, context, assign);
}

async function evaluateLogicalExpression(
  node: LogicalExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (context.generatorResume !== undefined &&
      containsResumeTarget(node.right, new Set([context.generatorResume.yieldNodeId])))
    return evaluateNode(node.right, context);
  const left = await evaluateNode(node.left, context);
  if (left.kind !== "normal") {
    return left;
  }

  switch (node.operator) {
    case "&&":
      if (!isTruthy(left.value)) {
        return left;
      }
      break;
    case "||":
      if (isTruthy(left.value)) {
        return left;
      }
      break;
    case "??":
      if (left.value !== null && left.value !== undefined) {
        return left;
      }
      break;
  }

  return evaluateNode(node.right, context);
}

async function evaluateSequenceExpression(
  node: SequenceExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  let result: EvaluationResult = {
    kind: "normal",
    hasValue: true,
    value: undefined
  };

  const resumeIndex = context.generatorResume === undefined ? -1 : node.expressions.findIndex(expression =>
    containsResumeTarget(expression, new Set([context.generatorResume!.yieldNodeId]))
  );
  for (let index = Math.max(0, resumeIndex); index < node.expressions.length; index++) {
    const expression = node.expressions[index];
    result = await evaluateNode(expression, context);
    if (result.kind !== "normal") {
      return result;
    }
  }

  return result;
}

async function evaluateConditionalExpression(
  node: ConditionalExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (context.generatorResume !== undefined) {
    const target = new Set([context.generatorResume.yieldNodeId]);
    if (containsResumeTarget(node.consequent, target)) return evaluateNode(node.consequent, context);
    if (containsResumeTarget(node.alternate, target)) return evaluateNode(node.alternate, context);
  }
  const test = await evaluateNode(node.test, context);
  if (test.kind !== "normal") {
    return test;
  }

  return evaluateNode(isTruthy(test.value) ? node.consequent : node.alternate, context);
}

async function evaluateIdentifier(
  node: Identifier,
  context: EvaluationContext,
  onReference?: (reference: BindingReference) => void
): Promise<EvaluationResult> {
  const {reference, value} = await evaluateBinding(node, context, "get");
  if (reference.kind === "unresolvable") return {
    kind: "error", error: createError("UNBOUND_IDENTIFIER", node, `Identifier '${node.name}' is not defined.`, context.callStack)
  };

  onReference?.(reference);
  return { kind: "normal", hasValue: true, value };
}

async function evaluateWithStatement(
  node: import("../parse.js").WithStatement, context: EvaluationContext
): Promise<EvaluationResult> {
  let scope = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorBlockScopes?.get(node.nodeId);
  if (scope === undefined) {
    const result = await evaluateNode(node.object, context);
    if (result.kind !== "normal") return result;
    if (result.value === null || result.value === undefined) throw new TypeError("Cannot create a with environment from null or undefined.");
    const object = typeof result.value === "object" ? result.value : createSandboxBox(result.value);
    scope = context.scope.withObject(object as SandboxObject);
  }
  const evaluation = evaluateNode(node.body, {...context, scope,
    ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
      generatorBlockScopes: new Map([...(context.generatorBlockScopes ?? []), [node.nodeId, scope]])
    })});
  if (!context.evalCompletion) return evaluation;
  const completion = await evaluation;
  return completion.kind !== "error" && !completion.hasValue
    ? { ...completion, hasValue: true, value: undefined } : completion;
}

async function evaluateBinding(node: Identifier, context: EvaluationContext, operation: "resolve" | "get" | "delete") {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "binding") throw new TypeError("Invalid binding continuation.");
  const state: Extract<GeneratorExpressionState, {kind: "binding"}> = restored === undefined
    ? {kind: "binding", phase: "resolve", lookupPhase: "scope", scope: context.scope} : {...restored};
  const continuable = context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined;
  const outerContext = context;
  let release: (() => void) | undefined;
  // Register only if an object environment actually performs an operation. Lexical reads stay allocation-light.
  const operations = {
    has: async (object: SandboxObject, key: string) => {
      if (state.frame === undefined && isTrackedIntrinsicObject(object) &&
          Object.getOwnPropertyDescriptor(object, key) !== undefined) return true;
      const callContext = services("Reflect.has");
      const value = await sandboxHasProperty(object, key, context.budget, callContext,
        (state.frame as unknown as ReflectionFrame).property as PropertyOperationState);
      delete state.frame;
      return value;
    },
    get: async (object: SandboxObject, key: PropertyKey) => {
      if (state.frame === undefined && isTrackedIntrinsicObject(object)) {
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        if (descriptor !== undefined && "value" in descriptor) return descriptor.value;
      }
      const callContext = services("Reflect.get");
      const value = await getPropertyValue(object, key, context, object, callContext,
        (state.frame as unknown as ReflectionFrame).property as PropertyOperationState);
      delete state.frame;
      return value;
    }
  };
  function services(operation: "Reflect.has" | "Reflect.get" | "Reflect.deleteProperty") {
    release ??= retainValues(context.budget, () => [state.object, state.unscopables,
      ...state.scope.retainedDataRoots(), ...(state.referenceScope?.retainedDataRoots() ?? [])]);
    if (context === outerContext && continuable) context = {...context,
      generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
    const frame = (state.frame ??= createReflectionFrame(operation) as unknown as SandboxValue) as unknown as ReflectionFrame;
    frame.key = node.name;
    frame.phase = "read";
    return {...createCoercionContext(context), reflectionFrame: frame,
      ...(continuable ? createNativeCallContext(node, frame, context, context.callStack) : {})};
  }
  try {
    const frame = state.frame as unknown as ReflectionFrame | undefined;
    if (frame !== undefined && frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      services(frame.operation as "Reflect.has" | "Reflect.get" | "Reflect.deleteProperty");
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    let reference: BindingReference;
    if (state.phase === "resolve") {
      const resolved = state.scope.resolveBinding(node.name, operations, state.globalEnvironment, state);
      reference = "kind" in resolved ? resolved : await resolved;
      state.referenceKind = reference.kind;
      if (reference.kind === "binding") state.referenceScope = reference.scope;
      if (reference.kind === "object") {
        state.object = reference.object; state.withEnvironment = reference.withEnvironment;
        state.globalEnvironment = reference.globalEnvironment;
      }
      state.phase = operation === "delete" ? "delete" : "has";
    } else reference = state.referenceKind === "binding" ? {kind: "binding", name: node.name, scope: state.referenceScope!}
      : state.referenceKind === "object" ? {kind: "object", name: node.name, object: state.object as SandboxObject,
        withEnvironment: state.withEnvironment!, globalEnvironment: state.globalEnvironment}
      : {kind: "unresolvable", name: node.name};
    if (operation === "resolve") return {reference, value: undefined};
    if (operation === "delete") {
      const value = reference.kind === "unresolvable" ? true
        : reference.kind === "binding" ? reference.scope.deleteBinding(node.name)
        : reference.globalEnvironment !== undefined ? reference.globalEnvironment.deleteGlobalBinding(node.name)
        : await sandboxDeleteProperty(reference.object, node.name, context.budget, services("Reflect.deleteProperty"),
          (state.frame as unknown as ReflectionFrame).property as PropertyOperationState);
      return {reference, value};
    }
    if (reference.kind !== "object") return {reference,
      value: reference.kind === "unresolvable" ? undefined : getReferenceValue(reference)};
    if (state.phase === "has") {
      if (!await operations.has(reference.object, node.name)) {
        if (context.strict !== false) throw new ReferenceError(`Identifier '${node.name}' is not defined.`);
        return {reference, value: undefined};
      }
      state.phase = "get";
    }
    return {reference, value: await operations.get(reference.object, node.name)};
  } catch (error) {
    if (state.frame !== undefined) await suspendBudgetFailure(error, node, context);
    throw error;
  } finally { release?.(); }
}

function bindingOperations(context: EvaluationContext) {
  return {
    has: (object: SandboxObject, key: string) => sandboxHasProperty(object, key, context.budget, createCoercionContext(context)),
    get: (object: SandboxObject, key: PropertyKey) => getPropertyValue(object, key, context, object)
  };
}

function getReferenceValue(reference: Extract<BindingReference, {kind: "binding"}>): SandboxValue {
  const binding = reference.scope.lookup(reference.name);
  if (binding.found) return binding.value;
  throw new ReferenceError(`Identifier '${reference.name}' is not defined.`);
}

async function setObjectReferenceValue(
  reference: Extract<BindingReference, {kind: "object"}>,
  value: SandboxValue,
  context: EvaluationContext, callContext: SandboxCallContext, frame: ReflectionFrame
): Promise<void> {
  if (frame.phase === "key") {
    frame.operation = "Reflect.has"; frame.key = reference.name; frame.phase = "read";
  }
  if (frame.operation === "Reflect.has") {
    const stillExists = await sandboxHasProperty(reference.object, reference.name, context.budget, callContext, frame.property as PropertyOperationState);
    if (!stillExists && context.strict !== false) throw new ReferenceError(`Cannot assign to undeclared binding '${reference.name}'.`);
    frame.operation = "Reflect.set"; frame.property = {phase: "init"};
  }
  await setSandboxProperty(reference.object, reference.name, value, context.budget, true, callContext, context.strict !== false,
    frame.property as PropertyOperationState);
}

async function evaluateThisExpression(
  _node: ThisExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return {
    kind: "normal",
    hasValue: true,
    value: context.scope.lookupThis()
  };
}

async function evaluateMetaProperty(
  _node: MetaProperty,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return {
    kind: "normal",
    hasValue: true,
    value: context.scope.lookupImportMeta()
  };
}

async function evaluateExportDefaultDeclaration(
  node: ExportDefaultDeclaration,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.declaration.type === "FunctionDeclaration") {
    if (!context.scope.hasOwnBinding("default")) predeclareStatementListBindings([node], context);
    return { kind: "normal", hasValue: false, value: undefined };
  }
  const declaration = await evaluateNode(node.declaration, { ...context, inferredName: "default" });
  if (declaration.kind !== "normal") {
    return declaration;
  }

  if (node.declaration.type === "ClassDeclaration") {
    if (!context.scope.hasOwnBinding("default")) context.scope.declareAlias("default", node.declaration.id.name);
  } else {
    context.scope.declare("default", "const", declaration.value);
  }

  return {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
}

async function evaluateExportNamedDeclaration(
  node: ExportNamedDeclaration,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateVariableDeclaration(node.declaration, context);
}

async function evaluateVariableDeclaration(
  node: VariableDeclaration,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const saved = context.generatorResume === undefined || context.generatorResume.completed || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (saved !== undefined && saved.kind !== "declaration") throw new TypeError("Invalid declaration continuation.");
  if (node.kind !== "var") {
    predeclareDeclarationBindings(node, context.scope);
  }

  for (let index = saved?.index ?? 0; index < node.declarations.length; index++) {
    const declarator = node.declarations[index];
    const progress: Extract<GeneratorExpressionState, {kind: "declaration"}> = {kind: "declaration", index,
      ...(index === saved?.index ? saved : {})};
    if (context.generatorYield !== undefined && node.nodeId !== undefined) {
      context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
        [node.nodeId, progress]]) };
    }
    if (
      node.kind === "var" &&
      declarator.init === undefined &&
      declarator.id.type === "Identifier"
    ) {
      continue;
    }

    if (node.kind === "var" && declarator.id.type === "Identifier" && declarator.init !== undefined) {
      const result = await evaluateIdentifierAssignment(declarator, declarator.id, declarator.init, "=", context);
      if (result.kind !== "normal") return result;
      continue;
    }

    if (declarator.id.type === "ArrayPattern" || declarator.id.type === "ObjectPattern") {
      const names = getPatternBindingNames(declarator.id);
      const restoredBindings: Array<[string, InterpreterValue]> = [];
      for (const name of names) {
        const restored = context.scope.consumeRestoredBinding(name);
        if (restored.found && isRestorableBindingValue(restored.value)) {
          restoredBindings.push([name, restored.value]);
        }
      }
      if (names.length > 0 && restoredBindings.length === names.length) {
        for (const [name, value] of restoredBindings) {
          if (node.kind === "var") context.scope.assign(name, value);
          else context.scope.declare(name, node.kind, value);
        }
        continue;
      }
    }

    const restoredSource = context.generatorResume === undefined || declarator.nodeId === undefined
      ? undefined : context.restoredGeneratorExpressionStates?.get(declarator.nodeId);
    if (restoredSource !== undefined && restoredSource.kind !== "pattern-source") throw new TypeError("Invalid declaration source continuation.");
    const restoredValue =
      declarator.id.type === "Identifier"
        ? context.scope.consumeRestoredBinding(declarator.id.name)
        : { found: false as const };
    const value =
      progress.phase !== undefined ? {kind: "normal" as const, hasValue: true as const, value: progress.value}
      : restoredSource !== undefined
        ? { kind: "normal" as const, hasValue: true as const, value: restoredSource.value }
        : restoredValue.found && isRestorableBindingValue(restoredValue.value)
        ? {
            kind: "normal" as const,
            hasValue: true as const,
            value: restoredValue.value
          }
        : declarator.init === undefined
          ? {
              kind: "normal" as const,
              hasValue: true as const,
              value: undefined
            }
          : await evaluateNode(declarator.init, { ...context, inferredName: declarator.id.type === "Identifier" ? declarator.id.name : undefined });

    if (value.kind !== "normal") {
      return value;
    }

    const bindingContext = context.generatorYield === undefined || declarator.nodeId === undefined ||
      declarator.init === undefined || declarator.id.type === "Identifier" ? context : {
        ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
          [declarator.nodeId, { kind: "pattern-source" as const, value: value.value }]])
      };
    const release = retainValues(context.budget, () => [value.value]);
    try {
      if (node.disposal !== undefined) {
        progress.value = value.value;
        try {
          if (progress.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
              context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
            context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
              context.generatorExpressionStates, context.statementCompletions);
            const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
            context.generatorResume.completed = true;
            if (completion.type === "throw") throw completion.value;
          }
          await registerScopeResource(context.scope, value.value, node.disposal, context.budget, {
            ...createCoercionContext(context), ...createNativeCallContext(node, progress, context, context.callStack)
          }, progress);
        } catch (error) {
          await suspendBudgetFailure(error, node, context);
          throw error;
        }
        delete progress.value; delete progress.phase;
      }
      const binding = await bindPattern(
        declarator.id,
        value.value,
        { kind: node.kind },
        context.scope,
        createPatternContext(bindingContext)
      );
      if (!binding.ok) return binding.result;
    } finally {
      release();
    }
  }

  return {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
}

function isRestorableBindingValue(value: InterpreterValue, seen = new WeakSet<object>()): boolean {
  if (typeof value !== "object" || value === null) {
    return true;
  }
  if (seen.has(value)) return true;
  seen.add(value);
  if (isSandboxRegExpIterator(value)) return isRestorableBindingValue(regexpIteratorState(value).matcher, seen);
  if (isSandboxCollectionIterator(value)) {
    return isRestorableBindingValue(collectionIteratorState(value).collection, seen);
  }
  if (isSandboxMap(value)) {
    for (const [key, entry] of value.entries) {
      if (!isRestorableBindingValue(key, seen) || !isRestorableBindingValue(entry, seen)) {
        return false;
      }
    }
    return true;
  }
  if (isSandboxSet(value)) {
    for (const entry of value.values) {
      if (!isRestorableBindingValue(entry, seen)) return false;
    }
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((entry) => isRestorableBindingValue(entry, seen));
  }
  if (Object.hasOwn(value, "kind")) {
    return !["fn", "generator", "map", "promise", "regex", "set"].includes(
      String((value as { kind?: unknown }).kind)
    );
  }
  return Object.values(value).every((entry) => isRestorableBindingValue(entry, seen));
}

function predeclareDeclarationBindings(node: VariableDeclaration, scope: Scope): void {
  for (const name of getDeclarationBindingNames(node)) {
    if (!scope.hasOwnBinding(name)) {
      scope.predeclare(name, node.kind);
    }
  }
}

function getForStatementBindingNames(node: ForStatement): string[] {
  return node.init?.type === "VariableDeclaration" && node.init.kind !== "var"
    ? getDeclarationBindingNames(node.init)
    : [];
}

function getDeclarationBindingNames(node: VariableDeclaration): string[] {
  return node.declarations.flatMap((declarator) => getPatternBindingNames(declarator.id));
}

function getPatternBindingNames(
  pattern:
    | ArrayPattern
    | AssignmentPattern
    | Identifier
    | MemberExpression
    | ObjectPattern
    | RestElement
): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "MemberExpression":
      return [];
    case "AssignmentPattern":
      return getPatternBindingNames(pattern.left);
    case "ArrayPattern":
      return pattern.elements.flatMap((element) =>
        element === null ? [] : getPatternBindingNames(element)
      );
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        property.type === "RestElement"
          ? getPatternBindingNames(property)
          : getPatternBindingNames(property.value)
      );
    case "RestElement":
      return getPatternBindingNames(pattern.argument);
  }
}

async function evaluateBlockStatement(
  node: BlockStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const blockContext = createBlockContext(node, context);
  const resumeIndex = findResumeStatementIndex(node, blockContext);
  const generatorResumeIndex = findGeneratorResumeStatementIndex(node, blockContext);
  const completion = context.evalCompletion && node !== context.functionBody ? new StatementCompletion(blockContext, node) : undefined;
  const evaluation = evaluateResourceScope(blockContext.scope, context.budget, {...createCoercionContext(blockContext), ...resourceSuspension(blockContext, node), onSuspend: blockContext.onSuspend, signal: blockContext.signal}, async () => {
  for (let index = 0; index < node.body.length; index += 1) {
    const statement = node.body[index]!;
    if (generatorResumeIndex !== undefined && index < generatorResumeIndex) {
      continue;
    }
    if (
      resumeIndex !== undefined &&
      index < resumeIndex &&
      statement.type !== "VariableDeclaration"
    ) {
      continue;
    }
    const evaluated = await evaluateNode(statement, blockContext);
    const result = completion?.update(evaluated) ?? evaluated;
    if (result.kind !== "normal") {
      return result;
    }
  }

  return completion?.normal() ?? {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
  });
  if (completion === undefined) return evaluation;
  try { return await evaluation; } finally { completion.close(); }
}

function findGeneratorResumeStatementIndex(
  node: BlockStatement,
  context: EvaluationContext
): number | undefined {
  if (context.generatorResume === undefined) {
    return undefined;
  }
  const index = node.body.findIndex((statement) =>
    containsResumeTarget(statement, new Set([context.generatorResume!.yieldNodeId]))
  );
  return index === -1 ? undefined : index;
}

function findResumeStatementIndex(
  node: BlockStatement,
  context: EvaluationContext
): number | undefined {
  if (context.restoredLoopIterations.size === 0 && context.resumeTarget?.nodeId === undefined) {
    return undefined;
  }

  const targetNodeIds = new Set(context.restoredLoopIterations.keys());
  if (context.resumeTarget?.nodeId !== undefined) {
    targetNodeIds.add(context.resumeTarget.nodeId);
  }
  const index = node.body.findIndex((statement) => containsResumeTarget(statement, targetNodeIds));
  return index === -1 ? undefined : index;
}

function createBlockContext(node: BlockStatement, context: EvaluationContext): EvaluationContext {
  const restoredScope = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorBlockScopes?.get(node.nodeId);
  const scope =
    restoredScope ?? (node === context.rootNode ||
    node === context.functionBody ||
    context.generatorResume !== undefined
      ? context.scope
      : context.scope.child());
  const blockContext = {
    ...context,
    scope,
    ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
      generatorBlockScopes: new Map([...(context.generatorBlockScopes ?? []), [node.nodeId, scope]])
    })
  };
  if (context.generatorResume === undefined && !(context.moduleInstantiated && node === context.rootNode)) {
    predeclareBlockBindings(node, blockContext);
  }
  return blockContext;
}

function predeclareBlockBindings(node: BlockStatement, context: EvaluationContext, deferFunctions = false): void {
  predeclareStatementListBindings(
    node.body,
    context,
    node === context.functionBody || node === context.rootNode,
    deferFunctions
  );
}

function predeclareStatementListBindings(
  statements: readonly import("../parse.js").Statement[],
  context: EvaluationContext,
  functionBody = false,
  deferFunctions = false
): void {
  const { scope } = context;
  const names = new Set<string>();
  const legacyFunctions = new Set<string>();

  for (const entry of statements) {
    const exportedFunction = entry.type === "ExportDefaultDeclaration" && entry.declaration.type === "FunctionDeclaration";
    const statement = entry.type === "ExportDefaultDeclaration" &&
      (entry.declaration.type === "ClassDeclaration" || entry.declaration.type === "FunctionDeclaration")
      ? entry.declaration : entry;
    if (entry.type === "ExportDefaultDeclaration" && entry.declaration.type !== "ClassDeclaration" && !exportedFunction) {
      scope.predeclare("default", "const");
      names.add("default");
      continue;
    }
    if (statement.type === "ClassDeclaration") {
      scope.predeclare(statement.id.name, "let");
      if (entry.type === "ExportDefaultDeclaration") scope.declareAlias("default", statement.id.name);
      names.add(statement.id.name);
      continue;
    }
    if (statement.type === "FunctionDeclaration") {
      if (statement.id === undefined && !exportedFunction) throw new Error("An anonymous declaration requires a default export.");
      const name = statement.id?.name ?? "default";
      // Only ordinary source-module declarations have an empty initial function
      // environment and no generator prototype to initialize during linking.
      if (deferFunctions && context.sourceReference === undefined &&
          !statement.generator && !scope.hasOwnBinding(name)) {
        if (names.has(name)) throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
        names.add(name);
        scope.declareDeferredFunction(name, exportedFunction
          ? (statement.id === undefined ? "const" : "let") : "var",
          () => createInterpretedClosure(statement, exportedFunction ? { ...context, inferredName: name } : context, evaluateNode),
          append => visitScopeDataRoots(context.scope, append));
        if (exportedFunction && statement.id !== undefined) scope.declareAlias("default", name);
        continue;
      }
      const closure = createInterpretedClosure(statement, exportedFunction ? { ...context, inferredName: name } : context, evaluateNode);
      if (functionBody && context.evalCompletion && !exportedFunction) {
        scope.declareVar(name, {functionValue: closure, ...(context.scriptScope === scope ? {} : {deletable: true as const})});
        names.add(name);
        continue;
      }
      const legacyFunction = !functionBody && !exportedFunction && context.strict === false &&
        !statement.async && !statement.generator;
      const repeatedLegacyFunction = legacyFunction && legacyFunctions.has(name);
      if (names.has(name) && !repeatedLegacyFunction &&
          !(!exportedFunction && functionBody && scope.getOwnBindingKind(name) === "var")) {
        throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
      }

      const ownBindingKind = scope.getOwnBindingKind(name);
      if ((ownBindingKind === "var" && !exportedFunction) ||
          (ownBindingKind === "let" && repeatedLegacyFunction)) {
        names.add(name);
        scope.assign(name, closure);
        continue;
      }
      if (ownBindingKind !== undefined) {
        throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
      }

      names.add(name);
      if (legacyFunction) legacyFunctions.add(name);
      scope.declare(name, exportedFunction ? (statement.id === undefined ? "const" : "let") : functionBody ? "var" : "let", closure);
      if (exportedFunction && statement.id !== undefined) scope.declareAlias("default", name);
      continue;
    }

    if (statement.type !== "VariableDeclaration" || statement.kind === "var") {
      continue;
    }

    for (const name of getDeclarationBindingNames(statement)) {
      if (names.has(name) || scope.hasOwnBinding(name)) {
        throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
      }

      names.add(name);
      scope.predeclare(name, statement.kind);
    }
  }
}

async function evaluateSwitchStatement(
  node: SwitchStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const saved = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (saved !== undefined && saved.kind !== "switch") throw new TypeError("Invalid switch continuation.");
  const discriminant = saved === undefined ? await evaluateNode(node.discriminant, context)
    : { kind: "normal" as const, value: saved.value };
  if (discriminant.kind !== "normal") {
    return discriminant;
  }

  const progress: Extract<GeneratorExpressionState, { kind: "switch" }> = saved === undefined
    ? { kind: "switch", phase: "test", index: 0, statementIndex: 0, value: discriminant.value, scope: context.scope.child() }
    : { ...saved };
  const switchContext: EvaluationContext = { ...context, scope: progress.scope,
    ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
      generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, progress]])
    }) };
  if (saved === undefined) predeclareStatementListBindings(
    node.cases.flatMap((switchCase) => switchCase.consequent),
    switchContext
  );

  const completion = context.evalCompletion ? new StatementCompletion(switchContext, node, true) : undefined;
  const release = retainValues(context.budget, () => [progress.value]);
  try {
    return await evaluateResourceScope(progress.scope, context.budget, {...createCoercionContext(switchContext), ...resourceSuspension(switchContext, node), onSuspend: switchContext.onSuspend, signal: switchContext.signal}, async () => {
    const defaultIndex = node.cases.findIndex(entry => entry.test === undefined);
    let startIndex: number | undefined = saved?.phase === "body" ? saved.index : undefined;
    for (let index = progress.index; startIndex === undefined && index < node.cases.length; index += 1) {
      const switchCase = node.cases[index]!;
      if (switchCase.test === undefined) {
        continue;
      }

      progress.index = index;
      const test = await evaluateNode(switchCase.test, switchContext);
      if (test.kind !== "normal") {
        return test;
      }
      if (discriminant.value === test.value) {
        startIndex = index;
        break;
      }
    }

    startIndex ??= defaultIndex < 0 ? undefined : defaultIndex;
    if (startIndex === undefined) {
      return completion?.normal() ?? normalEmptyResult();
    }

    for (let caseIndex = startIndex; caseIndex < node.cases.length; caseIndex += 1) {
      progress.phase = "body";
      const statements = node.cases[caseIndex]!.consequent;
      for (let statementIndex = saved?.phase === "body" && caseIndex === saved.index ? saved.statementIndex : 0;
        statementIndex < statements.length; statementIndex++) {
        progress.index = caseIndex;
        progress.statementIndex = statementIndex;
        const statement = statements[statementIndex]!;
        const evaluated = await evaluateNode(statement, switchContext);
        const result = completion?.update(evaluated) ?? evaluated;
        if (result.kind === "break" && result.label === undefined) {
          return completion?.normal() ?? normalEmptyResult();
        }
        if (result.kind !== "normal") {
          return result;
        }
      }
    }

    return completion?.normal() ?? normalEmptyResult();
    });
  } finally {
    release();
    completion?.close();
  }
}

async function evaluateIfStatement(
  node: IfStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (context.generatorResume !== undefined && context.generatorResume.completed !== true) {
    const target = new Set([context.generatorResume.yieldNodeId]);
    if (containsResumeTarget(node.consequent, target)) return evaluateNode(node.consequent, context);
    if (node.alternate !== undefined && containsResumeTarget(node.alternate, target)) return evaluateNode(node.alternate, context);
  }
  const test = await evaluateNode(node.test, context);
  if (test.kind !== "normal") {
    return test;
  }

  const branch = isTruthy(test.value) ? node.consequent : node.alternate;
  if (branch === undefined) {
    return {
      kind: "normal",
      hasValue: context.evalCompletion === true,
      value: undefined
    };
  }

  if (!context.evalCompletion) return evaluateNode(branch, context);
  const result = await evaluateNode(branch, context);
  return context.evalCompletion && result.kind !== "error" && !result.hasValue
    ? {...result, hasValue: true, value: undefined} : result;
}

function evaluateForInOfHead(
  node: ForInStatement | ForOfStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const names = node.left.type === "VariableDeclaration" && node.left.kind !== "var"
    ? getDeclarationBindingNames(node.left) : [];
  if (names.length === 0) return evaluateNode(node.right, context);
  const scope = context.scope.child();
  // These bindings remain uninitialized; iteration bindings live in different scopes.
  for (const name of names) scope.predeclare(name, "let");
  return evaluateNode(node.right, { ...context, scope });
}

async function evaluateForOfStatement(
  node: ForOfStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const saved = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (saved !== undefined && saved.kind !== "for-of-array" && saved.kind !== "for-of-iterator" && saved.kind !== "iterator-acquire") throw new TypeError("Invalid for-of continuation.");
  if (saved?.kind === "for-of-iterator" || saved?.kind === "iterator-acquire") return evaluateForOfIterator(node, saved.value, context);
  const restoredIteration = context.restoredLoopIterations.get(node.nodeId ?? -1);
  let restoredEntry: IteratorResult<SandboxValue> | undefined;
  if (typeof restoredIteration === "object" && typeof restoredIteration.values[0] === "string") {
    const restored = context.scope.consumeRestoredBinding(restoredIteration.values[0]);
    if (restored.found && Array.isArray(restored.value)) {
      restoredEntry = { done: false, value: restored.value[1] };
      if (Array.isArray(restored.value[0]) || isSandboxArguments(restored.value[0]) || isSandboxMap(restored.value[0]) || isSandboxSet(restored.value[0]) || isSandboxCollectionIterator(restored.value[0]) || isSandboxRegExpIterator(restored.value[0])) {
        return evaluateForOfIterator(node, restored.value[0], context, restoredEntry);
      }
    }
  }
  const iterable = saved === undefined ? await evaluateForInOfHead(node, context) : { kind: "normal" as const, value: saved.values };
  if (iterable.kind !== "normal") {
    return iterable;
  }

  // New executions always acquire the iterator protocol. Keep the indexed
  // path only for snapshots created before protocol-based array iteration.
  const values = saved?.kind === "for-of-array" && Array.isArray(saved.values) ? saved.values : undefined;
  if (values === undefined) {
    return evaluateForOfIterator(node, iterable.value, context, restoredEntry);
  }

  const restoredIndex = saved?.index ?? consumeRestoredLoopIterationIndex(node, context);
  for (let index = restoredIndex; index < values.length || (saved !== undefined && index === saved.index); index += 1) {
    context.activeLoopIterations.set(node.nodeId ?? -1, index);

    const resuming = saved !== undefined && index === saved.index;
    const scope = resuming ? saved.scope : context.scope.child();
    const current = resuming ? saved.current : values[index]!;
    const phaseContext = (phase: "left" | "body"): EvaluationContext => ({ ...context,
      ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
          [node.nodeId, { kind: "for-of-array", phase, values, current, index, scope }]])
      }) });
    if (!resuming || saved.phase === "left") {
      const binding = await bindIterationVariable(node.left, current, scope, phaseContext("left"));
      if (!binding.ok) return binding.result;
    }

    const iterationContext = createLoopIterationContext(phaseContext("body"), scope);
    emitLoopIterationBreakpoint(node, iterationContext);
    const result = await evaluateResourceScope(scope, context.budget, {...createCoercionContext(iterationContext), ...resourceSuspension(iterationContext, node), onSuspend: iterationContext.onSuspend, signal: iterationContext.signal}, () => evaluateNode(node.body, iterationContext));

    if (isMatchingBreak(result, loopLabels(node))) {
      context.activeLoopIterations.delete(node.nodeId ?? -1);
      return {
        kind: "normal",
        hasValue: false,
        value: undefined
      };
    }

    if (isMatchingContinue(result, loopLabels(node))) {
      continue;
    }

    if (result.kind !== "normal") {
      context.activeLoopIterations.delete(node.nodeId ?? -1);
      return result;
    }
  }

  context.activeLoopIterations.delete(node.nodeId ?? -1);

  return {
    kind: "normal",
    hasValue: false,
    value: undefined
  };
}

async function evaluateForOfIterator(
  node: ForOfStatement,
  value: SandboxValue,
  context: EvaluationContext,
  restoredEntry?: IteratorResult<SandboxValue>
): Promise<EvaluationResult> {
  const resumed = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  const saved = resumed?.kind === "iterator-acquire" ? undefined : resumed;
  if (saved !== undefined && saved.kind !== "for-of-iterator") throw new TypeError("Invalid iterator continuation.");
  let resumeCurrent = saved?.phase === "left" || saved?.phase === "body";
  let resumeNext = saved?.phase === "next";
  let resumeRead = saved?.phase === "read";
  let index = saved?.index ?? consumeRestoredLoopIterationIndex(node, context);
  const iterator = saved === undefined
    ? await acquireIterator(node, value, context, node.await)
    : "kind" in saved.iterator ? await restoreSandboxIterator(saved.iterator, context.budget, createCoercionContext(context), context.signal,
        saved.phase === "close" && saved.call !== undefined ? {method: "return", callee: saved.call.callee, getter: saved.call.getter} : undefined) : saved.iterator;
  if (iterator === undefined) {
    throw new TypeError(`${String(value)} is not a supported iterable`);
  }

  type IteratorState = Extract<import("./generator-expression-state.js").GeneratorExpressionState, {kind: "for-of-iterator"}>;
  const createIteratorCallContinuation = (phase: "next" | "close" | "read", closeCompletion?: IteratorState["closeCompletion"]) => {
    const step: IteratorState = {
      kind: "for-of-iterator", phase, async: node.await === true, value,
      current: undefined, index, scope: context.scope, iterator,
      ...(closeCompletion === undefined ? {} : {closeCompletion}),
      ...(phase === "close" && saved?.closeProperty !== undefined ? {closeProperty: saved.closeProperty} : {}),
      ...(phase === "read" && resumeRead && saved?.readProperty !== undefined ? {readProperty: saved.readProperty} : {})
    };
    const callContext = {...context, generatorExpressionStates: new Map([
      ...(context.generatorExpressionStates ?? []), [node.nodeId!, step]
    ])};
    let restoredCall = (phase === "next" ? resumeNext : phase === "read" ? resumeRead : saved?.phase === phase && context.generatorResume?.completed !== true)
      ? saved?.call : undefined;
    if (context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined) {
      iterator.invokeOperation = async (callee, thisValue, args, getter, proxyTarget, property) => {
        if (!getter && phase === "close") delete step.closeProperty;
        const call = restoredCall === undefined ? {callee, thisValue, args: [...args], ...(getter ? {getter} : {}),
          ...(getter && (property ?? step.closeProperty ?? step.readProperty) !== undefined ? {property: (property ?? step.closeProperty ?? step.readProperty) as SandboxValue} : {}), ...(proxyTarget === undefined ? {} : {proxyTarget})} : {...restoredCall};
        restoredCall = undefined;
        if (phase === "next") resumeNext = false;
        if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator call continuation.");
        step.call = call;
        try {
          return await invokeSandboxClosure(call.callee, call.args, callContext,
            [...context.callStack, formatStackFrame(node, call.callee.name)], node.span, call.thisValue,
            false, undefined, false, createCallFrameExecutor(node, call.callee, callContext, call), call.frame, node, call);
        } finally {delete step.call;}
      };
    }
    if ((context.asyncFunction || context.asyncGeneratorFrame !== undefined) && node.await && iterator.resumeAwait !== undefined && node.nodeId !== undefined) {
      iterator.suspendOperation = async error => {
        if (error !== undefined) {if (step.call === undefined) await suspendBudgetFailure(error, node, callContext); throw error;}
        if (step.call === undefined && restoredCall === undefined && context.generatorResume?.checkpoint &&
            !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            callContext.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
      };
      iterator.prepareValue = async (value, awaitState) => {
        delete step.closeProperty;
        step.awaitState = awaitState;
        try {return await prepareIteratorValue(value, node, callContext, step);}
        finally {delete step.awaitState;}
      };
      iterator.awaitValue = (awaited, awaitState) => {
        delete step.closeProperty;
        step.awaitState = awaitState;
        return suspendIteratorValue(awaited, node, callContext, step);
      };
    }
    return step;
  };

  const nextIteration = async () => {
    createIteratorCallContinuation("next");
    try {
      if (iterator.awaitValue !== undefined && iterator.resumeAwait !== undefined) {
        if (resumeNext && saved?.call === undefined && !(saved?.iterator !== undefined && "kind" in saved.iterator && saved.iterator.kind === "async-from-sync" && (saved.iterator.prepare !== undefined || saved.iterator.read?.lookup !== undefined))) {
          resumeNext = false;
          if (saved?.awaitState === undefined) throw new TypeError("Missing iterator await continuation.");
          return await iterator.resumeAwait(saved.awaitState, () => iterator.awaitValue!(undefined, saved.awaitState!));
        }
        return await iterator.next();
      }
      const pending = Promise.resolve(iterator.next());
      if (!node.await) return await pending;
      context.onSuspend?.();
      const leaveAwait = context.budget.enterAwait();
      try {
        return await suspendJob(pending);
      } finally {leaveAwait();}
    } finally {
      delete iterator.invokeOperation;
      delete iterator.awaitValue;
      delete iterator.prepareValue;
      delete iterator.suspendOperation;
    }
  };

  const completion = context.evalCompletion ? new StatementCompletion(context, node, true) : undefined;
  let retainedIteration: SandboxValue;
  const releaseIterator = retainValues(context.budget, () => [value, iterator.retainedValue, retainedIteration]);
  const closeLoopIterator = async (completion: EvaluationResult): Promise<void> => {
    if (completion.kind === "error" && referenceErrorDiagnostics.has(completion.error))
      completion = createThrowCompletion(completion.error, context.budget, context.callStack, completion.error.span);
    const preserveThrow = completion.kind === "throw";
    if (node.nodeId === undefined || completion.kind === "error") {
      await closeIterator(iterator, preserveThrow);
      return;
    }
    const {node: ignoredNode, stackFrames, ...metadata} = completion;
    const closeCompletion = {...metadata, ...(stackFrames === undefined ? {} : {stackFrames: [...stackFrames]})};
    const step = createIteratorCallContinuation("close", closeCompletion);
    const invocation = {...context, generatorExpressionStates: new Map([
      ...(context.generatorExpressionStates ?? []), [node.nodeId, step]
    ])};
    const lookup = saved?.phase !== "close" || saved.closeProperty !== undefined;
    if (lookup) step.closeProperty ??= {phase: "init"};
    if (step.closeProperty !== undefined && saved?.call === undefined && context.generatorResume?.checkpoint &&
        !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        invocation.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    try {
      if (!lookup && saved?.phase === "close" && saved.call === undefined && context.generatorResume?.completed !== true &&
          !("kind" in saved.iterator && saved.iterator.kind === "async-from-sync" && (saved.iterator.prepare !== undefined || saved.iterator.read?.lookup !== undefined))) {
        if (saved.awaitState === undefined || iterator.resumeAwait === undefined || iterator.awaitValue === undefined)
          throw new TypeError("Missing iterator close continuation.");
        await iterator.resumeAwait(saved.awaitState, () => iterator.awaitValue!(undefined, saved.awaitState!));
      } else await closeIterator(iterator, preserveThrow, undefined, step.closeProperty as PropertyOperationState | undefined);
    } catch (error) {
      if (step.closeProperty !== undefined && step.call === undefined) await suspendBudgetFailure(error, node, invocation);
      if (!preserveThrow || isFatalSandboxError(error) || isFatalHostError(error)) throw error;
    } finally {
      delete iterator.invokeOperation;
      delete iterator.awaitValue;
      delete iterator.prepareValue;
      delete iterator.suspendOperation;
    }
  };
  try {
    if (saved?.phase === "close") {
      if (saved.closeCompletion === undefined) throw new TypeError("Missing iterator close completion.");
      await closeLoopIterator(saved.closeCompletion);
      return saved.closeCompletion;
    }
    const nodeId = node.nodeId ?? -1;
    for (let skipped = 0; saved === undefined && skipped < index; skipped += 1) {
      const skippedIteration = await nextIteration();
      if (typeof skippedIteration !== "object" || skippedIteration === null) {
        throw new TypeError("Iterator result must be an object.");
      }
      if ((await readIteratorResult(iterator, skippedIteration, "done")).value) {
        return completion?.normal() ?? normalEmptyResult();
      }
    }

    while (true) {
      const resuming = resumeCurrent;
      resumeCurrent = false;
      const reading = resumeRead;
      const iteration = resuming ? { done: false, value: saved!.current }
        : reading ? saved!.iteration as unknown as IteratorResult<SandboxValue> : restoredEntry ?? (await nextIteration());
      restoredEntry = undefined;
      if (typeof iteration !== "object" || iteration === null) {
        throw new TypeError("Iterator result must be an object.");
      }
      const step = createIteratorCallContinuation("read");
      step.iteration = retainedIteration = iteration as unknown as SandboxValue;
      step.read = reading ? saved!.read : undefined;
      resumeRead = false;
      let getter = reading ? saved!.call : undefined;
      const read = async (property: "done" | "value"): Promise<{value: SandboxValue}> => {
        step.read = property;
        const invocation = {...context, generatorExpressionStates: new Map([
          ...(context.generatorExpressionStates ?? []), [node.nodeId!, step]
        ])};
        step.readProperty ??= {phase: "init"};
        if (getter === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            invocation.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        if (getter !== undefined && saved?.readProperty === undefined && iterator.invokeOperation !== undefined) {
          const call = getter;
          getter = undefined;
          if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator getter invocation.");
          const value = await iterator.invokeOperation(call.callee, call.thisValue, call.args, true, call.proxyTarget);
          delete step.readProperty;
          return {value: call.proxyTarget === undefined ? value : await finishProxyGet(call.proxyTarget, property, value, context.budget, createCoercionContext(context))};
        }
        try {
          const value = await readIteratorResult(iterator, iteration, property, iterator.invokeOperation === undefined ? undefined
            : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true),
            iterator.invokeOperation === undefined ? undefined : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true, args[0]),
            step.readProperty as PropertyOperationState);
          delete step.readProperty;
          getter = undefined;
          return value;
        } catch (error) {if (step.call === undefined) await suspendBudgetFailure(error, node, invocation); throw error;}
      };
      let nextValue: SandboxValue;
      try {
        if (step.read !== "value" && (await read("done")).value) {
          context.activeLoopIterations.delete(nodeId);
          return completion?.normal() ?? normalEmptyResult();
        }
        nextValue = (await read("value")).value;
      } finally {retainedIteration = undefined; delete iterator.invokeOperation; delete iterator.awaitValue;}
      context.activeLoopIterations.set(
        nodeId,
        iterator.snapshotIndex === undefined
          ? index
          : {
              get index() {
                return iterator.snapshotIndex!();
              },
              values: [value, nextValue]
            }
      );
      const scope = resuming ? saved!.scope : context.scope.child();
      const phaseContext = (phase: "left" | "body"): EvaluationContext => ({ ...context,
        ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
          generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
            [node.nodeId, { kind: "for-of-iterator", phase, async: node.await === true, value, current: nextValue, index, scope, iterator }]])
        }) });
      let binding: BindPatternResult;
      try {
        binding = resuming && saved!.phase === "body" ? { ok: true } : await bindIterationVariable(node.left, nextValue, scope, phaseContext("left"));
      } catch (error) {
        if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
        await closeLoopIterator(createThrowCompletion(error, context.budget, context.callStack));
        throw error;
      }
      if (!binding.ok) {
        await closeLoopIterator(binding.result);
        return binding.result;
      }

      const iterationContext = createLoopIterationContext(phaseContext("body"), scope);
      emitLoopIterationBreakpoint(node, iterationContext);
      const evaluated = await evaluateResourceScope(scope, context.budget, {...createCoercionContext(iterationContext), ...resourceSuspension(iterationContext, node), onSuspend: iterationContext.onSuspend, signal: iterationContext.signal}, () => evaluateNode(node.body, iterationContext));
      const result = completion?.update(evaluated) ?? evaluated;
      if (isMatchingBreak(result, loopLabels(node))) {
        context.activeLoopIterations.delete(nodeId);
        const finished = completion?.normal() ?? normalEmptyResult();
        await closeLoopIterator(finished);
        return finished;
      }
      if (isMatchingContinue(result, loopLabels(node))) {
        index += 1;
        continue;
      }
      if (result.kind !== "normal") {
        context.activeLoopIterations.delete(nodeId);
        await closeLoopIterator(result);
        return result;
      }
      index += 1;
    }
  } finally {
    releaseIterator();
    completion?.close();
  }
}

async function evaluateForInStatement(
  node: ForInStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || context.generatorResume.completed || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "for-in") throw new TypeError("Invalid for-in continuation.");
  const right = restored === undefined ? await evaluateForInOfHead(node, context)
    : {kind: "normal" as const, value: restored.object};
  if (right.kind !== "normal") return right;
  const object = forInObject(right.value);
  if (object === undefined) return {kind: "normal", hasValue: context.evalCompletion === true, value: undefined};

  const state: Extract<GeneratorExpressionState, {kind: "for-in"}> = restored === undefined
    ? {kind: "for-in", phase: "keys", object: right.value, keys: [], index: 0, scope: context.scope}
    : {...restored, phase: restored.phase ?? "body", keys: [...restored.keys]};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {...context,
    generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])};
  const services = {...createCoercionContext(context),
    ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, state, context, context.callStack))};
  const completion = context.evalCompletion ? new StatementCompletion(context, node, true) : undefined;
  const release = retainValues(context.budget, () => [state.object, state.keys, state.traversal]);
  try {
    if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const resumed = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (resumed.type === "throw") throw resumed.value;
    }
    if (state.phase === "keys") {
      const restoredIteration = consumeRestoredLoopIteration(node, context);
      if (restoredIteration !== undefined && typeof restoredIteration !== "number") {
        state.keys = restoredIteration.values.map(String);
        state.index = restoredIteration.index;
      } else {
        const traversal = (state.traversal ??= {current: object as SandboxValue, depth: 0, phase: "keys", seen: Object.create(null)}) as ForInTraversal;
        await forInKeys(object, context.budget, services, traversal, state.keys);
        if (typeof restoredIteration === "number") state.index = restoredIteration;
      }
      delete state.traversal;
      state.phase = "check";
    }
    for (; state.index < state.keys.length; state.index++) {
      const key = state.keys[state.index]!;
      context.activeLoopIterations.set(node.nodeId ?? -1, {index: state.index, values: state.keys});
      if (state.phase === "check") {
        const traversal = (state.traversal ??= {current: object as SandboxValue, depth: 0, phase: "descriptor"}) as ForInTraversal;
        const present = await hasForInProperty(object, key, context.budget, services, traversal);
        delete state.traversal;
        if (!present) continue;
        state.scope = context.scope.child();
        state.phase = "left";
      }
      if (state.phase === "left") {
        const binding = await bindIterationVariable(node.left, key, state.scope, context);
        if (!binding.ok) {context.activeLoopIterations.delete(node.nodeId ?? -1); return binding.result;}
        state.phase = "body";
      }
      const iterationContext = createLoopIterationContext(context, state.scope);
      emitLoopIterationBreakpoint(node, iterationContext);
      const evaluated = await evaluateNode(node.body, iterationContext);
      const result = completion?.update(evaluated) ?? evaluated;
      if (isMatchingBreak(result, loopLabels(node))) {
        context.activeLoopIterations.delete(node.nodeId ?? -1);
        return completion?.normal() ?? normalEmptyResult();
      }
      state.phase = "check";
      state.scope = context.scope;
      if (isMatchingContinue(result, loopLabels(node))) continue;
      if (result.kind !== "normal") {context.activeLoopIterations.delete(node.nodeId ?? -1); return result;}
    }
    context.activeLoopIterations.delete(node.nodeId ?? -1);
    return completion?.normal() ?? normalEmptyResult();
  } catch (error) {
    if (state.phase === "keys" || state.phase === "check") await suspendBudgetFailure(error, node, context);
    throw error;
  }
  finally {release(); completion?.close();}
}

type ForInTraversal = {
  current: SandboxValue; depth: number; phase: "keys" | "descriptor" | "prototype";
  seen?: SandboxObject; property?: PropertyOperationState;
};

function forInObject(value: SandboxValue): object | undefined {
  if (value === null || value === undefined || typeof value === "function") return undefined;
  if (typeof value !== "object") return createSandboxBox(value);
  if (hasExplicitSandboxPrototype(value) || isSandboxDate(value) ||
      isSandboxClosure(value) || Array.isArray(value) || isNumericTypedArray(value)) return value;
  // Preserve the internal interpreter's data-only boundary for unimported host objects.
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype ? value : undefined;
}

async function forInKeys(object: object, budget: Budget, context: SandboxCallContext, progress: ForInTraversal, keys: string[]): Promise<void> {
  if (isGuestHostObject(object) && hostObjectPrototypeRoot(object) === undefined) {keys.push(...getHostObjectKeys(object)); return;}
  const seen = progress.seen!;
  while (progress.current !== null) {
    assertSandboxDataDepth(progress.depth);
    const current = progress.current as object;
    if (progress.phase === "keys") {
      if (isGuestHostObject(current)) {
        for (const key of getHostObjectKeys(current)) {
          if (!Object.hasOwn(seen, key)) {seen[key] = true; keys.push(key);}
        }
      } else if (guestProxyStates.has(current)) {
        for (const key of await sandboxOwnKeys(current as SandboxValue, budget, context, progress.property ??= {phase: "init"})) {
          if (typeof key !== "string" || Object.hasOwn(seen, key)) continue;
          seen[key] = true;
          keys.push(key);
        }
      } else {
        const properties = isSandboxGenerator(current) ? getGeneratorProperties(current) : isSandboxPromise(current) ? getPromiseProperties(current) : isGuestClosure(current) ? materializeFunctionProperties(current) : isSandboxClosure(current) ? current.properties ?? {} : isSandboxRegex(current) ? getRegexProperties(current) : isSandboxMap(current) || isSandboxSet(current) ? getCollectionProperties(current) : current;
        for (const key of Object.getOwnPropertyNames(properties)) {
          if (Object.hasOwn(seen, key)) continue;
          seen[key] = true;
          if (Object.getOwnPropertyDescriptor(properties, key)?.enumerable) keys.push(key);
        }
      }
      delete progress.property;
      progress.phase = "prototype";
    }
    progress.current = await sandboxGetPrototypeOf(current as SandboxValue, budget, context, progress.property ??= {phase: "init"});
    delete progress.property;
    progress.phase = "keys";
    progress.depth++;
    if (progress.current !== null) budget.visitNode();
  }
}

async function hasForInProperty(object: object, key: string, budget: Budget, context: SandboxCallContext, progress: ForInTraversal): Promise<boolean> {
  if (isGuestHostObject(object) && hostObjectPrototypeRoot(object) === undefined) return hasHostObjectMember(object, key, true);
  while (progress.current !== null) {
    assertSandboxDataDepth(progress.depth);
    const current = progress.current as object;
    if (progress.phase === "descriptor") {
      if (isGuestHostObject(current)) {
        if (hasHostObjectMember(current, key)) return hasHostObjectMember(current, key, true);
      } else if (guestProxyStates.has(current)) {
        const descriptor = await sandboxGetOwnPropertyDescriptor(current as SandboxValue, key, budget, context, progress.property ??= {phase: "init"});
        if (descriptor !== undefined) return descriptor.enumerable === true;
      } else {
        const properties = isSandboxGenerator(current) ? getGeneratorProperties(current) : isSandboxPromise(current) ? getPromiseProperties(current) : isGuestClosure(current) ? materializeFunctionProperties(current) : isSandboxClosure(current) ? current.properties ?? {} : isSandboxRegex(current) ? getRegexProperties(current) : isSandboxMap(current) || isSandboxSet(current) ? getCollectionProperties(current) : current;
        if (Object.hasOwn(properties, key)) return true;
      }
      delete progress.property;
      progress.phase = "prototype";
    }
    progress.current = await sandboxGetPrototypeOf(current as SandboxValue, budget, context, progress.property ??= {phase: "init"});
    delete progress.property;
    progress.phase = "descriptor";
    progress.depth++;
    if (progress.current !== null) budget.visitNode();
  }
  return false;
}

function isArrayIndexKey(key: string): boolean {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < 4_294_967_295 && String(index) === key;
}

function normalEmptyResult(): EvaluationResult {
  return { kind: "normal", hasValue: false, value: undefined };
}

async function evaluateForStatement(
  node: ForStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "for") throw new TypeError("Invalid for-loop continuation.");
  let resumePhase = restored?.phase;
  const loopScope = restored?.loopScope ?? context.scope.child();
  const loopBindingNames = getForStatementBindingNames(node);
  const loopContext = {
    ...context,
    scope: loopScope
  };
  const phaseContext = (phase: "init" | "test" | "body" | "update" | "dispose", scope: Scope): EvaluationContext => ({
    ...loopContext, scope,
    ...(context.generatorYield === undefined || node.nodeId === undefined ? {} : {
      generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
        [node.nodeId, { kind: "for", phase, loopScope, activeScope: scope }]])
    })
  });
  const completion = context.evalCompletion ? new StatementCompletion(loopContext, node, true) : undefined;
  const evaluation = evaluateResourceScope(loopScope, context.budget, {...createCoercionContext(loopContext), ...resourceSuspension(phaseContext("dispose", loopScope), node), onSuspend: loopContext.onSuspend, signal: loopContext.signal}, async () => {
  if (node.init !== undefined && (resumePhase === undefined || resumePhase === "init")) {
    const init = await evaluateNode(node.init, phaseContext("init", loopScope));
    if (init.kind !== "normal") {
      return init;
    }
  }

  let activeScope = restored !== undefined && resumePhase !== "init"
    ? restored.activeScope
    : loopBindingNames.length === 0 ? loopScope : loopScope.iterationChild(loopBindingNames);
  while (true) {
    if (context.generatorResume === undefined || context.generatorResume.completed) {
      try { context.budget.visitNode(); }
      catch (error) { await suspendBudgetFailure(error, node.test ?? node.body,
        phaseContext(node.test === undefined ? "body" : "test", activeScope)); }
      context.stats.nodeVisits += 1;
    }

    if (node.test !== undefined && resumePhase !== "body" && resumePhase !== "update") {
      const test = await evaluateNode(node.test, phaseContext("test", activeScope));
      if (test.kind !== "normal") {
        return test;
      }

      if (!isTruthy(test.value)) {
        return completion?.normal() ?? {
          kind: "normal",
          hasValue: false,
          value: undefined
        };
      }
    }

    if (resumePhase !== "update") {
      const iterationContext = createLoopIterationContext(phaseContext("body", activeScope), activeScope);
      emitLoopIterationBreakpoint(node, iterationContext);
      const evaluated = await evaluateNode(node.body, iterationContext);
      const result = completion?.update(evaluated) ?? evaluated;

      if (isMatchingBreak(result, loopLabels(node))) {
        return completion?.normal() ?? {
          kind: "normal",
          hasValue: false,
          value: undefined
        };
      }

      if (result.kind !== "normal" && !isMatchingContinue(result, loopLabels(node))) {
        return result;
      }
    }

    const updateScope =
      resumePhase === "update" ? restored!.activeScope : loopBindingNames.length === 0
        ? activeScope
        : activeScope.iterationChild(loopBindingNames);
    const updateContext = phaseContext("update", updateScope);

    if (node.update !== undefined) {
      const update = await evaluateNode(node.update, updateContext);
      if (update.kind !== "normal") {
        return update;
      }
    }

    activeScope = updateScope;
    resumePhase = undefined;
  }
  });
  if (completion === undefined) return evaluation;
  try { return await evaluation; } finally { completion.close(); }
}

async function evaluateWhileStatement(
  node: WhileStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const completion = context.evalCompletion ? new StatementCompletion(context, node, true) : undefined;
  try {
  let resumeBody = context.generatorResume !== undefined && context.generatorResume.completed !== true &&
    containsResumeTarget(node.body, new Set([context.generatorResume.yieldNodeId]));
  while (true) {
    if (!resumeBody) {
      const test = await evaluateNode(node.test, context);
      if (test.kind !== "normal") return test;
      if (!isTruthy(test.value)) return completion?.normal() ?? { kind: "normal", hasValue: false, value: undefined };
    }
    resumeBody = false;

    const iterationContext = createLoopIterationContext(context, context.scope);
    emitLoopIterationBreakpoint(node, iterationContext);
    const evaluated = await evaluateNode(node.body, iterationContext);
    const result = completion?.update(evaluated) ?? evaluated;

    if (isMatchingBreak(result, loopLabels(node))) {
      return completion?.normal() ?? {
        kind: "normal",
        hasValue: false,
        value: undefined
      };
    }

    if (isMatchingContinue(result, loopLabels(node))) {
      continue;
    }

    if (result.kind !== "normal") {
      return result;
    }
  }
  } finally {
    completion?.close();
  }
}

async function evaluateDoWhileStatement(
  node: DoWhileStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const completion = context.evalCompletion ? new StatementCompletion(context, node, true) : undefined;
  try {
  let resumeTest = context.generatorResume !== undefined && context.generatorResume.completed !== true &&
    containsResumeTarget(node.test, new Set([context.generatorResume.yieldNodeId]));
  while (true) {
    if (!resumeTest) {
      const iterationContext = createLoopIterationContext(context, context.scope);
      emitLoopIterationBreakpoint(node, iterationContext);
      const evaluated = await evaluateNode(node.body, iterationContext);
      const result = completion?.update(evaluated) ?? evaluated;

      if (isMatchingBreak(result, loopLabels(node))) {
        return completion?.normal() ?? {
          kind: "normal",
          hasValue: false,
          value: undefined
        };
      }

      if (result.kind !== "normal" && !isMatchingContinue(result, loopLabels(node))) {
        return result;
      }
    }
    resumeTest = false;

    const test = await evaluateNode(node.test, context);
    if (test.kind !== "normal") {
      return test;
    }

    if (!isTruthy(test.value)) {
      return completion?.normal() ?? {
        kind: "normal",
        hasValue: false,
        value: undefined
      };
    }
  }
  } finally {
    completion?.close();
  }
}

function emitLoopIterationBreakpoint(
  node: ForInStatement | ForOfStatement | ForStatement | WhileStatement | DoWhileStatement,
  context: EvaluationContext
): void {
  emitResumeBreakpoint(context, {
    kind: "loop-iteration",
    nodeId: node.nodeId,
    span: node.span
  });
}

function createLoopIterationContext(context: EvaluationContext, scope: Scope): EvaluationContext {
  return {
    ...context,
    scope,
    snapshot: (currentScope: Scope) => {
      const snapshot = currentScope.snapshot();
      if (context.activeLoopIterations.size === 0) return snapshot;
      snapshot.loopIterations = {};
      for (const [nodeId, iteration] of context.activeLoopIterations) {
        if (
          typeof iteration !== "number" &&
          (Array.isArray(iteration.values[0]) || isSandboxArguments(iteration.values[0]) || isSandboxMap(iteration.values[0]) || isSandboxSet(iteration.values[0]) || isSandboxCollectionIterator(iteration.values[0]) || isSandboxRegExpIterator(iteration.values[0]))
        ) {
          const bindingName = `#for-of:${nodeId}`;
          snapshot.bindings[bindingName] = iteration.values;
          snapshot.loopIterations[nodeId] = { index: iteration.index, values: [bindingName] };
        } else {
          snapshot.loopIterations[nodeId] = iteration;
        }
      }
      return snapshot;
    }
  };
}

function consumeRestoredLoopIteration(
  node: ForInStatement | ForOfStatement,
  context: EvaluationContext
): LoopIterationSnapshot | undefined {
  const nodeId = node.nodeId ?? -1;
  const iteration = context.restoredLoopIterations.get(nodeId);
  context.restoredLoopIterations.delete(nodeId);
  return iteration;
}

function consumeRestoredLoopIterationIndex(
  node: ForInStatement | ForOfStatement,
  context: EvaluationContext
): number {
  const iteration = consumeRestoredLoopIteration(node, context);
  return typeof iteration === "number" ? iteration : (iteration?.index ?? 0);
}

function isMatchingBreak(result: EvaluationResult, labels: string[] | string | undefined): boolean {
  return (
    result.kind === "break" && (result.label === undefined || hasLoopLabel(labels, result.label))
  );
}

function isMatchingContinue(
  result: EvaluationResult,
  labels: string[] | string | undefined
): boolean {
  return (
    result.kind === "continue" && (result.label === undefined || hasLoopLabel(labels, result.label))
  );
}

function loopLabels(
  node: ForInStatement | ForOfStatement | ForStatement | WhileStatement | DoWhileStatement
): string[] | string | undefined {
  return node.labels ?? node.label;
}

function hasLoopLabel(labels: string[] | string | undefined, target: string): boolean {
  return Array.isArray(labels) ? labels.includes(target) : labels === target;
}

async function bindIterationVariable(
  left: ForOfStatement["left"],
  value: SandboxValue,
  scope: Scope,
  context: EvaluationContext
): Promise<BindPatternResult> {
  if (left.type === "CallExpression") {
    const result = await evaluateNode(left, {...context, scope});
    if (result.kind !== "normal") return {ok: false, result};
    throw new ReferenceError("Invalid iteration assignment target.");
  }
  if (left.type !== "VariableDeclaration") {
    return bindPattern(left, value, { assign: true }, scope, createPatternContext(context, scope));
  }

  const [declarator] = left.declarations;
  if (left.declarations.length !== 1 || declarator === undefined) {
    throw new TypeError("for...of declarations must include exactly one declarator.");
  }

  const saved = context.generatorResume === undefined || context.generatorResume.completed || left.nodeId === undefined ? undefined
    : context.restoredGeneratorExpressionStates?.get(left.nodeId);
  if (saved !== undefined && saved.kind !== "declaration") throw new TypeError("Invalid iteration declaration continuation.");
  const progress: Extract<GeneratorExpressionState, {kind: "declaration"}> = {...saved, kind: "declaration", index: 0};
  if (context.generatorYield !== undefined && left.nodeId !== undefined) {
    context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []),
      [left.nodeId, progress]]) };
  }
  if (left.kind !== "var") predeclareDeclarationBindings(left, scope);
  if (left.disposal !== undefined) {
    progress.value = value;
    try {
      if (progress.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === left.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, left.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      await registerScopeResource(scope, value, left.disposal, context.budget, {
        ...createCoercionContext({...context, scope}), ...createNativeCallContext(left, progress, {...context, scope}, context.callStack)
      }, progress);
    } catch (error) {
      await suspendBudgetFailure(error, left, {...context, scope});
      throw error;
    }
    delete progress.value; delete progress.phase;
  }
  return bindPattern(declarator.id, value, { kind: left.kind }, scope, createPatternContext(context, scope));
}

async function evaluateExpressionStatement(
  node: ExpressionStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateNode(node.expression, context);
}

async function evaluateBreakStatement(
  node: BreakStatement,
  _context: EvaluationContext
): Promise<EvaluationResult> {
  return {
    kind: "break",
    hasValue: false,
    ...(node.label === undefined ? {} : { label: node.label }),
    node,
    value: undefined
  };
}

async function evaluateContinueStatement(
  node: ContinueStatement,
  _context: EvaluationContext
): Promise<EvaluationResult> {
  return {
    kind: "continue",
    hasValue: false,
    ...(node.label === undefined ? {} : { label: node.label }),
    node,
    value: undefined
  };
}

async function evaluateReturnStatement(
  node: ReturnStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.argument === undefined) {
    return {
      kind: "return",
      hasValue: false,
      value: undefined
    };
  }

  const argument = context.asyncGeneratorFrame !== undefined && context.generatorResume?.completed !== true && context.generatorResume?.yieldNodeId === node.nodeId
    ? {kind: "normal" as const, hasValue: true, value: undefined}
    : await evaluateNode(node.argument, context);
  if (argument.kind !== "normal") {
    return argument;
  }

  return {
    kind: "return",
    hasValue: argument.hasValue,
    value: context.asyncGeneratorFrame !== undefined
      ? await suspendAwaitedExpression(argument.value, node, context, undefined, "return")
      : context.asyncGenerator ? await suspendJob(awaitSandboxValue(argument.value, context.signal, context.budget, createCoercionContext(context)))
      : argument.value
  };
}

async function evaluateYieldExpression(
  node: YieldExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (context.generatorYield === undefined) {
    throw new TypeError("yield is only valid inside a generator.");
  }

  if (
    context.generatorResume !== undefined &&
    node.nodeId !== context.generatorResume.yieldNodeId &&
    (node.argument === undefined || !containsResumeTarget(node.argument, new Set([context.generatorResume.yieldNodeId])))
  ) {
    return { kind: "normal", hasValue: true, value: undefined };
  }

  if (node.delegate) {
    return evaluateYieldDelegate(node, context);
  }

  const argument =
    (context.generatorResume !== undefined && node.nodeId === context.generatorResume.yieldNodeId) || node.argument === undefined
      ? { kind: "normal" as const, hasValue: true, value: undefined }
      : await evaluateNode(node.argument, context);
  if (argument.kind !== "normal") {
    return argument;
  }

  if (context.generatorResume?.completed === true) context.generatorResume = undefined;
  const completion = await yieldGeneratorValue(argument.value, node, context);
  if (context.generatorResume !== undefined) context.generatorResume.completed = true;
  context.generatorResume = undefined;
  return generatorCompletionResult(completion);
}

async function yieldGeneratorValue(value: SandboxValue, node: YieldExpression, context: EvaluationContext): Promise<GeneratorCompletion> {
  const frame = context.asyncGeneratorFrame;
  const origin = frame === undefined ? undefined : getGeneratorOrigin(frame);
  const resuming = context.generatorResume?.completed !== true && context.generatorResume?.yieldNodeId === node.nodeId;
  const preparing = resuming && node.nodeId !== undefined ? context.restoredGeneratorExpressionStates?.get(node.nodeId) : undefined;
  const expression = node.nodeId === undefined ? undefined : context.generatorExpressionStates?.get(node.nodeId);
  const delegation = expression?.kind === "yield-delegate" ? expression : undefined;
  if (frame !== undefined && node.delegate && delegation === undefined) throw new TypeError("Missing delegated yield state.");
  if (frame !== undefined && resuming && (origin?.awaitPhase === "resume-return" || (preparing?.kind === "await" || preparing?.kind === "yield-delegate") && preparing.phase === "resume-return")) {
    if (delegation !== undefined) {
      delegation.phase = "resume-return";
      delegation.completion ??= {type: "return", value: undefined};
    }
    try {
      return {type: "return", value: node.delegate
        ? await suspendIteratorValue(undefined, node, context, delegation!, "resume-return")
        : await suspendAwaitedExpression(undefined, node, context, undefined, "resume-return")};
    } catch (error) {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      return {type: "throw", value: createThrowCompletion(error, context.budget, context.callStack, node.span).value};
    }
  }
  if (frame !== undefined && !node.delegate && (!resuming || origin?.awaitPhase === "yield" || preparing?.kind === "await"))
    value = await suspendAwaitedExpression(value, node, context, undefined, "yield");
  else if (frame === undefined && context.asyncGenerator && !node.delegate)
    value = await suspendJob(awaitSandboxValue(value, context.signal, context.budget, createCoercionContext(context)));
  if (frame !== undefined) {
    const driver = asyncGeneratorDrivers.get(frame);
    if (driver === undefined) throw new TypeError("Missing async generator yield owner.");
    driver.suspension = "yield";
  }
  context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions, context.generatorExpressionStates, context.statementCompletions);
  const produced = allocateProducedSandboxValue(value, context.budget);
  const yieldedResult = context.asyncGenerator ? undefined
    : node.delegate ? produced : createIteratorResult(produced, false, context.budget);
  const completionPromise = context.generatorYield!(produced, node.nodeId, yieldedResult);
  emitResumeBreakpoint(context, {
    kind: "generator-yield",
    nodeId: node.nodeId,
    span: node.span
  });
  const completion = await (context.asyncGenerator && frame === undefined ? suspendJob(completionPromise) : completionPromise);
  if (context.generatorResume !== undefined) context.generatorResume.completed = true;
  if (context.asyncGenerator && completion.type === "return") {
    if (delegation !== undefined) {
      delegation.phase = "resume-return";
      delegation.completion = {type: "return", value: completion.value as SandboxValue};
    }
    try {
      return { type: "return", value: frame === undefined
        ? await suspendJob(awaitSandboxValue(completion.value as SandboxValue, context.signal, context.budget, createCoercionContext(context)))
        : node.delegate ? await suspendIteratorValue(completion.value as SandboxValue, node, context, delegation!, "resume-return")
        : await suspendAwaitedExpression(completion.value as SandboxValue, node, context, undefined, "resume-return") };
    } catch (error) {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      return { type: "throw", value: createThrowCompletion(error, context.budget, context.callStack, node.span).value };
    }
  }
  return completion;
}

async function evaluateYieldDelegate(
  node: YieldExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const resumed = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (resumed !== undefined && resumed.kind !== "yield-delegate" && resumed.kind !== "iterator-acquire") throw new TypeError("Invalid delegated yield continuation.");
  const saved = resumed?.kind === "iterator-acquire" ? undefined : resumed;
  const argument = resumed === undefined ? await evaluateNode(node.argument!, context)
    : { kind: "normal" as const, hasValue: true as const, value: resumed.value };
  if (argument.kind !== "normal") {
    return argument;
  }
  if (context.generatorResume?.completed === true) context.generatorResume = undefined;
  const savedMethod = saved?.phase === "close" ? "return" : saved?.completion?.type;
  const iterator = saved === undefined ? await acquireIterator(node, argument.value, context, context.asyncGenerator) : "kind" in saved.iterator
    ? await restoreSandboxIterator(saved.iterator, context.budget, createCoercionContext(context), context.signal,
        saved.phase !== "read" && saved.call !== undefined && (savedMethod === "return" || savedMethod === "throw")
          ? {method: savedMethod, callee: saved.call.callee, getter: saved.call.getter, delegated: true} : undefined)
    : saved.iterator;
  if (iterator === undefined) {
    throw new TypeError(`${String(argument.value)} is not a supported iterable`);
  }

  const state: Extract<GeneratorExpressionState, { kind: "yield-delegate" }> = {
    kind: "yield-delegate", async: context.asyncGenerator === true,
    value: argument.value, current: saved?.current, iterator, property: saved?.property, iteration: saved?.iteration, read: saved?.read, done: saved?.done,
    ...(saved?.phase === undefined ? {} : {phase: saved.phase, awaitState: saved.awaitState, completion: saved.completion})
  };
  if (node.nodeId !== undefined) context = { ...context,
    generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]]) };
  let restoredCall = saved?.call;
  const retainLookup = context.checkpointRoot !== undefined && iterator.snapshot?.().kind === "guest";
  if (context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined)
    iterator.invokeOperation = async (callee, thisValue, args, getter, proxyTarget, property) => {
      property ??= state.property as PropertyOperationState | undefined;
      if (!getter) {delete state.property; property = undefined;}
      const call = restoredCall === undefined ? {callee, thisValue, args: [...args], ...(getter ? {getter} : {}), ...(property === undefined ? {} : {property: property as SandboxValue}), ...(proxyTarget === undefined ? {} : {proxyTarget})} : {...restoredCall};
      restoredCall = undefined;
      if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid delegated iterator call continuation.");
      state.call = call;
      try {
        return await invokeSandboxClosure(call.callee, call.args, context,
          [...context.callStack, formatStackFrame(node, call.callee.name)], node.span, call.thisValue,
          false, undefined, false, createCallFrameExecutor(node, call.callee, context, call), call.frame, node, call);
      } finally {delete state.call;}
    };
  if (context.asyncGeneratorFrame !== undefined && iterator.resumeAwait !== undefined) {
    iterator.delegated = true;
    iterator.suspendOperation = async error => {
      if (error !== undefined) {if (state.call === undefined) await suspendBudgetFailure(error, node, context); throw error;}
      if (state.call === undefined && restoredCall === undefined && context.generatorResume?.checkpoint &&
          !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
    };
    iterator.prepareValue = async (value, awaitState) => {
      state.awaitState = awaitState;
      try {return await prepareIteratorValue(value, node, context, state);}
      finally {delete state.awaitState;}
    };
    iterator.awaitValue = (value, awaitState) => {
      state.awaitState = awaitState;
      return suspendIteratorValue(value, node, context, state);
    };
  }
  const releaseIterator = retainValues(context.budget, () => [
    argument.value,
    iterator.retainedValue,
    state.current, state.iteration, state.property
  ]);
  try {
    if (state.property !== undefined && saved?.call === undefined && context.generatorResume?.checkpoint &&
        !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const resumed = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (resumed.type === "throw") throw resumed.value;
    }
    if (saved?.phase === "return") {
      const value = await suspendIteratorValue(undefined, node, context, state);
      return generatorCompletionResult({ type: "return", value });
    }
    let completion: { type: "normal" | "return" | "throw"; value: SandboxValue } = saved?.completion ?? {
      type: "normal",
      value: undefined
    };
    const replay = saved === undefined ? context.generatorResume?.sent ?? [] : [];
    let replayIndex = 0;
    let resumeOperation = saved?.phase !== undefined && saved.phase !== "resume-return";
    if (saved !== undefined && !resumeOperation) {
      completion = (await yieldGeneratorValue(saved.current, node, context)) as typeof completion;
      if (context.generatorResume !== undefined) context.generatorResume.completed = true;
      context.generatorResume = undefined;
    }
    while (true) {
      const method = completion.type === "normal" ? "next" : completion.type;
      let result: IteratorResult<SandboxValue>;
      if (resumeOperation && saved?.phase === "read") {
        resumeOperation = false;
        result = saved.iteration as unknown as IteratorResult<SandboxValue>;
      } else if (resumeOperation && saved?.call === undefined && saved?.property === undefined && !(saved?.iterator !== undefined && "kind" in saved.iterator && saved.iterator.kind === "async-from-sync" && (saved.iterator.prepare !== undefined || saved.iterator.operation !== undefined || saved.iterator.read?.lookup !== undefined))) {
        resumeOperation = false;
        if (iterator.resumeAwait === undefined || iterator.awaitValue === undefined || saved?.awaitState === undefined)
          throw new TypeError("Missing delegated iterator await continuation.");
        result = await iterator.resumeAwait(saved.awaitState, () => iterator.awaitValue!(undefined, saved.awaitState!));
        if (saved.phase === "close") throw new TypeError("Delegated iterator does not provide a throw method.");
        context.generatorResume = undefined;
      } else {
        const closing = resumeOperation && saved?.phase === "close";
        resumeOperation = false;
        state.phase = "await"; state.completion = completion;
        if (!closing && retainLookup && method !== "next" && (restoredCall === undefined || state.property !== undefined)) state.property ??= {phase:"init"};
        const iteratorMethod = closing ? undefined : iterator.getOperation === undefined ? iterator[method] : await iterator.getOperation(method, state.property as PropertyOperationState | undefined);
        if (!closing) delete state.property;
        if (iteratorMethod === undefined) {
          if (completion.type === "throw") {
            state.phase = "close"; state.completion = completion;
            if (retainLookup && (restoredCall === undefined || state.property !== undefined)) state.property ??= {phase:"init"};
            await closeIterator(iterator, false, context.asyncGeneratorFrame === undefined ? suspendJob
              : async pending => await suspendAsyncFunctionValue(createSandboxPromise(pending as Promise<SandboxValue>), node, context, undefined, createCoercionContext(context)) as Awaited<typeof pending>, state.property as PropertyOperationState | undefined);
            delete state.property;
            throw new TypeError("Delegated iterator does not provide a throw method.");
          }
          if (context.asyncGenerator && completion.type === "return") {
            state.phase = "return";
            state.completion = completion;
            const value = context.asyncGeneratorFrame === undefined
              ? await suspendJob(awaitSandboxValue(completion.value, context.signal, context.budget, createCoercionContext(context)))
              : await suspendIteratorValue(completion.value, node, context, state);
            return generatorCompletionResult({ type: "return", value });
          }
          return generatorCompletionResult(completion);
        }
        const pendingResult = Promise.resolve(iteratorMethod(completion.value));
        result = context.asyncGeneratorFrame !== undefined && iterator.awaitValue === undefined
          ? await suspendAsyncFunctionValue(createSandboxPromise(pendingResult as unknown as Promise<SandboxValue>), node, context, undefined, createCoercionContext(context)) as unknown as IteratorResult<SandboxValue>
          : await (context.asyncGenerator && iterator.awaitValue === undefined ? suspendJob(pendingResult) : pendingResult);
      }
      state.phase = "read";
      delete state.awaitState;
      if ((typeof result !== "object" && typeof result !== "function") || result === null) {
        throw new TypeError("Iterator result must be an object.");
      }
      state.iteration = result as unknown as SandboxValue;
      const read = async (property: "done" | "value"): Promise<{value: SandboxValue}> => {
        state.read = property;
        if (restoredCall?.getter && state.property === undefined && iterator.invokeOperation !== undefined) {
          const call = restoredCall;
          if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator getter invocation.");
          const value = await iterator.invokeOperation(call.callee, call.thisValue, call.args, true, call.proxyTarget);
          return {value: call.proxyTarget === undefined ? value : await finishProxyGet(call.proxyTarget, property, value, context.budget, createCoercionContext(context))};
        }
        if (retainLookup) state.property ??= {phase:"init"};
        const read = await readIteratorResult(iterator, result, property, iterator.invokeOperation === undefined ? undefined
          : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true),
          iterator.invokeOperation === undefined ? undefined : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true, args[0]), state.property as PropertyOperationState | undefined);
        delete state.property;
        return read;
      };
      if (state.read !== "value") state.done = Boolean((await read("done")).value);
      const done = state.done;
      const value = done || context.asyncGenerator ? (await read("value")).value : result as unknown as SandboxValue;
      delete state.phase;
      delete state.completion;
      delete state.iteration;
      delete state.read;
      delete state.done;
      if (done) {
        if (completion.type === "return") {
          return generatorCompletionResult({ type: "return", value });
        }
        return {
          kind: "normal",
          hasValue: true,
          value
        };
      }
      if (replayIndex < replay.length - 1) {
        completion = replay[replayIndex + 1] as typeof completion;
        replayIndex += 1;
        continue;
      }
      state.current = value;
      completion = (await yieldGeneratorValue(value, node, context)) as typeof completion;
      context.generatorResume = undefined;
    }
  } catch (error) {await suspendBudgetFailure(error, node, context);throw error;}
  finally {
    delete iterator.invokeOperation;
    delete iterator.awaitValue;
    delete iterator.prepareValue;
    delete iterator.suspendOperation;
    releaseIterator();
    delete iterator.delegated;
  }
}

function generatorCompletionResult(completion: {
  type: "normal" | "return" | "throw";
  value: unknown;
}): EvaluationResult {
  if (completion.type === "throw") {
    return { kind: "throw", hasValue: true, value: completion.value as SandboxValue };
  }
  if (completion.type === "return") {
    return { kind: "return", hasValue: true, value: completion.value as SandboxValue };
  }
  return { kind: "normal", hasValue: true, value: completion.value as SandboxValue };
}

async function evaluateThrowStatement(
  node: ThrowStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateThrowStatementResult(node, context, evaluateNode);
}

async function evaluateTryStatement(
  node: TryStatement,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const evaluation = evaluateTryStatementResult(node, {
    ...context,
    instantiateBlock: (block: BlockStatement, scope: Scope) => predeclareStatementListBindings(block.body, {...context, scope}),
    toPropertyKey: (value: SandboxValue) => toPropertyKey(value, context.budget, createCoercionContext(context)),
    getProperty: (value: SandboxValue, key: PropertyKey) => getPropertyValue(value, key, context, value)
  }, evaluateNode, (pattern, value, catchContext) =>
    bindPattern(pattern, value, { kind: "let" }, catchContext.scope, createPatternContext(catchContext)));
  const result = await evaluation;
  if (!context.evalCompletion && result.kind === "normal") return normalEmptyResult();
  return context.evalCompletion && result.kind !== "error" && !result.hasValue
    ? {...result, hasValue: true, value: undefined} : result;
}

async function evaluateUnaryExpression(
  node: UnaryExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.operator === "delete") {
    return evaluateDeleteExpression(node, context);
  }

  if (
    node.operator === "typeof" &&
    node.argument.type === "Identifier"
  ) {
    const saved = node.argument.nodeId === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(node.argument.nodeId);
    if (!(saved?.kind === "binding" && saved.frame !== undefined) &&
        context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.argument.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.argument.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (context.generatorResume === undefined || context.generatorResume.completed) {
      try { context.budget.visitNode(); }
      catch (error) { await suspendBudgetFailure(error, node.argument, context); }
      context.stats.nodeVisits += 1;
    }
    const {reference, value} = await evaluateBinding(node.argument, context, "get");
    if (reference.kind === "unresolvable") return {kind: "normal", hasValue: true, value: "undefined"};
    reconcileDataBudget(context.budget, context.stats, context.scope, value, context.compilation, context.compilation?.parent, true);
    return {
      kind: "normal",
      hasValue: true,
      value: applyUnaryOperator("typeof", value, context)
    };
  }

  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "unary") throw new TypeError("Invalid unary conversion continuation.");
  const argument = restored === undefined ? await evaluateNode(node.argument, context)
    : {kind: "normal" as const, value: restored.value};
  if (argument.kind !== "normal") {
    return argument;
  }

  if (node.operator === "void") {
    return {
      kind: "normal",
      hasValue: true,
      value: undefined
    };
  }

  let value = argument.value;
  let state: Extract<GeneratorExpressionState, {kind: "unary"}> | undefined;
  const release = retainValues(context.budget, () => [value]);
  try {
    if (["+", "-", "~"].includes(node.operator) && value !== null && (typeof value === "object" || typeof value === "bigint")) {
      state = restored ?? {kind: "unary", value};
      if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
        ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
      };
      const callContext = {...createCoercionContext(context),
        ...(context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
          ? createNativeCallContext(node, state, context, context.callStack) : {})};
      try {
        if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            context.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        if (value !== null && typeof value === "object") value = await toNumericPrimitive(value, context, "number", callContext,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      } catch (error) { await suspendBudgetFailure(error, node, context); }
      if (typeof value === "bigint" && node.operator !== "+") {
        state.value = value;
        state.phase = "compute";
        state.index ??= 0;
        delete state.conversion;
      }
    }
    return {kind: "normal", hasValue: true, value: applyUnaryOperator(node.operator, value, context, state)};
  } catch (error) {
    if (state?.phase === "compute") await suspendBudgetFailure(error, node, context);
    throw error;
  } finally { release(); }
}

async function evaluateDeleteExpression(
  node: UnaryExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.argument.type === "Identifier" && context.strict === false) {
    const {value} = await evaluateBinding(node.argument, context, "delete");
    return {kind: "normal", hasValue: true, value};
  }
  if (node.argument.type !== "MemberExpression") {
    if (node.argument.type !== "Identifier") {
      const argument = await evaluateNode(node.argument, context);
      return argument.kind === "normal" ? {kind: "normal", hasValue: true, value: true} : argument;
    }
    throw createError(
      "UNSUPPORTED_NODE",
      node,
      "Unary operator 'delete' requires a member target."
    );
  }

  const memberNode = node.argument;
  return evaluateMemberAccess(memberNode, context, async member => {
    if (member.kind === "resolved" && member.superReceiver !== undefined)
      throw new ReferenceError("Cannot delete a super property.");
    if (member.kind === "nullish" || member.object === null || member.object === undefined) {
      if (member.kind === "nullish") {
        return {
          kind: "normal",
          hasValue: true,
          value: true
        };
      }

      throw new TypeError("Cannot delete properties of null or undefined.");
    }

    if (typeof member.object === "object" && !isIndexableSandboxValue(member.object) && !isSandboxPromise(member.object) && !isSandboxRegex(member.object) && !isSandboxMap(member.object) && !isSandboxSet(member.object)) {
      throw new TypeError("Unary operator 'delete' requires a sandbox object property.");
    }

    const operation = createMemberOperationContinuation(memberNode, member, context, "Reflect.deleteProperty");
    const property = await operation.key(member.property);
    let deleted: boolean;
    try {
      deleted = typeof member.object === "object" && guestProxyStates.has(member.object)
        ? await sandboxDeleteProperty(member.object, property, context.budget, operation.callContext, operation.frame.property as PropertyOperationState)
        : deleteSandboxProperty(member.object, property, context.strict !== false);
    } catch (error) { await suspendBudgetFailure(error, memberNode, operation.context); throw error; }
    if (!deleted && context.strict !== false) throw new TypeError("Cannot delete property.");

    return {
      kind: "normal",
      hasValue: true,
      value: deleted
    };
  });
}

async function evaluateUpdateExpression(
  node: UpdateExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined) {
    if (restored.kind !== "update") throw new TypeError("Invalid update continuation.");
    return finishUpdateExpression(node, {...restored}, context);
  }
  if (node.argument.type === "CallExpression") {
    const result = await evaluateNode(node.argument, context);
    if (result.kind !== "normal") return result;
    throw new ReferenceError("Invalid update target.");
  }
  if (node.argument.type === "Identifier") {
    return evaluateIdentifierUpdateExpression(node, context);
  }

  return evaluateMemberUpdateExpression(node, context);
}

async function evaluateIdentifierUpdateExpression(
  node: UpdateExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.argument.type !== "Identifier") {
    throw new TypeError("Expected identifier update target.");
  }

  const {reference, value} = await evaluateBinding(node.argument, context, "get");
  if (reference.kind === "unresolvable") {
    return {
      kind: "error",
      error: createError(
        "UNBOUND_IDENTIFIER",
        node.argument,
        `Identifier '${node.argument.name}' is not defined.`
      )
    };
  }

  return finishUpdateExpression(node, {kind: "update", current: value,
    referenceKind: reference.kind, ...(reference.kind === "binding" ? {referenceScope: reference.scope}
      : {object: reference.object, property: reference.name})}, context);
}

async function evaluateMemberUpdateExpression(
  node: UpdateExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.argument.type !== "MemberExpression") {
    throw new TypeError("Expected member update target.");
  }

  return evaluateMemberAccess(node.argument, context, async member => {
    if (member.kind === "nullish" || (member.superReceiver === undefined && (member.object === null || member.object === undefined))) {
      throw new TypeError("Cannot update properties of null or undefined.");
    }
    const read = createMemberOperationContinuation(node.argument as MemberExpression, member, context);
    const property = member.privateName === undefined ? await read.key(member.property) : undefined;
    const current = member.privateName !== undefined ? await readPrivateValue(member.object, member.privateName, read.context, read.callContext)
      : await read.get(property!, member.superReceiver === undefined ? member.object : member.superReceiver.value);
    return finishUpdateExpression(node, {kind: "update", current, referenceKind: "member", object: member.object,
      ...(member.privateName === undefined ? {property} : {privateName: member.privateName.description}),
      ...(member.superReceiver === undefined ? {} : {superReceiver: member.superReceiver.value})}, context);
  });
}

async function finishUpdateExpression(
  node: UpdateExpression, state: Extract<GeneratorExpressionState, {kind: "update"}>, context: EvaluationContext
): Promise<EvaluationResult> {
  const continuable = context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined;
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  const release = retainValues(context.budget, () => [state.current, state.value, state.object, state.property, state.superReceiver,
    ...(state.referenceScope?.retainedDataRoots() ?? [])]);
  try {
    if (state.call === undefined && (state.frame as unknown as ReflectionFrame | undefined)?.call === undefined &&
        context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (state.frame === undefined) {
      let primitive = state.current;
      if (primitive !== null && typeof primitive === "object") {
        const callContext = {...createCoercionContext(context),
          ...(continuable ? createNativeCallContext(node, state, context, context.callStack) : {})};
        primitive = await toNumericPrimitive(primitive, context, "number", callContext,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      }
      const current = typeof primitive === "bigint" ? primitive : toNumber(primitive);
      state.current = current;
      delete state.conversion;
      if (typeof current === "bigint") {state.phase = "compute"; state.index ??= 0;}
      state.value = typeof current === "bigint"
        ? bigIntOperation(node.operator === "++" ? "+" : "-", current, 1n, context.budget, state)
        : node.operator === "++" ? current + 1 : current - 1;
      delete state.phase;
      delete state.index;
      state.frame = createReflectionFrame("Reflect.set") as unknown as SandboxValue;
    }
    const frame = state.frame as unknown as ReflectionFrame;
    if (state.referenceKind === "member" && state.property !== undefined && frame.phase === "key") {frame.key = state.property; frame.phase = "read";}
    const callContext = {...createCoercionContext(context), reflectionFrame: frame,
      ...(continuable ? createNativeCallContext(node, frame, context, context.callStack) : {})};
    if (state.referenceKind === "binding") {
      state.referenceScope!.assignOwnBinding((node.argument as Identifier).name, state.value, context.strict !== false);
    } else if (state.referenceKind === "object") {
      await setObjectReferenceValue({kind: "object", name: state.property as string, object: state.object as SandboxObject, withEnvironment: false},
        state.value, context, callContext, frame);
    } else if (state.privateName !== undefined) {
      await writePrivateValue(state.object, context.scope.resolvePrivateName(state.privateName), state.value, context, callContext);
    } else if (Object.hasOwn(state, "superReceiver")) {
      await setSuperProperty(state.object, state.superReceiver, state.property as PropertyKey, state.value, context, callContext,
        frame.property as PropertyOperationState);
    } else {
      await setSandboxProperty(state.object, state.property as PropertyKey, state.value, context.budget, true, callContext,
        context.strict !== false, frame.property as PropertyOperationState);
    }
    return {kind: "normal", hasValue: true, value: node.prefix ? state.value : state.current};
  } catch (error) { await suspendBudgetFailure(error, node, context); throw error; }
  finally { release(); }
}

async function evaluateMemberExpression(
  node: MemberExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  return evaluateMemberAccess(node, context, async (member) => {
    if (member.kind === "nullish" || (member.superReceiver === undefined && (member.object === null || member.object === undefined))) {
      if (member.kind === "nullish") return { kind: "normal", hasValue: true, value: undefined, optionalChainShortCircuited: true };
      throw new TypeError("Cannot read properties of null or undefined.");
    }
    const read = createMemberOperationContinuation(node, member, context);
    const receiver = member.superReceiver === undefined ? member.object : member.superReceiver.value;
    const value = member.privateName !== undefined ? await readPrivateValue(member.object,member.privateName,read.context, read.callContext)
      : await read.get(await read.key(member.property), receiver);
    return {kind:"normal",hasValue:true,value};
  });
}

function createMemberOperationContinuation(
  node: MemberExpression, member: Extract<MemberReference, {kind: "resolved"}>, context: EvaluationContext,
  operation: "Reflect.get" | "Reflect.deleteProperty" | "Reflect.set" = "Reflect.get"
) {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  const frame = (restored?.kind === "member" ? restored.frame : undefined) as unknown as ReflectionFrame | undefined
    ?? createReflectionFrame(operation);
  // Own data reads cannot invoke guest code or suspend. Keep constrained key
  // conversion and restored operations on the resumable path below.
  if (typeof member.object === "object" && member.object !== null &&
      (Array.isArray(member.object) || isTrackedIntrinsicObject(member.object)) &&
      operation === "Reflect.get" && member.privateName === undefined &&
      (context.generatorResume === undefined || context.generatorResume.completed) &&
      (typeof member.property === "string" || typeof member.property === "symbol" ||
        typeof member.property === "number" && !Number.isFinite(context.budget.limits.stringLength)) &&
      !guestProxyStates.has(member.object) && !isGuestHostObject(member.object)) {
    const key = typeof member.property === "number" ? String(member.property) : member.property;
    const descriptor = Object.getOwnPropertyDescriptor(member.object, key);
    if (descriptor !== undefined && "value" in descriptor) {
      return {context, frame, callContext: undefined,
        key: (_value: SandboxValue) => key,
        get: (_property: PropertyKey, _receiver: SandboxValue) => descriptor.value as SandboxValue};
    }
  }
  const state: Extract<GeneratorExpressionState, {kind: "member"}> = {
    kind: "member", object: member.object, property: member.property, frame: frame as unknown as SandboxValue,
    ...(member.superReceiver === undefined ? {} : {superReceiver: member.superReceiver.value})
  };
  const continuable = context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined;
  if (continuable) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])
  };
  const callContext = {...createCoercionContext(context),
    ...(continuable ? createNativeCallContext(node, frame, context, context.callStack) : {}), reflectionFrame: frame};
  const resume = async () => {
    if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
  };
  return {context, frame, callContext, key: async (value: SandboxValue): Promise<string | symbol> => {
    await resume();
    try {return await reflectionKey(value, context.budget, callContext);}
    catch(error) {await suspendBudgetFailure(error, node, context);throw error;}
  }, get: async (property: PropertyKey, receiver: SandboxValue): Promise<SandboxValue> => {
    await resume();
    try {return await getPropertyValue(member.object, property, context, receiver, callContext, frame.property as PropertyOperationState);}
    catch(error) {await suspendBudgetFailure(error, node, context);throw error;}
  }};
}

async function readPrivateValue(receiver: SandboxValue, name: PrivateName, context: EvaluationContext, callContext = createCoercionContext(context)): Promise<SandboxValue> {
  const element = findPrivateElement(receiver, name);
  if (element === undefined) throw new TypeError(`Receiver does not declare #${name.description}.`);
  if (element.kind !== "accessor") return element.value;
  if (element.get === undefined) throw new TypeError(`Private accessor #${name.description} has no getter.`);
  return invokeBuiltinClosure(element.get, [], context.budget, callContext, receiver);
}

async function writePrivateValue(receiver: SandboxValue, name: PrivateName, value: SandboxValue, context: EvaluationContext, callContext = createCoercionContext(context)): Promise<void> {
  const element = findPrivateElement(receiver, name);
  if (element === undefined) throw new TypeError(`Receiver does not declare #${name.description}.`);
  if (element.kind === "field") { element.value = value; return; }
  if (element.kind === "method" || element.set === undefined) throw new TypeError(`Private element #${name.description} is not writable.`);
  await invokeBuiltinClosure(element.set, [value], context.budget, callContext, receiver);
}

function getPropertyValue(
  target: InterpreterValue,
  property: PropertyKey,
  context: EvaluationContext,
  receiver: SandboxValue,
  callContext?: SandboxCallContext,
  progress?: PropertyOperationState
): SandboxValue | Promise<SandboxValue> {
  if (target === null || target === undefined) throw new TypeError("Cannot read properties of null or undefined.");
  const services = callContext ?? createCoercionContext(context);
  if (progress !== undefined && (progress.phase !== "init" || progress.proxy !== undefined))
    return sandboxGetProperty(typeof target === "object" ? target : createSandboxBox(target),property,receiver,context.budget,services,undefined,progress);
  if (isGuestHostObject(target)) {
    const key = typeof property === "symbol" ? property : String(property);
    const own = getHostObjectOwnMember(target, key);
    if (own !== noHostObjectMember) return own;
    if (hostObjectPrototypeRoot(target) === undefined) return undefined;
    const prototype = getSandboxPrototype(target, context.budget);
    return prototype === null ? undefined : getPropertyValue(prototype as SandboxValue, property, context, receiver,callContext,progress);
  }
  if (typeof target === "symbol" || typeof target === "bigint") {
    const prototype = getBoxedPrototype(target, context.budget);
    return prototype === undefined ? undefined : getPropertyValue(prototype, property, context, receiver,callContext,progress);
  }
  if (typeof target === "string" || typeof target === "number" || typeof target === "boolean") {
    const prototype = getBoxedPrototype(target, context.budget);
    if (prototype !== undefined) {
      if (
        typeof target === "string" &&
        typeof property !== "symbol" &&
        (property === "length" || (getStringIndex(property) ?? Infinity) < target.length)
      )
        return getStringMember(target, property, context.budget);
      return getPropertyValue(prototype, property, context, receiver,callContext,progress);
    }
  }
  let proxyBoundary: object | undefined;
  const lookup: {value?: SandboxValue; depth?: number} = progress === undefined ? {} : progress.lookup ??= {};
  const descriptor = getSandboxPropertyDescriptor(target, property, context.budget, proxy => { proxyBoundary = proxy; }, undefined, lookup);
  if (proxyBoundary !== undefined)
    return sandboxGetProperty(proxyBoundary as SandboxValue, property, receiver, context.budget, services,undefined,progress);
  if (progress !== undefined) delete progress.lookup;
  if (descriptor !== undefined) {
    return readPropertyDescriptor(descriptor, receiver, progress === undefined ? services : {
      ...services, invokeClosure: (getter, args, thisValue) => {
        progress.result = getter;
        progress.phase = "accessor";
        return invokeBuiltinClosure(getter, args, context.budget, services, thisValue);
      }
    }, true);
  }
  // The descriptor walk already charged each prototype edge. Scan its synthetic
  // SDK fallbacks without restarting descriptor lookup or charging those edges again.
  let depth = 0;
  while (target !== null) {
    if (isSandboxRegExpIterator(target)) return hasExplicitSandboxPrototype(target) ? undefined : getRegExpIteratorMember(property, context.budget);
    if (typeof property === "symbol") {
      if (typeof target !== "object") return undefined;
      target = getSandboxPrototype(target, context.budget) as SandboxValue;
      if (target !== null) assertSandboxDataDepth(++depth);
      continue;
    }
    if (typeof target === "string") return getStringMember(target, property, context.budget);
    if (typeof target === "number") return getNumberMember(property, context.budget);
    if (typeof target === "boolean") return undefined;
    if (isNumericTypedArray(target)) return getTypedArrayMember(target, property, context.budget);
    if (isSandboxDate(target)) return undefined;
    if (isSandboxMap(target)) return !hasExplicitSandboxPrototype(target) && getSandboxPrototype(target, context.budget) === null
      ? getMapMember(target, property, createMapMethodOptions(context)) : undefined;
    if (isSandboxSet(target)) return !hasExplicitSandboxPrototype(target) && getSandboxPrototype(target, context.budget) === null
      ? getSetMember(target, property, createSetMethodOptions(context)) : undefined;
    if (isSandboxCollectionIterator(target))
      return hasExplicitSandboxPrototype(target) ? undefined : getCollectionIteratorMember(target, property, context.budget);
    if (isSandboxGenerator(target)) return hasExplicitSandboxPrototype(target)
      ? undefined : getGeneratorMember(target, property, context.budget);
    if (isSandboxClosure(target)) return getClosureMemberValue(target, property, context);
    if (isSandboxPromise(target)) return hasExplicitSandboxPrototype(target)
      ? undefined : getPromiseMember(property, context.budget);
    if (isSandboxRegex(target)) return hasExplicitSandboxPrototype(target) || getSandboxPrototype(target, context.budget) !== null
      ? undefined : getRegexMember(target, property, context.budget, createCoercionContext(context));
    if (!isIndexableSandboxValue(target)) throw new TypeError("Attempted to read a property from a non-object value.");
    if (Array.isArray(target)) return getArrayMemberValue(target, property, context);
    if (Object.hasOwn(target, String(property))) return target[String(property)];
    target = getSandboxPrototype(target, context.budget) as SandboxValue;
    if (target !== null) assertSandboxDataDepth(++depth);
  }
  return undefined;
}

export function createPatternContext(
  context: AsyncEvaluationContext,
  scope = context.scope,
  evaluate = evaluateNode
): PatternContext {
  if (context.generatorResume?.completed) context = {...context, generatorResume: undefined};
  const evaluationContext = { ...context, scope };
  return {
    strict: context.strict !== false,
    bindingOperations: bindingOperations(evaluationContext),
    unresolvableAssignmentTarget: context.strict === false
      ? getRealmGlobalObject(context.budget) : undefined,
    restoredPatternState: id => context.generatorResume === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(id),
    withPatternState: (id, state) => context.generatorYield === undefined ? createPatternContext(context, scope, evaluate)
      : createPatternContext({ ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [id, state]]) }, scope, evaluate),
    convertKey: async (node, state) => {
      const invocation = {...evaluationContext,
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
      const callContext = {...createCoercionContext(invocation),
        ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, state, invocation, context.callStack))};
      if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
          invocation.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      try {
        if (state.phase === "key-convert" && state.key !== null && typeof state.key === "object") {
          state.key = await objectToPrimitive(state.key, context.budget, callContext, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete state.conversion;
          state.phase = "key-admit";
        }
        return state.phase === "key-admit" && typeof state.key !== "symbol"
          ? await sandboxString(state.key, context.budget, callContext)
          : await toPropertyKey(state.key, context.budget, callContext);
      } catch (error) {
        if (state.conversion === undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, invocation);throw error;
      }
    },
    readProperty: async (node, state, value, key) => {
      state.property ??= {phase: "init"};
      const invocation = {...evaluationContext,
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
      const callContext = {...createCoercionContext(invocation),
        ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, state, invocation, context.callStack))};
      if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
          invocation.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      try {
        const result = await callContext.getProperty!(value, key, context.sourceReference, state.property as unknown as PropertyOperationState);
        delete state.property;
        return result;
      } catch (error) {await suspendBudgetFailure(error, node, invocation);throw error;}
    },
    copyRest: async (node, value, excludedKeys) => {
      const saved = context.generatorResume === undefined || node.nodeId === undefined ? undefined
        : context.restoredGeneratorExpressionStates?.get(node.nodeId);
      if (saved !== undefined && saved.kind !== "object-rest") throw new TypeError("Invalid object rest continuation.");
      const target = saved === undefined ? Object.create(null) as SandboxObject : saved.target as SandboxObject;
      if (saved === undefined) {
        const prototype = getSandboxPrototype(target, context.budget);
        if (prototype !== null) setSandboxPrototype(target, prototype, context.budget);
      }
      await copyObjectProperties(node, value, target, excludedKeys, evaluationContext);
      return target;
    },
    acquireIterator: (node, value) => acquireIterator(node, value, evaluationContext),
    closeIterator: context.checkpointRoot === undefined || context.generatorYield === undefined ? undefined
      : async (node, state, iterator, preserveThrow) => {
      const invocation = {...evaluationContext,
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
      state.closeProperty ??= {phase: "init"};
      if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
          invocation.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      try { await closeIterator(iterator, preserveThrow, undefined, state.closeProperty as PropertyOperationState); }
      catch (error) { if (state.call === undefined) await suspendBudgetFailure(error, node, invocation); throw error; }
    },
    readIteratorResult: context.checkpointRoot === undefined || context.generatorYield === undefined ? undefined
      : async (node, state, iterator, result, property) => {
      const invocation = {...evaluationContext,
        generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
      state.readProperty ??= {phase: "init"};
      if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(scope, context.generatorBlockScopes, context.finallyCompletions,
          invocation.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      try {
        const value = await readIteratorResult(iterator, result, property,
          (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true), undefined,
          state.readProperty as PropertyOperationState);
        delete state.readProperty;
        return value;
      } catch (error) { if (state.call === undefined) await suspendBudgetFailure(error, node, invocation); throw error; }
    },
    invokeIterator: context.checkpointRoot === undefined || context.generatorYield === undefined ? undefined
      : async (node, state, callee, receiver, args, getter, proxyTarget) => {
        if (!getter && state.phase === "close") delete state.closeProperty;
        const call = state.call === undefined ? {callee, thisValue: receiver, args: [...args], ...(getter ? {getter} : {}),
          ...(getter && (state.closeProperty ?? state.readProperty) !== undefined ? {property: state.closeProperty ?? state.readProperty} : {}),
          ...(proxyTarget === undefined ? {} : {proxyTarget})} : {...state.call};
        if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid pattern iterator call continuation.");
        state.call = call;
        const invocation = {...evaluationContext,
          generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId!, state]])};
        try {
          const result = await invokeSandboxClosure(call.callee, call.args, invocation,
            [...context.callStack, formatStackFrame(node, call.callee.name)], node.span, call.thisValue,
            false, undefined, false, createCallFrameExecutor(node, call.callee, invocation, call), call.frame, node, call);
        delete state.call;
        return result;
        } catch (error) { if (!isFatalSandboxError(error)) delete state.call; throw error; }
      },
    assignMember: async (node, reference, value) => {
      const member: Extract<MemberReference, {kind: "resolved"}> = {kind: "resolved", object: reference.object, property: reference.key,
        ...(reference.privateName === undefined ? {} : {privateName: scope.resolvePrivateName(reference.privateName)}),
        ...(Object.hasOwn(reference, "superReceiver") ? {superReceiver: {value: reference.superReceiver}} : {})};
      const operation = createMemberOperationContinuation(node, member, evaluationContext, "Reflect.set");
      const {frame, callContext, context: assignment} = operation;
      if (frame.call === undefined && assignment.generatorResume?.checkpoint && !assignment.generatorResume.completed &&
          assignment.generatorResume.yieldNodeId === node.nodeId && assignment.generatorYield !== undefined) {
        assignment.captureGeneratorScope?.(assignment.scope, assignment.generatorBlockScopes, assignment.finallyCompletions,
          assignment.generatorExpressionStates, assignment.statementCompletions);
        const completion = await assignment.generatorYield(undefined, node.nodeId, executionCheckpoint);
        assignment.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      try {
        if (member.privateName !== undefined) await writePrivateValue(member.object, member.privateName, value, assignment, callContext);
        else {
          const key = await reflectionKey(member.property, assignment.budget, callContext);
          if (member.superReceiver === undefined)
            await setSandboxProperty(member.object, key, value, assignment.budget, true, callContext,
              assignment.strict !== false, frame.property as PropertyOperationState);
          else await setSuperProperty(member.object, member.superReceiver.value, key, value, assignment, callContext,
            frame.property as PropertyOperationState);
        }
      } catch (error) {await suspendBudgetFailure(error, node, assignment); throw error;}
    },
    prepareMemberReference: async pattern => {
      let reference: import("./patterns.js").AssignmentReference | undefined;
      const result = await evaluateMemberAccess(pattern, evaluationContext, async member => {
        if (member.kind === "nullish") throw new TypeError("Cannot assign properties of null or undefined.");
        reference = member.privateName === undefined
          ? { object: member.object, key: member.property,
            ...(member.superReceiver === undefined ? {} : {superReceiver: member.superReceiver.value}) }
          : { object: member.object, key: member.privateName.description, privateName: member.privateName.description };
        return normalEmptyResult();
      });
      return result.kind === "normal" ? { ok: true, reference: reference! } : { ok: false, result };
    },
    budget: context.budget,
    callContext: createCoercionContext(evaluationContext),
    setSuperProperty: (base, receiver, key, value) => setSuperProperty(base, receiver, key, value, evaluationContext),
    setPrivateProperty: (receiver, name, value) => writePrivateValue(receiver, scope.resolvePrivateName(name), value, evaluationContext),
    evaluate: (node, inferredName) => evaluate(node, { ...evaluationContext, inferredName }),
    toPropertyKey: (value) =>
      toPropertyKey(value, context.budget, createCoercionContext(evaluationContext)),
    getProperty: (value, key) => getPropertyValue(value, key, evaluationContext, value),
    setProperty: (target, key, value) =>
      setSandboxProperty(
        target,
        key,
        value,
        context.budget,
        true,
        createCoercionContext(evaluationContext),
        context.strict !== false
      )
  };
}

async function evaluateCallExpression(
  node: CallExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored?.kind === "array-call") {
    if (!Array.isArray(restored.target) || !isArrayMethodName(restored.method)) throw new TypeError("Invalid array call continuation.");
    return evaluateArrayMethodCall(node, restored.target, restored.method, context);
  }
  if (node.callee.type === "Super") {
    const construction = context.functionEnvironment?.construction;
    if (construction === undefined)
      throw new ReferenceError("Super constructor binding is unavailable.");
    // GetSuperConstructor precedes arguments; IsConstructor follows them.
    // Older argument continuations did not retain the selected constructor.
    const callee = restored?.kind === "call" && restored.callee !== undefined ? restored.callee : construction.superConstructor();
    const call = createCallContinuation(node, callee, context, restored?.kind === "call" ? restored.thisValue : undefined);
    const initialize = async (resumed: boolean) => {
      const initialization = {...call.context,
        ...(call.context.generatorResume === undefined || !resumed ? {} : {generatorResume: {...call.context.generatorResume, yieldNodeId: call.state.fieldYield!}}),
        generatorYield: call.context.generatorYield === undefined ? undefined : async (value?: SandboxValue, yieldNodeId?: number, yieldedResult?: SandboxValue) => {
          call.state.fieldYield = yieldNodeId;
          const completion = await call.context.generatorYield!(value, node.nodeId, yieldedResult);
          if (call.context.generatorResume !== undefined) call.context.generatorResume.completed = true;
          return completion;
        }};
      try {return await construction.initializeThis(call.state.thisValue, initialization, resumed);}
      finally {delete call.state.fieldYield;}
    };
    if (restored?.kind === "call" && restored.fieldYield !== undefined)
      return {kind: "normal", hasValue: true, value: await initialize(true)};
    let args: {ok: true; value: SandboxValue[]} | {ok: false; result: EvaluationResult};
    if (implicitConstructorCalls.has(node)) {
      const original = context.scope.lookup("arguments");
      if (!original.found || !isSandboxArguments(original.value)) throw new TypeError("Missing implicit constructor arguments.");
      const values = original.value;
      args = {ok: true, value: restored?.kind === "call" ? restored.args as SandboxValue[]
        : Array.from({length: values.length as number}, (_value, index) => values[index])};
    } else args = await evaluateCallArguments(node, call.context, call.state);
    if (!args.ok) return args.result;
    if (!isSandboxClosure(callee) || (callee.construct === undefined && call.state.tail !== true)) throw new TypeError("Super constructor is not a constructor.");
    call.state.callee = callee;
    call.state.args = args.value;
    const stack = [...context.callStack, formatStackFrame(node, callee.name ?? "super")];
    const receiver = await invokeSandboxClosure(callee, args.value, call.context, stack, node.span,
      call.state.thisValue, true, context.functionEnvironment?.newTarget, false,
      createCallFrameExecutor(node, callee, call.context, call.state), call.state.frame, node, call.state);
    call.state.index = node.arguments.length;
    call.state.thisValue = receiver;
    delete call.state.frame;
    delete call.state.consumer;
    delete call.state.tail;
    delete call.state.constructThis;
    delete call.state.construction;
    delete call.state.sourceReference;
    return { kind: "normal", hasValue: true, value: await initialize(false) };
  }
  if (restored?.kind === "call") return evaluateResolvedCallExpression(node, restored.callee, context, restored.thisValue);
  if (node.callee.type === "MemberExpression") {
    const memberState = node.callee.nodeId === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(node.callee.nodeId);
    if (!(memberState?.kind === "member" && memberState.frame !== undefined) && context.generatorResume?.checkpoint && !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.callee.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.callee.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (context.generatorResume === undefined || context.generatorResume.completed) {
      try { context.budget.visitNode(); }
      catch (error) { await suspendBudgetFailure(error, node.callee, context); }
      context.stats.nodeVisits += 1;
    }
    return evaluateMemberCallExpression(node, context);
  }

  let receiver: SandboxObject | undefined;
  const callee = await evaluateNode(node.callee, context, reference => {
    if (reference.kind === "object" && reference.withEnvironment) receiver = reference.object;
  });
  if (callee.kind !== "normal") {
    return callee;
  }

  if (node.continuesOptionalChain && callee.optionalChainShortCircuited) return callee;
  return evaluateResolvedCallExpression(node, callee.value, context, receiver);
}

async function evaluateGuestEval(source: string, context: EvaluationContext, direct: boolean, intrinsic?: SandboxClosure, executeSyncFrame?: SandboxCallContext["executeSyncFrame"], progress?: import("../parse/parser.js").DynamicCompilationProgress): Promise<SandboxValue> {
  if (intrinsic !== undefined) {
    const realm = functionRealms.get(intrinsic);
    const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
    if (owner === undefined) throw new TypeError("Eval realm has no execution context.");
    if (realm !== activeFunctionRealmPrototypes.get(context.budget.realm)) {
      context = {...inheritExecution(owner, context), sourceReference: context.sourceReference ??
        (context.scope.lookupModuleEnvironment() === undefined ? undefined : Object.freeze({referrer: context.scope.lookupModuleId()}))};
      direct = false;
    }
  }
  assertGuestStringCompilation(context.scope);
  const parent = direct ? context.scope : context.scope.globalScope();
  const parsed = createEvalSource(source, {
    strict: direct && context.strict !== false,
    newTarget: direct && context.functionEnvironment !== undefined,
    superProperty: direct && context.functionEnvironment?.homeObject !== undefined,
    superCall: direct && context.functionEnvironment?.construction?.derived === true,
    arguments: !direct || context.functionEnvironment?.classInitializer !== true,
    privateNames: direct && source.includes("#") ? parent.visiblePrivateNames() : undefined
  }, context.compilation?.owner, undefined, {progress});
  if (!parsed.strict) {
    const names = new Set<string>();
    const functions = new Set<string>();
    for (const declaration of hoistedVarDeclarations(parsed.node.body)) {
      for (const name of getDeclarationBindingNames(declaration)) names.add(name);
    }
    for (const statement of parsed.node.body) {
      if (statement.type === "FunctionDeclaration" && statement.id !== undefined) {
        names.add(statement.id.name);
        functions.add(statement.id.name);
      }
    }
    const conflict = parent.findEvalVarConflict(names);
    if (conflict !== undefined) throw new SyntaxError(`Cannot redeclare binding '${conflict}' in eval.`);
    parent.validateEvalGlobalDeclarations(names, functions);
  }
  const scope = parent.child({}, {functionBoundary: parsed.strict});
  if (!direct) scope.declare("this", "const", getRealmGlobalObject(context.budget));
  const evaluationContext: EvaluationContext = {
    ...context, scope, checkpointRoot: undefined, moduleInstantiated: undefined, scriptScope: undefined, strict: parsed.strict, functionBody: undefined, evalCompletion: true,
    sourceReference: context.sourceReference ?? (direct || context.scope.lookupModuleEnvironment() === undefined
      ? undefined : Object.freeze({referrer: context.scope.lookupModuleId()})),
    functionEnvironment: direct ? context.functionEnvironment : undefined
  };
  let value: SandboxValue;
  const release = retainValues(context.budget, () => [...scope.retainedDataRoots(), source, value]);
  try {
    for (const statement of parsed.node.body) hoistVarDeclarations(statement, scope, {deletable: true});
    if (!parsed.strict) prepareLegacyEvalFunctions(parsed.node.body, scope);
    const root = parsed.source.nodes.get(0)!;
    const execute = async (frameContext: EvaluationContext) => {
      const result = await evaluateNode(root, {...frameContext, rootNode: root});
      if (result.kind === "error") throw result.error;
      if (result.kind === "throw") throw result.value;
      if (result.kind !== "normal") throw new SyntaxError("Invalid eval completion.");
      return result.hasValue ? result.value : undefined;
    };
    if (executeSyncFrame === undefined) return await execute(evaluationContext);
    const channel = createGeneratorChannel(generatorYield => execute({
      ...evaluationContext, withJob: evaluationContext.withJob?.(captureJobContext) ?? captureJobContext(), checkpointRoot: root,
      generatorResume: undefined, restoredGeneratorBlockScopes: undefined, restoredGeneratorExpressionStates: undefined,
      restoredFinallyCompletions: undefined, restoredStatementCompletions: undefined, restoredCompletedNode: undefined,
      generatorBlockScopes: new Map(), generatorExpressionStates: new Map(),
      finallyCompletions: undefined, statementCompletions: undefined,
      captureGeneratorScope: (current, blocks, completions, expressions, statements, completed) => {
        origin.completedNode = completed;
        origin.suspendedScope = current; origin.blockScopes = blocks;
        origin.finallyCompletions = completions; origin.expressionStates = expressions; origin.statementCompletions = statements;
      },
      generatorYield: (result, nodeId, yieldedResult) => {
        generator.state = "suspended";
        return generatorYield(result, nodeId, yieldedResult);
      }
    }));
    const generator = createSandboxGenerator(channel);
    const origin = registerGeneratorOrigin(generator, root, scope, {...evaluationContext, scope: parent});
    origin.syncFrame = {stack: [...context.callStack]};
    origin.executionRoot = {script: true, strict: parsed.strict};
    const evaluated = await executeSyncFrame(generator);
    if (evaluated instanceof TailCallHandoff) throw new TypeError("Invalid eval tail completion.");
    value = evaluated;
    return value;
  } finally {release();}
}

async function evaluateNewExpression(
  node: NewExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  const callee = restored?.kind === "new" ? { kind: "normal" as const, value: restored.callee }
    : await evaluateNode(node.callee, context);
  if (callee.kind !== "normal") {
    return callee;
  }

  const name = getConstructorName(node.callee);
  const call = createCallContinuation(node, callee.value, context, restored?.kind === "new" ? restored.thisValue : undefined);
  context = call.context;
  const args = await evaluateCallArguments(node, context, call.state);
  if (!args.ok) {
    return args.result;
  }
  if (!isSandboxClosure(callee.value) || (callee.value.construct === undefined && call.state.tail !== true)) {
    throw new TypeError(`${name} is not a constructor.`);
  }

  const stack = [...context.callStack, formatStackFrame(node, callee.value.name ?? name)];
  return {
    kind: "normal",
    hasValue: true,
    value: await invokeSandboxClosure(
      callee.value,
      args.value,
      context,
      stack,
      node.span,
      call.state.thisValue,
      true,
      undefined,
      false,
      call.executeSyncFrame,
      call.state.frame, node, call.state
    )
  };
}

function getConstructorName(callee: Expression): string {
  if (callee.type === "Identifier") {
    return callee.name;
  }
  if (callee.type === "MemberExpression") {
    if (!callee.computed && callee.property.type === "Identifier") {
      return callee.property.name;
    }
    if (callee.computed && callee.property.type === "StringLiteral") {
      return callee.property.value;
    }
    if (callee.computed && callee.property.type === "NumericLiteral") {
      return String(callee.property.value);
    }
  }
  return "<anonymous>";
}

function formatStackFrame(node: { span: SourceSpan }, name: string | undefined): string {
  const location = runResources.getStore()?.sourceLocation?.({ line: node.span.start.line, column: node.span.start.column });
  if (location) return `    at ${name ?? "<anonymous>"} (${location.filename}:${location.line}:${location.column})`;
  return `    at ${name ?? "<anonymous>"} (line ${node.span.start.line}, column ${node.span.start.column})`;
}

function createError(
  code: InterpreterErrorCode,
  node: ParseResult,
  message: string,
  stackFrames: readonly string[] = []
): InterpreterError {
  const name = code === "UNBOUND_IDENTIFIER" ? "ReferenceError" : "Error";
  const stack = [...stackFrames, formatStackFrame(node, undefined)];
  const error = {
    code,
    message,
    name,
    nodeId: node.nodeId,
    nodeType: node.type,
    span: node.span,
    stack: formatErrorStack(name, message, stack)
  };
  if (code === "UNBOUND_IDENTIFIER") referenceErrorDiagnostics.add(error);
  return error;
}

function attachFatalSandboxErrorContext(
  error: SandboxError,
  node: ParseResult,
  stackFrames: readonly string[]
): void {
  attachErrorSpan(error, node.span);
  replaceErrorStack(error, stackFrames);
}

async function evaluateMemberAccess(
  node: MemberExpression,
  context: EvaluationContext,
  consume: (member: MemberReference) => Promise<EvaluationResult>
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "member") throw new TypeError("Invalid member continuation.");
  const superReceiver = restored?.kind === "member" && Object.hasOwn(restored, "superReceiver")
    ? { value: restored.superReceiver }
    : node.object.type === "Super" ? { value: context.scope.lookupThis() } : undefined;
  // Computed super references capture this before the key, and the base afterward.
  const deferredSuperBase = node.object.type === "Super" && node.computed && restored?.frame === undefined;
  const object = deferredSuperBase ? {kind: "normal" as const, value: undefined}
    : restored?.kind === "member" ? { kind: "normal" as const, value: restored.object }
    : await evaluateNode(node.object, context);
  if (object.kind !== "normal") return object;

  if ((node.continuesOptionalChain && "optionalChainShortCircuited" in object && object.optionalChainShortCircuited) ||
      ((object.value === null || object.value === undefined) && node.optional)) {
    return consume({ kind: "nullish" });
  }

  if (node.property.type === "PrivateIdentifier")
    return consume({ kind: "resolved", object: object.value, property: undefined,
      privateName: context.scope.resolvePrivateName(node.property.name) });

  let base = object.value;
  let property: SandboxValue;
  if (node.computed && context.generatorYield !== undefined && node.nodeId !== undefined) {
    const state: Extract<GeneratorExpressionState,{kind:"member"}> = { kind: "member", object: object.value,
      ...(superReceiver === undefined ? {} : { superReceiver: superReceiver.value }) };
    context = { ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]]) };
  }
  const release = retainValues(context.budget, () => [base, property]);
  try {
    const result = restored?.frame !== undefined ? {kind:"normal" as const,value:restored.property}
      : node.computed ? await evaluateNode(node.property, context)
      : { kind: "normal" as const, value: getStaticPropertyName(node.property) };
    if (result.kind !== "normal") return result;
    property = result.value;
    if (deferredSuperBase) {
      const evaluated = await evaluateNode(node.object, context);
      if (evaluated.kind !== "normal") return evaluated;
      base = evaluated.value;
    }
    return await consume({ kind: "resolved", object: base, property,
      ...(superReceiver === undefined ? {} : { superReceiver }) });
  } finally {
    release();
  }
}

function getStaticPropertyName(node: MemberExpression["property"]): string | number {
  if (node.type === "BigIntLiteral") return BigInt(node.value).toString();
  if (node.type === "Identifier") {
    return node.name;
  }

  if (node.type === "StringLiteral" || node.type === "NumericLiteral") {
    return node.value;
  }

  throw new TypeError(`Unsupported static property node '${node.type}'.`);
}

async function evaluateMemberCallExpression(
  node: CallExpression,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (node.callee.type !== "MemberExpression") {
    throw new TypeError("Expected member call expression.");
  }

  const memberNode = node.callee;
  return evaluateMemberAccess(memberNode, context, async reference => {
    if (reference.kind === "nullish" || (reference.superReceiver === undefined && (reference.object === null || reference.object === undefined))) {
      if (reference.kind === "nullish") {
        if (!node.continuesOptionalChain)
          return evaluateResolvedCallExpression(node, undefined, context);
        return {
          kind: "normal",
          hasValue: true,
          value: undefined,
          optionalChainShortCircuited: true
        };
      }

      throw new TypeError("Cannot read properties of null or undefined.");
    }

    const read = createMemberOperationContinuation(memberNode, reference, context);
    if (reference.privateName !== undefined)
      return evaluateResolvedCallExpression(node, await readPrivateValue(reference.object, reference.privateName, read.context, read.callContext), context, reference.object);
    const member = {
      ...reference,
      property: await read.key(reference.property)
    };

    if (context.tailCalls?.has(node)) {
      const receiver = member.superReceiver === undefined ? member.object : member.superReceiver.value;
      return evaluateResolvedCallExpression(node, await read.get(member.property, receiver), context, receiver);
    }

    if (context.generatorYield !== undefined && (context.checkpointRoot !== undefined ||
        node.arguments.some(argument => containsResumeTarget(argument.type === "SpreadElement" ? argument.argument : argument)))) {
      if (member.superReceiver === undefined && Array.isArray(member.object) &&
          typeof member.property !== "symbol" && isArrayMethodName(member.property) &&
          Object.hasOwn(reflectionPaths, `Array.${member.property}`) && isDefaultArrayMethod(member.object, member.property, context.budget))
        return evaluateArrayMethodCall(node, member.object, member.property, context);
      const receiver = member.superReceiver === undefined ? member.object : member.superReceiver.value;
      return evaluateResolvedCallExpression(node, await read.get(member.property, receiver), context, receiver);
    }

    if (member.superReceiver !== undefined)
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.superReceiver.value), context, member.superReceiver.value);

    if (typeof member.property === "symbol")
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);

    if ((isSandboxMap(member.object) || isSandboxSet(member.object)) &&
      (hasExplicitSandboxPrototype(member.object) || getSandboxPrototype(member.object, context.budget) !== null))
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);

    if (Array.isArray(member.object) && hasExplicitSandboxPrototype(member.object))
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);

    if (Array.isArray(member.object) && isArrayMethodName(member.property) && !isDefaultArrayMethod(member.object, member.property, context.budget))
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);

    if (typeof member.object === "string" && Object.hasOwn(reflectionPaths, `String.${member.property}`))
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);

    if ((typeof member.object === "string" || typeof member.object === "number" || typeof member.object === "bigint" || typeof member.object === "boolean" || typeof member.object === "symbol") &&
        getBoxedPrototype(member.object, context.budget) !== undefined) {
      if (isDefaultBoxedMethod(member.object, member.property, context.budget)) {
        if (typeof member.object === "string" && isStringMethodName(member.property))
          return evaluateStringMethodCall(node, member.object, member.property, context);
        if (typeof member.object === "number" && isNumberMethodName(member.property))
          return evaluateNumberMethodCall(node, member.object, member.property, context);
      }
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);
    }

    if (typeof member.object === "string" && isStringMethodName(member.property)) {
      return evaluateStringMethodCall(node, member.object, member.property, context);
    }

    if (typeof member.object === "number" && isNumberMethodName(member.property)) {
      return evaluateNumberMethodCall(node, member.object, member.property, context);
    }

    if (
      Array.isArray(member.object) &&
      isArrayMethodName(member.property) &&
      !Object.hasOwn(member.object, member.property)
    ) {
      return evaluateArrayMethodCall(node, member.object, member.property, context);
    }

    if (isSandboxMap(member.object) && isMapMethodName(member.property)) {
      return evaluateMapMethodCall(node, member.object, member.property, context);
    }

    if (isSandboxSet(member.object) && isSetMethodName(member.property)) {
      return evaluateSetMethodCall(node, member.object, member.property, context);
    }

    if (typeof member.object === "string") {
      return evaluatePrimitiveMemberCall(
        node,
        "String",
        member.property,
        getStringMember(member.object, member.property, context.budget),
        context
      );
    }

    if (typeof member.object === "number") {
      return evaluatePrimitiveMemberCall(
        node,
        "Number",
        member.property,
        getNumberMember(member.property, context.budget),
        context
      );
    }

    if (Array.isArray(member.object) && !Object.hasOwn(member.object, member.property)) {
      if (getSandboxPropertyDescriptor(member.object, member.property, context.budget) !== undefined)
        return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);
      return evaluatePrimitiveMemberCall(
        node,
        "Array",
        member.property,
        getArrayMemberValue(member.object, member.property, context),
        context
      );
    }

    if (isSandboxMap(member.object)) {
      return evaluatePrimitiveMemberCall(
        node,
        "Map",
        member.property,
        getMapMember(member.object, member.property, createMapMethodOptions(context)),
        context
      );
    }

    if (isSandboxDate(member.object)) {
      return evaluateResolvedCallExpression(node, await read.get(member.property, member.object), context, member.object);
    }
    if (isNumericTypedArray(member.object)) {
      return evaluateResolvedCallExpression(
        node,
        await read.get(member.property, member.object),
        context,
        member.object
      );
    }

    if (isSandboxSet(member.object)) {
      return evaluatePrimitiveMemberCall(
        node,
        "Set",
        member.property,
        getSetMember(member.object, member.property, createSetMethodOptions(context)),
        context
      );
    }

    if (isSandboxGenerator(member.object) || isSandboxClosure(member.object)) {
      const memberValue = await read.get(member.property, member.object);
      return evaluateResolvedCallExpression(node, memberValue, context, member.object);
    }

    if (isSandboxPromise(member.object)) {
      return evaluateResolvedCallExpression(
        node,
        await read.get(member.property, member.object),
        context,
        member.object
      );
    }

    if (isSandboxRegex(member.object)) {
      return evaluateResolvedCallExpression(
        node,
        await read.get(member.property, member.object),
        context,
        member.object
      );
    }

    if (!isIndexableSandboxValue(member.object)) {
      throw new TypeError("Attempted to read a property from a non-object value.");
    }

    return evaluateResolvedCallExpression(
      node,
      await read.get(member.property, member.object),
      context,
      member.object
    );
  });
}

function evaluatePrimitiveMemberCall(
  node: CallExpression,
  receiverType: "Array" | "Map" | "Number" | "Set" | "String",
  property: string | number,
  value: SandboxValue | undefined,
  context: EvaluationContext
): Promise<EvaluationResult> {
  if (value === undefined) {
    throw new TypeError(`${receiverType}#${String(property)} is not a supported method.`);
  }

  return evaluateResolvedCallExpression(node, value, context);
}

async function evaluateStringMethodCall(
  node: CallExpression,
  target: string,
  methodName: Parameters<typeof validateStringMethodArguments>[0],
  context: EvaluationContext
): Promise<EvaluationResult> {
  validateStringMethodArguments(methodName, node.arguments as Expression[]);

  const args = await evaluateCallArguments(node, context);
  if (!args.ok) {
    return args.result;
  }

  const leaveCall = context.budget.enterCall();

  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await callStringMethod(
        target,
        methodName,
        args.value,
        context.budget,
        (closure, closureArgs) =>
          invokeSandboxClosure(closure, closureArgs, context, context.callStack),
        context.compilation,
        createCoercionContext(context)
      )
    };
  } catch (error) {
    if (isFatalSandboxError(error)) {
      throw error;
    }

    throw captureException(error, [...context.callStack, formatStackFrame(node, methodName)], true);
  } finally {
    leaveCall();
  }
}

async function evaluateArrayMethodCall(
  node: CallExpression,
  target: SandboxArray,
  methodName: ArrayMethodName,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && (restored.kind !== "array-call" || !Array.isArray(restored.args)))
    throw new TypeError("Invalid array call continuation.");
  const state: Extract<GeneratorExpressionState, {kind: "array-call"}> & {args: SandboxValue[]} = { kind: "array-call", target, method: methodName,
    frame: restored?.frame, phase: restored?.phase, current: restored?.current,
    args: restored?.kind === "array-call" ? restored.args as SandboxValue[] : [],
    index: restored?.kind === "array-call" ? restored.index : 0 };
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  const args = await evaluateCallArguments(node, context, state);
  if (!args.ok) {
    return args.result;
  }
  state.index = node.arguments.length;

  const operation = `Array.${methodName}`;
  const frame = Object.hasOwn(reflectionPaths, operation)
    ? (state.frame ??= createReflectionFrame(operation as ReflectionOperation) as unknown as SandboxValue) as unknown as ReflectionFrame : undefined;
  const nativeBudgetFrame = frame !== undefined && budgetCheckpointOperations.has(frame.operation);
  if (nativeBudgetFrame && frame.call === undefined && context.generatorResume?.checkpoint &&
      !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
    context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
      context.generatorExpressionStates, context.statementCompletions);
    const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
    context.generatorResume.completed = true;
    if (completion.type === "throw") throw completion.value;
  }
  const callContext = {...createCoercionContext(context), ...(frame === undefined ? {} : {reflectionFrame: frame}),
    ...(frame !== undefined && context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
      ? createNativeCallContext(node, frame, context, context.callStack) : {})};
  const leaveCall = context.budget.enterCall();

  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await callArrayMethod(
        target,
        methodName,
        args.value,
        createArrayMethodOptions(context, callContext),
        context.callStack
      )
    };
  } catch (error) {
    if (nativeBudgetFrame) await suspendBudgetFailure(error, node, context);
    if (isFatalSandboxError(error)) {
      throw error;
    }

    throw captureException(error, [...context.callStack, formatStackFrame(node, methodName)], true);
  } finally {
    leaveCall();
  }
}

async function evaluateMapMethodCall(
  node: CallExpression,
  target: SandboxMap,
  methodName: MapMethodName,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const args = await evaluateCallArguments(node, context);
  if (!args.ok) {
    return args.result;
  }

  const leaveCall = context.budget.enterCall();
  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await callMapMethod(
        target,
        methodName,
        args.value,
        createMapMethodOptions(context),
        context.callStack
      )
    };
  } catch (error) {
    if (isFatalSandboxError(error)) {
      throw error;
    }
    throw captureException(error, [...context.callStack, formatStackFrame(node, methodName)], true);
  } finally {
    leaveCall();
  }
}

async function evaluateSetMethodCall(
  node: CallExpression,
  target: SandboxSet,
  methodName: SetMethodName,
  context: EvaluationContext
): Promise<EvaluationResult> {
  const args = await evaluateCallArguments(node, context);
  if (!args.ok) {
    return args.result;
  }

  const leaveCall = context.budget.enterCall();
  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await callSetMethod(
        target,
        methodName,
        args.value,
        createSetMethodOptions(context),
        context.callStack
      )
    };
  } catch (error) {
    if (isFatalSandboxError(error)) {
      throw error;
    }
    throw captureException(error, [...context.callStack, formatStackFrame(node, methodName)], true);
  } finally {
    leaveCall();
  }
}

function applyUnaryOperator(
  operator: UnaryExpression["operator"],
  value: InterpreterValue,
  context: EvaluationContext,
  progress?: {index?: number}
): InterpreterValue {
  switch (operator) {
    case "!":
      return !value;
    case "delete":
      return true;
    case "typeof":
      return describeTypeofValue(value);
    case "void":
      return undefined;
    case "+":
      return toNumber(value);
    case "-": {
      return typeof value === "bigint" ? bigIntOperation("-", 0n, value, context.budget, progress) : -toNumber(value);
    }
    case "~": {
      return typeof value === "bigint" ? bigIntOperation("^", value, -1n, context.budget, progress) : ~toNumber(value);
    }
  }
}

function describeTypeofValue(value: InterpreterValue): string {
  if (isSandboxClosure(value)) {
    return "function";
  }

  if (value === null || typeof value === "object") {
    return "object";
  }

  return typeof value;
}

function isTruthy(value: InterpreterValue): boolean {
  return Boolean(value);
}

function applyBinaryOperator(
  operator: BinaryExpression["operator"],
  left: InterpreterValue,
  right: InterpreterValue,
  context: EvaluationContext,
  progress?: {index?: number}
): InterpreterValue | Promise<InterpreterValue> {
  if ((typeof left === "bigint" || typeof right === "bigint") &&
      ["-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>", ">>>"].includes(operator)) {
    if (typeof left !== "bigint" || typeof right !== "bigint") throw new TypeError("Cannot mix BigInt and other numeric types.");
    return bigIntOperation(operator as BigIntOperator, left, right, context.budget, progress);
  }
  switch (operator) {
    case "+":
      return applyAdditionOperator(left, right, context, progress);
    case "-":
      return toNumber(left) - toNumber(right);
    case "*":
      return toNumber(left) * toNumber(right);
    case "/":
      return toNumber(left) / toNumber(right);
    case "%":
      return toNumber(left) % toNumber(right);
    case "**":
      return toNumber(left) ** toNumber(right);
    case "<":
      return compareRelational(left, right, "<");
    case "<=":
      return compareRelational(left, right, "<=");
    case ">":
      return compareRelational(left, right, ">");
    case ">=":
      return compareRelational(left, right, ">=");
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "==":
      return isLooselyEqual(left, right);
    case "!=":
      return !isLooselyEqual(left, right);
    case "&":
      return toNumber(left) & toNumber(right);
    case "|":
      return toNumber(left) | toNumber(right);
    case "^":
      return toNumber(left) ^ toNumber(right);
    case "<<":
      return toNumber(left) << toNumber(right);
    case ">>":
      return toNumber(left) >> toNumber(right);
    case ">>>":
      return toNumber(left) >>> toNumber(right);
  }
}

function compileGuestDynamicFunction(context: EvaluationContext, kind: import("../parse/parser.js").DynamicFunctionKind, parameters: string, body: string, intrinsic?: SandboxClosure, progress?: import("../parse/parser.js").DynamicCompilationProgress): SandboxClosure {
  if (intrinsic !== undefined) {
    const realm = functionRealms.get(intrinsic);
    const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm);
    if (owner === undefined) throw new TypeError("Dynamic function realm has no execution context.");
    if (realm !== activeFunctionRealmPrototypes.get(context.budget.realm))
      context = {...inheritExecution(owner, context), sourceReference: context.sourceReference ??
        (context.scope.lookupModuleEnvironment() === undefined ? undefined : Object.freeze({referrer: context.scope.lookupModuleId()}))};
  }
  return compileDynamicFunction(context, evaluateNode, kind, parameters, body, progress);
}

export function createCoercionContext(context: EvaluationContext): SandboxCallContext {
  return {
    execution: context,
    sourceReference: context.sourceReference,
    evaluateEval(source, realm, sourceReference) { return evaluateGuestEval(source, sourceReference === undefined ? context : {...context, sourceReference}, false, realm); },
    createDynamicFunction(kind, parameters, body, realm, sourceReference, progress) { return compileGuestDynamicFunction(sourceReference === undefined ? context : {...context, sourceReference}, kind, parameters, body, realm, progress); },
    stack: context.callStack,
    thisValue: undefined,
    compilation: context.compilation,
    getProperty(value, property, sourceReference) {
      return getPropertyValue(value, property, sourceReference === undefined ? context : {...context, sourceReference}, value);
    },
    reconcileData(value) { return reconcileDataBudget(context.budget, context.stats, context.scope, value, context.compilation, context.compilation?.parent); },
    invokeClosure(closure, args, thisValue, construct, newTarget) {
      return invokeSandboxClosure(closure, args, context, context.callStack, undefined, thisValue, construct, newTarget);
    }
  };
}

async function evaluateBinaryOperation(
  node: BinaryExpression | AssignmentExpression, leftValue: SandboxValue, rightValue: SandboxValue,
  context: EvaluationContext, state: BinaryConversionState
): Promise<SandboxValue> {
  const operator = node.type === "AssignmentExpression" ? node.operator.slice(0, -1) as BinaryExpression["operator"] : node.operator;
  const originalLeft = leftValue;
  const originalRight = rightValue;
  const release = retainValues(context.budget, () => [
    typeof originalLeft === "object" ? leftValue : undefined,
    typeof originalRight === "object" ? rightValue : undefined
  ]);
  try {
    if (state.phase === "compute") {
      leftValue = state.value;
      rightValue = state.right;
      if (context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
    } else if (!["instanceof", "===", "!=="].includes(operator) &&
        (leftValue !== null && typeof leftValue === "object" || rightValue !== null && typeof rightValue === "object")) {
      state.right = rightValue;
      state.phase ??= "left";
      if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
          context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
        context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
        context.generatorResume.completed = true;
        if (completion.type === "throw") throw completion.value;
      }
      const callContext = {...createCoercionContext(context),
        ...(context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined
          ? createNativeCallContext(node, state, context, context.callStack) : {})};
      const equality = operator === "==" || operator === "!=";
      const hint = equality || operator === "+" ? "default" : "number";
      if (state.phase === "left") {
        if (leftValue !== null && typeof leftValue === "object" && (!equality || (rightValue !== null && rightValue !== undefined && typeof rightValue !== "object")))
          leftValue = await toNumericPrimitive(leftValue, context, hint, callContext,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.value = leftValue;
        state.phase = "right";
        delete state.conversion;
      } else leftValue = state.value;
      // Symbol is the only primitive whose ToNumeric conversion throws. Observe
      // that abrupt completion before invoking the right operand's conversion.
      if (typeof leftValue === "symbol" && ["**", "*", "/", "%", "-", "<<", ">>", ">>>", "&", "|", "^"].includes(operator))
        throw new TypeError("Cannot convert a Symbol value to a number");
      if (rightValue !== null && typeof rightValue === "object" && (!equality || (originalLeft !== null && originalLeft !== undefined && typeof originalLeft !== "object")))
        rightValue = await toNumericPrimitive(rightValue, context, hint, callContext,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    }

    if (typeof leftValue === "bigint" && typeof rightValue === "bigint" &&
        ["+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>"].includes(operator)) {
      state.phase = "compute";
      state.value = leftValue;
      state.right = rightValue;
      state.index ??= 0;
      delete state.conversion;
    }
    return await applyBinaryOperator(operator, leftValue, rightValue, context, state.phase === "compute" ? state : undefined);
  } catch (error) {
    if (state.conversion !== undefined || state.phase === "compute") await suspendBudgetFailure(error, node, context);
    throw error;
  } finally { release(); }
}

function applyAdditionOperator(
  left: InterpreterValue,
  right: InterpreterValue,
  context: EvaluationContext,
  progress?: {index?: number}
): InterpreterValue {
  const leftPrimitive = toPrimitive(left);
  const rightPrimitive = toPrimitive(right);

  if (typeof leftPrimitive === "string" || typeof rightPrimitive === "string") {
    return context.budget.allocateString(toString(leftPrimitive) + toString(rightPrimitive));
  }

  if (typeof leftPrimitive === "bigint" || typeof rightPrimitive === "bigint") {
    if (typeof leftPrimitive !== "bigint" || typeof rightPrimitive !== "bigint") throw new TypeError("Cannot mix BigInt and other numeric types.");
    return bigIntOperation("+", leftPrimitive, rightPrimitive, context.budget, progress);
  }

  return toNumber(leftPrimitive) + toNumber(rightPrimitive);
}

function compareRelational(
  left: InterpreterValue,
  right: InterpreterValue,
  operator: "<" | "<=" | ">" | ">="
): boolean {
  const leftPrimitive = isSandboxDate(left) ? dateTime(left) : toPrimitive(left);
  const rightPrimitive = isSandboxDate(right) ? dateTime(right) : toPrimitive(right);

  if (typeof leftPrimitive === "string" && typeof rightPrimitive === "string") {
    switch (operator) {
      case "<":
        return leftPrimitive < rightPrimitive;
      case "<=":
        return leftPrimitive <= rightPrimitive;
      case ">":
        return leftPrimitive > rightPrimitive;
      case ">=":
        return leftPrimitive >= rightPrimitive;
    }
  }

  const hasBigInt = typeof leftPrimitive === "bigint" || typeof rightPrimitive === "bigint";
  const leftNumber = typeof leftPrimitive === "bigint" || (hasBigInt && typeof leftPrimitive === "string") ? leftPrimitive : toNumber(leftPrimitive);
  const rightNumber = typeof rightPrimitive === "bigint" || (hasBigInt && typeof rightPrimitive === "string") ? rightPrimitive : toNumber(rightPrimitive);

  switch (operator) {
    case "<":
      return leftNumber < rightNumber;
    case "<=":
      return leftNumber <= rightNumber;
    case ">":
      return leftNumber > rightNumber;
    case ">=":
      return leftNumber >= rightNumber;
  }
}

function isLooselyEqual(left: InterpreterValue, right: InterpreterValue): boolean {
  if (typeof left === "bigint" || typeof right === "bigint") return left == right;
  const leftType = getCoercionType(left);
  const rightType = getCoercionType(right);

  if (leftType === rightType) {
    return left === right;
  }

  if ((left === null && right === undefined) || (left === undefined && right === null)) {
    return true;
  }

  if (leftType === "number" && rightType === "string") {
    return isLooselyEqual(left, toNumber(right));
  }

  if (leftType === "string" && rightType === "number") {
    return isLooselyEqual(toNumber(left), right);
  }

  if (leftType === "boolean") {
    return isLooselyEqual(toNumber(left), right);
  }

  if (rightType === "boolean") {
    return isLooselyEqual(left, toNumber(right));
  }

  if (isPrimitiveCoercionType(leftType) && rightType === "object") {
    return isLooselyEqual(left, toPrimitive(right));
  }

  if (leftType === "object" && isPrimitiveCoercionType(rightType)) {
    return isLooselyEqual(toPrimitive(left), right);
  }

  return false;
}

function isPrimitiveCoercionType(type: CoercionType): boolean {
  return type !== "object";
}

type CoercionType = "boolean" | "null" | "number" | "bigint" | "object" | "string" | "symbol" | "undefined";

function getCoercionType(value: InterpreterValue): CoercionType {
  if (typeof value === "bigint") return "bigint";
  if (typeof value === "symbol") return "symbol";
  if (value === null) {
    return "null";
  }

  if (value === undefined) {
    return "undefined";
  }

  if (typeof value === "string") {
    return "string";
  }

  if (typeof value === "number") {
    return "number";
  }

  if (typeof value === "boolean") {
    return "boolean";
  }

  return "object";
}

function toPrimitive(value: InterpreterValue): SandboxPrimitive {
  if (isPrimitiveCoercionType(getCoercionType(value))) {
    return value as SandboxPrimitive;
  }

  return toString(value);
}

async function toNumericPrimitive(
  value: InterpreterValue,
  context: EvaluationContext,
  hint: "number" | "default" = "number",
  callContext?: SandboxCallContext,
  progress?: PrimitiveConversionState
): Promise<SandboxPrimitive> {
  if (isPrimitiveCoercionType(getCoercionType(value))) {
    return value as SandboxPrimitive;
  }

  if (value !== null && typeof value === "object")
    return objectToPrimitive(value, context.budget, callContext ?? createCoercionContext(context), new Set(), hint, false, progress);
  throw new TypeError("Expected a sandbox value.");
}

function toNumber(value: InterpreterValue): number {
  if (typeof value === "bigint") throw new TypeError("Cannot convert a BigInt value to a number");
  if (typeof value === "symbol") throw new TypeError("Cannot convert a Symbol value to a number");
  if (isSandboxDate(value)) return dateTime(value);
  if (typeof value === "number") {
    return value;
  }

  if (typeof value === "string") {
    return Number(value);
  }

  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }

  if (value === null) {
    return 0;
  }

  if (value === undefined) {
    return NaN;
  }

  return toNumber(toPrimitive(value));
}

function toString(value: InterpreterValue): string {
  if (typeof value === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
  if (isSandboxDate(value)) return dateString(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) => (entry === null || entry === undefined ? "" : toString(entry)))
      .join(",");
  }

  if (typeof value === "object" && value !== null) {
    return "[object Object]";
  }

  return String(value);
}

function isIndexableSandboxValue(value: SandboxValue): value is SandboxArray | SandboxObject {
  if (isSandboxDate(value)) return true;
  return Array.isArray(value) || isPlainSandboxObject(value) || isSandboxClosure(value);
}

function appendArrayValues(target: SandboxValue[], values: readonly SandboxValue[]): void {
  for (const value of values) {
    target.push(value);
  }
}

function isPlainSandboxObject(value: SandboxValue): value is SandboxObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !isSandboxClosure(value) &&
    !isSandboxMap(value) &&
    !isSandboxSet(value) &&
    !isSandboxPromise(value) &&
    !isSandboxRegex(value)
  );
}

function getArrayMemberValue(
  target: SandboxArray,
  property: string | number,
  context: EvaluationContext
): SandboxValue | undefined {
  if (hasExplicitSandboxPrototype(target)) return undefined;
  if (property === "raw" && templateRawArrays.has(target)) {
    return templateRawArrays.get(target);
  }

  if (getSandboxPrototype(target, context.budget) !== null) return undefined;

  return getArrayMember(target, property, createArrayMethodOptions(context));
}

export function setSandboxProperty(
  target: SandboxValue,
  property: PropertyKey,
  value: SandboxValue,
  budget: Budget,
  checkInherited = true,
  context?: SandboxCallContext,
  throwOnFailure = true,
  progress?: PropertyOperationState
): void | Promise<void> {
  if (progress !== undefined && !isGuestHostObject(target))
    return sandboxSetProperty(typeof target === "object" ? target : createSandboxBox(target), property, value, target, budget, context, progress).then(success => {
      if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
    });
  if (target !== null && target !== undefined && typeof target !== "object") {
    return sandboxSetProperty(createSandboxBox(target), property, value, target, budget, context, progress).then(success => {
      if (!success && throwOnFailure) throw new TypeError("Cannot assign a primitive property.");
    });
  }
  if (isGuestHostObject(target)) {
    const key = typeof property === "symbol" ? property : String(property);
    if (checkInherited && hostObjectPrototypeRoot(target) !== undefined && !hasHostObjectMember(target, key)) {
      const prototype = getSandboxPrototype(target, budget);
      if (prototype !== null) {
        let exoticBoundary: object | undefined;
        const descriptor = getSandboxPropertyDescriptor(prototype as SandboxValue, property, budget,
          proxy => { exoticBoundary = proxy; }, typed => { exoticBoundary = typed; });
        if (exoticBoundary !== undefined) {
          return sandboxSetProperty(exoticBoundary as SandboxValue, property, value, target, budget, context, progress).then(success => {
            if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
          });
        }
        if (descriptor !== undefined) {
          if (!("value" in descriptor)) {
            if (progress !== undefined) return sandboxSetProperty(prototype as SandboxValue, property, value, target, budget, context, progress).then(success => {
              if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
            });
            return writePropertyDescriptor(descriptor, target, value, context);
          }
          if (descriptor.writable === false) {
            if (throwOnFailure) throw new TypeError("Inherited property is not writable.");
            return;
          }
        }
      }
    }
    setHostObjectMember(target, typeof property === "symbol" ? property : String(property), value);
    return;
  }
  const prototypeOwner = target;
  if (isSandboxModuleNamespace(target)) {
    if (!throwOnFailure) return;
    throw new TypeError("Cannot assign to a module namespace.");
  }
  if (checkInherited || (typeof target === "object" && target !== null && guestProxyStates.has(target))) {
    let exoticBoundary: object | undefined;
    const descriptor = getSandboxPropertyDescriptor(target, property, budget,
          proxy => { exoticBoundary = proxy; }, typed => { exoticBoundary = typed; });
    if (exoticBoundary !== undefined) {
      return sandboxSetProperty(exoticBoundary as SandboxValue, property, value, target, budget, context, progress).then(success => {
        if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
      });
    }
    if (descriptor !== undefined) {
      if (!("value" in descriptor)) {
        if (!throwOnFailure && descriptor.set === undefined) return;
        if (progress !== undefined) return sandboxSetProperty(target, property, value, target, budget, context, progress).then(success => {
          if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
        });
        return writePropertyDescriptor(descriptor, target, value, context);
      }
      if (!throwOnFailure && descriptor.writable === false) return;
    }
  }
  if (isSandboxClosure(target)) target = materializeFunctionProperties(target);
  if (isSandboxPromise(target)) target = getPromiseProperties(target);
  if (isSandboxGenerator(target)) target = getGeneratorProperties(target);
  if (isSandboxMap(target) || isSandboxSet(target)) target = getCollectionProperties(target);
  if (isNumericTypedArray(target)) {
    if (progress !== undefined) return sandboxSetProperty(target, property, value, target, budget, context, progress).then(success => {
      if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
    });
    return setTypedArrayMember(target, property, value, budget, context);
  }
  if (isSandboxRegex(target)) {
    setRegexMember(target, property, value, budget);
    return;
  }
  if (!isIndexableSandboxValue(target)) {
    throw new TypeError("Assignment expressions require a sandbox object property.");
  }
  const key = typeof property === "symbol" ? property : String(property);
  if (Array.isArray(target)) {
    assertCollectionMutable(target);
    if (key === "length" && typeof value !== "number") {
      // Assignment rejects a nonwritable length before ArraySetLength coercion.
      if (Object.getOwnPropertyDescriptor(target, key)?.writable === false) {
        if (!throwOnFailure) return;
        throw new TypeError("Cannot assign to read only property 'length'.");
      }
      if (progress !== undefined) return sandboxSetProperty(target, property, value, target, budget, context, progress).then(success => {
        if (!success && throwOnFailure) throw new TypeError("Object refused property assignment.");
      });
      const result = defineDataProperty(target, key, { value }, budget, context, throwOnFailure);
      if (result instanceof Promise) return result.then(() => undefined);
      return;
    }
    if (typeof key === "string" && (key === "length" || isArrayIndexKey(key))) {
      if (!throwOnFailure) {
        Reflect.set(target, key, value);
        return;
      }
      (target as unknown as Record<string, SandboxValue>)[key] = value;
      return;
    }
  }

  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor !== undefined) {
    if (descriptor.writable !== true) {
      if (!throwOnFailure) return;
      throw new TypeError(`Cannot assign to read only property '${String(key)}'.`);
    }
    Object.defineProperty(target, key, { value });
  } else {
    if (!throwOnFailure && !Object.isExtensible(target)) return;
    if (checkInherited && typeof prototypeOwner === "object" && prototypeOwner !== null) {
      let depth = 0;
      for (
        let prototype = getSandboxPrototype(prototypeOwner, budget);
        prototype !== null;
        prototype = getSandboxPrototype(prototype, budget)
      ) {
        budget.visitNode();
        assertSandboxDataDepth(depth++);
        if (isSandboxModuleNamespace(prototype)) throw new TypeError("Cannot assign through a module namespace.");
        const properties = isSandboxGenerator(prototype) ? getGeneratorProperties(prototype) : isSandboxClosure(prototype) ? prototype.properties : prototype;
        const inherited =
          properties === undefined ? undefined : Object.getOwnPropertyDescriptor(properties, key);
        if (inherited === undefined) continue;
        if (inherited.writable !== true)
          throw new TypeError(`Cannot assign to read only property '${String(key)}'.`);
        break;
      }
    }
    defineSandboxProperty(target, key, value);
  }
}

function setSuperProperty(
  base: SandboxValue,
  receiver: SandboxValue,
  key: PropertyKey,
  value: SandboxValue,
  context: EvaluationContext,
  callContext = createCoercionContext(context),
  progress?: PropertyOperationState
): void | Promise<void> {
  if (typeof base !== "object" || base === null)
    throw new TypeError("Cannot assign a property of null.");
  return sandboxSetProperty(base, key, value, receiver, context.budget, callContext, progress).then(success => {
    if (!success && context.strict !== false) throw new TypeError("Cannot assign a super property.");
  });
}

export function deleteSandboxProperty(
  target: SandboxValue,
  property: PropertyKey,
  throwOnFailure = true
): boolean {
  if (target !== null && target !== undefined && typeof target !== "object") target = Object(target) as SandboxObject;
  if (isGuestHostObject(target)) return deleteHostObjectMember(target, typeof property === "symbol" ? property : String(property));
  if (isSandboxClosure(target)) target = materializeFunctionProperties(target);
  if (isSandboxRegex(target)) target = getRegexProperties(target);
  if (isSandboxPromise(target)) target = getPromiseProperties(target);
  if (isSandboxGenerator(target)) target = getGeneratorProperties(target);
  if (isSandboxMap(target) || isSandboxSet(target)) target = getCollectionProperties(target);
  if (Array.isArray(target)) {
    assertCollectionMutable(target);
  }
  if (!throwOnFailure) return Reflect.deleteProperty(target as object, property);
  return delete (target as unknown as Record<PropertyKey, SandboxValue>)[property];
}

function getClosureMemberValue(
  target: SandboxClosure,
  property: string | number,
  context: EvaluationContext
): SandboxValue | undefined {
  return getFunctionMember(target, property, createFunctionMethodOptions(context));
}

async function evaluateResolvedCallExpression(
  node: CallExpression,
  callee: InterpreterValue,
  context: EvaluationContext,
  thisValue: SandboxValue = undefined
): Promise<EvaluationResult> {
  if ((callee === null || callee === undefined) && node.optional) {
    return {
      kind: "normal",
      hasValue: true,
      value: undefined,
      optionalChainShortCircuited: true
    };
  }

  const call = createCallContinuation(node, callee, context, thisValue);
  context = call.context;
  const args = await evaluateCallArguments(node, context, call.state);
  if (!args.ok) {
    return args.result;
  }

  if (!isSandboxClosure(callee)) {
    throw new TypeError("Attempted to call a non-function value.");
  }

  // The syntax and captured callee survive argument suspension; do not resolve
  // the binding again when a saved call resumes.
  const directEval = node.callee.type === "Identifier" && node.callee.name === "eval" &&
    node.optional !== true && isRealmEval(callee, context.budget);
  if (context.tailCalls?.has(node) && !directEval && call.state.frame === undefined)
    return {kind: "return", hasValue: false, value: undefined, tailCall: new TailCallHandoff(callee, thisValue, args.value, node,
      context.sourceReference ?? (context.scope.lookupModuleEnvironment() === undefined ? undefined : {referrer: context.scope.lookupModuleId()}))};
  return {
    kind: "normal",
    hasValue: true,
    value: await invokeSandboxClosure(
      callee,
      args.value,
      context,
      [...context.callStack, formatStackFrame(node, callee.name)],
      node.span,
      thisValue,
      false,
      undefined,
      directEval,
      call.executeSyncFrame,
      call.state.frame,
      node, call.state
    )
  };
}

async function evaluateNumberMethodCall(
  node: CallExpression,
  target: number,
  methodName: Parameters<typeof callNumberMethod>[1],
  context: EvaluationContext
): Promise<EvaluationResult> {
  const args = await evaluateCallArguments(node, context);
  if (!args.ok) {
    return args.result;
  }

  try {
    return {
      kind: "normal",
      hasValue: true,
      value: await callNumberMethod(target, methodName, args.value, context.budget, createCoercionContext(context))
    };
  } catch (error) {
    if (isFatalSandboxError(error)) {
      throw error;
    }

    throw captureException(error, [...context.callStack, formatStackFrame(node, methodName)], true);
  }
}

function createArrayMethodOptions(context: EvaluationContext, callContext = createCoercionContext(context)): ArrayMethodOptions {
  return {
    budget: context.budget,
    context: callContext,
    hasProperty: (value, property, progress) => sandboxHasProperty(value, property, context.budget, callContext, progress),
    setProperty: (value, property, entry, progress) => setSandboxProperty(value, property, entry, context.budget, true, callContext, true, progress),
    deleteProperty: (value, property, progress) => sandboxDeleteProperty(value, String(property), context.budget, callContext, progress),
    callClosure: (
      closure: Extract<InterpreterValue, { kind: "fn" }>,
      args: readonly SandboxValue[],
      stack: readonly string[],
      thisValue?: SandboxValue
    ) => callContext.invokeClosure === undefined ? invokeSandboxClosure(closure, args, context, stack, undefined, thisValue)
      : invokeBuiltinClosure(closure, args, context.budget, callContext, thisValue)
  };
}

function createMapMethodOptions(context: EvaluationContext): MapMethodOptions {
  return {
    budget: context.budget,
    callClosure: (closure, args, stack, thisValue) =>
      invokeSandboxClosure(closure, args, context, stack, undefined, thisValue)
  };
}

function createSetMethodOptions(context: EvaluationContext): SetMethodOptions {
  return {
    budget: context.budget,
    callClosure: (closure, args, stack, thisValue) =>
      invokeSandboxClosure(closure, args, context, stack, undefined, thisValue)
  };
}

function createFunctionMethodOptions(context: EvaluationContext): FunctionMethodOptions {
  return {
    budget: context.budget,
    callClosure: (closure, args, stack, thisValue, construct, newTarget, invocation) =>
      invokeSandboxClosure(closure, args, inheritExecution(context, invocation?.execution), stack, undefined, thisValue, construct, newTarget)
  };
}

export async function invokeJobCall(
  invocation:{phase:"running"|"checkpoint";call:SavedCall}, budget:Budget, caller?:SandboxCallContext, signal=caller?.execution?.signal ?? runResources.getStore()?.signal
):Promise<SandboxValue> {
  const call=invocation.call;
  if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid job invocation.");
  const span:SourceSpan={start:{offset:0,line:1,column:1},end:{offset:0,line:1,column:1}};
  const node:CallExpression={type:"CallExpression",optional:false,nodeId:0,span,callee:{type:"Identifier",name:"",span},arguments:[]};
  budget=budget.forExecution(caller?.execution?.budget ?? budget);
  const realm=getFunctionRealm(call.callee);
  const defining=realm===undefined ? undefined : intrinsicRealmContexts.get(realm);
  const execution=caller?.execution ?? defining;
  const owner=execution?.jobs?.executionState === "finished" ? undefined : execution;
  const resumed=invocation.phase==="checkpoint";
  let entering=resumed;
  const withJob=owner?.withJob?.(captureJobContext) ?? captureJobContext();
  const context:EvaluationContext={budget,scope:defining?.scope ?? new Scope(),stats:{nodeVisits:0,currentDataSize:0,peakDataSize:0},
    resources:owner?.resources ?? runResources.getStore(), jobs:owner?.jobs, withJob,
    activeLoopIterations:new Map(),restoredLoopIterations:new Map(),callStack:[...(caller?.stack??[])],
    signal,assertActive:caller?.execution?.assertActive ?? defining?.assertActive,
    shouldCheckpoint:caller?.shouldCheckpoint ?? caller?.execution?.shouldCheckpoint ?? defining?.shouldCheckpoint,
    compilation:caller?.compilation ?? caller?.execution?.compilation ?? defining?.compilation,sourceReference:caller?.sourceReference,rootNode:node,checkpointRoot:node,
    ...(resumed?{generatorResume:{checkpoint:true,sent:[],yieldNodeId:0}}:{}),
    generatorYield:(value,_nodeId,yieldedResult)=>withJob(async():Promise<GeneratorCompletion>=>{
      invocation.phase="checkpoint";
      try{
        if(entering){entering=false;if(signal?.aborted)return {type:"throw",value:signal.reason};}
        if(signal?.aborted) SandboxJobQueue.requestFailureCheckpoint();
        if (yieldedResult === executionAwait && isSandboxPromise(value))
          return {type:"normal",value:await suspendJob(awaitSandboxValue(value,signal,budget,undefined,true))};
        await SandboxJobQueue.checkpoint();return {type:"normal",value:undefined};
      }
      catch(error){return {type:"throw",value:error};}
      finally{invocation.phase="running";}
    })};
  return invokeSandboxClosure(call.callee,call.args,context,context.callStack,undefined,call.thisValue,false,undefined,false,
    createCallFrameExecutor(node,call.callee,context,call),call.frame,node,call);
}

async function invokeSandboxClosure(
  callee: Extract<InterpreterValue, { kind: "fn" }>,
  args: readonly SandboxValue[],
  context: EvaluationContext,
  stack: readonly string[],
  span?: SourceSpan,
  thisValue: SandboxValue = undefined,
  construct = false,
  newTarget?: SandboxClosure,
  directEval = false,
  executeSyncFrame?: SandboxCallContext["executeSyncFrame"],
  frame?: SandboxValue,
  callNode?: ParseResult | VariableDeclarator | ArrayPattern | ObjectPattern | SpreadElement | RestElement | Extract<ClassElement, {type: "PropertyDefinition"}>,
  callState?: {index?: number; callee: SandboxValue; thisValue: SandboxValue; args: SandboxValue; enter?: true; sourceReference?: SandboxValue; frame?: SandboxValue; consumer?: SandboxValue; tail?: true; constructThis?: SandboxValue; construction?: SandboxValue}
): Promise<SandboxValue> {
  if (callState?.index !== undefined && callNode !== undefined &&
      (callNode.type === "CallExpression" || callNode.type === "NewExpression" || callNode.type === "TaggedTemplateExpression"))
    callState.index = callNode.type === "TaggedTemplateExpression" ? callNode.quasi.expressions.length : callNode.arguments.length;
  if (callState?.enter === true &&
      context.generatorResume?.checkpoint && !context.generatorResume.completed &&
      context.generatorResume.yieldNodeId === callNode?.nodeId && context.generatorYield !== undefined) {
    context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
      context.generatorExpressionStates, context.statementCompletions);
    const completion = await context.generatorYield(undefined, callNode.nodeId!, executionCheckpoint);
    context.generatorResume.completed = true;
    if (completion.type === "throw") throw completion.value;
    delete callState.enter;
  }
  let leaveCall: () => void;
  try {leaveCall = context.budget.enterCall();}
  catch (error) {
    if (callNode !== undefined && callState !== undefined && isFatalSandboxError(error) && error.budget === "callDepth") {
      callState.enter = true;
      resumableBudgetErrors.add(error);
      await suspendBudgetFailure(error, callNode, context);
    }
    throw error;
  }
  let releaseScope: (() => void) | undefined;
  if (callState?.sourceReference !== undefined)
    context = {...context, sourceReference: callState.sourceReference as AsyncEvaluationContext["sourceReference"]};
  let construction = callState?.construction;
  let constructThis = callState?.constructThis;
  try {
    return await runCallTrampoline({callee, args, thisValue, constructThis, construction}, async (target, hop) => {
      const {callee, args, thisValue} = target;
      const constructing = hop === 0 && construct && callState?.tail !== true;
      const realm = functionRealms.get(callee);
      const errorBudget = callee.sandbox === true && realm !== undefined && realm !== activeFunctionRealmPrototypes.get(context.budget.realm)
        ? functionRealmBudgets.get(realm) : undefined;

      try {
        const proxy = guestProxyStates.has(callee);
        const nativeMethod = nativeStringMethods.get(callee);
        const helperOperation = iteratorHelperMethods.get(callee);
        const helperMethod = (helperOperation === "next" || helperOperation === "return") &&
          (thisValue === null || typeof thisValue !== "object" || !Object.hasOwn(iteratorHelperPaths,iteratorHelperStates.get(thisValue)?.method ?? "")) ? undefined : helperOperation;
        const restoredGeneratorSettlement = frame !== undefined && reflectionFrames.has(frame as object) && generatorMethods.get(callee)?.async === true;
        const reflectionMethod = restoredGeneratorSettlement ? `AsyncGenerator.${generatorMethods.get(callee)!.method}` as ReflectionOperation : proxy ? constructing ? "Proxy.construct" : "Proxy.apply"
          : constructing && boundFunctionStates.has(callee) ? "Bound.construct"
          : constructing && classOrigins.has(callee) && !isSandboxGenerator(frame) ? "Class.construct"
          : constructing && callee.construct !== undefined && getClosureOrigin(callee) !== undefined && !isSandboxGenerator(frame) ? "Function.construct"
          : !constructing && !isSandboxGenerator(frame) && isRealmEval(callee, errorBudget ?? context.budget) ? "Eval.parse" : reflectionMethods.get(callee);
        const promiseThen = promiseThenMethods.has(callee);
        const nativeFrame = (nativeMethod === undefined && !promiseThen && helperMethod === undefined && reflectionMethod === undefined) || callState === undefined || callNode === undefined ? undefined
          : (callState.frame ??= (reflectionMethod !== undefined ? createReflectionFrame(reflectionMethod) : helperMethod !== undefined ? createIteratorHelperFrame(helperMethod,thisValue) : promiseThen ? createPromiseThenFrame(thisValue) : createNativeStringFrame(nativeMethod!, thisValue)) as unknown as SandboxValue);
        const consumerMethod = iteratorConsumerMethods.get(callee);
        const consumer = consumerMethod === undefined || callState === undefined || callNode === undefined ? undefined
          : (callState.consumer ??= createIteratorConsumerState(consumerMethod, thisValue, args) as unknown as SandboxValue);
        if ((consumer !== undefined || nativeFrame !== undefined) && callNode !== undefined && callState !== undefined &&
            (callNode.type === "CallExpression" || callNode.type === "NewExpression" || callNode.type === "TaggedTemplateExpression"))
          callState.index = callNode.type === "TaggedTemplateExpression" ? callNode.quasi.expressions.length : callNode.arguments.length;
        const nativeContext = nativeFrame === undefined && consumer === undefined ? undefined
          : createNativeCallContext(callNode!, (nativeFrame ?? consumer) as unknown as Pick<IteratorConsumerState, "call">,
            errorBudget === undefined ? context : {...context, budget: errorBudget.forExecution(context.budget)}, stack);
        const proxyContext = proxy ? {...createCoercionContext(context), stack, ...nativeContext} : undefined;
        const nativeBudgetFrame = consumer !== undefined || helperMethod !== undefined || nativeMethod === "object-to-string" || nativeMethod === "array-join" || nativeMethod === "date-to-primitive" || nativeMethod === "regexp-to-string" || promiseThen || reflectionMethod !== undefined && budgetCheckpointOperations.has(reflectionMethod);
        if (nativeBudgetFrame && (frame !== undefined || consumer !== undefined) && ((nativeFrame ?? consumer) as unknown as Pick<IteratorConsumerState, "call">).call === undefined &&
            context.generatorResume?.checkpoint && !context.generatorResume.completed &&
            context.generatorResume.yieldNodeId === callNode?.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            context.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, callNode.nodeId, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        let result: ReturnType<typeof invokeRawClosure>;
        try {
        result = proxy ? constructing
          ? constructGuestProxy(callee, args, context.budget, proxyContext, newTarget ?? callee, (nativeFrame as unknown as ReflectionFrame | undefined)?.property as PropertyOperationState | undefined)
          : prepareGuestProxyCall(callee, args, context.budget, proxyContext, thisValue, (nativeFrame as unknown as ReflectionFrame | undefined)?.property as PropertyOperationState | undefined)
          : frame === undefined || nativeFrame !== undefined ? invokeRawClosure(callee, args,
          {
            execution: context,
            sourceReference: context.sourceReference,
            stack,
            thisValue,
            executeSyncFrame,
            shouldCheckpoint: context.shouldCheckpoint,
            newTarget: constructing ? newTarget ?? callee : undefined,
            evaluateEval: (source: string, realm?: SandboxClosure, sourceReference?: AsyncEvaluationContext["sourceReference"]) => evaluateGuestEval(source, sourceReference === undefined ? context : {...context, sourceReference}, hop === 0 && directEval && callState?.tail !== true, realm, executeSyncFrame,
              reflectionMethod === "Eval.parse" && nativeFrame !== undefined
                ? ((nativeFrame as unknown as ReflectionFrame).state ??= {index: 0}) as import("../parse/parser.js").DynamicCompilationProgress : undefined),
            createDynamicFunction: (kind: import("../parse/parser.js").DynamicFunctionKind, parameters: string, body: string, realm?: SandboxClosure, sourceReference?: AsyncEvaluationContext["sourceReference"], progress?: import("../parse/parser.js").DynamicCompilationProgress) =>
              compileGuestDynamicFunction(sourceReference === undefined ? context : {...context, sourceReference}, kind, parameters, body, realm, progress),
            compilation: context.compilation,
            getProperty: (value: SandboxValue, property: PropertyKey, sourceReference?: AsyncEvaluationContext["sourceReference"]) =>
              getPropertyValue(value, property, sourceReference === undefined ? context : {...context, sourceReference}, value),
            reconcileData: (value: SandboxValue) =>
              reconcileDataBudget(context.budget, context.stats, context.scope, value, context.compilation, context.compilation?.parent),
            invokeClosure: (
              closure: SandboxClosure,
              argumentsList: readonly SandboxValue[],
              receiver: SandboxValue,
              asConstructor?: boolean,
              target?: SandboxClosure
            ) => {
              return invokeSandboxClosure(closure, argumentsList, context, stack, span, receiver, asConstructor, target);
            },
            ...(nativeContext === undefined ? {} : {...nativeContext, iteratorConsumer: consumer, ...(reflectionMethod !== undefined ? {reflectionFrame:nativeFrame as unknown as ReflectionFrame} : helperMethod !== undefined ? {iteratorHelperFrame:nativeFrame as unknown as IteratorHelperFrame} : promiseThen ? {promiseThenFrame:nativeFrame as unknown as PromiseThenFrame} : {nativeStringFrame: nativeFrame as unknown as NativeStringFrame})}),
            ...(span === undefined ? {} : { span })
          }, constructing) : isSandboxGenerator(frame) && executeSyncFrame !== undefined
          ? executeSyncFrame(frame) : Promise.reject(new TypeError("Invalid synchronous call frame."));

        if (result instanceof Promise && releaseScope === undefined)
          releaseScope = retainValues(context.budget, () => context.scope.retainedDataRoots());

        if (result instanceof Promise) result = await result;
        } catch (error) {
            if (nativeBudgetFrame && (nativeFrame !== undefined || consumer !== undefined) && callNode !== undefined &&
                (!["Host.output", "Host.await"].includes(reflectionMethod ?? "") ||
                  (nativeFrame as unknown as ReflectionFrame).operation === "Host.output" && (nativeFrame as unknown as ReflectionFrame).state !== undefined) &&
                (helperMethod === undefined || (nativeFrame as unknown as IteratorHelperFrame).checkpoint === true || ["limit", "next-method", "close-method"].includes((nativeFrame as unknown as IteratorHelperFrame).phase)) &&
                (!promiseThen || (nativeFrame as unknown as PromiseThenFrame).phase !== "capability") &&
                (reflectionMethod !== "Promise.prototype.finally" || ((nativeFrame as unknown as ReflectionFrame).state as {phase?: string})?.phase !== "invoke") &&
                (reflectionMethod !== "Promise.finally" || ((nativeFrame as unknown as ReflectionFrame).state as {phase?: string})?.phase === "then") &&
                (reflectionMethod !== "Promise.create" || ((nativeFrame as unknown as ReflectionFrame).state as {promise?: unknown})?.promise === undefined) &&
                (reflectionMethod !== "Proxy.construct" || ((nativeFrame as unknown as ReflectionFrame).property as PropertyOperationState).proxy?.ready !== true) &&
                (!["Function.apply", "Reflect.apply", "Reflect.construct"].includes(reflectionMethod ?? "") ||
                  ["length", "length-number", "items", "item"].includes(((nativeFrame as unknown as ReflectionFrame).state as {phase?: string})?.phase ?? "")) &&
                (!["Function.create", "AsyncFunction.create", "GeneratorFunction.create", "AsyncGeneratorFunction.create"].includes(reflectionMethod ?? "") ||
                  ((nativeFrame as unknown as ReflectionFrame).state as {phase?: string; compilation?: {parsing?: boolean}})?.phase !== "compile" ||
                  ((nativeFrame as unknown as ReflectionFrame).state as {compilation?: {parsing?: boolean}})?.compilation?.parsing !== true) &&
                (reflectionMethod !== "Eval.parse" || ((nativeFrame as unknown as ReflectionFrame).state as {parsing?: boolean})?.parsing !== true) &&
                (!["Class.construct", "Function.construct"].includes(reflectionMethod ?? "") || ((nativeFrame as unknown as ReflectionFrame).state as {phase?: string})?.phase !== "body"))
              await suspendBudgetFailure(error, callNode, context);
            throw error;
        }
        if (reflectionMethod === "Host.await" && nativeFrame !== undefined && callNode !== undefined &&
            isSandboxPromise(result) && context.generatorYield !== undefined) {
          result = await suspendAsyncFunctionValue(result, callNode as ParseResult, {...context,
            generatorYield: (value, nodeId) => context.generatorYield!(value, nodeId, executionAwait)});
        }
        if (result instanceof TailCallHandoff) return result;
        if (isSandboxPromise(result) && result.synchronousPrefix !== undefined) {
          await result.synchronousPrefix;
        }

        return !constructing && callee.async === true
          ? normalizeClosureResult(
              wrapHostResult(result, stack, callee.sandbox === true, errorBudget),
              context.budget
            )
          : await wrapHostResult(result, stack, callee.sandbox === true, errorBudget);
      } catch (error) {
        if (isFatalSandboxError(error)) {
          throw error;
        }

        throw captureException(error, stack, callee.sandbox === true, errorBudget);
      }
    }, context.budget, next => {
      frame = undefined;
      if (next.sourceReference !== undefined) context = {...context, sourceReference: next.sourceReference};
      constructThis ??= next.constructThis;
      construction ??= next.construction;
      if (next.node !== undefined) stack = [...stack.slice(0, -1), formatStackFrame(next.node, next.callee.name)];
      if (callState !== undefined && callNode !== undefined) {
        Object.assign(callState, {callee: next.callee, thisValue: next.thisValue, args: next.args, tail: true});
        if (context.sourceReference !== undefined) callState.sourceReference = context.sourceReference;
        if (constructThis !== undefined) callState.constructThis = constructThis;
        if (construction !== undefined) callState.construction = construction;
        delete callState.frame;
        delete callState.consumer;
        executeSyncFrame = createCallFrameExecutor(callNode, next.callee, context, callState);
      } else executeSyncFrame = undefined;
    });
  } catch (error) {
    if (isFatalSandboxError(error) || construction === undefined) throw error;
    const constructor = constructionStates.get(construction as object)?.constructor;
    const realm = constructor === undefined ? undefined : functionRealms.get(constructor);
    throw captureException(error, stack, true, realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.budget);
  } finally {
    releaseScope?.();
    leaveCall();
  }
}


export function createNativeCallContext(
  node: ParseResult | VariableDeclarator | ArrayPattern | ObjectPattern | SpreadElement | RestElement | Extract<ClassElement, {type: "PropertyDefinition"}>,
  state: Pick<IteratorConsumerState, "call">, context: EvaluationContext, stack: readonly string[], property?: PropertyOperationState
): Pick<SandboxCallContext, "getProperty" | "invokeClosure"> {
  const invoke = async (callee: SandboxClosure, args: readonly SandboxValue[], receiver: SandboxValue, getter?: true, proxyTarget?: SandboxValue, construct?: boolean, newTarget?: SandboxClosure) => {
    const call = state.call === undefined ? {callee, args: [...args], thisValue: receiver,
      ...(getter || property !== undefined ? {getter:true as const} : {}), ...(property === undefined ? {} : {property:property as unknown as SandboxValue}), ...(proxyTarget === undefined ? {} : {proxyTarget}), ...(construct ? {construct:true as const,newTarget}: {})} : {...state.call};
    if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator consumer invocation.");
    state.call = call;
    try {
      return await invokeSandboxClosure(call.callee, call.args, context, [...stack, formatStackFrame(node, call.callee.name)],
        node.span, call.thisValue, call.construct, call.newTarget as SandboxClosure | undefined, false,
        createCallFrameExecutor(node, call.callee, context, call, call.construct === true && call.tail !== true), call.frame, node, call);
    } catch (error) { if (isFatalSandboxError(error)) failedNativeCalls.add(error); throw error; }
    finally { delete state.call; }
  };
  const native: Pick<SandboxCallContext, "getProperty" | "invokeClosure"> = {
    invokeClosure: (callee, args, receiver, construct, newTarget) => invoke(callee, args, receiver, undefined, undefined, construct, newTarget),
    getProperty: async (target, key, sourceReference, progress) => {
      if (progress !== undefined) {
        const lookup = sourceReference === undefined || sourceReference === context.sourceReference ? context : {...context, sourceReference};
        const services = createNativeCallContext(node, state, lookup, stack, property ?? progress);
        return sandboxGetProperty(target !== null && target !== undefined && typeof target !== "object" ? createSandboxBox(target) : target,
          key, target, context.budget, {...createCoercionContext(lookup), ...services}, undefined, progress);
      }
      const saved = state.call;
      if (saved !== undefined && saved.property === undefined) {
        if (!saved.getter || !isSandboxClosure(saved.callee) || !Array.isArray(saved.args)) throw new TypeError("Invalid iterator consumer getter.");
        const result = await invoke(saved.callee, saved.args, saved.thisValue, true, saved.proxyTarget);
        return saved.proxyTarget === undefined ? result
          : finishProxyGet(saved.proxyTarget, key, result, context.budget, createCoercionContext(context));
      }
      const read = saved?.property as unknown as PropertyOperationState | undefined ?? {phase:"init"};
      const lookup = sourceReference === undefined || sourceReference === context.sourceReference ? context : {...context, sourceReference};
      const services = createNativeCallContext(node, state, lookup, stack, read);
      return sandboxGetProperty(target !== null && target !== undefined && typeof target !== "object" ? createSandboxBox(target) : target,
        key, target, context.budget, {...createCoercionContext(lookup), ...services}, undefined, read);
    }
  };
  return native;
}

function createCallContinuation(
  node: CallExpression | NewExpression | TaggedTemplateExpression,
  callee: SandboxValue,
  context: EvaluationContext,
  thisValue: SandboxValue = undefined
) {
  const kind: "new" | "call" | "tagged" = node.type === "NewExpression" ? "new" : node.type === "TaggedTemplateExpression" ? "tagged" : "call";
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && ((restored.kind !== "call" && restored.kind !== "new" && restored.kind !== "tagged") || restored.kind !== kind || !Array.isArray(restored.args)))
    throw new TypeError("Invalid call expression continuation.");
  const state: Extract<import("./generator-expression-state.js").GeneratorExpressionState, {kind: "call" | "new" | "tagged"}> & {args: SandboxValue[]} = { ...restored, kind, callee, thisValue,
    frame: restored?.kind === "call" || restored?.kind === "new" || restored?.kind === "tagged" ? restored.frame : undefined,
    args: restored?.kind === "call" || restored?.kind === "new" || restored?.kind === "tagged" ? restored.args as SandboxValue[] : [],
    index: restored?.kind === "call" || restored?.kind === "new" || restored?.kind === "tagged" ? restored.index : 0 };
  context = context.generatorYield === undefined || node.nodeId === undefined ? context : {
    ...context, generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])
  };
  return {state, context, executeSyncFrame: createCallFrameExecutor(node, callee, context, state)};
}

function createCallFrameExecutor(
  node: ParseResult | VariableDeclarator | ArrayPattern | ObjectPattern | SpreadElement | RestElement | Extract<ClassElement, {type: "PropertyDefinition"}>,
  callee: SandboxValue,
  context: EvaluationContext,
  state: {frame?: SandboxValue; index?: number; tail?: true},
  construct = state.tail !== true && (node.type === "NewExpression" || (node.type === "CallExpression" && node.callee.type === "Super"))
): SandboxCallContext["executeSyncFrame"] {
  const origin = isSandboxClosure(callee) ? getClosureOrigin(callee) : undefined;
  const classOrigin = construct && isSandboxClosure(callee) ? classOrigins.get(callee) : undefined;
  const functionNode = origin?.node ?? (classOrigin === undefined ? undefined : classConstructorNode(classOrigin.node));
  const realm = isSandboxClosure(callee) ? functionRealms.get(callee) : undefined;
  const evalCall = node.type !== "ForOfStatement" && node.type !== "YieldExpression" && node.type !== "SpreadElement" && !construct && isSandboxClosure(callee) && isRealmEval(callee,
    (realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.budget) ?? context.budget);
  const generatorMethod = !construct && isSandboxClosure(callee) ? generatorMethods.get(callee) : undefined;
  const generatorCall = generatorMethod !== undefined;
  const executeSyncFrame = context.checkpointRoot === undefined || context.generatorYield === undefined ||
      node.nodeId === undefined || (!evalCall && !generatorCall && functionNode === undefined)
    ? undefined : async (frame: SandboxGenerator, initialCompletion?: import("./generator.js").GeneratorCompletion): Promise<InvocationResult> => {
      const resuming = state.frame !== undefined && context.generatorResume !== undefined && !context.generatorResume.completed;
      const frameOrigin = getGeneratorOrigin(frame);
      const asyncPrefix = frameOrigin?.asyncFunction === true;
      const generatorBody = generatorCall && frameOrigin?.syncFrame === undefined;
      const generatorDriver = generatorBody && frame.async ? asyncGeneratorDrivers.get(frame) : undefined;
      const settlementFrame = generatorDriver === undefined ? undefined : createReflectionFrame(`AsyncGenerator.${generatorMethod!.method}`);
      if (settlementFrame !== undefined) settlementFrame.returnValue = generatorDriver!.requests[0]!.capability.promise;
      const budget = (realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.budget)?.forExecution(context.budget) ?? context.budget;
      let handedOff = false;
      state.frame = frame;
      if (node.type === "CallExpression" || node.type === "NewExpression" || node.type === "TaggedTemplateExpression")
        state.index = node.type === "TaggedTemplateExpression" ? node.quasi.expressions.length : node.arguments.length;
      let completion: import("./generator.js").GeneratorCompletion = initialCompletion ?? {type: "normal", value: undefined};
      const suspend = async () => {
        context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
          context.generatorExpressionStates, context.statementCompletions);
        const awaited = frameOrigin?.joinedAwait;
        completion = await context.generatorYield!(awaited, node.nodeId, awaited === undefined ? executionCheckpoint : executionAwait);
        if (context.generatorResume !== undefined) context.generatorResume.completed = true;
      };
      const advanceFrame = async (): Promise<import("./generator.js").GeneratorChannelResult> => {
        if (resuming) await suspend();
        for (;;) {
          frame.state = "running";
          if (frameOrigin !== undefined) delete frameOrigin.joinedAwait;
          if (generatorDriver !== undefined) generatorDriver.phase = "running";
          if (generatorBody) delete frameOrigin!.checkpoint;
          const advance = () => frame.channel[completion.type === "normal" ? "next" : completion.type](completion.value, false);
          const result = await (context.withJob === undefined ? advance() : context.withJob(advance));
          if (!result.done && result.yieldedResult === executionAwait) {
            frame.state = "suspended";
            if (frameOrigin !== undefined) frameOrigin.joinedAwait = result.value as SandboxPromise;
            if (generatorDriver !== undefined) {generatorDriver.phase = "waiting"; generatorDriver.awaitKind = "body";}
            try {
              const value = await suspendAsyncFunctionValue(result.value as SandboxValue, node as ParseResult, {...context,
                generatorYield: (value, nodeId) => context.generatorYield!(value, nodeId, executionAwait)});
              completion = {type: "normal", value};
            } catch (error) {completion = {type: "throw", value: error};}
            continue;
          }
          if (generatorBody && (result.done || result.yieldedResult !== executionCheckpoint)) {
            frame.state = result.done ? "done" : "suspended";
            if (settlementFrame !== undefined) state.frame = settlementFrame as unknown as SandboxValue;
            return result;
          }
          if (asyncPrefix && (result.done || result.yieldedResult !== executionCheckpoint)) return result;
          if (result.done) {
            if (classOrigin !== undefined) {
              const construction = getGeneratorOrigin(frame)?.environment?.construction;
              const state = construction === undefined ? undefined : constructionStates.get(construction);
              if (state === undefined) throw new TypeError("Missing class construction state.");
              if (result.value instanceof TailCallHandoff) result.value.construction = construction as unknown as SandboxValue;
              else result.value = finishClassConstruction(state, construction!.derived, result.value as SandboxValue, context.budget, context.callStack);
            } else if (construct && (result.value instanceof TailCallHandoff || typeof result.value !== "object" || result.value === null)) {
              const receiver = getGeneratorOrigin(frame)?.scope.lookup("this");
              if (receiver?.found !== true) throw new TypeError("Missing constructor receiver.");
              if (result.value instanceof TailCallHandoff) result.value.constructThis = receiver.value;
              else result.value = receiver.value;
            }
            return result;
          }
          if (result.yieldedResult !== executionCheckpoint) throw new TypeError("Invalid synchronous frame suspension.");
          frame.state = "suspended";
          if (generatorBody) frameOrigin!.checkpoint = true;
          if (generatorDriver !== undefined) {
            generatorDriver.phase = "waiting";
            generatorDriver.awaitKind = "body";
          }
          await suspend();
        }
      };
      try {
        if (generatorBody) {
          if (generatorDriver !== undefined) {
            const request = generatorDriver.requests[0];
            if (request === undefined) throw new TypeError("Missing async generator request.");
            await advanceAsyncGenerator(generatorDriver, completion.type === "normal" ? "next" : completion.type,
              completion.value as SandboxValue, budget, {...createCoercionContext(context), reflectionFrame: settlementFrame!,
                ...createNativeCallContext(node, settlementFrame!, context, context.callStack)}, !resuming, advanceFrame);
            return request.capability.promise;
          }
          const result = await advanceFrame();
          return allocateProducedSandboxValue((result.yieldedResult ?? createIteratorResult(result.value as SandboxValue, result.done === true, budget)) as SandboxValue, budget);
        }
        if (!asyncPrefix) return (await advanceFrame()).value as InvocationResult;
        const callContext = {...createCoercionContext(context), stack: frameOrigin!.syncFrame!.stack};
        const promise = startAsyncFunction(async (_onSuspend, driver) => {
          driver.generator = frame;
          try {
            return {generator: frame, firstStep: {result: await advanceFrame()}};
          } catch (error) {
            if (isFatalSandboxError(error)) throw error;
            return {generator: frame, firstStep: {error}};
          } finally {delete frameOrigin!.syncFrame;}
        }, budget, callContext, context.signal, context.onAwaitReady);
        handedOff = true;
        await promise.synchronousPrefix;
        return promise;
      } catch (error) {
        if (generatorBody) frame.state = "done";
        throw error;
      } finally {
        if (generatorBody) delete frameOrigin!.checkpoint;
        else if (!handedOff) frame.state = "done";
        delete state.frame;
      }
    };
  return executeSyncFrame;
}

async function evaluateCallArguments(
  node: CallExpression | NewExpression | TaggedTemplateExpression,
  context: EvaluationContext,
  continuation?: { args: SandboxValue[]; index: number; phase?: "admit"; current?: SandboxValue }
): Promise<HelperResult<SandboxValue[]>> {
  const args = node.type === "TaggedTemplateExpression" ? node.quasi.expressions : node.arguments;
  const state = continuation ?? {args: [], index: 0};
  const values = state.args;
  const release = retainValues(context.budget, () => [...values, state.current]);
  try {
    if (state.phase === "admit" && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    for (let index = state.index; index < args.length; index++) {
      state.index = index;
      const arg = args[index];
      if (state.phase !== "admit") {
        if (arg.type === "SpreadElement") {
          const spreadValues = await evaluateSpreadElement(arg, context);
          if (!spreadValues.ok) return spreadValues;
          state.current = spreadValues.value;
        } else {
          const result = await evaluateNode(arg, context);
          if (result.kind !== "normal") return {ok: false, result};
          state.current = result.value;
        }
        state.phase = "admit";
      }
      const count = arg.type === "SpreadElement" ? (state.current as SandboxArray).length : 1;
      try { context.budget.allocateArrayLength(values.length + count); }
      catch (error) {
        if (continuation === undefined) throw error;
        if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
        await suspendBudgetFailure(error, node, context);
      }
      if (arg.type === "SpreadElement") appendArrayValues(values, state.current as SandboxArray);
      else values.push(state.current);
      delete state.current;
      delete state.phase;
    }
    return {ok: true, value: values};
  } finally {
    release();
  }
}

async function acquireIterator(
  node: ForOfStatement | YieldExpression | SpreadElement | ArrayPattern | ImportExpression,
  value: SandboxValue,
  context: EvaluationContext,
  asyncProtocol = false
): Promise<import("./iteration.js").SandboxIterator | undefined> {
  if (context.checkpointRoot === undefined || context.generatorYield === undefined || node.nodeId === undefined)
    return acquireSandboxIterator(value, context.budget, createCoercionContext(context), asyncProtocol, context.signal);
  const saved = context.generatorResume === undefined ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (saved !== undefined && saved.kind !== "iterator-acquire") throw new TypeError("Invalid iterator acquisition continuation.");
  const state: Extract<GeneratorExpressionState, {kind: "iterator-acquire"}> = saved === undefined
    ? {kind: "iterator-acquire", value, async: asyncProtocol} : {...saved};
  const invocation = {...context, generatorExpressionStates: new Map([
    ...(context.generatorExpressionStates ?? []), [node.nodeId, state]
  ])};
  const base = createCoercionContext(context);
  const callContext = {...base};
  callContext.getProperty = async (target, key) => {
    // A completed lookup must not run again: an active getter can replace itself.
    if (state.property === undefined && state.phase !== undefined && state.call !== undefined) {
      if (!isSandboxClosure(state.call.callee) || !Array.isArray(state.call.args)) throw new TypeError("Invalid iterator getter call.");
      return callContext.invokeClosure!(state.call.callee, state.call.args, state.call.thisValue);
    }
    const lookupContext: SandboxCallContext = {...callContext,
      getProperty: (value, property, _source, child) => sandboxGetProperty(value, property, value, context.budget, lookupContext, undefined, child)};
    state.property ??= {phase:"init"};
    const value = await getPropertyValue(target, key, context, target, lookupContext, state.property as PropertyOperationState);
    delete state.property;
    return value;
  };
  callContext.invokeClosure = async (callee, args, receiver) => {
    const call = state.call === undefined ? {callee, args: [...args], thisValue: receiver,
      ...(state.property === undefined ? {} : {property: state.property})} : {...state.call};
    if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator factory call.");
    state.call = call;
    try {
      return await invokeSandboxClosure(call.callee, call.args, invocation,
        [...context.callStack, formatStackFrame(node, call.callee.name)], node.span, call.thisValue,
        false, undefined, false, createCallFrameExecutor(node, call.callee, invocation, call), call.frame, node, call);
    } finally {delete state.call;}
  };
  const release = retainValues(context.budget, () => [state.value, state.factory, state.iteratorObject, state.lookup?.value, state.property]);
  try {
    if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        invocation.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    return await acquireSandboxIterator(state.value, context.budget, callContext, asyncProtocol, context.signal, state);
  } catch (error) {await suspendBudgetFailure(error, node, invocation);throw error;}
  finally {
    // Iterators retain this context for later protocol and Promise operations.
    callContext.invokeClosure = base.invokeClosure;
    callContext.getProperty = base.getProperty;
    release();
  }
}

async function evaluateSpreadElement(
  node: SpreadElement,
  context: EvaluationContext
): Promise<HelperResult<SandboxValue[]>> {
  const resumed = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (resumed !== undefined && resumed.kind !== "spread" && resumed.kind !== "iterator-acquire") throw new TypeError("Invalid spread continuation.");
  const saved = resumed?.kind === "iterator-acquire" ? undefined : resumed;
  if (saved !== undefined && !Array.isArray(saved.values)) throw new TypeError("Invalid spread continuation.");
  const value = resumed === undefined ? await evaluateNode(node.argument, context)
    : {kind: "normal" as const, value: resumed.value};
  if (value.kind !== "normal") return {ok: false, result: value};
  if (context.generatorResume?.completed === true) context.generatorResume = undefined;
  const iterator = saved === undefined
    ? await acquireIterator(node, value.value, context)
    : "kind" in saved.iterator
      ? await restoreSandboxIterator(saved.iterator, context.budget, createCoercionContext(context), context.signal)
      : saved.iterator;
  if (iterator === undefined) throw new TypeError("Spread arguments must evaluate to an iterable.");
  const spreadValues: SandboxValue[] = saved === undefined ? [] : [...saved.values as SandboxValue[]];
  const state: Extract<GeneratorExpressionState, {kind: "spread"}> = {kind: "spread", value: value.value, values: spreadValues, iterator, iteration: saved?.iteration, read: saved?.read, phase: saved?.phase, current: saved?.current};
  if (node.nodeId !== undefined) context = {...context,
    generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])};
  let restoredCall = saved?.call;
  if (context.checkpointRoot !== undefined && context.generatorYield !== undefined && node.nodeId !== undefined)
    iterator.invokeOperation = async (callee, thisValue, args, getter, proxyTarget) => {
      const call = restoredCall === undefined ? {callee, thisValue, args: [...args], ...(getter ? {getter} : {}), ...(proxyTarget === undefined ? {} : {proxyTarget})} : {...restoredCall};
      restoredCall = undefined;
      if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid spread iterator call continuation.");
      state.call = call;
      try {
        return await invokeSandboxClosure(call.callee, call.args, context,
          [...context.callStack, formatStackFrame(node, call.callee.name)], node.span, call.thisValue,
          false, undefined, false, createCallFrameExecutor(node, call.callee, context, call), call.frame, node, call);
      } finally {delete state.call;}
    };
  const release = retainValues(context.budget, () => [value.value, iterator.retainedValue, state.iteration, state.current, ...spreadValues]);
  try {
    if (state.phase === "admit" && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId!, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    while (true) {
      if (state.phase === "admit") {
        try { context.budget.allocateArrayLength(spreadValues.length + 1); }
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
          await suspendBudgetFailure(error, node, context);
        }
        spreadValues.push(state.current);
        delete state.current;
        delete state.phase;
      }
      const next = state.iteration === undefined ? await iterator.next() : state.iteration as unknown as IteratorResult<SandboxValue>;
      if (typeof next !== "object" || next === null) {
        throw new TypeError("Iterator result must be an object.");
      }

      state.iteration = next as unknown as SandboxValue;
      const read = async (property: "done" | "value"): Promise<{value: SandboxValue}> => {
        state.read = property;
        if (restoredCall?.getter && iterator.invokeOperation !== undefined) {
          const call = restoredCall;
          if (!isSandboxClosure(call.callee) || !Array.isArray(call.args)) throw new TypeError("Invalid iterator getter invocation.");
          const value = await iterator.invokeOperation(call.callee, call.thisValue, call.args, true, call.proxyTarget);
          return {value: call.proxyTarget === undefined ? value : await finishProxyGet(call.proxyTarget, property, value, context.budget, createCoercionContext(context))};
        }
        return readIteratorResult(iterator, next, property, iterator.invokeOperation === undefined ? undefined
          : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true),
          iterator.invokeOperation === undefined ? undefined : (callee, args, receiver) => iterator.invokeOperation!(callee, receiver, args, true, args[0]));
      };
      if (state.read !== "value" && (await read("done")).value) break;
      state.current = (await read("value")).value;
      delete state.iteration;
      delete state.read;
      state.phase = "admit";
    }

    return {
      ok: true,
      value: spreadValues
    };
  } finally {
    release();
    delete iterator.invokeOperation;
  }
}

async function copyObjectProperties(
  node: SpreadElement | RestElement,
  source: SandboxValue,
  target: SandboxObject,
  excludedKeys: ReadonlySet<PropertyKey> | undefined,
  context: EvaluationContext
): Promise<void> {
  const restored = context.generatorResume === undefined || node.nodeId === undefined
    ? undefined : context.restoredGeneratorExpressionStates?.get(node.nodeId);
  if (restored !== undefined && restored.kind !== "object-spread" && restored.kind !== "object-rest")
    throw new TypeError("Invalid object copy continuation.");
  if (source === null || source === undefined) return;
  const state: Extract<GeneratorExpressionState, {kind: "object-spread" | "object-rest"}> = restored === undefined
    ? {...(node.type === "RestElement" ? {kind: "object-rest", target} as const : {kind: "object-spread"} as const),
      value: source, keys: [], index: 0, phase: "keys"} : {...restored};
  if (context.generatorYield !== undefined && node.nodeId !== undefined) context = {...context,
    generatorExpressionStates: new Map([...(context.generatorExpressionStates ?? []), [node.nodeId, state]])};
  const callContext = {...createCoercionContext(context),
    ...(context.checkpointRoot === undefined ? {} : createNativeCallContext(node, state, context, context.callStack))};
  const host = isGuestHostObject(source);
  const proxy = typeof source === "object" && guestProxyStates.has(source);
  const release = retainValues(context.budget, () => [target, state.value, state.keys, state.property]);
  try {
    if (state.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
        context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
      context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
        context.generatorExpressionStates, context.statementCompletions);
      const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
      context.generatorResume.completed = true;
      if (completion.type === "throw") throw completion.value;
    }
    if (state.phase === "keys") {
      state.keys = host ? [...getHostObjectKeys(source), ...getHostObjectSymbolKeys(source)]
        : proxy ? await sandboxOwnKeys(source, context.budget, callContext,
          (state.property ??= {phase: "init"}) as unknown as PropertyOperationState)
        : [...Object.getOwnPropertyNames(reflectionProperties(source)), ...ownSandboxSymbolKeys(source)];
      delete state.property;
      state.phase = "admit";
    }
    const keys = state.keys as Array<string | symbol>;
    if (state.phase === "admit") {
      try { context.budget.allocateArrayLength(keys.length); }
      catch (error) {
        if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
        throw error;
      }
      state.phase = "step";
    }
    for (; state.index < keys.length; state.index++) {
      const key = keys[state.index]!;
      if (state.phase === "step") {
        context.budget.visitNode();
        state.phase = "descriptor";
      }
      if (excludedKeys?.has(key)) {state.phase = "step"; continue;}
      if (state.phase === "descriptor") {
        const enumerable = host ? hasHostObjectMember(source, key, true) : proxy
          ? (await sandboxGetOwnPropertyDescriptor(source, key, context.budget, callContext,
            (state.property ??= {phase: "init"}) as unknown as PropertyOperationState))?.enumerable
          : hasOwnSandboxProperty(source, key, true);
        delete state.property;
        if (!enumerable) {state.phase = "step"; continue;}
        state.phase = "get";
      }
      const entry = host ? getHostObjectMember(source, key)
        : await callContext.getProperty!(source, key, context.sourceReference,
          (state.property ??= {phase: "init"}) as unknown as PropertyOperationState);
      delete state.property;
      defineSandboxProperty(target, key, entry);
      state.phase = "step";
    }
    return;
  } catch (error) {
    await suspendBudgetFailure(error, node, context);
    throw error;
  } finally {
    release();
  }
}

function defineSandboxProperty(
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

function wrapHostResult(
  result: InterpreterValue | Promise<InterpreterValue> | PromiseLike<InterpreterValue>,
  stack: readonly string[],
  sandbox: boolean,
  errorBudget?: Budget
): InterpreterValue | Promise<InterpreterValue> {
  if (!isPromiseLikeResult(result)) {
    return result;
  }

  return Promise.resolve(result).then(
    (value) => value,
    (reason) =>
      Promise.reject(
        isInterpreterError(reason) || reason instanceof SandboxError || isCapturedException(reason)
          ? reason
          : captureException(reason, stack, sandbox, errorBudget)
      )
  );
}

function captureException(error: unknown, stack: readonly string[], sandbox: boolean, errorBudget?: Budget) {
  return isCapturedException(error) ? error : createCapturedException(
    errorBudget === undefined ? error : coerceThrownValue(error, errorBudget, stack, undefined, sandbox), stack, sandbox
  );
}

function isPromiseLikeResult(
  value: InterpreterValue | Promise<InterpreterValue> | PromiseLike<InterpreterValue>
): value is PromiseLike<InterpreterValue> {
  return typeof value === "object" && value !== null && "then" in value;
}
