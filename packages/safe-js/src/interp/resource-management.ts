import { readPropertyDescriptor } from "./accessors.js";
import type { ParseResult } from "../parse.js";
import { suspendAsyncFunctionValue, type AsyncEvaluationContext } from "./async.js";
import { advanceAsyncCleanup, asyncCleanupStates, type AsyncCleanupState, type AsyncDisposableResource } from "./async-disposable-stack.js";
import { isFatalSandboxError, type Budget } from "./budget.js";
import { awaitSandboxValue } from "./cancel.js";
import { createDataCheckpoint } from "./data-checkpoint.js";
import { createThrowCompletion, type CompletionResult, type EvaluationResult } from "./exceptions.js";
import { HostCallResumabilityError } from "./host-call.js";
import { suspendJob } from "./jobs.js";
import { getSandboxPropertyDescriptor } from "./object-model.js";
import { createPendingPromiseCapability } from "./promise.js";
import { observeSandboxPromise } from "./promise-tracker.js";
import { createCoercionContext, createNativeCallContext, suspendBudgetFailure } from "./interpreter.js";
import { executionCheckpoint } from "./generator.js";
import { createReflectionFrame, reflectionFrames, type ReflectionFrame } from "./reflection-frame.js";
import { retainValues } from "./resources.js";
import type { PropertyOperationState } from "./property-operation-state.js";
import type { Scope } from "./scope.js";
import { wellKnownSymbols } from "./symbols.js";
import { isSandboxClosure, type SandboxCallContext, type SandboxValue } from "./values.js";

export type ResourceScopeState = {
  resources: AsyncDisposableResource[];
  cleanup?: AsyncCleanupState;
  awaitFrame?: ReflectionFrame;
  completion?: Omit<CompletionResult, "stackFrames" | "tailCall"> & {stackFrames?: string[]};
};

export function resourceSuspension(context: AsyncEvaluationContext, node: ParseResult): {
  awaitResource?: (value: SandboxValue) => Promise<SandboxValue>; resumeResource?: boolean;
  disposeResources: (cleanup: AsyncCleanupState) => Promise<void>;
} {
  return {
    ...(context.asyncFunction || context.asyncGeneratorFrame !== undefined ? {
      awaitResource: async (value: SandboxValue) => {
        const state = context.scope.resourceState!;
        if (state.awaitFrame === undefined && context.generatorResume !== undefined && !context.generatorResume.checkpoint &&
            !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId)
          return suspendAsyncFunctionValue(undefined, node, context);
        const frame = state.awaitFrame ??= createReflectionFrame("Promise.resolve");
        try {
          if (frame.call === undefined && context.generatorResume?.checkpoint && !context.generatorResume.completed &&
              context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
            context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
              context.generatorExpressionStates, context.statementCompletions);
            const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
            context.generatorResume.completed = true;
            if (completion.type === "throw") throw completion.value;
          }
          return await suspendAsyncFunctionValue(value, node, context, undefined, {...createCoercionContext(context), reflectionFrame: frame,
            ...createNativeCallContext(node, frame, context, context.callStack)});
        } catch (error) {
          if (!(isFatalSandboxError(error) && error.budget === "steps")) delete state.awaitFrame;
          await suspendBudgetFailure(error, node, context); throw error;
        }
      },
      resumeResource: (context.generatorResume?.checkpoint !== true || context.scope.resourceState?.awaitFrame !== undefined) &&
        context.generatorResume?.completed !== true && context.generatorResume?.yieldNodeId === node.nodeId
    } : {}),
    disposeResources: async cleanup => {
      const frame = cleanup.frame ?? createReflectionFrame("Scope.dispose");
      frame.state = cleanup;
      cleanup.frame = frame;
      try {
        if (cleanup.checkpoint && frame.call === undefined && context.generatorResume?.checkpoint &&
            !context.generatorResume.completed && context.generatorResume.yieldNodeId === node.nodeId && context.generatorYield !== undefined) {
          context.captureGeneratorScope?.(context.scope, context.generatorBlockScopes, context.finallyCompletions,
            context.generatorExpressionStates, context.statementCompletions);
          const completion = await context.generatorYield(undefined, node.nodeId, executionCheckpoint);
          context.generatorResume.completed = true;
          if (completion.type === "throw") throw completion.value;
        }
        await advanceAsyncCleanup(cleanup, context.budget, {...createCoercionContext(context), reflectionFrame: frame,
          ...createNativeCallContext(node, frame, context, context.callStack)});
      } catch (error) {await suspendBudgetFailure(error, node, context);}
      finally {if (cleanup.frame === frame && !cleanup.checkpoint) delete cleanup.frame;}
    }
  };
}

export function assertResourceScopeState(value: unknown): asserts value is ResourceScopeState {
  const state = dataRecord(value, ["resources"], ["cleanup", "completion", "awaitFrame"]);
  if (state.awaitFrame !== undefined && (state.cleanup === undefined || !reflectionFrames.has(state.awaitFrame as object) ||
      (state.awaitFrame as ReflectionFrame).operation !== "Promise.resolve")) throw new TypeError("Invalid resource await frame.");
  if (!Array.isArray(state.resources)) throw new TypeError("Invalid scope resources.");
  for (const entry of state.resources) {
    const resource = dataRecord(entry, ["method", "receiver", "args", "syncFallback"], ["synchronous"]);
    if (!Array.isArray(resource.args) || resource.args.length !== 0 || typeof resource.syncFallback !== "boolean" ||
        (resource.synchronous !== undefined && (resource.synchronous !== true || resource.syncFallback)))
      throw new TypeError("Invalid scope resource record.");
    if (resource.method === undefined) {
      if (resource.receiver !== undefined || resource.syncFallback || resource.synchronous) throw new TypeError("Invalid nullish scope resource.");
    } else if (!isSandboxClosure(resource.method)) throw new TypeError("Invalid scope disposer.");
  }
  if (state.cleanup !== undefined) {
    if (state.resources.length !== 0 || typeof state.cleanup !== "object" || state.cleanup === null ||
        asyncCleanupStates.get(state.cleanup) !== state.cleanup) throw new TypeError("Invalid scope cleanup ownership.");
    const completion = dataRecord(state.completion, ["kind", "hasValue", "value"], ["span", "stackFrames", "label", "node"]);
    if (!["normal", "return", "throw", "break", "continue"].includes(String(completion.kind)) || typeof completion.hasValue !== "boolean")
      throw new TypeError("Invalid scope cleanup completion.");
  } else if (state.completion !== undefined) throw new TypeError("Unowned scope completion.");
}

function dataRecord(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Invalid scope resource state.");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (required.some(key => descriptors[key] === undefined) || Reflect.ownKeys(descriptors).some(key =>
    typeof key !== "string" || (!required.includes(key) && !optional.includes(key)) || !("value" in descriptors[key]!)))
    throw new TypeError("Invalid scope resource fields.");
  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
}

export async function registerScopeResource(scope: Scope, value: SandboxValue, hint: "sync" | "async", budget: Budget, context?: SandboxCallContext, progress: {phase?: "sync" | "async"; property?: SandboxValue} = {}): Promise<void> {
  if (hint === "sync" && (value === null || value === undefined)) return;
  const state = scope.resourceState ??= {resources: []};
  if (value === null || value === undefined) {
    state.resources.push({method: undefined, receiver: undefined, args: [], syncFallback: false});
    createDataCheckpoint(budget, context)(state, 0, true);
    return;
  }
  if (typeof value !== "object") throw new TypeError("Disposable resource must be an object.");
  const read = async (key: symbol): Promise<SandboxValue> => {
    if (context?.getProperty !== undefined) {
      const result = await context.getProperty(value, key, context.sourceReference,
        (progress.property ??= {phase: "init"}) as PropertyOperationState);
      delete progress.property;
      return result;
    }
    const descriptor = getSandboxPropertyDescriptor(value, key, budget);
    return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
  };
  progress.phase ??= hint;
  let method = await read(progress.phase === "async" ? wellKnownSymbols.asyncDispose : wellKnownSymbols.dispose);
  let syncFallback = hint === "async" && progress.phase === "sync";
  if (progress.phase === "async" && (method === undefined || method === null)) {
    progress.phase = "sync";
    method = await read(wellKnownSymbols.dispose);
    syncFallback = true;
  }
  if (!isSandboxClosure(method)) throw new TypeError("Disposer must be callable.");
  state.resources.push({method, receiver: value, args: [], syncFallback, ...(hint === "sync" ? {synchronous: true} : {})});
  createDataCheckpoint(budget, context)(state, 0, true);
}

export async function evaluateResourceScope<TError>(scope: Scope, budget: Budget, context: (SandboxCallContext & {onSuspend?: () => void; signal?: AbortSignal; awaitResource?: (value: SandboxValue) => Promise<SandboxValue>; resumeResource?: boolean; disposeResources?: (cleanup: AsyncCleanupState) => Promise<void>}) | undefined,
  body: () => Promise<EvaluationResult<TError>>): Promise<EvaluationResult<TError>> {
  let completion: EvaluationResult<TError>;
  try {
    completion = scope.resourceState?.completion ?? await body();
  } catch (error) {
    if (scope.resourceState === undefined || isFatalSandboxError(error) || error instanceof HostCallResumabilityError) throw error;
    completion = createThrowCompletion(error, budget, context?.stack ?? []);
  }
  const state = scope.resourceState;
  if (state === undefined || (state.resources.length === 0 && state.cleanup === undefined)) return completion;
  if (completion.kind === "error") return completion;
  if (completion.tailCall !== undefined) throw new TypeError("Tail call with pending resource cleanup.");
  const {tailCall: ignoredTailCall, ...savedCompletion} = completion;
  state.completion = {...savedCompletion, ...(completion.stackFrames === undefined ? {stackFrames: undefined} : {stackFrames: [...completion.stackFrames]})};
  const release = retainValues(budget, () => [state]);
  try {
    if (state.cleanup === undefined) {
      const capability = createPendingPromiseCapability(budget, context);
      const cleanup: AsyncCleanupState = {resources: state.resources,
        capability: {promise: capability.promise, resolve: capability.resolve, reject: capability.reject},
        phase: "running", failed: completion.kind === "throw", failure: completion.kind === "throw" ? completion.value : undefined,
        needsAwait: false, hasAwaited: false, generation: 0};
      state.resources = [];
      state.cleanup = cleanup;
      asyncCleanupStates.set(cleanup, cleanup);
    }
    const cleanup = state.cleanup;
    if (cleanup.phase === "running" || cleanup.preparation !== undefined) {
      if (context?.disposeResources !== undefined) await context.disposeResources(cleanup);
      else await advanceAsyncCleanup(cleanup, budget, context);
    }
    try {
      if (context?.awaitResource !== undefined) {
        if (cleanup.phase !== "done" || context.resumeResource) await context.awaitResource(cleanup.capability.promise);
        else observeSandboxPromise(cleanup.capability.promise, true);
      } else if (cleanup.phase === "done") observeSandboxPromise(cleanup.capability.promise, true);
      else {
        const settled = awaitSandboxValue(cleanup.capability.promise, context?.signal, budget, context);
        context?.onSuspend?.(); await suspendJob(settled);
      }
    } catch (error) {
      if (cleanup.phase !== "done" || isFatalSandboxError(error) || error instanceof HostCallResumabilityError) throw error;
    }
    return cleanup.failed ? {kind: "throw", hasValue: true, value: cleanup.failure} : completion;
  } finally {
    if (state.cleanup?.phase === "done") scope.resourceState = undefined;
    release();
  }
}
