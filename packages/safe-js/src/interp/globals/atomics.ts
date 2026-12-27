import type { Budget } from "../budget.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, registerIntrinsicFunction, registerIntrinsicObject } from "../object-model.js";
import { retainValues, runResources } from "../resources.js";
import { waitForAtomicValue, notifyAtomicWaiters } from "../atomic-wait.js";
import { atomicWaitStates, atomicWaitOrders } from "../atomic-wait-state.js";
import { promiseReplayContext } from "../promise-replay.js";
import { sandboxNumber } from "../string-coercion.js";
import { isNumericTypedArray, typedArrayStorage, nativeTypedArrayView } from "../typed-array.js";
import { allocateProducedSandboxValue, createSandboxClosure, type SandboxObject } from "../values.js";
import { isSandboxSharedArrayBuffer } from "../shared-array-buffer.js";
import { createPendingPromiseCapability } from "../promise.js";
import { sandboxBigInt } from "./bigint.js";

const atomicMethods = {
  add: Atomics.add, and: Atomics.and, compareExchange: Atomics.compareExchange,
  exchange: Atomics.exchange, isLockFree: Atomics.isLockFree, load: Atomics.load,
  or: Atomics.or, store: Atomics.store, sub: Atomics.sub,
  wait: Atomics.wait,
  waitAsync: Reflect.get(Atomics, "waitAsync") as (...args: unknown[]) => unknown,
  notify: Atomics.notify, xor: Atomics.xor
};
const integerArrayTypes = new Set<unknown>([
  Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array,
  BigInt64Array, BigUint64Array
]);
const nativePause = Reflect.get(Atomics, "pause") as (() => void) | undefined;

export function createAtomicsGlobal(realmBudget: Budget): SandboxObject {
  const atomics = createIntrinsicObject({});
  for (const [name, method] of Object.entries(atomicMethods)) {
    const closure = createSandboxClosure({
      sandbox: true, guest: true, name, length: method.length,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const values: Array<number | bigint> = [];
        const release = retainValues(budget, () => [...args, ...values]);
        try {
          budget.visitNode();
          if (name === "isLockFree") return Reflect.apply(method, Atomics, [Math.trunc(await sandboxNumber(args[0], budget, context))]) as boolean;
          const [view, requestedIndex] = args;
          if (!isNumericTypedArray(view)) throw new TypeError("Atomics requires an integer typed array.");
          const storage = typedArrayStorage(view, true);
          const waitable = name === "wait" || name === "waitAsync" || name === "notify";
          if (waitable ? storage.Native !== Int32Array && storage.Native !== BigInt64Array : !integerArrayTypes.has(storage.Native))
            throw new TypeError("Invalid typed array for Atomics operation.");
          const shared=isSandboxSharedArrayBuffer(storage.buffer);
          if ((name === "wait" || name === "waitAsync") && !shared) throw new TypeError("Atomics.wait requires shared storage.");
          const number = await sandboxNumber(requestedIndex, budget, context);
          const index = Number.isNaN(number) ? 0 : Math.trunc(number);
          if (index < 0 || !Number.isSafeInteger(index) || index >= storage.length)
            throw new RangeError("Invalid atomic access index.");
          if (name === "notify") {
            const count=args[2]===undefined?undefined:await sandboxNumber(args[2], budget, context);
            // Non-shared notify returns zero without revalidating after coercion.
            return shared?await notifyAtomicWaiters(view as Int32Array | BigInt64Array,index,count):0;
          }
          if (name === "wait" || name === "waitAsync") {
            const expected=storage.Native===BigInt64Array?await sandboxBigInt(args[2],budget,context):await sandboxNumber(args[2],budget,context);
            const timeout=await sandboxNumber(args[3],budget,context);
            // SafeJS runs on a host event-loop agent that cannot suspend.
            if (name === "wait" && runResources.getStore()?.canBlock !== true) throw new TypeError("The sandbox agent cannot block in Atomics.wait.");
            const pending=await waitForAtomicValue(view as Int32Array | BigInt64Array,index,expected,timeout,budget);
            if (name === "wait") return pending.async ? await pending.value : pending.value;
            if (!pending.async) return allocateProducedSandboxValue({async:false,value:pending.value},budget);
            const capability=createPendingPromiseCapability(budget,context);
            const order = (atomicWaitOrders.get(budget) ?? 0) + 1;
            atomicWaitOrders.set(budget, order);
            atomicWaitStates.set(capability.promise, {
              view: view as Int32Array | BigInt64Array, index, order,
              timeout: Number.isNaN(timeout) ? Infinity : Math.max(0, timeout), startedAt: pending.startedAt ?? performance.now()
            });
            const signal=runResources.getStore()?.signal;
            void pending.value.then(
              value=>{if (!signal?.aborted) { atomicWaitStates.delete(capability.promise); return capability.resolve.call([value]); }},
              reason=>{if (!signal?.aborted) { atomicWaitStates.delete(capability.promise); return capability.reject.call([reason]); }}
            ).catch(error=>{if (!signal?.aborted) promiseReplayContext.getStore()?.fail(error);});
            return allocateProducedSandboxValue({async:true,value:capability.promise},budget);
          }
          for (let offset = 2; offset < method.length; offset++) {
            values.push(storage.Native === BigInt64Array || storage.Native === BigUint64Array
              ? await sandboxBigInt(args[offset], budget, context)
              : await sandboxNumber(args[offset], budget, context));
          }
          // Guest conversions above may detach, shrink, or regrow the storage.
          // Native invocation now receives primitives only and revalidates it.
          return Reflect.apply(method, Atomics, [nativeTypedArrayView(view), index, ...values]) as number | bigint;
        } finally { release(); }
      }
    });
    Object.defineProperty(atomics, name, { value: closure, writable: true, configurable: true });
    registerIntrinsicFunction(realmBudget, closure);
  }
  const pause = createSandboxClosure({
    sandbox: true, guest: true, name: "pause", length: 0,
    call: (_args, executionContext) => {
      const budget = realmBudget.forExecution(executionContext?.execution?.budget ?? realmBudget);
      budget.visitNode();
      // Current semantics ignore arguments, including on hosts with an older hint-count API.
      if (nativePause !== undefined) Reflect.apply(nativePause, Atomics, []);
      return undefined;
    }
  });
  Object.defineProperty(atomics, "pause", { value: pause, writable: true, configurable: true });
  registerIntrinsicFunction(realmBudget, pause);
  Object.defineProperty(atomics, Symbol.toStringTag, { value: "Atomics", configurable: true });
  registerBuiltinIdentities(realmBudget, { Atomics: atomics });
  registerIntrinsicObject(realmBudget, atomics);
  return atomics;
}
