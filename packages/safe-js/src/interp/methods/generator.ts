import {TailCallHandoff} from "../tail-call.js";
import { generatorIterator } from "../iteration.js";
import { awaitGeneratorRequest, enqueueAsyncGeneratorRequest, finishGeneratorRequest, type AsyncGeneratorDriver } from "../async-generator-driver.js";
import { getGeneratorOrigin } from "../closure-origin.js";
import {
  allocateProducedSandboxValue,
  createSandboxClosure,
  createSandboxPromise,
  isSandboxGenerator,
  type SandboxCallContext,
  type SandboxGenerator,
  type SandboxValue
} from "../values.js";
import type { Budget } from "../budget.js";

const generatorMethodNames = new Set(["next", "return", "throw"] as const);
type GeneratorMethodName = "next" | "return" | "throw";

export function getGeneratorMember(
  target: SandboxGenerator,
  property: string | number,
  budget: Budget
): SandboxValue | undefined {
  if (typeof property !== "string" || !generatorMethodNames.has(property as GeneratorMethodName)) {
    return undefined;
  }

  return createSandboxClosure({
    sandbox: true,
    name: property,
    call: ([value], context) => callGeneratorMethod(target, property as GeneratorMethodName, value, budget, context, target.async === true)
  });
}

export function callGeneratorMethod(
  target: SandboxValue,
  method: GeneratorMethodName,
  value: SandboxValue,
  budget: Budget,
  context: SandboxCallContext | undefined,
  async: boolean
): SandboxValue | Promise<SandboxValue> {
  if (async && context?.reflectionFrame?.operation === `AsyncGenerator.${method}`) {
    const driver = context.reflectionFrame.state as AsyncGeneratorDriver;
    const promise = context.reflectionFrame.returnValue!;
    return (driver.preparation === undefined ? finishGeneratorRequest(driver, budget, context)
      : awaitGeneratorRequest(driver, driver.preparation.value, "return", budget, context)).then(() => promise);
  }
  if (async && isSandboxGenerator(target) && target.async === true)
    return enqueueAsyncGeneratorRequest(target, method, value, budget, context);
  const result = (async () => {
    if (!isSandboxGenerator(target) || (target.async === true) !== async)
      throw new TypeError(`${async ? "AsyncGenerator" : "Generator"}.${method} requires a matching generator receiver.`);
    if (!async && context?.executeSyncFrame !== undefined) {
      if (target.state === "running" || getGeneratorOrigin(target)?.checkpoint)
        throw new TypeError("Generator is already executing.");
      const result = await context.executeSyncFrame(target, {type: method === "next" ? "normal" : method, value});
      if (result instanceof TailCallHandoff) throw new TypeError("Invalid generator tail completion.");
      return result;
    }
    const iterator = generatorIterator(target, budget, context);
    const result = await iterator[method]!(value);
    return allocateProducedSandboxValue(result as unknown as SandboxValue, budget);
  })();
  return async ? createSandboxPromise(result) : result;
}
