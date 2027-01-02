import {isFatalHostError} from "./host-call.js";
import {importGroupContext, promiseImportGroups} from "./import-group.js";
import {executionAwait, executionCheckpoint, type GeneratorChannelResult} from "./generator.js";
import {promiseResolvingFunctions} from "./promise-resolvers.js";
import { promiseStates } from "./promise-state.js";
import { generatorExecutionContexts, getGeneratorOrigin } from "./closure-origin.js";
import { createCoercionContext } from "./interpreter.js";
import { hasPromiseCancellation } from "./cancel.js";
import { isFatalSandboxError, type Budget } from "./budget.js";
import { createThrowCompletion } from "./exceptions.js";
import { SandboxJobQueue, captureJobContext, runAsyncPrefix, runPromiseJob } from "./jobs.js";
import { attachPendingPromiseReaction, createPendingPromiseCapability, pendingPromiseFulfillers, pendingPromiseRejectors, requiresPromiseResolution } from "./promise.js";
import { onFatalPromiseRejection, withFatalPromiseCleanup } from "./promise-tracker.js";
import { linkPromiseAggregateProducer, thenableContinuations } from "./promise-continuations.js";
import { promiseReplayContext } from "./promise-replay.js";
import { retainValues } from "./resources.js";
import { createSandboxClosure, isSandboxPromise, type SandboxCallContext, type SandboxClosure, type SandboxGenerator, type SandboxPromise, type SandboxValue } from "./values.js";

export type AsyncFunctionDriver = {
  generator?: SandboxGenerator;
  capability: {promise: SandboxPromise; resolve: SandboxClosure; reject: SandboxClosure};
  phase: "running" | "waiting" | "done";
  generation: number;
};
export const asyncFunctionResultOwners = new WeakMap<SandboxPromise, AsyncFunctionDriver>();
export const asyncFunctionDrivers = new WeakMap<object, AsyncFunctionDriver>();
export const asyncFunctionHandlers = new WeakMap<SandboxClosure, {driver: AsyncFunctionDriver; action: "fulfilled" | "rejected"; generation: number}>();
export const asyncFunctionSuspensionNotifications = new WeakMap<AsyncFunctionDriver, (checkpoint?: boolean) => void>();
const asyncFunctionSignals = new WeakMap<AsyncFunctionDriver, AbortSignal>();
const abortReleases = new WeakMap<AsyncFunctionDriver, () => void>();

export function bindAsyncFunctionSignal(driver: AsyncFunctionDriver, signal: AbortSignal | undefined, budget: Budget, context?: SandboxCallContext, awaited?: SandboxPromise): void {
  abortReleases.get(driver)?.();
  if (signal === undefined) asyncFunctionSignals.delete(driver);
  else asyncFunctionSignals.set(driver, signal);
  if (driver.phase !== "waiting") return;
  const generation = driver.generation;
  let notify!: (reason: unknown) => void;
  const aborted = new Promise<unknown>(resolve => {notify = resolve;});
  let active = true;
  const abort = () => {
    const reason = signal?.reason ?? new DOMException("The operation was aborted.", "AbortError");
    queueMicrotask(() => notify(reason));
  };
  const release = () => {
    active = false;
    signal?.removeEventListener("abort", abort);
    detachFatal?.();
    if (abortReleases.get(driver) === release) abortReleases.delete(driver);
  };
  abortReleases.set(driver, release);
  signal?.addEventListener("abort", abort, {once: true});
  const detachFatal = onFatalPromiseRejection(notify);
  // Register in the current job context; the external abort callback only
  // settles this notification and never executes guest code itself.
  void aborted.then(reason => runPromiseJob(async () => {
    if (!active || driver.phase !== "waiting" || driver.generation !== generation) return;
    if (!(isFatalSandboxError(reason) || isFatalHostError(reason)) && awaited !== undefined && signal !== undefined && hasPromiseCancellation(awaited, signal)) return;
    const status = awaited === undefined ? undefined : promiseStates.get(awaited)?.status;
    if (!(isFatalSandboxError(reason) || isFatalHostError(reason)) && (status === "fulfilled" || status === "rejected")) return;
    if ((isFatalSandboxError(reason) || isFatalHostError(reason))) {
      if (isFatalSandboxError(reason) && reason.code === "budgetExceeded") {
        // Another job can exhaust the shared budget while this frame is awaiting.
        // Save its waiting continuation before throwing the failure into cleanup.
        SandboxJobQueue.requestFailureCheckpoint();
        await SandboxJobQueue.checkpoint();
      }
      release();
      driver.generation++;
      driver.phase = "running";
      await withFatalPromiseCleanup(() => advanceAsyncFunction(driver, "rejected", reason, budget, context));
      return;
    }
    const handler = createAsyncFunctionHandler(driver, "rejected", generation, budget, context);
    await handler.call([createThrowCompletion(reason, budget, context?.stack ?? []).value], context);
  })).catch(error => {
    release();
    driver.phase = "done";
    if (driver.generator !== undefined) driver.generator.state = "done";
    const reject = pendingPromiseRejectors.get(driver.capability.promise);
    if (reject === undefined) throw new TypeError("Missing async function rejection capability.");
    reject(error);
  });
  if (signal?.aborted) abort();
}

export function startAsyncFunction(initialize: (onSuspend: () => void, driver: AsyncFunctionDriver) => Promise<{generator: SandboxGenerator; firstStep?: {result: GeneratorChannelResult} | {error: unknown}}>, budget: Budget, context?: SandboxCallContext, signal?: AbortSignal, onWaiting?: (checkpoint?: boolean) => void, trackReplay = true): SandboxPromise {
  let completePrefix!: () => void;
  let failPrefix!: (reason: unknown) => void;
  const prefix = new Promise<void>((resolve, reject) => {completePrefix = resolve; failPrefix = reject;});
  void prefix.catch(() => undefined);
  const createCapability = () => createPendingPromiseCapability(budget, context, prefix);
  const capability = trackReplay ? createCapability() : promiseReplayContext.exit(createCapability);
  const driver: AsyncFunctionDriver = {capability: {promise: capability.promise, resolve: capability.resolve, reject: capability.reject}, phase: "running", generation: 0};
  asyncFunctionDrivers.set(driver, driver);
  asyncFunctionResultOwners.set(capability.promise, driver);
  if (onWaiting !== undefined) asyncFunctionSuspensionNotifications.set(driver, onWaiting);
  // The native continuation owns this frame through every suspended tail.
  // Keep that ownership visible to graph accounting until it settles/disposes.
  const releaseDriver = retainValues(budget, () => [driver]);
  const release = () => {
    releaseDriver();
    if (driver.generator === undefined || getGeneratorOrigin(driver.generator)?.executionRoot === undefined)
      asyncFunctionResultOwners.delete(capability.promise);
  };
  void capability.promise.promise.then(release, release);
  bindAsyncFunctionSignal(driver, signal, budget, context);
  void runAsyncPrefix(async () => {
    try {
      const {generator, firstStep} = await initialize(completePrefix, driver);
      driver.generator = generator;
      if (firstStep !== undefined && "error" in firstStep) throw firstStep.error;
      await advanceAsyncFunction(driver, "fulfilled", undefined, budget, context, firstStep?.result);
    } catch (error) {
      driver.phase = "done";
      if (driver.generator !== undefined) driver.generator.state = "done";
      if ((isFatalSandboxError(error) || isFatalHostError(error)) || (driver.generator !== undefined && getGeneratorOrigin(driver.generator)?.executionRoot !== undefined)) throw error;
      await capability.reject.call([createThrowCompletion(error, budget, context?.stack ?? []).value], context);
    }
  }).then(completePrefix, error => {capability.rejectNative(error); failPrefix(error);});
  return capability.promise;
}

export function createAsyncFunctionHandler(driver: AsyncFunctionDriver, action: "fulfilled" | "rejected", generation: number, budget: Budget, context?: SandboxCallContext): SandboxClosure {
  const handler = createSandboxClosure({guest: true, sandbox: true, name: "", length: 1,
    retainedValues: () => [driver],
    call: async ([value]) => {
      if (driver.phase !== "waiting" || driver.generation !== generation) return undefined;
      abortReleases.get(driver)?.();
      driver.generation++;
      driver.phase = "running";
      if (driver.generator?.state === "done") {
        driver.phase = "done";
        const settle = (action === "fulfilled" ? pendingPromiseFulfillers : pendingPromiseRejectors).get(driver.capability.promise);
        if (settle === undefined) throw new TypeError("Missing async function settlement capability.");
        settle(value);
        return undefined;
      }
      await importGroupContext.run(promiseImportGroups.get(driver.capability.promise), () => advanceAsyncFunction(driver, action, value, budget, context));
      return undefined;
    }
  });
  asyncFunctionHandlers.set(handler, {driver, action, generation});
  return handler;
}

async function advanceAsyncFunction(driver: AsyncFunctionDriver, action: "fulfilled" | "rejected", value: unknown, budget: Budget, context?: SandboxCallContext, firstStep?: GeneratorChannelResult): Promise<void> {
  const release = retainValues(budget, () => [driver]);
  try {
    const generator = driver.generator;
    if (generator === undefined) throw new TypeError("Missing async function frame.");
    if (context === undefined) {
      const execution = generatorExecutionContexts.get(generator);
      if (execution !== undefined) {
        budget = execution.budget.forExecution(budget);
        context = createCoercionContext(execution);
      }
    }
    const withJob = context?.execution?.withJob ?? captureJobContext();
    let result: GeneratorChannelResult;
    const origin = getGeneratorOrigin(generator);
    let record = origin === undefined;
    if (origin !== undefined) {delete origin.checkpoint; delete origin.joinedAwait;}
    for (;;) {
      generator.state = "running";
      result = firstStep ?? await generator.channel[action === "fulfilled" ? "next" : "throw"](value, record);
      firstStep = undefined;
      if (result.done || result.yieldedResult !== executionCheckpoint) break;
      if (origin === undefined) throw new TypeError("Missing execution checkpoint owner.");
      generator.state = "suspended";
      driver.phase = "waiting";
      origin.checkpoint = true;
      action = "fulfilled";
      value = undefined;
      try {
        const checkpoint = withJob(() => {
          asyncFunctionSuspensionNotifications.get(driver)?.(true);
          if (asyncFunctionSignals.get(driver)?.aborted) SandboxJobQueue.requestFailureCheckpoint();
          if (SandboxJobQueue.pauseRequested) return SandboxJobQueue.checkpoint();
        });
        if (checkpoint !== undefined) await checkpoint;
      } catch (error) {
        if ((isFatalSandboxError(error) || isFatalHostError(error))) throw error;
        action = "rejected";
        value = createThrowCompletion(error, budget, context?.stack ?? []).value;
      } finally {delete origin.checkpoint;}
      driver.phase = "running";
      record = false;
    }
    if (!result.done && result.yieldedResult === executionAwait && origin !== undefined) origin.joinedAwait = result.value as SandboxPromise;
    const returnPrepared = result.done && origin?.returnResolution !== undefined;
    const returnValuePrepared = returnPrepared && "value" in origin!.returnResolution!;
    if (returnPrepared) {
      delete origin!.returnResolution;
      if (isSandboxPromise(result.value)) {
        const thenable = thenableContinuations.get(result.value);
        if (thenable !== undefined) thenable.resolutionTarget = driver.capability.promise;
      }
    }
    if (result.done) {
      generator.state = "done";
      if (returnValuePrepared || getGeneratorOrigin(generator)?.executionRoot !== undefined) {
        driver.phase = "done";
        promiseResolvingFunctions.get(driver.capability.resolve)!.settled = true;
        pendingPromiseFulfillers.get(driver.capability.promise)!(result.value as SandboxValue);
        return;
      }
      if (!requiresPromiseResolution(result.value as SandboxValue, budget)) {
        driver.phase = "done";
        await driver.capability.resolve.call([result.value as SandboxValue], context);
        return;
      }
    } else {
      generator.state = "suspended";
    }
    const prepared = result.value as SandboxValue;
    let awaited: SandboxPromise;
    if ((!result.done || returnPrepared) && isSandboxPromise(prepared)) awaited = prepared;
    else {
      const wrapper = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
      await wrapper.resolve.call([prepared], context);
      awaited = wrapper.promise;
    }
    const suspend = () => {
      driver.phase = "waiting";
      driver.generation++;
      bindAsyncFunctionSignal(driver, asyncFunctionSignals.get(driver), budget, context, awaited);
      const reaction = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
      attachPendingPromiseReaction(awaited, reaction,
        createAsyncFunctionHandler(driver, "fulfilled", driver.generation, budget, context),
        createAsyncFunctionHandler(driver, "rejected", driver.generation, budget, context), budget, context);
      linkPromiseAggregateProducer(reaction.promise, driver.capability.promise);
      if (driver.generation === 1) asyncFunctionSuspensionNotifications.get(driver)?.();
    };
    if (result.fatalCleanup) withFatalPromiseCleanup(suspend);
    else suspend();

  } catch (error) {
    abortReleases.get(driver)?.();
    driver.phase = "done";
    if (driver.generator !== undefined) driver.generator.state = "done";
    if ((isFatalSandboxError(error) || isFatalHostError(error)) || (driver.generator !== undefined && getGeneratorOrigin(driver.generator)?.executionRoot !== undefined)) throw error;
    await driver.capability.reject.call([createThrowCompletion(error, budget, context?.stack ?? []).value], context);
  } finally {release();}
}
