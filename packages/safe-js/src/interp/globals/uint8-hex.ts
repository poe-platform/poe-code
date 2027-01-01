import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { reflectionMethods } from "../reflection-frame.js";
import { retainValues } from "../resources.js";
import { checkTypedArrayAllocation, requireUint8Array, typedArrayStorage } from "../typed-array.js";
import { createSandboxClosure, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, setSandboxPrototype } from "../object-model.js";

const hexDigits = "0123456789abcdef";

export function installUint8Hex(realmBudget: Budget, constructor: SandboxClosure, prototype: SandboxObject): void {
  const fromHex = createSandboxClosure({
    guest: true, sandbox: true, name: "fromHex", length: 1,
    call: ([text], executionContext) => {
      const budget = realmBudget.forExecution(executionContext?.execution?.budget ?? realmBudget);
      if (typeof text !== "string") throw new TypeError("Hex input must be a string.");
      if (text.length % 2 !== 0) throw new SyntaxError("Hex input must have an even length.");
      const frame = executionContext?.reflectionFrame;
      const state = (frame === undefined ? {index: 0, length: text.length / 2} : frame.state ??= {index: 0, length: text.length / 2}) as {
        index: number; length: number; value?: Uint8Array<ArrayBuffer>; lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state as unknown as SandboxValue]);
      try {
        if (state.value === undefined) {
          checkTypedArrayAllocation(state.length, budget, 1);
          state.value = new Uint8Array(state.length);
          setSandboxPrototype(state.value.buffer, getSandboxPrototype(state.value.buffer, budget), budget);
        }
        decodeHexInto(text, state.value, budget, state);
        setSandboxPrototype(state.value, prototype, budget, true, state.lookup ??= {});
        return state.value;
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  Object.defineProperty(materializeFunctionProperties(constructor), "fromHex", {
    value: fromHex, writable: true, configurable: true
  });
  registerIntrinsicFunction(realmBudget, fromHex);
  reflectionMethods.set(fromHex, "Uint8Array.fromHex");
  Object.defineProperties(prototype, {
    toHex: {
      writable: true, configurable: true,
      value: createSandboxClosure({
        guest: true, sandbox: true, name: "toHex", length: 0,
        call: (_args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const value = requireUint8Array(context?.thisValue);
          const frame = context?.reflectionFrame;
          const state = (frame === undefined ? {phase: "reserve", index: 0, length: typedArrayStorage(value, true).length, result: ""}
            : frame.state ??= {phase: "reserve", index: 0, length: typedArrayStorage(value, true).length, result: ""}) as {
            phase: string; index: number; length: number; result: string; pending?: string;
          };
          const release = retainValues(budget, () => [value, state as unknown as SandboxValue]);
          try {
            if (state.phase === "reserve") {
              budget.provisionDataUsage(state.length * 2)();
              state.phase = "read";
            }
            while (state.index < state.length) {
              if (state.phase === "read") {
                budget.visitNode();
                const byte = value[state.index];
                state.pending = state.result + hexDigits[byte >> 4] + hexDigits[byte & 15];
                state.phase = "admit";
              }
              state.result = budget.allocateString(state.pending!);
              delete state.pending;
              state.index++;
              state.phase = "read";
            }
            return state.result;
          } catch (error) {
            if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
            throw error;
          } finally { release(); }
        }
      })
    },
    setFromHex: {
      writable: true, configurable: true,
      value: createSandboxClosure({
        guest: true, sandbox: true, name: "setFromHex", length: 1,
        call: ([text], context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const value = requireUint8Array(context?.thisValue);
          if (typeof text !== "string") throw new TypeError("Hex input must be a string.");
          const frame = context?.reflectionFrame;
          const state = (frame === undefined ? {index: 0, length: Math.min(text.length / 2, typedArrayStorage(value, true).length)}
            : frame.state ??= {index: 0, length: Math.min(text.length / 2, typedArrayStorage(value, true).length)}) as {index: number; length: number};
          if (text.length % 2 !== 0) throw new SyntaxError("Hex input must have an even length.");
          try {
            decodeHexInto(text, value, budget, state);
            return { read: state.index * 2, written: state.index };
          } catch (error) {
            if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
            throw error;
          }
        }
      })
    }
  });
  reflectionMethods.set(prototype.toHex as SandboxClosure, "Uint8Array.toHex");
  reflectionMethods.set(prototype.setFromHex as SandboxClosure, "Uint8Array.setFromHex");
}

function decodeHexInto(text: string, value: Uint8Array<ArrayBuffer>, budget: Budget, state: {index: number; length: number}): void {
  while (state.index < state.length) {
    budget.visitNode();
    const high = hexNibble(text.charCodeAt(state.index * 2));
    const low = hexNibble(text.charCodeAt(state.index * 2 + 1));
    if (high < 0 || low < 0) throw new SyntaxError("Invalid hexadecimal digit.");
    value[state.index] = high * 16 + low;
    state.index++;
  }
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}
