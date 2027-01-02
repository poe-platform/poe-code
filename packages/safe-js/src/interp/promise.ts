import type {PropertyOperationState} from "./property-operation-state.js";
import {generatorExecutionContexts} from "./closure-origin.js";
import {createReflectionFrame, reflectionMethods} from "./reflection-frame.js";
import {invokeJobCall} from "./interpreter.js";
import {createPromiseThenFrame,promiseThenMethods} from "./promise-then-frame.js";
import {invokeRawClosure} from "./values.js";
import {runCallTrampoline} from "./tail-call.js";
import {importGroupContext, promiseImportGroups} from "./import-group.js";
import { createIteratorResult } from "./iterator-result.js";
import { restoreSandboxIterator } from "./iteration.js";
import { SandboxError, Budget, isFatalSandboxError, resumableBudgetErrors } from "./budget.js";
import { isFatalHostError } from "./host-call.js";
import { getFunctionRealmPrototype, registerFunctionRealm } from "./function-realm.js";
import { guestProxyStates } from "./guest-proxy.js";
import { prepareGuestProxyCall } from "./guest-proxy-call.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { sandboxGetProperty } from "./guest-proxy-get.js";
import { asyncFunctionResultOwners, asyncFunctionSuspensionNotifications, asyncFunctionHandlers } from "./async-function-driver.js";
import { asyncGeneratorHandlers, rejectGeneratorQueue } from "./async-generator-driver.js";
import { accessorAdapter, accessorClosure, readPropertyDescriptor } from "./accessors.js";
import { createIntrinsicObject, getSandboxDataProperty, getSandboxPropertyDescriptor, getSandboxPrototype, hasExplicitSandboxPrototype, installPromisePrototype, materializeFunctionProperties, registerIntrinsicFunction, setSandboxPrototype, storePrototype } from "./object-model.js";
import { coerceThrownValue, createSubsetErrorValue, createThrowCompletion, isCapturedException, isSourceReferenceError } from "./exceptions.js";
import { acquireSandboxIterator, closeIterator, getSandboxIterator, readIteratorResult, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "./iteration.js";
import { retainValues, runResources } from "./resources.js";
import { getJobAttribution, captureJobAttribution, captureJobContext, runPromiseJob, SandboxJobQueue } from "./jobs.js";
import { activePromiseTracker, assertPromiseExecutionAllowed, observeSandboxPromise, trackSandboxPromise, unrepresentedPromiseContinuations, withFatalPromiseCleanup } from "./promise-tracker.js";
import { promiseResolvingFunctions, promiseResolverActions } from "./promise-resolvers.js";
import { promiseContinuations, promiseReactionResults, linkPromiseAggregateProducer } from "./promise-continuations.js";
import { promiseFinallyHandlers, type PromiseFinallyHandler, promiseCapabilityExecutors, type PromiseCapabilityExecutorState } from "./promise-continuations.js";
import { thenableContinuations, thenableResolvers, thenableStates, type ThenableContinuation } from "./promise-continuations.js";
import { trackPromiseContinuation, promiseAdoptions, promiseAdoptionBridges, promiseAdoptionResolvers, promiseAggregateHandlers, promiseAggregateStates, promiseAggregateEntries, type PromiseAggregateState, type PromiseAggregateEntry, type PromiseAdoptionBridge, type PromiseContinuation } from "./promise-continuations.js";
import {
  allocateProducedSandboxValue,
  createSandboxClosure,
  createSandboxPromise,
  isSandboxClosure,
  isSandboxPromise,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxPromise,
  type SandboxValue
} from "./values.js";

export type PromiseGlobals = {
  Promise: SandboxClosure;
};

type PromiseResolutionOptions = {
  budget?: Budget;
  self?: SandboxPromise;
  resolutionTarget?: SandboxPromise;
  context?: SandboxCallContext;
  onSynchronousPrefix?: (prefix: Promise<undefined>) => void;
};

let nextReactionOrder = 0;
const promiseConstructors = new WeakSet<SandboxClosure>();
const intrinsicPromiseThenMethods = new WeakSet<SandboxClosure>();
const intrinsicPromiseConstructors = new WeakMap<Budget, SandboxClosure>();
const intrinsicPromiseResolves = new WeakMap<Budget, SandboxClosure>();
const promisePrototypes = new WeakMap<Budget, SandboxObject>();
export const pendingPromiseRejectors = new WeakMap<SandboxPromise, (reason: unknown) => void>();
export const pendingPromiseFulfillers = new WeakMap<SandboxPromise, (value: SandboxValue) => void>();

export function isSandboxPromiseConstructor(value: unknown): value is SandboxClosure {
  return isSandboxClosure(value) && promiseConstructors.has(value);
}

export function isPromiseResolvingFunction(value: unknown): value is SandboxClosure {
  return isSandboxClosure(value) && promiseResolvingFunctions.has(value);
}

export function createPendingPromiseCapability(budget: Budget, context?: SandboxCallContext, synchronousPrefix?: Promise<void>,
  hostCall?: Pick<SandboxPromise, "hostCall" | "hostCallJournal">): {
  promise: SandboxPromise; resolve: SandboxClosure; reject: SandboxClosure;
  fulfill: (value: SandboxValue | PromiseLike<SandboxValue>) => void; rejectNative: (reason: unknown) => void
} {
  let fulfill!: (value: SandboxValue | PromiseLike<SandboxValue>) => void;
  let reject!: (reason: unknown) => void;
  const promise = createSandboxPromise(new Promise<SandboxValue>((resolve, rejectPromise) => {
    fulfill = resolve;
    reject = rejectPromise;
  }), {span: context?.span, synchronousPrefix, ...hostCall}, context);
  const prototype = getSandboxPrototype(promise, budget);
  if (prototype !== null) setSandboxPrototype(promise, prototype, budget);
  const resolverState = {promise, settled: false};
  const fulfillNative: typeof fulfill = value => {
    resolverState.settled = true;
    fulfill(value);
  };
  const rejectNative = (reason: unknown) => {
    resolverState.settled = true;
    reject(reason);
  };
  pendingPromiseRejectors.set(promise, rejectNative);
  pendingPromiseFulfillers.set(promise, fulfillNative);
  const continuation: Extract<PromiseContinuation, {kind: "capability"}> = {kind: "capability", state: resolverState};
  trackPromiseContinuation(promise, continuation);
  const resolvers = (["fulfilled", "rejected"] as const).map(status => {
    const resolver = createSandboxClosure({
      sandbox: true, guest: true, name: "", length: 1,
      retainedValues: () => [promise],
      call: ([value], caller) => {
        const callContext = caller ?? context;
        const frame = callContext?.reflectionFrame?.operation === "Promise.fulfill" ? callContext.reflectionFrame : undefined;
        if (resolverState.settled && (frame === undefined || continuation.resolution?.frame !== frame)) return undefined;
        if (frame !== undefined) {
          frame.state ??= {promise, value};
          value = (frame.state as {value: SandboxValue}).value;
        }
        resolverState.settled = true;
        continuation.resolution = {status, value, frame};
        let prefix: Promise<undefined> | undefined;
        try {
          if (status === "rejected") reject(budgetIfNeeded(value, {budget, context: callContext}));
          else if (value === promise)
            reject(createSubsetErrorValue("TypeError", "Promise cannot resolve to itself.", context?.stack ?? [], budget));
          else {
            const resolved = resolveSandboxValue(value, {budget, self: promise, context: callContext,
              onSynchronousPrefix: pending => { prefix = pending; }});
            // A budget checkpoint may interrupt the then lookup. Do not lock
            // the capability to an unfinished attempt before that lookup ends.
            if (prefix === undefined) fulfill(resolved);
            else prefix = prefix.then(() => { fulfill(resolved); return undefined; });
          }
        } catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) && error.budget === "steps") throw error;
          reject(error);
        }
        const completed = () => {
          if (continuation.resolution !== undefined && continuation.resolution.frame === frame) delete continuation.resolution.frame;
          if (promiseContinuations.get(promise)?.kind === "reaction") trackPromiseContinuation(promise, continuation);
          return undefined;
        };
        if (prefix !== undefined) return prefix.then(completed);
        completed();
        return undefined;
      }
    });
    promiseResolvingFunctions.set(resolver, resolverState);
    promiseResolverActions.set(resolver, status);
    if (status === "fulfilled") reflectionMethods.set(resolver, "Promise.fulfill");
    return resolver;
  });
  return {promise, resolve: resolvers[0], reject: resolvers[1], fulfill: fulfillNative, rejectNative};
}

export function attachPendingPromiseReaction(
  source: SandboxPromise,
  capability: ReturnType<typeof createPendingPromiseCapability>,
  onFulfilled: SandboxValue,
  onRejected: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  reactionCapability?: Extract<PromiseContinuation, {kind: "reaction"}>["capability"],
  iterator?: Extract<PromiseContinuation, {kind: "reaction"}>["iterator"],
  call?: Extract<PromiseContinuation, {kind: "reaction"}>["call"],
  settlement?: Extract<PromiseContinuation, {kind: "reaction"}>["settlement"]
): void {
  const attribution = captureJobAttribution();
  // Native settlement callbacks need the execution owner even when the host's
  // context only lasts for a synchronous stack.
  const resources = runResources.getStore() ?? context?.execution?.resources;
  const withJob = resources === undefined
    ? context?.execution?.jobs?.bind(captureJobContext) ?? captureJobContext()
    : runResources.run(resources, () => context?.execution?.jobs?.bind(captureJobContext) ?? captureJobContext());
  const continuation: Extract<PromiseContinuation, {kind: "reaction"}> = {
    kind: "reaction", phase: "waiting", source, onFulfilled, onRejected, ...(settlement === undefined ? {} : {settlement}), ...(call === undefined ? {} : {call}),
    ...(iterator === undefined ? {} : {iterator}),
    ...(reactionCapability === undefined ? {} : {capability: reactionCapability})
  };
  observeSandboxPromise(source, true);
  const react = (handler: SandboxValue, value: SandboxValue, status: "fulfilled" | "rejected") => {
    queuePromiseReaction(capability.promise, continuation, budget);
    try {
      consumeSettledHostCall(source);
      if (iterator !== undefined && status === "fulfilled")
        value = createIteratorResult(value, iterator.done, budget);
      const asyncContinuation = isSandboxClosure(handler) ? asyncFunctionHandlers.get(handler) : undefined;
      const generatorContinuation = isSandboxClosure(handler) ? asyncGeneratorHandlers.get(handler) : undefined;
      if (isSandboxClosure(handler) && status === "rejected" && (isFatalSandboxError(value) || isFatalHostError(value)) &&
          (asyncContinuation !== undefined || (generatorContinuation !== undefined && generatorContinuation.driver.generator.state !== "done"))) {
        capability.fulfill(runPromiseJob(() => {
          continuation.phase = "running";
          return withFatalPromiseCleanup(() => handler.call([value], context));
        }));
        return;
      }
      if (isSandboxClosure(handler) && asyncContinuation?.driver.generator?.state === "done") {
        continuation.phase = "running";
        capability.fulfill(handler.call([value], context));
        return;
      }
      const reaction = runCapabilityReaction(handler, value, status, reactionCapability ?? capability, budget, context, continuation);
      if (reactionCapability === undefined) void reaction.catch(capability.rejectNative);
      else capability.fulfill(reaction);
    } catch (error) {
      capability.rejectNative(error);
    }
  };
  source.promise.then(
    value => withJob(() => importGroupContext.run(promiseImportGroups.get(capability.promise), () => attribution(() => react(onFulfilled, value, "fulfilled")))),
    reason => withJob(() => importGroupContext.run(promiseImportGroups.get(capability.promise), () => attribution(() => react(onRejected, reason, "rejected"))))
  );
  trackPromiseContinuation(capability.promise, continuation);
  if (reactionCapability !== undefined) void capability.promise.promise.catch(error => {
    if (isFatalSandboxError(error) || isFatalHostError(error)) pendingPromiseRejectors.get(reactionCapability.promise)?.(error);
  });
  const asyncHandler = isSandboxClosure(onRejected) ? asyncFunctionHandlers.get(onRejected) : undefined;
  const generatorHandler = isSandboxClosure(onRejected) ? asyncGeneratorHandlers.get(onRejected) : undefined;
  if (generatorHandler !== undefined) {
    observeSandboxPromise(capability.promise, true);
    void capability.promise.promise.catch(error => rejectGeneratorQueue(generatorHandler.driver, error));
  }
  if (asyncHandler !== undefined) {
    // Infrastructure failures can reject the reaction before either guest
    // handler runs. The enclosing async result must not remain pending.
    observeSandboxPromise(capability.promise, true);
    void capability.promise.promise.then(() => {
      if (asyncHandler.driver.phase === "waiting") asyncFunctionSuspensionNotifications.get(asyncHandler.driver)?.();
    }).catch(error => {
      asyncHandler.driver.phase = "done";
      const reject = pendingPromiseRejectors.get(asyncHandler.driver.capability.promise);
      if (reject === undefined) throw new TypeError("Missing async function rejection capability.");
      reject(error);
    });
  }
}

export function createPromiseGlobals(options: { budget: Budget }): PromiseGlobals {
  promisePrototypes.delete(options.budget.realm);
  const prototype = getPromisePrototype(options.budget);
  const construct: NonNullable<SandboxClosure["construct"]> = async ([executor], context) => {
    const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
    if (!isSandboxClosure(executor)) throw new TypeError("Promise executor must be a function.");
    const frame = context?.reflectionFrame?.operation === "Promise.create" ? context.reflectionFrame : undefined;
    const progress = (frame?.state ?? {}) as {promise?: SandboxPromise; resolve?: SandboxClosure; reject?: SandboxClosure};
    if (frame !== undefined) frame.state = progress;
    if (progress.promise === undefined) {
      const prototypeValue = context?.newTarget === undefined ? prototype
        : context.getProperty === undefined
          ? getSandboxDataProperty(context.newTarget, "prototype", budget)
          : context.getProperty(context.newTarget, "prototype", context.sourceReference, frame?.property as PropertyOperationState);
      const candidate = prototypeValue instanceof Promise ? await prototypeValue : prototypeValue;
      const targetPrototype = candidate !== null && typeof candidate === "object" ? candidate
        : getFunctionRealmPrototype(context?.newTarget, "Promise", prototype);
      const capability = createPendingPromiseCapability(budget, context);
      if (typeof targetPrototype === "object" && targetPrototype !== null && targetPrototype !== prototype)
        storePrototype(capability.promise, targetPrototype);
      progress.promise = capability.promise;
      progress.resolve = capability.resolve;
      progress.reject = capability.reject;
    }
    const pending = progress.promise;
    try {
      const resolvers = [progress.resolve!, progress.reject!];
      const result = context?.invokeClosure !== undefined ? context.invokeClosure(executor, resolvers, undefined)
        : runCallTrampoline({callee: executor, args: resolvers, thisValue: undefined}, (target, _hop, executionBudget) => {
        const invocation = {...context, stack: context?.stack ?? [], thisValue: target.thisValue,
          sourceReference: target.sourceReference ?? context?.sourceReference, newTarget: undefined, executeSyncFrame: undefined};
        return guestProxyStates.has(target.callee)
          ? prepareGuestProxyCall(target.callee, target.args, budget, invocation, target.thisValue)
          : invokeRawClosure(target.callee, target.args, invocation, false, executionBudget);
      }, budget);
      if (context?.invokeClosure !== undefined || executor.async !== true) await result;
      else if (isSandboxPromise(result) && result.synchronousPrefix !== undefined)
        await result.synchronousPrefix;
      else if (isPromiseLike(result)) createSandboxPromise(Promise.resolve(result));
    } catch (error) {
      if (
        isFatalSandboxError(error) || isFatalHostError(error)
      ) {
        observeSandboxPromise(pending);
        throw error;
      }
      progress.reject!.call([createThrowCompletion(error, budget, context?.stack ?? []).value]);
    }
    return pending;
  };
  const species = createSandboxClosure({
    guest: true, sandbox: true, name: "get [Symbol.species]", length: 0,
    call: (_args, context) => context?.thisValue
  });
  const resolveValue = (constructor: SandboxValue, value: SandboxValue, context?: SandboxCallContext): SandboxValue | Promise<SandboxValue> => {
    const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
    if (typeof constructor !== "object" || constructor === null) {
      throw new TypeError("Promise.resolve requires an object receiver.");
    }
    const frame = context?.reflectionFrame?.operation === "Promise.resolve" ? context.reflectionFrame : undefined;
    const progress = (frame?.state ?? {}) as {executor?: SandboxClosure; promise?: SandboxValue; resolve?: SandboxClosure; reject?: SandboxClosure};
    if (frame !== undefined) frame.state = progress;
    const finish = (actualConstructor: SandboxValue): SandboxValue | Promise<SandboxValue> => {
      if (isSandboxPromise(value) && actualConstructor === constructor) return value;
      const settle = () => {
        const prefix = context?.invokeClosure === undefined ? progress.resolve!.call([value], context)
          : context.invokeClosure(progress.resolve!, [value], undefined);
        return prefix instanceof Promise ? prefix.then(() => progress.promise) : progress.promise;
      };
      if (progress.resolve !== undefined) return settle();
      if (constructor === promiseConstructor) {
        const capability = createPendingPromiseCapability(budget, context);
        Object.assign(progress, {promise: capability.promise, resolve: capability.resolve, reject: capability.reject});
        return settle();
      }
      if (!isSandboxClosure(constructor) || constructor.construct === undefined)
        throw new TypeError("Promise method requires a constructor receiver.");
      const executor = progress.executor ??= createPromiseCapabilityExecutor({resolve: undefined, reject: undefined});
      const created = (promise: SandboxValue) => {
        const {resolve, reject} = promiseCapabilityExecutors.get(executor)!;
        if (!isSandboxClosure(resolve) || !isSandboxClosure(reject))
          throw new TypeError("Promise capability requires callable resolve and reject functions.");
        Object.assign(progress, {promise, resolve, reject});
        delete progress.executor;
        return settle();
      };
      const promise = context?.invokeClosure === undefined
        ? invokeBuiltinClosure(constructor, [executor], budget, context, undefined, true, constructor)
        : context.invokeClosure(constructor, [executor], undefined, true, constructor);
      return promise instanceof Promise ? promise.then(created) : created(promise);
    };
    if (progress.resolve !== undefined || progress.executor !== undefined || !isSandboxPromise(value)) return finish(undefined);
    const actualConstructor = readPromiseProperty(value, "constructor", prototype, budget, context, frame?.property as PropertyOperationState);
    return actualConstructor instanceof Promise
      ? actualConstructor.then(finish) : finish(actualConstructor);
  };
  const properties: SandboxObject = {
      prototype,
      all: createSandboxClosure({
        sandbox: true,
        call: ([values], context) =>
          settleIterable(
            values,
            "all",
            options.budget,
            context === undefined ? promiseConstructor : context.thisValue,
            context
          ),
        guest: true, name: "all", length: 1
      }),
      race: createSandboxClosure({
        sandbox: true,
        call: ([values], context) =>
          settleIterable(
            values,
            "race",
            options.budget,
            context === undefined ? promiseConstructor : context.thisValue,
            context
          ),
        guest: true, name: "race", length: 1
      }),
      allSettled: createSandboxClosure({
        sandbox: true,
        call: ([values], context) =>
          settleIterable(
            values,
            "allSettled",
            options.budget,
            context === undefined ? promiseConstructor : context.thisValue,
            context
          ),
        guest: true, name: "allSettled", length: 1
      }),
      any: createSandboxClosure({
        sandbox: true,
        call: ([values], context) =>
          settleIterable(
            values,
            "any",
            options.budget,
            context === undefined ? promiseConstructor : context.thisValue,
            context
          ),
        guest: true, name: "any", length: 1
      }),
      resolve: createSandboxClosure({
        sandbox: true,
        call: ([value], context) => {
          const constructor = context === undefined ? promiseConstructor : context.thisValue;
          return resolveValue(constructor, value, context);
        },
        guest: true, name: "resolve", length: 1
      }),
      reject: createSandboxClosure({
        sandbox: true,
        call: ([reason], context) => {
          const constructor = context === undefined ? promiseConstructor : context.thisValue;
          return constructor === promiseConstructor
            ? createRejectedSandboxPromise(reason, options.budget, context)
            : settleConstructedPromise(constructor, reason, "rejected", options.budget, context);
        },
        guest: true, name: "reject", length: 1
      }),
      try: createSandboxClosure({
        sandbox: true, guest: true, name: "try", length: 1,
        call: async ([callback, ...args], context) => {
          const constructor = context === undefined ? promiseConstructor : context.thisValue;
          if (typeof constructor !== "object" || constructor === null)
            throw new TypeError("Promise.try requires an object receiver.");
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          const frame = context?.reflectionFrame?.operation === "Promise.try" ? context.reflectionFrame : undefined;
          const progress = (frame?.state ?? {phase: "callback"}) as {phase: "callback" | "fulfilled" | "rejected"; value?: SandboxValue};
          if (frame !== undefined) frame.state = progress;
          if (progress.phase === "callback") {
            try {
              if (!isSandboxClosure(callback)) throw new TypeError("Promise.try callback must be callable.");
              progress.value = await invokeBuiltinClosure(callback, args, budget, context, undefined);
              progress.phase = "fulfilled";
            } catch (error) {
              if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
              progress.value = createThrowCompletion(error, budget, context?.stack ?? []).value;
              progress.phase = "rejected";
            }
          }
          if (progress.phase === "fulfilled")
            return invokeBuiltinClosure(properties.resolve as SandboxClosure, [progress.value], budget, context, constructor);
          const capability = await createPromiseCapability(constructor, budget, context);
          await invokeBuiltinClosure(capability.reject, [progress.value], budget, context, undefined);
          return capability.promise;
        }
      }),
      withResolvers: createSandboxClosure({
        sandbox: true,
        guest: true,
        name: "withResolvers",
        length: 0,
        call: async (_args, context) => {
          const capability = await createPromiseCapability(
            context === undefined ? promiseConstructor : context.thisValue,
            options.budget,
            context
          );
          const prototype = getSandboxPrototype(capability, options.budget);
          if (prototype !== null) setSandboxPrototype(capability, prototype, options.budget);
          return capability;
        }
      })
  };
  const promiseConstructor = createSandboxClosure({
    guest: true, sandbox: true, name: "Promise", length: 1, construct,
    call: () => { throw new TypeError("Constructor Promise requires 'new'."); }
  });
  const constructorProperties = materializeFunctionProperties(promiseConstructor);
  for (const [key, value] of Object.entries(properties)) {
    Object.defineProperty(constructorProperties, key, {
      value, writable: key !== "prototype", configurable: key !== "prototype"
    });
  }
  Object.defineProperty(constructorProperties, Symbol.species, {
    get: accessorAdapter(species, "get"), configurable: true
  });
  Object.defineProperty(prototype, "constructor", {
    value: promiseConstructor,
    writable: true,
    configurable: true
  });
  reflectionMethods.set(promiseConstructor, "Promise.create");
  reflectionMethods.set(properties.resolve as SandboxClosure, "Promise.resolve");
  for (const method of ["all", "allSettled", "race", "any", "try", "reject", "withResolvers"] as const)
    reflectionMethods.set(properties[method] as SandboxClosure, `Promise.${method}`);
  promiseConstructors.add(promiseConstructor);
  intrinsicPromiseConstructors.set(options.budget.realm, promiseConstructor);
  intrinsicPromiseResolves.set(options.budget.realm, properties.resolve as SandboxClosure);
  registerIntrinsicFunction(options.budget, species);
  registerIntrinsicFunction(options.budget, promiseConstructor);
  installPromisePrototype(options.budget, prototype, promiseConstructor);
  for (const method of [
    ...Object.values(properties),
    ...Object.values(Object.getOwnPropertyDescriptors(prototype)).map(descriptor => descriptor.value)
  ]) {
    if (isSandboxClosure(method)) registerIntrinsicFunction(options.budget, method);
  }
  return { Promise: promiseConstructor };
}

export function getPromiseMember(property: string | number, budget: Budget): SandboxValue {
  if (!intrinsicPromiseConstructors.has(budget.realm)) createPromiseGlobals({ budget });
  const prototype = getPromisePrototype(budget);
  return Object.hasOwn(prototype, property) ? prototype[property] : undefined;
}

async function settleConstructedPromise(
  constructor: SandboxValue,
  value: SandboxValue,
  state: "fulfilled" | "rejected",
  budget: Budget,
  context: SandboxCallContext | undefined
): Promise<SandboxValue> {
  const capability = await createPromiseCapability(constructor, budget, context);
  await invokeBuiltinClosure(
    state === "fulfilled" ? capability.resolve : capability.reject,
    [value],
    budget,
    context,
    undefined
  );
  return capability.promise;
}

async function createPromiseCapability(
  constructor: SandboxValue,
  budget: Budget,
  context: SandboxCallContext | undefined
): Promise<{ promise: SandboxValue; resolve: SandboxClosure; reject: SandboxClosure }> {
  if (!isSandboxClosure(constructor) || constructor.construct === undefined) {
    throw new TypeError("Promise method requires a constructor receiver.");
  }
  budget = budget.forExecution(context?.execution?.budget ?? budget);
  const frame = context?.reflectionFrame;
  const progress = (frame?.state ?? {}) as {
    executor?: SandboxClosure;
    capability?: {promise: SandboxValue; resolve: SandboxClosure; reject: SandboxClosure};
  };
  if (frame !== undefined) frame.state = progress;
  if (progress.capability !== undefined) return progress.capability;
  const executor = progress.executor ??= createPromiseCapabilityExecutor({resolve: undefined, reject: undefined});
  const promise = await invokeBuiltinClosure(constructor, [executor], budget, context, undefined, true, constructor);
  const {resolve, reject} = promiseCapabilityExecutors.get(executor)!;
  if (!isSandboxClosure(resolve) || !isSandboxClosure(reject)) {
    throw new TypeError("Promise capability requires callable resolve and reject functions.");
  }
  progress.capability = {promise, resolve, reject};
  delete progress.executor;
  return progress.capability;
}

export function createPromiseCapabilityExecutor(state: PromiseCapabilityExecutorState): SandboxClosure {
  const executor = createSandboxClosure({
    sandbox: true, guest: true, name: "", length: 2,
    retainedValues: () => [state.resolve, state.reject],
    call: ([resolve, reject]) => {
      if (state.resolve !== undefined || state.reject !== undefined)
        throw new TypeError("Promise capability is already initialized.");
      state.resolve = resolve;
      state.reject = reject;
      return undefined;
    }
  });
  promiseCapabilityExecutors.set(executor, state);
  return executor;
}

async function callPromiseClosure(
  callback: SandboxClosure,
  args: readonly SandboxValue[],
  thisValue: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<SandboxValue> {
  const leaveCall = budget.enterCall();
  try {
    const stack = context?.stack ?? [];
    const values = args.map((value) =>
      (value instanceof Error && !(value instanceof SandboxError)) || isSourceReferenceError(value)
        ? coerceThrownValue(value, budget, stack)
        : value
    );
    let result: SandboxValue | Promise<SandboxValue> = runCallTrampoline({callee: callback, args: values, thisValue}, (target, _hop, executionBudget) => {
      const invocation = {...context, stack, thisValue: target.thisValue,
        sourceReference: target.sourceReference ?? context?.sourceReference, newTarget: undefined};
      return guestProxyStates.has(target.callee)
        ? prepareGuestProxyCall(target.callee, target.args, budget, invocation, target.thisValue)
        : invokeRawClosure(target.callee, target.args, invocation, false, executionBudget);
    }, budget);
    if (callback.async !== true) result = await result;
    else if (isPromiseLike(result)) result = createSandboxPromise(Promise.resolve(result));
    if (isSandboxPromise(result) && result.synchronousPrefix !== undefined) {
      await result.synchronousPrefix;
    }
    return result;
  } catch (error) {
    if (isSourceReferenceError(error)) throw coerceThrownValue(error, budget, context?.stack ?? []);
    throw error;
  } finally {
    leaveCall();
  }
}

function getPromisePrototype(budget: Budget): SandboxObject {
  const realmBudget=budget;
  const existing = promisePrototypes.get(budget.realm);
  if (existing !== undefined) return existing;
  const prototype = createIntrinsicObject({
    then: createSandboxClosure({
      sandbox: true,
      call: ([onFulfilled, onRejected], context) => {
        const budget=realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame=context?.promiseThenFrame ?? createPromiseThenFrame(context?.thisValue);
        const attribution = captureJobAttribution();
        const resources = runResources.getStore() ?? context?.execution?.resources;
        const withJob = resources === undefined
          ? context?.execution?.jobs?.bind(captureJobContext) ?? captureJobContext()
          : runResources.run(resources, () => context?.execution?.jobs?.bind(captureJobContext) ?? captureJobContext());
        const target = context?.thisValue;
        if (!isSandboxPromise(target))
          throw new TypeError("Promise.then requires a promise receiver.");
        const finish = (constructor: SandboxClosure) => attribution(() => {
          const attach = (capability: {promise: SandboxValue; resolve: SandboxClosure; reject: SandboxClosure}) => {
            observeSandboxPromise(target, isSandboxPromise(capability.promise));
            const continuation: Extract<PromiseContinuation, {kind: "reaction"}> | undefined = isSandboxPromise(capability.promise)
              ? {kind: "reaction", phase: "waiting", source: target, onFulfilled, onRejected,
                  capability: {...capability, promise: capability.promise}}
              : undefined;
            const completion = createSandboxPromise(target.promise.then(
              value => withJob(() => attribution(() => {
                if (continuation !== undefined) queuePromiseReaction(completion, continuation, budget);
                consumeSettledHostCall(target);
                return runCapabilityReaction(onFulfilled, value, "fulfilled", capability, budget, context, continuation);
              })),
              (reason: SandboxValue) => withJob(() => attribution(() => {
                if (continuation !== undefined) queuePromiseReaction(completion, continuation, budget);
                consumeSettledHostCall(target);
                return runCapabilityReaction(onRejected, reason, "rejected", capability, budget, context, continuation);
              }))
            ), {}, context);
            if (continuation !== undefined) trackPromiseContinuation(completion, continuation);
            if (isSandboxPromise(capability.promise)) {
              const rejectNative = pendingPromiseRejectors.get(capability.promise);
              if (rejectNative !== undefined) void completion.promise.catch(error => {
                if (isFatalSandboxError(error) || isFatalHostError(error)) rejectNative(error);
              });
            }
            return capability.promise;
          };
          if (constructor === intrinsicPromiseConstructors.get(budget.realm))
            return attach(createPendingPromiseCapability(budget, context));
          if (frame.executor === undefined) frame.executor=createPromiseCapabilityExecutor({resolve:undefined,reject:undefined});
          return invokeBuiltinClosure(constructor,[frame.executor],budget,context,undefined,true,constructor).then(promise=>attribution(()=>{
            const {resolve,reject}=promiseCapabilityExecutors.get(frame.executor as SandboxClosure)!;
            if (!isSandboxClosure(resolve) || !isSandboxClosure(reject)) throw new TypeError("Promise capability requires callable resolve and reject functions.");
            return attach({promise,resolve,reject});
          }));
        });
        const finishSpecies=(species:SandboxValue)=>{
          const constructor=species===undefined || species===null ? intrinsicPromiseConstructors.get(budget.realm)! : species;
          if (!isSandboxClosure(constructor) || constructor.construct===undefined) throw new TypeError("Promise species must be a constructor.");
          delete frame.property;
          frame.constructor=constructor;frame.phase="capability";
          return finish(constructor);
        };
        const readSpecies=(constructor:SandboxValue):SandboxValue|Promise<SandboxValue>=>{
          if (frame.phase === "constructor") delete frame.property;
          frame.constructor=constructor;frame.phase="species";
          if (constructor===undefined) return finishSpecies(undefined);
          if (constructor===null || typeof constructor!=="object") throw new TypeError("Promise constructor must be an object.");
          const species=readPromiseProperty(constructor,Symbol.species,prototype,budget,context, (frame.property ??= {phase:"init"}) as PropertyOperationState);
          return species instanceof Promise ? species.then(finishSpecies) : finishSpecies(species);
        };
        if (frame.phase==="capability") return finish(frame.constructor as SandboxClosure);
        if (frame.phase==="species") return readSpecies(frame.constructor);
        const constructor=readPromiseProperty(target,"constructor",prototype,budget,context, (frame.property ??= {phase:"init"}) as PropertyOperationState);
        return constructor instanceof Promise ? constructor.then(readSpecies) : readSpecies(constructor);
      },
      guest: true, name: "then", length: 2
    }),
    catch: createSandboxClosure({
      sandbox: true,
      call: ([onRejected], context) => {
        const target = context?.thisValue;
        const frame = context?.reflectionFrame?.operation === "Promise.catch" ? context.reflectionFrame : undefined;
        const invoke = (then: SandboxValue) => {
          if (frame !== undefined) {frame.phase = "read"; frame.key = then;}
          if (!isSandboxClosure(then))
            throw new TypeError("Promise.catch requires a callable then.");
          return invokeBuiltinClosure(then, [undefined, onRejected], budget, context, target);
        };
        if (frame?.phase === "read") return invoke(frame.key);
        const then = frame !== undefined
          ? context!.getProperty!(target, "then", context!.sourceReference, frame.property as PropertyOperationState)
          : readPromiseProperty(target, "then", prototype, budget, context);
        return then instanceof Promise ? then.then(invoke) : invoke(then);
      },
      guest: true, name: "catch", length: 1
    }),
    finally: createSandboxClosure({
      sandbox: true,
      call: async ([onFinally], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = context?.thisValue;
        if (typeof target !== "object" || target === null)
          throw new TypeError("Promise.finally requires an object receiver.");
        const frame = context?.reflectionFrame?.operation === "Promise.prototype.finally" ? context.reflectionFrame : undefined;
        const progress = (frame?.state ?? {phase: "constructor"}) as {
          phase: "constructor" | "species" | "then" | "invoke";
          constructor?: SandboxValue; then?: SandboxValue; handlers?: SandboxValue[];
        };
        if (frame !== undefined) frame.state = progress;
        if (progress.phase === "constructor") {
          progress.constructor = await readPromiseProperty(target, "constructor", prototype, budget, context, frame?.property as PropertyOperationState);
          if (frame !== undefined) frame.property = {phase: "init"};
          progress.phase = "species";
        }
        if (progress.phase === "species") {
          const constructor = progress.constructor;
          if (constructor !== undefined && (constructor === null || typeof constructor !== "object"))
            throw new TypeError("Promise constructor property must be an object.");
          const species = constructor === undefined ? undefined
            : await readPromiseProperty(constructor, Symbol.species, prototype, budget, context, frame?.property as PropertyOperationState);
          const selected = species === undefined || species === null ? intrinsicPromiseConstructors.get(budget.realm)! : species;
          if (!isSandboxClosure(selected) || selected.construct === undefined) throw new TypeError("Promise species must be a constructor.");
          progress.constructor = selected;
          if (frame !== undefined) frame.property = {phase: "init"};
          progress.phase = "then";
        }
        if (progress.phase === "then") {
          progress.then = await readPromiseProperty(target, "then", prototype, budget, context, frame?.property as PropertyOperationState);
          if (!isSandboxClosure(progress.then)) throw new TypeError("Promise.finally requires a callable then.");
          progress.handlers = isSandboxClosure(onFinally)
            ? (["fulfilled", "rejected"] as const).map(action => createPromiseFinallyHandler({kind: "callback", action,
                callback: onFinally, constructor: progress.constructor as SandboxClosure, prototype}, budget, context))
            : [onFinally, onFinally];
          if (frame !== undefined) frame.property = {phase: "init"};
          progress.phase = "invoke";
        }
        return invokeBuiltinClosure(progress.then as SandboxClosure, progress.handlers!, budget, context, target);
      },
      guest: true, name: "finally", length: 1
    })
  });
  Object.defineProperty(prototype, Symbol.toStringTag, { value: "Promise", configurable: true });
  intrinsicPromiseThenMethods.add(prototype.then as SandboxClosure);
  promiseThenMethods.add(prototype.then as SandboxClosure);
  reflectionMethods.set(prototype.catch as SandboxClosure, "Promise.catch");
  reflectionMethods.set(prototype.finally as SandboxClosure, "Promise.prototype.finally");
  for (const name of Object.keys(prototype)) {
    Object.defineProperty(prototype, name, { enumerable: false });
  }
  promisePrototypes.set(budget.realm, prototype);
  return prototype;
}

export function createPromiseFinallyHandler(state: PromiseFinallyHandler, budget: Budget, context?: SandboxCallContext): SandboxClosure {
  const handler = state.kind === "value"
    ? createSandboxClosure({
        sandbox: true, guest: true, name: "", length: 0,
        retainedValues: () => [state.value],
        call: () => {
          if (state.action === "rejected") throw state.value;
          return state.value;
        }
      })
    : createSandboxClosure({
        sandbox: true, guest: true, name: "", length: 1,
        retainedValues: () => [state.callback, state.constructor, state.prototype],
        call: async ([value], caller) => {
          const callContext = caller ?? context;
          const executionBudget = budget.forExecution(callContext?.execution?.budget ?? budget);
          const frame = callContext?.reflectionFrame?.operation === "Promise.finally" ? callContext.reflectionFrame : undefined;
          const progress = (frame?.state ?? {phase: "callback"}) as {
            phase: "callback" | "resolve" | "then" | "invoke";
            result?: SandboxValue; pending?: SandboxValue; then?: SandboxClosure; handler?: SandboxClosure;
          };
          if (frame !== undefined) frame.state = progress;
          if (progress.phase === "callback") {
            progress.result = await invokeBuiltinClosure(state.callback, [], executionBudget, callContext, undefined);
            progress.phase = "resolve";
          }
          if (progress.phase === "resolve") {
            if (!intrinsicPromiseResolves.has(budget.realm)) createPromiseGlobals({budget});
            progress.pending = await invokeBuiltinClosure(intrinsicPromiseResolves.get(budget.realm)!, [progress.result], executionBudget, callContext, state.constructor);
            progress.phase = "then";
          }
          if (progress.phase === "then") {
            const then = await readPromiseProperty(progress.pending, "then", state.prototype, executionBudget, callContext, frame?.property as PropertyOperationState);
            if (!isSandboxClosure(then)) throw new TypeError("Promise cleanup requires a callable then.");
            progress.then = then;
            progress.handler = createPromiseFinallyHandler({kind: "value", action: state.action, value}, budget);
            progress.phase = "invoke";
          }
          return invokeBuiltinClosure(progress.then!, [progress.handler], executionBudget, callContext, progress.pending);
        }
      });
  promiseFinallyHandlers.set(handler, state);
  if (state.kind === "callback") reflectionMethods.set(handler, "Promise.finally");
  registerFunctionRealm(handler, budget);
  return handler;
}

function readPromiseReceiverProperty(
  receiver: SandboxValue,
  property: string,
  prototype: SandboxObject,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  if (isSandboxPromise(receiver) && hasExplicitSandboxPrototype(receiver)) return undefined;
  if (!isSandboxPromise(receiver) && context?.getProperty !== undefined)
    return context.getProperty(receiver, property);
  const properties = isSandboxPromise(receiver)
    ? prototype
    : isSandboxClosure(receiver)
      ? receiver.properties
      : receiver;
  return typeof properties === "object" &&
    properties !== null &&
    Object.hasOwn(properties, property)
    ? (properties as SandboxObject)[property]
    : undefined;
}

function readPromiseProperty(
  receiver: SandboxValue,
  property: string | symbol,
  prototype: SandboxObject,
  budget: Budget,
  context?: SandboxCallContext,
  progress?: PropertyOperationState
): SandboxValue | Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(receiver,property,context.sourceReference,progress);
  let proxy: object | undefined;
  const descriptor = getSandboxPropertyDescriptor(receiver, property, budget, boundary => { proxy = boundary; });
  if (proxy !== undefined)
    return sandboxGetProperty(proxy as SandboxValue, property, receiver, budget, context);
  if (descriptor !== undefined && !("value" in descriptor) && context?.invokeClosure === undefined) {
    const getter = accessorClosure(descriptor.get);
    return getter?.call([], { ...context, stack: context?.stack ?? [], thisValue: receiver });
  }
  return descriptor === undefined
    ? typeof property === "string" ? readPromiseReceiverProperty(receiver, property, prototype, context) : undefined
    : readPropertyDescriptor(descriptor, receiver, context, true);
}

async function settleIterable(
  iterable: SandboxValue,
  method: "all" | "allSettled" | "race" | "any",
  budget: Budget,
  constructor: SandboxValue,
  context: SandboxCallContext | undefined
): Promise<SandboxValue> {
  budget = budget.forExecution(context?.execution?.budget ?? budget);
  const frame = context?.reflectionFrame?.operation === `Promise.${method}` ? context.reflectionFrame : undefined;
  const progress = (frame?.state ?? {phase: "capability"}) as {
    phase: "capability" | "resolve" | "acquire" | "step" | "next" | "done" | "value" | "entry" | "resolve-entry" | "then" | "invoke" | "finish" | "settle" | "close" | "close-call" | "reject";
    executor?: SandboxClosure; promiseResolve?: SandboxClosure;
    acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot; result?: SandboxValue; value?: SandboxValue;
    entry?: SandboxValue; handlers?: SandboxClosure[]; previousReactions?: SandboxPromise[];
    represented?: boolean; failure?: SandboxValue; closeMethod?: SandboxClosure;
  };
  if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
  let aggregate = frame?.aggregate as unknown as PromiseAggregateState;
  const release = retainValues(budget, () => [progress as unknown as SandboxValue, aggregate as unknown as SandboxValue]);
  try {
    if (progress.phase === "capability") {
      if (!isSandboxClosure(constructor) || constructor.construct === undefined)
        throw new TypeError("Promise method requires a constructor receiver.");
      const executor = progress.executor ??= createPromiseCapabilityExecutor({resolve: undefined, reject: undefined});
      const promise = await invokeBuiltinClosure(constructor, [executor], budget, context, undefined, true, constructor);
      const {resolve, reject} = promiseCapabilityExecutors.get(executor)!;
      if (!isSandboxClosure(resolve) || !isSandboxClosure(reject))
        throw new TypeError("Promise capability requires callable resolve and reject functions.");
      const values: SandboxValue[] = [];
      const valuesPrototype = getSandboxPrototype(values, budget);
      if (valuesPrototype !== null) setSandboxPrototype(values, valuesPrototype, budget);
      aggregate = {method, capability: {promise, resolve, reject}, values, remaining: 1, size: 0, iteration: "active"};
      promiseAggregateStates.set(aggregate, aggregate);
      if (frame !== undefined) frame.aggregate = aggregate as unknown as SandboxValue;
      progress.represented = true;
      delete progress.executor;
      progress.phase = "resolve";
      if (frame === undefined && isSandboxPromise(promise)) unrepresentedPromiseContinuations.add(promise);
    }
    const {capability, values} = aggregate;
    const prototype = getPromisePrototype(budget);
    let iterator: SandboxIterator | undefined;
    if (progress.iterator !== undefined)
      iterator = await restoreSandboxIterator(progress.iterator, budget, context!);
    for (;;) {
      try {
        switch (progress.phase) {
          case "resolve": {
            const resolve = await readPromiseReceiverProperty(constructor, "resolve", prototype, context);
            if (!isSandboxClosure(resolve)) throw new TypeError("Promise constructor requires a callable resolve.");
            progress.promiseResolve = resolve;
            progress.acquisition = {};
            progress.phase = "acquire";
            break;
          }
          case "acquire":
            iterator = context === undefined ? getSandboxIterator(iterable, budget)
              : await acquireSandboxIterator(iterable, budget, context, false, undefined, progress.acquisition);
            if (iterator === undefined) throw new TypeError("Promise helpers require an iterable.");
            progress.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
            delete progress.acquisition;
            progress.phase = "step";
            break;
          case "step":
            budget.visitNode();
            progress.phase = "next";
            break;
          case "next": {
            const next = await iterator!.next();
            if (typeof next !== "object" || next === null) throw new TypeError("Iterator result must be an object.");
            progress.result = next as unknown as SandboxValue;
            progress.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
            progress.phase = "done";
            break;
          }
          case "done":
            progress.phase = (await readIteratorResult(iterator!, progress.result as unknown as IteratorResult<SandboxValue>, "done")).value ? "finish" : "value";
            break;
          case "value":
            progress.value = (await readIteratorResult(iterator!, progress.result as unknown as IteratorResult<SandboxValue>, "value")).value;
            delete progress.result;
            progress.phase = "entry";
            break;
          case "entry": {
            budget.allocateArrayLength(aggregate.size + 1);
            const entry: PromiseAggregateEntry = {aggregate, index: aggregate.size++, called: false};
            if (method !== "race") values.push(undefined);
            progress.handlers = (["fulfilled", "rejected"] as const).map(action =>
              method === "race" || method === "any" && action === "fulfilled" || method === "all" && action === "rejected"
                ? action === "fulfilled" ? capability.resolve : capability.reject
                : createPromiseAggregateHandler(entry, action, budget, context));
            progress.phase = "resolve-entry";
            break;
          }
          case "resolve-entry":
            progress.entry = await invokeBuiltinClosure(progress.promiseResolve!, [progress.value], budget, context, constructor);
            aggregate.remaining++;
            delete progress.value;
            progress.phase = "then";
            break;
          case "then": {
            const then = await readPromiseProperty(progress.entry, "then", prototype, budget, context);
            if (!isSandboxClosure(then)) throw new TypeError("Promise resolver result requires a callable then.");
            progress.value = then;
            progress.previousReactions = isSandboxPromise(progress.entry) ? [...promiseReactionResults.get(progress.entry) ?? []] : [];
            progress.phase = "invoke";
            break;
          }
          case "invoke": {
            await invokeBuiltinClosure(progress.value as SandboxClosure, progress.handlers!, budget, context, progress.entry);
            let linked = false;
            if (isSandboxPromise(progress.entry) && isSandboxPromise(capability.promise)) {
              for (const producer of promiseReactionResults.get(progress.entry) ?? []) {
                const reaction = promiseContinuations.get(producer);
                if (!progress.previousReactions!.includes(producer) && reaction?.kind === "reaction" &&
                    reaction.onFulfilled === progress.handlers![0] && reaction.onRejected === progress.handlers![1]) {
                  linkPromiseAggregateProducer(producer, capability.promise);
                  linked = true;
                }
              }
            }
            progress.represented &&= linked;
            delete progress.entry; delete progress.handlers; delete progress.previousReactions; delete progress.value;
            progress.phase = "step";
            break;
          }
          case "finish":
            aggregate.remaining--;
            aggregate.iteration = "complete";
            delete progress.result;
            progress.phase = "settle";
            break;
          case "settle":
            await completePromiseAggregate(aggregate, budget, context);
            if (isSandboxPromise(capability.promise)) {
              if (progress.represented) unrepresentedPromiseContinuations.delete(capability.promise);
              else unrepresentedPromiseContinuations.add(capability.promise);
            }
            return capability.promise;
          case "close":
            if (progress.iterator?.kind === "guest") {
              const close = await readPromiseProperty(progress.iterator.value, "return", prototype, budget, context);
              if (close === undefined || close === null) { progress.phase = "reject"; break; }
              if (!isSandboxClosure(close)) throw new TypeError("Iterator return must be callable.");
              progress.closeMethod = close;
              progress.phase = "close-call";
              break;
            }
            await closeIterator(iterator!, true);
            progress.phase = "reject";
            break;
          case "close-call":
            await invokeBuiltinClosure(progress.closeMethod!, [], budget, context, (progress.iterator as Extract<IteratorSnapshot, {kind: "guest"}>).value);
            delete progress.closeMethod;
            progress.phase = "reject";
            break;
          case "reject":
            await invokeBuiltinClosure(capability.reject, [progress.failure], budget, context, undefined);
            return capability.promise;
        }
      } catch (error) {
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          if (frame !== undefined && isFatalSandboxError(error) && error.budget === "arrayLength" && progress.phase === "entry")
            resumableBudgetErrors.add(error);
          const checkpoint = frame !== undefined && isFatalSandboxError(error) &&
            (error.budget === "steps" || resumableBudgetErrors.has(error));
          if (!checkpoint && ["entry", "resolve-entry", "then", "invoke"].includes(progress.phase)) await closeIterator(iterator!, true);
          if (isSandboxPromise(capability.promise)) observeSandboxPromise(capability.promise, checkpoint);
          throw error;
        }
        if (progress.phase === "reject") throw error;
        if (progress.phase === "close" || progress.phase === "close-call") {
          delete progress.closeMethod;
          progress.phase = "reject";
          continue;
        }
        progress.failure = createThrowCompletion(error, budget, context?.stack ?? []).value;
        delete progress.result; delete progress.value; delete progress.entry; delete progress.handlers; delete progress.previousReactions; delete progress.acquisition;
        aggregate.iteration = "abrupt";
        progress.phase = ["entry", "resolve-entry", "then", "invoke"].includes(progress.phase) ? "close" : "reject";
      }
    }
  } finally { release(); }
}

async function completePromiseAggregate(aggregate: PromiseAggregateState, budget: Budget, context?: SandboxCallContext): Promise<void> {
  const {method, capability, values, remaining} = aggregate;
  if (remaining !== 0 || method === "race") return;
  const frame = context?.reflectionFrame?.operation === "Promise.aggregate" || context?.reflectionFrame?.operation === `Promise.${method}` ? context.reflectionFrame : undefined;
  let value = (frame?.state as {value: SandboxValue} | undefined)?.value;
  if (frame?.state === undefined || !Object.hasOwn(frame.state as object, "value")) {
    try {
      if (method === "any") {
        const error = createSubsetErrorValue("AggregateError", "All promises were rejected", [], budget);
        Object.defineProperty(error, "errors", {value: values, writable: true, configurable: true});
        value = budgetIfNeeded(error, {budget, context});
      } else value = budgetIfNeeded(values, {budget, context});
    } catch (error) {
      if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
    if (frame !== undefined) Object.assign(frame.state ??= {}, {value});
  }
  await invokeBuiltinClosure(method === "any" ? capability.reject : capability.resolve, [value], budget, context, undefined);
}

export function createPromiseAggregateHandler(entry: PromiseAggregateEntry, action: "fulfilled" | "rejected", budget: Budget, context?: SandboxCallContext): SandboxClosure {
  const {aggregate} = entry;
  promiseAggregateEntries.set(entry, entry);
  const handler = createSandboxClosure({
    sandbox: true, guest: true, name: "", length: 1,
    retainedValues: () => [aggregate.capability.promise, aggregate.capability.resolve, aggregate.capability.reject, aggregate.values],
    call: async ([settlement], invocation = context) => {
      const frame = invocation?.reflectionFrame?.operation === "Promise.aggregate" ? invocation.reflectionFrame : undefined;
      if (entry.called && frame?.state === undefined) return undefined;
      if (frame !== undefined) frame.state ??= {};
      const executionBudget = budget.forExecution(invocation?.execution?.budget ?? budget);
      if (!entry.called) {
        const {method, values} = aggregate;
        if (method === "allSettled") {
          try {executionBudget.allocateString(action);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        }
        entry.called = true;
        if (method === "allSettled") {
          const result = action === "fulfilled" ? {status: action, value: settlement} : {status: action, reason: settlement};
          const prototype = getSandboxPrototype(result, executionBudget);
          if (prototype !== null) setSandboxPrototype(result, prototype, executionBudget);
          values[entry.index] = result;
        } else values[entry.index] = settlement;
        aggregate.remaining--;
      }
      await completePromiseAggregate(aggregate, executionBudget, invocation);
      return undefined;
    }
  });
  registerFunctionRealm(handler, budget);
  promiseAggregateHandlers.set(handler, {entry, action});
  reflectionMethods.set(handler, "Promise.aggregate");
  return handler;
}

function schedulePromise(promise: Promise<SandboxValue>, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  return Promise.resolve().then(() =>
    promise.then(
      (value) => resolveSandboxValue(value, { budget, context }),
      (reason: SandboxValue) => Promise.reject(budgetIfNeeded(reason, {budget, context}))
    )
  );
}

function createRejectedSandboxPromise(
  reason: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): ReturnType<typeof createSandboxPromise> {
  const promise = schedulePromise(Promise.reject(reason), budget, context);

  // Mark the host promise as handled immediately while preserving its rejected state for sandbox await.
  promise.catch(() => undefined);
  const result = createSandboxPromise(promise, { span: context?.span }, context);
  const prototype = getSandboxPrototype(result, budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, budget);
  return result;
}

export function prepareAwaitedPromise(
  value: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): SandboxPromise | Promise<SandboxPromise> {
  if (!intrinsicPromiseConstructors.has(budget.realm)) createPromiseGlobals({ budget });
  const constructor = intrinsicPromiseConstructors.get(budget.realm)!;
  const frame = context?.reflectionFrame?.operation === "Promise.resolve" ? context.reflectionFrame : undefined;
  const progress = (frame?.state ?? {}) as {promise?: SandboxPromise; resolve?: SandboxClosure; reject?: SandboxClosure};
  if (frame !== undefined) frame.state = progress;
  const finish = (actual: SandboxValue): SandboxPromise | Promise<SandboxPromise> => {
    if (isSandboxPromise(value) && actual === constructor) return value;
    if (progress.promise === undefined) {
      const {promise, resolve, reject} = promiseReplayContext.exit(() => createPendingPromiseCapability(budget, context));
      Object.assign(progress, {promise, resolve, reject});
    }
    const prefix = context?.invokeClosure === undefined ? progress.resolve!.call([value], context)
      : context.invokeClosure(progress.resolve!, [value], undefined);
    return prefix instanceof Promise ? prefix.then(() => progress.promise!) : progress.promise!;
  };
  if (progress.promise !== undefined || !isSandboxPromise(value)) return finish(undefined);
  const actual = readPromiseProperty(value, "constructor", getPromisePrototype(budget), budget, context, frame?.property as PropertyOperationState);
  return actual instanceof Promise ? actual.then(finish) : finish(actual);
}

export function resolveSandboxValue(
  value: SandboxValue | Promise<SandboxValue> | PromiseLike<SandboxValue>,
  options: PromiseResolutionOptions = {}
): Promise<SandboxValue> {
  try {
    return resolveSandboxValueNow(value, options);
  } catch (error) {
    if (options.context?.reflectionFrame?.operation === "Promise.fulfill" && isFatalSandboxError(error) && error.budget === "steps") throw error;
    return Promise.reject(error);
  }
}

// A host call result is consumed once, when it settles. Observing the same promise
// again is ordinary JavaScript and must not be reported as a double consumption.
export function consumeSettledHostCall(value: SandboxPromise): undefined {
  if (value.hostCall?.lifecycle !== "settled") {
    return;
  }

  value.hostCallJournal?.consume(value.hostCall);
}

function resolveSandboxValueNow(
  value: SandboxValue | Promise<SandboxValue> | PromiseLike<SandboxValue>,
  options: PromiseResolutionOptions
): Promise<SandboxValue> {
  if (isPromiseLike(value)) {
    if (options.self !== undefined) unrepresentedPromiseContinuations.add(options.self);
    return Promise.resolve(value).then(
      (resolved) => resolveSandboxValueNow(resolved, options),
      (reason: SandboxValue) => Promise.reject(budgetIfNeeded(reason, options))
    );
  }

  if (isSelfResolution(value, options.self) || isSelfResolution(value, options.resolutionTarget)) {
    const generator = options.resolutionTarget === undefined ? undefined : asyncFunctionResultOwners.get(options.resolutionTarget)?.generator;
    const realmBudget = generator === undefined ? undefined : generatorExecutionContexts.get(generator)?.budget;
    const budget = realmBudget?.forExecution(options.budget ?? realmBudget) ?? options.budget;
    return Promise.reject(
      budget === undefined
        ? new TypeError("Promise cannot resolve to itself.")
        : createSubsetErrorValue("TypeError", "Promise cannot resolve to itself.", [], budget)
    );
  }

  if (
    isSandboxPromise(value) && options.context?.reflectionFrame?.operation !== "Promise.fulfill" &&
    !hasCustomPromiseThen(value, options.budget)
  ) {
    if (options.budget !== undefined) {
      return resolvePromiseResult(value, options.budget, options.self, options.context, options.resolutionTarget);
    }
    observeSandboxPromise(value);
    return value.promise.then(
      (resolved) => {
        consumeSettledHostCall(value);
        return resolveSandboxValueNow(resolved, options);
      },
      (reason: SandboxValue) => {
        consumeSettledHostCall(value);
        return Promise.reject(budgetIfNeeded(reason, options));
      }
    );
  }

  const then = getThenable(value, options.budget, options.context);
  if (then instanceof Promise) {
    let fulfill!: (value: SandboxValue | PromiseLike<SandboxValue>) => void;
    let reject!: (reason: unknown) => void;
    const resolved = new Promise<SandboxValue>((resolve, fail) => { fulfill = resolve; reject = fail; });
    const prefix = then.then(method => {
      try {
        fulfill(method === undefined ? budgetIfNeeded(value, options) : resolveThenable(value, method, options));
      } catch (error) { reject(error); }
      return undefined;
    }, error => {
      const reason = isCapturedException(error) ? error.reason : error;
      if (options.context?.reflectionFrame?.operation === "Promise.fulfill" && isFatalSandboxError(reason) && reason.budget === "steps") throw reason;
      reject(options.budget !== undefined && isSourceReferenceError(reason)
        ? coerceThrownValue(reason, options.budget, options.context?.stack ?? []) : reason);
      return undefined;
    });
    options.onSynchronousPrefix?.(prefix);
    return resolved;
  }
  if (then !== undefined) {
    return resolveThenable(value, then, options);
  }

  return Promise.resolve(budgetIfNeeded(value, options));
}

function resolveThenable(
  value: SandboxValue,
  then: SandboxClosure,
  options: { budget?: Budget; self?: SandboxPromise; resolutionTarget?: SandboxPromise; context?: SandboxCallContext }
): Promise<SandboxValue> {
  if (typeof value !== "object" || value === null) {
    return Promise.resolve(budgetIfNeeded(value, options));
  }

  const state: ThenableContinuation = {source: value, owner: options.self, resolutionTarget: options.resolutionTarget,
    settlement: undefined, completed: false, invocationPending: true};
  const bridge = createThenableBridge(state, options);
  enqueueThenableInvocation(then, bridge, options);
  return bridge.promise;
}

export function enqueueThenableInvocation(
  then: SandboxClosure,
  bridge: ReturnType<typeof createThenableBridge>,
  options: {budget?: Budget; context?: SandboxCallContext; signal?:AbortSignal}
): void {
  const resources = runResources.getStore() ?? options.context?.execution?.resources;
  if (bridge.state.invocation === undefined && bridge.state.queued === undefined) {
    const tracker = resources?.promiseTracker ?? activePromiseTracker.getStore();
    const owner = () => tracker === undefined ? undefined : getJobAttribution(tracker);
    bridge.state.rejectionOwner = options.context?.execution?.withJob === undefined ? owner() : options.context.execution.withJob(owner);
  }
  bridge.state.invocationPending = true;
  if (bridge.state.invocation === undefined)
    bridge.state.queued = {then, order: nextReactionOrder++, importGroup: importGroupContext.getStore()};
  const invoke = async () => {
    const queued=bridge.state.queued;
    const invocation=bridge.state.invocation ??= {phase:"running",order:queued!.order,importGroup:queued!.importGroup,
      call:{callee:then,thisValue:bridge.state.source,args:[...bridge.resolvers]}};
    delete bridge.state.queued;
    const budget=options.budget ?? new Budget();
    try {
      const value=await invokeJobCall(invocation,budget,options.context,options.signal);
      bridge.invocation.fulfilled();
      return {value};
    } catch(error) {
      const reason=isCapturedException(error)?error.reason:error;
      if(isFatalSandboxError(reason) || isFatalHostError(reason))throw reason;
      bridge.invocation.rejected(createThrowCompletion(error,budget,options.context?.stack ?? []).value);
      return {value:undefined};
    } finally {delete bridge.state.invocation;delete bridge.state.rejectionOwner;}
  };
  const enqueue = () => options.context?.execution?.jobs?.run(invoke) ?? runPromiseJob(invoke);
  const schedule = () => resources === undefined ? enqueue() : runResources.run(resources, enqueue);
  const job = options.context?.execution?.withJob === undefined ? schedule() : options.context.execution.withJob(schedule);
  // Resolving a thenable does not end its job. A fatal failure in the rest of
  // that job must still interrupt the run even after its promise has settled.
  if (bridge.state.owner !== undefined) {
    const outcome = job.then(() => undefined);
    trackSandboxPromise(bridge.state.owner, outcome);
    void outcome.catch(() => undefined);
  }
  if (options.budget !== undefined) retainQueuedPromiseJob(bridge.resolvers[0], options.budget, job, resources);
  const reject = (error: unknown) => {
    bridge.rejectNative(error);
    if (isFatalSandboxError(error) || isFatalHostError(error)) resources?.reportError?.(error);
  };
  void job.then(({value}) => {
    if (isSandboxPromise(value)) void value.promise.catch(error => {
      if (isFatalSandboxError(error) || isFatalHostError(error))
        reject(error);
    });
  }, reject);
}

export function createThenableBridge(
  state: ThenableContinuation,
  options: {budget?: Budget; context?: SandboxCallContext}
) {
    thenableStates.set(state, state);
    let resolve!: (value: SandboxValue | PromiseLike<SandboxValue>) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<SandboxValue>((fulfill, fail) => { resolve = fulfill; reject = fail; });
    if (state.owner !== undefined && !state.completed) thenableContinuations.set(state.owner, state);
    const resolvers = (["fulfilled", "rejected"] as const).map(action => {
      const resolver = createSandboxClosure({
        sandbox: true, guest: true, name: "", length: 1,
        retainedValues: () => [state.source, state.owner, state.resolutionTarget, state.settlement?.value, state.queued?.then],
        call: ([value], caller) => {
          const context = caller;
          const frame = action === "fulfilled" && context?.reflectionFrame?.operation === "Promise.fulfill" ? context.reflectionFrame : undefined;
          if (state.settlement !== undefined && (frame === undefined || state.resolution !== frame)) return undefined;
          if (frame !== undefined) {
            frame.state ??= {thenable: resolver, value};
            value = (frame.state as {value: SandboxValue}).value;
            state.resolution = frame;
          }
          state.settlement = {state: action, value};
          let prefix: Promise<undefined> | undefined;
          const completed = () => { state.completed = true; delete state.resolution; return undefined; };
          try {
            if (action === "rejected") reject(budgetIfNeeded(value, {...options, context}));
            else {
              const resolved = resolveSandboxValue(value, {...options, context, self: state.owner,
                resolutionTarget: state.resolutionTarget, onSynchronousPrefix: pending => { prefix = pending; }});
              if (prefix === undefined) resolve(resolved);
              else prefix = prefix.then(() => { resolve(resolved); return undefined; });
            }
          } catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "steps") throw error;
            reject(error);
          }
          return prefix === undefined ? completed() : prefix.then(completed);
        }
      });
      thenableResolvers.set(resolver, {continuation: state, action});
      if (action === "fulfilled") reflectionMethods.set(resolver, "Promise.fulfill");
      return resolver;
    });
    const invocation = {
      fulfilled: () => { state.invocationPending = false; },
      rejected: (error: SandboxValue) => {
        state.invocationPending = false;
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          reject(error);
          return;
        }
        resolvers[1].call([options.budget !== undefined && isSourceReferenceError(error)
          ? coerceThrownValue(error, options.budget, options.context?.stack ?? []) : error]);
      }
    };
    const release = () => {
      if (state.owner !== undefined && thenableContinuations.get(state.owner) === state)
        thenableContinuations.delete(state.owner);
    };
    promise.then(release, release);
    return {state, promise, resolvers, invocation, rejectNative: reject};
}

function queuePromiseReaction(
  promise: SandboxPromise,
  continuation: Extract<PromiseContinuation, {kind: "reaction"}>,
  budget: Budget
): void {
  continuation.queuedOrder = nextReactionOrder++;
  retainQueuedPromiseJob(promise, budget, promise.promise);
}

function retainQueuedPromiseJob(promise: SandboxPromise | SandboxClosure, budget: Budget, completion: Promise<unknown>, resources = runResources.getStore()): void {
  if (resources === undefined) return;
  const jobs = resources.queuedPromiseJobs ??= new Set();
  jobs.add(promise);
  const release = retainValues(budget, () => [promise]);
  const settled = () => {
    jobs.delete(promise);
    release();
  };
  void completion.then(settled, settled);
}

function runCapabilityReaction(
  handler: SandboxValue,
  value: SandboxValue,
  state: "fulfilled" | "rejected",
  capability: { resolve: SandboxClosure; reject: SandboxClosure },
  budget: Budget,
  context?: SandboxCallContext,
  continuation?: Extract<PromiseContinuation, {kind: "reaction"}>
): Promise<undefined> {
  return runPromiseJob(async () => {
    try {assertPromiseExecutionAllowed();}
    catch (error) {
      if (isFatalSandboxError(error) && error.code === "budgetExceeded") {
        SandboxJobQueue.requestFailureCheckpoint();
        await SandboxJobQueue.checkpoint();
      }
      throw error;
    }
    if (continuation !== undefined) continuation.phase = "running";
    if (isFatalSandboxError(value) || isFatalHostError(value)) {
      throw value;
    }
    let completion = continuation?.settlement?.status ?? state;
    let result = state === "rejected" && (value instanceof Error || isSourceReferenceError(value))
      ? coerceThrownValue(value, budget, []) : value;
    if (continuation?.settlement !== undefined) result = continuation.settlement.value;
    else if (isSandboxClosure(handler)) {
      try {
        const leaveCall = budget.enterCall();
        try {result = await (await invokeReactionClosure(handler, [result], undefined, context, budget, continuation)).value;}
        finally {leaveCall();}
        completion = "fulfilled";
      } catch (error) {
        if (isFatalSandboxError(error) || isFatalHostError(error)) {
          throw error;
        }
        completion = "rejected";
        result = isSourceReferenceError(error) ? coerceThrownValue(error, budget, context?.stack ?? []) : error as SandboxValue;
      }
    }
    else if (state === "rejected" && continuation?.iterator?.close !== undefined) {
      const callContext: SandboxCallContext = {...context, stack: context?.stack ?? [], thisValue: undefined,
        getProperty: (target, key) => sandboxGetProperty(target, key, target, budget, context)};
      const saved = continuation.call;
      const close = continuation.iterator.close;
      const iterator = "kind" in close ? await restoreSandboxIterator(close, budget, callContext, undefined,
        saved === undefined ? undefined : {method: "return", callee: saved.callee, getter: saved.getter}) : close;
      const previous = iterator.invokeOperation;
      if (saved === undefined) continuation.iterator.lookup ??= {phase:"init"};
      let callFailed = false;
      iterator.invokeOperation = async (callee, receiver, args, getter) => {
        if (!getter) delete continuation.iterator!.lookup;
        try {return (await invokeReactionClosure(callee, args, receiver, callContext, budget, continuation, getter,
          getter ? continuation.iterator!.lookup : undefined)).value;}
        catch (error) {callFailed = true;throw error;}
      };
      try {
        await closeIterator(iterator, true, undefined, continuation.iterator.lookup as PropertyOperationState | undefined);
        delete continuation.iterator.lookup;
      } catch (error) {
        if (!callFailed && continuation.iterator.lookup !== undefined && isFatalSandboxError(error) && error.budget === "steps") {
          continuation.phase = "checkpoint";
          SandboxJobQueue.requestFailureCheckpoint();
          try {await SandboxJobQueue.checkpoint();}
          finally {continuation.phase = "running";}
        }
        throw error;
      }
      finally {iterator.invokeOperation = previous;}
    }
    if (continuation !== undefined) continuation.settlement = {status: completion, value: result};
    try {assertPromiseExecutionAllowed();}
    catch (error) {
      if (continuation !== undefined && isFatalSandboxError(error) && error.code === "budgetExceeded") {
        continuation.phase = "waiting";
        SandboxJobQueue.requestFailureCheckpoint();
        await SandboxJobQueue.checkpoint();
      }
      throw error;
    }
    await invokeReactionClosure(completion === "fulfilled" ? capability.resolve : capability.reject,
      [result], undefined, context, budget, continuation);
    if (continuation !== undefined) continuation.phase = "completed";
    return undefined;
  });
}

async function invokeReactionClosure(
  handler: SandboxClosure, args: readonly SandboxValue[], thisValue: SandboxValue,
  context: SandboxCallContext | undefined, budget: Budget | undefined,
  continuation?: Extract<PromiseContinuation, {kind: "reaction"}>, getter?: true, property?: SandboxValue
): Promise<{value: SandboxValue | Promise<SandboxValue>}> {
  // Async resumption transfers execution to the driver's saved frame. It does
  // not need a second call frame retaining the same delivered value.
  if (asyncFunctionHandlers.has(handler)) return {value: await handler.call(args, context)};
  const cleanup = promiseFinallyHandlers.get(handler);
  if (continuation?.call !== undefined && cleanup?.kind === "callback" && continuation.call.callee !== handler) {
    const frame = createReflectionFrame("Promise.finally");
    frame.state = {phase: "callback"};
    frame.call = continuation.call;
    continuation.call = {callee: handler, args: [...args], thisValue, frame: frame as unknown as SandboxValue};
  }
  try {
    if (continuation === undefined)
      return {value: await callPromiseClosure(handler, args, thisValue, budget ?? new Budget(), context)};
    const call = continuation.call ??= {callee: handler, args: [...args], thisValue};
    if (getter) call.getter = true;
    if (property !== undefined) call.property = property;
    continuation.phase = call.frame !== undefined || call.consumer !== undefined ? "checkpoint" : "running";
    return {value: await invokeJobCall(continuation as {phase: "running" | "checkpoint"; call: import("./iterator-consumer-state.js").SavedCall}, budget ?? new Budget(), context)};
  } catch (error) {
    throw isCapturedException(error) ? error.reason : error;
  } finally {if (continuation !== undefined) delete continuation.call;}
}

export function createPromiseAdoptionBridge(
  source: SandboxPromise,
  budget: Budget,
  owner: SandboxPromise | undefined,
  context?: SandboxCallContext
): {token: SandboxObject; bridge: PromiseAdoptionBridge} {
  let fulfill!: (value: SandboxValue | PromiseLike<SandboxValue>) => void;
  let rejectNative!: (reason: unknown) => void;
  const promise = new Promise<SandboxValue>((resolve, reject) => {
    fulfill = resolve;
    rejectNative = reject;
  });
  const token: SandboxObject = Object.create(null);
  const settle = (status: "fulfilled" | "rejected", value: SandboxValue) => {
    if (bridge.settled) return;
    bridge.settled = true;
    try {
      if (status === "rejected") rejectNative(allocateProducedSandboxValue(value, budget));
      else if (requiresPromiseResolution(value, budget)) {
        fulfill(resolvePromiseResult(value, budget, owner, context));
      } else fulfill(allocateProducedSandboxValue(value, budget));
    } catch (error) {
      rejectNative(error);
    }
  };
  const resolvers = (["fulfilled", "rejected"] as const).map(action => {
    const resolver = createSandboxClosure({
      sandbox: true,
      retainedValues: () => [source, owner],
      call: ([value]) => {
        settle(action, value);
        return undefined;
      }
    });
    promiseAdoptionResolvers.set(resolver, {bridge: token, action});
    return resolver;
  });
  const bridge: PromiseAdoptionBridge = {
    source, owner, settled: false, promise,
    resolve: resolvers[0], reject: resolvers[1], rejectNative
  };
  promiseAdoptionBridges.set(token, bridge);
  if (owner !== undefined) {
    promiseAdoptions.set(owner, token);
    const continuation = promiseContinuations.get(owner);
    if (continuation?.kind === "capability" && continuation.resolution?.status === "fulfilled")
      continuation.resolution.value = source;
  }
  const release = () => {
    if (owner !== undefined && promiseAdoptions.get(owner) === token) promiseAdoptions.delete(owner);
    promiseAdoptionBridges.delete(token);
    for (const resolver of resolvers) promiseAdoptionResolvers.delete(resolver);
  };
  promise.then(release, release);
  return {token, bridge};
}

function resolvePromiseResult(
  result: SandboxValue | Promise<SandboxValue> | PromiseLike<SandboxValue>,
  budget: Budget,
  self: SandboxPromise | undefined,
  context?: SandboxCallContext,
  resolutionTarget?: SandboxPromise
): Promise<SandboxValue> {
  if (isPromiseLike(result)) {
    if (self !== undefined) unrepresentedPromiseContinuations.add(self);
    return Promise.resolve(result).then((resolved) => resolvePromiseResult(resolved, budget, self, context, resolutionTarget));
  }
  if (isSelfResolution(result, self) || isSelfResolution(result, resolutionTarget)) {
    return resolveSandboxValueNow(result, {budget, self, context, resolutionTarget});
  }
  if (!isSandboxPromise(result) || hasCustomPromiseThen(result, budget)) {
    return resolveSandboxValue(result, { budget, self, context, resolutionTarget });
  }
  const then = getSandboxPropertyDescriptor(result, "then", budget)?.value ?? getPromiseMember("then", budget);
  if (!isSandboxClosure(then)) return Promise.resolve(result);
  return resolveThenable(result, then, {budget, self, context, resolutionTarget});
}

function isSelfResolution(result: SandboxValue, self: SandboxPromise | undefined): boolean {
  return (
    self !== undefined &&
    (result === self || (isSandboxPromise(result) && result.promise === self.promise))
  );
}

function hasCustomPromiseThen(value: SandboxValue, budget?: Budget): boolean {
  let proxy = false;
  const descriptor = getSandboxPropertyDescriptor(value, "then", budget, () => { proxy = true; });
  if (proxy) return true;
  if (descriptor === undefined && isSandboxPromise(value) && hasExplicitSandboxPrototype(value)) return true;
  return descriptor !== undefined &&
    (!isSandboxClosure(descriptor.value) || !intrinsicPromiseThenMethods.has(descriptor.value));
}

export function requiresPromiseResolution(value: SandboxValue, budget?: Budget, progress?: {value?: SandboxValue; depth?: number}): boolean {
  if (isSandboxPromise(value)) return true;
  let proxy = false;
  const descriptor = getSandboxPropertyDescriptor(value, "then", budget, () => { proxy = true; }, undefined, progress);
  return (
    proxy || (descriptor !== undefined && (!("value" in descriptor) || isSandboxClosure(descriptor.value)))
  );
}

function getThenable(
  value: SandboxValue,
  budget?: Budget,
  context?: SandboxCallContext
): SandboxClosure | undefined | Promise<SandboxClosure | undefined> {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  if (context?.reflectionFrame?.operation === "Promise.fulfill")
    return Promise.resolve(context.getProperty!(value, "then", context.sourceReference,
      context.reflectionFrame.property as PropertyOperationState)).then(method => isSandboxClosure(method) ? method : undefined);
  let proxy: object | undefined;
  const descriptor = getSandboxPropertyDescriptor(value, "then", budget, boundary => { proxy = boundary; });
  if (proxy !== undefined) {
    const then = sandboxGetProperty(proxy as SandboxValue, "then", value, budget ?? new Budget(), context);
    return Promise.resolve(then).then(method => isSandboxClosure(method) ? method : undefined);
  }

  if (descriptor !== undefined && !("value" in descriptor)) {
    const getter = accessorClosure(descriptor.get);
    if (getter === undefined) return undefined;
    const result = budget === undefined
        ? invokeBuiltinClosure(getter, [], new Budget(), context, value)
        : callPromiseClosure(getter, [], value, budget, context);
    return Promise.resolve(result).then((then) => (isSandboxClosure(then) ? then : undefined));
  }
  const then = descriptor?.value;
  return isSandboxClosure(then) ? then : undefined;
}

function budgetIfNeeded(value: SandboxValue, {budget, context}: Pick<PromiseResolutionOptions, "budget" | "context">): SandboxValue {
  // Guest execution and host bridges admit values before passing them to a resolver.
  // Standalone native resolution still checks newly supplied data.
  return budget === undefined || context !== undefined ? value : allocateProducedSandboxValue(value, budget);
}

function isPromiseLike(
  value: SandboxValue | Promise<SandboxValue> | PromiseLike<SandboxValue>
): value is PromiseLike<SandboxValue> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then: unknown }).then === "function" &&
    !isSandboxClosure(value) &&
    !isSandboxPromise(value)
  );
}
import { promiseReplayContext } from "./promise-replay.js";
