import {isFatalHostError} from "./host-call.js";
import { isFatalSandboxError, type Budget } from "./budget.js";
import { registerFunctionRealm } from "./function-realm.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { createSubsetErrorValue, createThrowCompletion } from "./exceptions.js";
import { attachPendingPromiseReaction, createPendingPromiseCapability } from "./promise.js";
import { linkPromiseAggregateProducer } from "./promise-continuations.js";
import { retainValues } from "./resources.js";
import { reflectionMethods, type ReflectionFrame } from "./reflection-frame.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxPromise, type SandboxValue } from "./values.js";

export type AsyncDisposableResource = {
  method: SandboxClosure | undefined;
  receiver: SandboxValue;
  args: SandboxValue[];
  syncFallback: boolean;
  synchronous?: boolean;
};
export type AsyncDisposableStackState = {disposed: boolean; resources: AsyncDisposableResource[]};
export type AsyncCleanupState = {
  resources: AsyncDisposableResource[];
  capability: {promise: SandboxPromise; resolve: SandboxClosure; reject: SandboxClosure};
  phase: "running" | "waiting" | "done";
  failed: boolean;
  failure: SandboxValue;
  needsAwait: boolean;
  hasAwaited: boolean;
  generation: number;
  current?: AsyncDisposableResource;
  preparation?: {method: SandboxClosure; value: SandboxValue};
  frame?: ReflectionFrame;
  checkpoint?: true;
};
export const asyncDisposableStackStates = new WeakMap<object, AsyncDisposableStackState>();
export const asyncCleanupStates = new WeakMap<object, AsyncCleanupState>();
export const asyncCleanupHandlers = new WeakMap<SandboxClosure, {cleanup: AsyncCleanupState; action: "fulfilled" | "rejected"; generation: number}>();

export function createAsyncCleanupHandler(cleanup: AsyncCleanupState, action: "fulfilled" | "rejected", budget: Budget, context?: SandboxCallContext, generation = cleanup.generation): SandboxClosure {
  const handler = createSandboxClosure({
    guest: true, sandbox: true, name: "", length: 1,
    retainedValues: () => [cleanup],
    call: async ([value], invocation) => {
      const callContext = invocation ?? context;
      const frame = callContext?.reflectionFrame?.operation === "AsyncCleanup" ? callContext.reflectionFrame : undefined;
      const executionBudget = budget.forExecution(callContext?.execution?.budget ?? budget);
      if (frame?.state !== cleanup) {
        if (cleanup.phase !== "waiting" || cleanup.generation !== generation) return undefined;
        delete cleanup.preparation;
        cleanup.phase = "running";
        if (action === "rejected") recordCleanupFailure(cleanup, value, executionBudget, callContext);
      }
      if (frame !== undefined) {frame.state = cleanup; cleanup.frame = frame;}
      try {await advanceAsyncCleanup(cleanup, executionBudget, callContext);}
      finally {if (cleanup.frame === frame && !cleanup.checkpoint) delete cleanup.frame;}
      return undefined;
    }
  });
  registerFunctionRealm(handler, budget);
  asyncCleanupHandlers.set(handler, {cleanup, action, generation});
  reflectionMethods.set(handler, "AsyncCleanup");
  return handler;
}

export async function advanceAsyncCleanup(cleanup: AsyncCleanupState, budget: Budget, context?: SandboxCallContext): Promise<void> {
  const release = retainValues(budget, () => [cleanup]);
  delete cleanup.checkpoint;
  try {
    if (cleanup.preparation !== undefined) {await wait(cleanup.preparation.value, false); return;}
    while ((cleanup.current ??= cleanup.resources.pop()) !== undefined) {
      const current = cleanup.current;
      if (context?.reflectionFrame?.call === undefined) budget.visitNode();
      if (current.synchronous && cleanup.needsAwait && !cleanup.hasAwaited) {
        cleanup.resources.push(current);
        delete cleanup.current;
        cleanup.needsAwait = false;
        await wait(undefined, false);
        return;
      }
      if (current.method === undefined) {cleanup.needsAwait = true; delete cleanup.current; continue;}
      let result: SandboxValue;
      try {
        result = await invokeBuiltinClosure(current.method, current.args, budget, context, current.receiver);
        delete cleanup.current;
      } catch (error) {
        if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
        delete cleanup.current;
        const value = createThrowCompletion(error, budget, context?.stack ?? []).value;
        if (current.syncFallback && !current.synchronous) {await wait(value, true); return;}
        recordCleanupFailure(cleanup, value, budget, context);
        continue;
      }
      if (current.synchronous) continue;
      await wait(current.syncFallback ? undefined : result, false);
      return;
    }
    delete cleanup.current;
    if (cleanup.needsAwait && !cleanup.hasAwaited) {await wait(undefined, false); return;}
    cleanup.phase = "done";
    await (cleanup.failed ? cleanup.capability.reject : cleanup.capability.resolve).call([cleanup.failure], context);
  } catch (error) {
    if (isFatalSandboxError(error) || isFatalHostError(error)) {
      if (isFatalSandboxError(error) && error.budget === "steps" && cleanup.frame !== undefined) cleanup.checkpoint = true;
      throw error;
    }
    cleanup.phase = "done";
    await cleanup.capability.reject.call([createThrowCompletion(error, budget, context?.stack ?? []).value], context);
  } finally {release();}

  async function wait(value: SandboxValue, rejected: boolean): Promise<void> {
    if (cleanup.preparation === undefined) {
      const awaited = createPendingPromiseCapability(budget, context);
      const reaction = createPendingPromiseCapability(budget, context);
      cleanup.phase = "waiting";
      cleanup.generation++;
      cleanup.hasAwaited = true;
      attachPendingPromiseReaction(awaited.promise, reaction,
        createAsyncCleanupHandler(cleanup, "fulfilled", budget, context),
        createAsyncCleanupHandler(cleanup, "rejected", budget, context), budget, context);
      linkPromiseAggregateProducer(reaction.promise, cleanup.capability.promise);
      cleanup.preparation = {method: rejected ? awaited.reject : awaited.resolve, value};
    }
    const preparation = cleanup.preparation;
    await invokeBuiltinClosure(preparation.method, [preparation.value], budget, context, undefined);
    if (cleanup.preparation === preparation) delete cleanup.preparation;
  }
}

function recordCleanupFailure(cleanup: AsyncCleanupState, value: SandboxValue, budget: Budget, context?: SandboxCallContext): void {
  if (cleanup.failed) {
    const combined = createSubsetErrorValue("SuppressedError", undefined, context?.stack ?? [], budget);
    Object.defineProperties(combined, {
      error: {value, writable: true, configurable: true},
      suppressed: {value: cleanup.failure, writable: true, configurable: true}
    });
    cleanup.failure = combined;
  } else {cleanup.failed = true; cleanup.failure = value;}
}
