import { isFatalSandboxError, type Budget } from "../budget.js";
import { HostCallResumabilityError } from "../host-call.js";
import { isCapturedException } from "../exceptions.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { acquireSandboxIterator, closeIterator, getSandboxIterator, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import { retainValues } from "../resources.js";
import { isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";

export async function sumPrecise(source: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<number> {
  const frame = context?.reflectionFrame?.operation === "Math.sumPrecise" ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? {phase: "acquire", sum: 0n, sumSize: 1, special: undefined, minusZero: true, count: 0}) as {
    phase: string; sum: bigint; sumSize: number; special: number | undefined; minusZero: boolean; count: number;
    iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; property?: PropertyOperationState;
    current?: SandboxValue; closeMethod?: SandboxClosure; error?: "count" | "type";
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const caller: SandboxCallContext = {...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
    getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))};
  const bridge: SandboxCallContext = {...caller,
    getProperty: async (value, key, source, progress) => {
      const result = await caller.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: caller.invokeClosure ?? ((callee, args, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, args, budget, caller, receiver, construct, newTarget))
  };
  let iterator: SandboxIterator | undefined;
  const storage = new DataView(new ArrayBuffer(8));
  const checkData = createDataCheckpoint(budget, context);
  const release = retainValues(budget, () => [source, iterator?.retainedValue, state.current, state.sum,
    state.closeMethod, state.property, state.acquisition]);
  try {
    if (source === undefined || source === null) throw new TypeError("Math.sumPrecise requires an iterable.");
    if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
    while (state.phase !== "finish") {
      switch (state.phase) {
        case "acquire":
          iterator = context === undefined ? getSandboxIterator(source, budget)
            : await acquireSandboxIterator(source, budget, bridge, false, undefined, state.acquisition ??= {});
          if (iterator === undefined) throw new TypeError("Math.sumPrecise requires an iterable.");
          state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
          delete state.acquisition; state.phase = "step";
          checkData(source, 0, true);
          break;
        case "step":
          budget.visitNode(); state.phase = "next";
          break;
        case "next": {
          const next = iterator!.next();
          const result = iterator!.asynchronous || iterator!.generator ? await next : next;
          if ((typeof result !== "object" && typeof result !== "function") || result === null)
            throw new TypeError("Iterator result must be an object.");
          state.current = result as unknown as SandboxValue;
          state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
          state.phase = "done";
          break;
        }
        case "done": {
          const done = (await readIteratorResult(iterator!, state.current as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property;
          if (done) {delete state.current; delete state.iterator; state.phase = "finish";}
          else state.phase = "value";
          break;
        }
        case "value":
          state.current = (await readIteratorResult(iterator!, state.current as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property; state.phase = "sum";
          break;
        case "sum": {
          const current = state.current;
          if (state.count >= Number.MAX_SAFE_INTEGER || typeof current !== "number") {
            state.error = state.count >= Number.MAX_SAFE_INTEGER ? "count" : "type";
            delete state.current; state.phase = "close-method";
            break;
          }
          state.count++;
          if (!Object.is(current, -0)) state.minusZero = false;
          if (Number.isNaN(current)) state.special = NaN;
          else if (!Number.isFinite(current)) {
            state.special = state.special === undefined || state.special === current ? current : NaN;
          } else if (state.special === undefined) {
            // Every finite binary64 is an integer multiple of 2^-1074.
            storage.setFloat64(0, current);
            const bits = storage.getBigUint64(0);
            const exponent = Number((bits >> 52n) & 2047n);
            const fraction = bits & ((1n << 52n) - 1n);
            const significand = exponent === 0 ? fraction : (1n << 52n) | fraction;
            const units = significand << BigInt(Math.max(0, exponent - 1));
            state.sum += bits >> 63n ? -units : units;
          }
          delete state.current; state.phase = "step";
          const size = state.sum.toString(16).length;
          checkData(source, Math.max(0, size - state.sumSize));
          state.sumSize = size;
          break;
        }
        case "close-method":
        case "close":
          try {
            if (state.iterator?.kind === "guest") {
              if (state.phase === "close-method") {
                const close = await bridge.getProperty!(state.iterator.value, "return");
                if (close === null || close === undefined) {state.phase = "throw"; break;}
                if (!isSandboxClosure(close)) throw new TypeError("Iterator return must be callable.");
                state.closeMethod = close; state.phase = "close";
              }
              await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, state.iterator.value);
            } else await closeIterator(iterator!, true);
          } catch (caught) {
            const error = isCapturedException(caught) ? caught.reason : caught;
            if (isFatalSandboxError(error) || error instanceof HostCallResumabilityError) throw error;
          }
          delete state.closeMethod; delete state.property; state.phase = "throw";
          break;
        case "throw":
          throw state.error === "count" ? new RangeError("Math.sumPrecise received too many elements.")
            : new TypeError("Math.sumPrecise requires number elements.");
        default: throw new TypeError("Invalid Math.sumPrecise iteration phase.");
      }
    }
    if (state.special !== undefined) return state.special;
    if (state.minusZero) return -0;
    let sum = state.sum;
    const sign = sum < 0n ? -1 : 1;
    if (sum < 0n) sum = -sum;
    // Round once to 53 significant bits, with ties to even.
    const shift = Math.max(0, sum.toString(2).length - 53);
    let rounded = sum >> BigInt(shift);
    if (shift > 0) {
      const remainder = sum - (rounded << BigInt(shift));
      const half = 1n << BigInt(shift - 1);
      if (remainder > half || (remainder === half && (rounded & 1n) === 1n)) rounded++;
    }
    return sign * Number(rounded) * 2 ** (shift - 1074);
  } finally { release(); }
}
