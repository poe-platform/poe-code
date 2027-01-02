import {isFatalHostError} from "./host-call.js";
import { isFatalSandboxError, type Budget } from "./budget.js";
import {invokeBuiltinClosure} from "./builtin-call.js";
import {createReflectionFrame, reflectionMethods, type ReflectionFrame} from "./reflection-frame.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import { getGeneratorOrigin } from "./closure-origin.js";
import { createOrdinaryObject, getSandboxPrototype } from "./object-model.js";
import { createThrowCompletion } from "./exceptions.js";
import { SandboxJobQueue, captureJobContext, runAsyncPrefix, runPromiseJob } from "./jobs.js";
import { executionAwait, executionCheckpoint, type GeneratorChannelResult } from "./generator.js";
import { attachPendingPromiseReaction, createPendingPromiseCapability, pendingPromiseRejectors, prepareAwaitedPromise } from "./promise.js";
import { linkPromiseAggregateProducer } from "./promise-continuations.js";
import { promiseReplayContext } from "./promise-replay.js";
import { onFatalPromiseRejection, withFatalPromiseCleanup } from "./promise-tracker.js";
import { retainValues } from "./resources.js";
import { allocateProducedSandboxValue, createSandboxClosure, isSandboxPromise, type SandboxCallContext, type SandboxClosure, type SandboxGenerator, type SandboxPromise, type SandboxValue } from "./values.js";

export type AsyncGeneratorRequest = {
  resultPrototype?: SandboxValue & (object | null);
  method: "next" | "return" | "throw";
  value: SandboxValue;
  capability: {promise: SandboxPromise; resolve: SandboxClosure; reject: SandboxClosure};
};
export type AsyncGeneratorDriver = {
  generator: SandboxGenerator;
  requests: AsyncGeneratorRequest[];
  phase: "idle" | "running" | "waiting";
  suspension: "await" | "yield";
  awaitKind: "body" | "return";
  generation: number;
  settlement?: SandboxValue;
  settling?: AsyncGeneratorRequest;
  frame?: ReflectionFrame;
  preparation?: {value: SandboxValue; state: {promise?: SandboxPromise; resolve?: SandboxClosure; reject?: SandboxClosure}; property: PropertyOperationState};
};
export const asyncGeneratorDrivers = new WeakMap<object, AsyncGeneratorDriver>();
export const asyncGeneratorRequestOwners = new WeakMap<SandboxPromise, AsyncGeneratorDriver>();
export const asyncGeneratorHandlers = new WeakMap<SandboxClosure, {driver: AsyncGeneratorDriver; owner: SandboxPromise; action: "fulfilled" | "rejected"; generation: number}>();
const generatorSignals = new WeakMap<SandboxGenerator, AbortSignal>();
const interruptReleases = new WeakMap<AsyncGeneratorDriver, () => void>();

export function bindAsyncGeneratorSignal(generator: SandboxGenerator, signal: AbortSignal | undefined, budget: Budget, context?: SandboxCallContext): void {
  if (signal === undefined) generatorSignals.delete(generator);
  else generatorSignals.set(generator, signal);
  const driver = asyncGeneratorDrivers.get(generator);
  if (driver === undefined) return;
  interruptReleases.get(driver)?.();
  if (driver.phase !== "waiting" || driver.frame !== undefined || getGeneratorOrigin(generator)?.checkpoint) return;
  const generation = driver.generation;
  let notify!: (reason: unknown) => void;
  const interrupted = new Promise<unknown>(resolve => {notify = resolve;});
  let active = true;
  const abort = () => notify(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  const release = () => {
    active = false;
    signal?.removeEventListener("abort", abort);
    detachFatal?.();
    if (interruptReleases.get(driver) === release) interruptReleases.delete(driver);
  };
  interruptReleases.set(driver, release);
  signal?.addEventListener("abort", abort, {once:true});
  const detachFatal = onFatalPromiseRejection(notify);
  void interrupted.then(reason => runPromiseJob(async () => {
    if (!active || driver.phase !== "waiting" || driver.generation !== generation) return;
    if ((isFatalSandboxError(reason) || isFatalHostError(reason))) {
      if (isFatalSandboxError(reason) && reason.code === "budgetExceeded") {
        SandboxJobQueue.requestFailureCheckpoint();
        await SandboxJobQueue.checkpoint();
      }
      release();
      driver.phase = "running";
      await withFatalPromiseCleanup(async () => {
        if (generator.state !== "done") await generator.channel.throw(reason, false);
      });
      throw reason;
    }
    const handler = createAsyncGeneratorHandler(driver, "rejected", generation, budget, context);
    await handler.call([createThrowCompletion(reason, budget, context?.stack ?? []).value], context);
  })).catch(error => rejectGeneratorQueue(driver, error));
  if (signal?.aborted) abort();
}

export function enqueueAsyncGeneratorRequest(generator: SandboxGenerator, method: AsyncGeneratorRequest["method"], value: SandboxValue, budget: Budget, context?: SandboxCallContext): SandboxPromise {
  let driver = asyncGeneratorDrivers.get(generator);
  if (driver === undefined) {
    driver = {generator, requests: [], phase: "idle", suspension: "yield", awaitKind: "body", generation: 0};
    asyncGeneratorDrivers.set(generator, driver);
    asyncGeneratorDrivers.set(driver, driver);
  }
  const startsRequest = driver.phase === "idle";
  let completePrefix: (() => void) | undefined;
  const prefix = startsRequest ? new Promise<void>(resolve => {completePrefix = resolve;}) : undefined;
  const capability = createPendingPromiseCapability(budget, context, prefix);
  driver.requests.push({method, value, resultPrototype: getSandboxPrototype({}, budget) as SandboxValue & (object | null),
    capability: {promise: capability.promise, resolve: capability.resolve, reject: capability.reject}});
  asyncGeneratorRequestOwners.set(capability.promise, driver);
  if (startsRequest) {
    driver.phase = "running";
    const active = driver;
    void runAsyncPrefix<import("./tail-call.js").InvocationResult | void>(() => context?.executeSyncFrame === undefined
      ? advanceAsyncGenerator(active, method, value, budget, context)
      : context.executeSyncFrame(generator, {type: method === "next" ? "normal" : method, value})).then(
      () => completePrefix?.(),
      error => {rejectGeneratorQueue(active, error); completePrefix?.();}
    );
  }
  return capability.promise;
}

export function rejectGeneratorQueue(driver: AsyncGeneratorDriver, error: unknown): void {
  interruptReleases.get(driver)?.();
  driver.generator.state = "done";
  driver.phase = "idle";
  const requests = driver.requests.splice(0);
  if (driver.settling !== undefined) requests.unshift(driver.settling);
  delete driver.settling;
  delete driver.settlement;
  delete driver.frame;
  delete driver.preparation;
  for (const request of requests) {
    asyncGeneratorRequestOwners.delete(request.capability.promise);
    pendingPromiseRejectors.get(request.capability.promise)?.(error);
  }
}

export function createAsyncGeneratorHandler(driver: AsyncGeneratorDriver, action: "fulfilled" | "rejected", generation: number, budget: Budget, context?: SandboxCallContext, owner = (driver.settling ?? driver.requests[0])?.capability.promise): SandboxClosure {
  if (owner === undefined) throw new TypeError("Missing async generator handler owner.");
  const handler = createSandboxClosure({guest: true, sandbox: true, name: "", length: 1,
    retainedValues: () => [driver, owner],
    call: async ([value], invocation) => {
      const caller = context?.execution !== undefined && context.execution.generatorYield === undefined ? context : invocation ?? context;
      const frame = caller?.reflectionFrame?.operation === "AsyncGenerator.resume" ? caller.reflectionFrame : undefined;
      const executionBudget = budget.forExecution(caller?.execution?.budget ?? budget);
      if (frame?.state === driver && driver.preparation !== undefined) {
        await awaitGeneratorRequest(driver, driver.preparation.value, "return", executionBudget, caller);
        return undefined;
      }
      if (frame?.state === driver && driver.settlement !== undefined) {
        await finishGeneratorRequest(driver, executionBudget, caller);
        return undefined;
      }
      if (driver.phase !== "waiting" || driver.generation !== generation) return undefined;
      interruptReleases.get(driver)?.();
      driver.phase = "running";
      if (driver.awaitKind === "return") await settleGeneratorRequest(driver, action, value, true, executionBudget, caller);
      else await advanceAsyncGenerator(driver, action === "fulfilled" ? "next" : "throw", value, executionBudget, caller, false);
      return undefined;
    }
  });
  asyncGeneratorHandlers.set(handler, {driver, owner, action, generation});
  reflectionMethods.set(handler, "AsyncGenerator.resume");
  return handler;
}

async function settleGeneratorRequest(driver: AsyncGeneratorDriver, action: "fulfilled" | "rejected", value: SandboxValue, done: boolean, budget: Budget, context?: SandboxCallContext): Promise<void> {
  const request = driver.requests.shift();
  if (request === undefined) throw new TypeError("Missing async generator request.");
  driver.settling = request;
  if (action === "fulfilled") {
    const result = createOrdinaryObject(request.resultPrototype === undefined ? getSandboxPrototype({}, budget) : request.resultPrototype, {value, done});
    driver.settlement = allocateProducedSandboxValue(result, budget);
  }
  else await request.capability.reject.call([value], context);
  await finishGeneratorRequest(driver, budget, context);
}

export async function finishGeneratorRequest(driver: AsyncGeneratorDriver, budget: Budget, context?: SandboxCallContext): Promise<void> {
  const request = driver.settling;
  if (request === undefined) throw new TypeError("Missing async generator request.");
  if (driver.settlement !== undefined) {
    const frame = context?.reflectionFrame?.operation.startsWith("AsyncGenerator.") ? context.reflectionFrame : undefined;
    if (frame !== undefined) {frame.state = driver; driver.frame = frame;}
    driver.phase = "waiting";
    try {
      const result = frame === undefined ? request.capability.resolve.call([driver.settlement], context)
        : invokeBuiltinClosure(request.capability.resolve, [driver.settlement], budget, context, undefined);
      if (result instanceof Promise) await result;
    }
    finally {delete driver.frame;}
    delete driver.settlement;
  }
  delete driver.settling;
  asyncGeneratorRequestOwners.delete(request.capability.promise);
  const next = driver.requests[0];
  if (next === undefined) driver.phase = "idle";
  else {
    if (driver.generator.state === "done") next.resultPrototype = request.resultPrototype;
    await advanceAsyncGenerator(driver, next.method, next.value, budget, context);
  }
}

export async function awaitGeneratorRequest(driver: AsyncGeneratorDriver, value: SandboxValue, kind: "body" | "return", budget: Budget, context?: SandboxCallContext): Promise<void> {
  let awaited!: SandboxPromise;
  if (kind === "return") {
    const frame = context?.reflectionFrame?.operation.startsWith("AsyncGenerator.") ? context.reflectionFrame : undefined;
    const preparation = driver.preparation ??= {value, state: {}, property: {phase: "init"}};
    const resolution = createReflectionFrame("Promise.resolve");
    resolution.state = preparation.state;
    resolution.property = preparation.property;
    if (frame !== undefined) {frame.state = driver; driver.frame = frame;}
    driver.phase = "waiting";
    driver.awaitKind = "return";
    let failed = false;
    let rejection: SandboxValue;
    try {awaited = await prepareAwaitedPromise(preparation.value, budget, {...context, stack: context?.stack ?? [], thisValue: undefined, reflectionFrame: resolution});}
    catch (error) {
      if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
      failed = true;
      rejection = createThrowCompletion(error, budget, context?.stack ?? []).value;
    }
    finally {delete driver.frame; delete driver.preparation;}
    if (failed) {
      await settleGeneratorRequest(driver, "rejected", rejection, true, budget, context);
      return;
    }
  } else if (isSandboxPromise(value)) awaited = value;
  else {
    const wrapper = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
    await wrapper.resolve.call([value], context);
    awaited = wrapper.promise;
  }
  driver.phase = "waiting";
  driver.awaitKind = kind;
  driver.generation++;
  const reaction = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
  attachPendingPromiseReaction(awaited, reaction,
    createAsyncGeneratorHandler(driver, "fulfilled", driver.generation, budget, context),
    createAsyncGeneratorHandler(driver, "rejected", driver.generation, budget, context), budget, context);
  const request = driver.requests[0];
  if (request === undefined) throw new TypeError("Missing async generator await owner.");
  linkPromiseAggregateProducer(reaction.promise, request.capability.promise);
  bindAsyncGeneratorSignal(driver.generator, generatorSignals.get(driver.generator), budget, context);
}

export async function advanceAsyncGenerator(driver: AsyncGeneratorDriver, method: AsyncGeneratorRequest["method"], value: SandboxValue, budget: Budget, context?: SandboxCallContext, record = true, firstStep?: () => Promise<GeneratorChannelResult>): Promise<void> {
  const release = retainValues(budget, () => [driver]);
  const generator = driver.generator;
  const withJob = context?.execution?.withJob ?? captureJobContext();
  try {
    driver.phase = "running";
    const initial = generator.state;
    if (initial === "suspended" || (initial === "start" && method === "next")) {
      const request = driver.requests[0];
      const prototype = getGeneratorOrigin(generator)?.resultPrototype;
      if (request !== undefined && prototype !== undefined) request.resultPrototype = prototype as SandboxValue & (object | null);
    }
    const origin = getGeneratorOrigin(generator);
    if (origin !== undefined) record = false;
    let result: GeneratorChannelResult;
    for (;;) {
      generator.state = "running";
      if (origin !== undefined) {delete origin.checkpoint; delete origin.joinedAwait;}
      result = firstStep === undefined ? await generator.channel[method](value, record) : await firstStep();
      firstStep = undefined;
      if (result.done || result.yieldedResult !== executionCheckpoint) break;
      if (origin === undefined) throw new TypeError("Missing async generator checkpoint owner.");
      generator.state = "suspended";
      driver.phase = "waiting";
      driver.awaitKind = "body";
      origin.checkpoint = true;
      method = "next";
      value = undefined;
      try {
        const checkpoint = withJob(() => {
          if (generatorSignals.get(generator)?.aborted) SandboxJobQueue.requestFailureCheckpoint();
          if (SandboxJobQueue.pauseRequested) return SandboxJobQueue.checkpoint();
        });
        if (checkpoint !== undefined) await checkpoint;
      } catch (error) {
        if ((isFatalSandboxError(error) || isFatalHostError(error))) throw error;
        method = "throw";
        value = createThrowCompletion(error, budget, context?.stack ?? []).value;
      } finally {delete origin.checkpoint;}
      driver.phase = "running";
      record = false;
    }
    if (!result.done && result.yieldedResult === executionAwait && origin !== undefined) {
      origin.joinedAwait = result.value as import("./values.js").SandboxPromise;
      driver.suspension = "await";
    }
    generator.state = result.done ? "done" : "suspended";
    const produced = result.value as SandboxValue;
    if (!result.done && driver.suspension === "await") {
      const suspend = () => awaitGeneratorRequest(driver, produced, "body", budget, context);
      await (result.fatalCleanup ? withFatalPromiseCleanup(suspend) : suspend());
    }
    // Body returns and yield return resumptions already perform Await. Only a
    // return that bypasses the body needs AsyncGeneratorAwaitReturn here.
    else if (result.done && method === "return" && (initial === "start" || initial === "done"))
      await awaitGeneratorRequest(driver, produced, "return", budget, context);
    else await settleGeneratorRequest(driver, "fulfilled", produced, result.done === true, budget, context);
  } catch (error) {
    generator.state = "done";
    if ((isFatalSandboxError(error) || isFatalHostError(error))) {rejectGeneratorQueue(driver, error); throw error;}
    await settleGeneratorRequest(driver, "rejected", createThrowCompletion(error, budget, context?.stack ?? []).value, true, budget, context);
  } finally {release();}
}
