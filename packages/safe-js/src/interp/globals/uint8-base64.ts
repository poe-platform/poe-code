import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { requireUint8Array, typedArrayStorage } from "../typed-array.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, setSandboxPrototype } from "../object-model.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { reflectionMethods } from "../reflection-frame.js";
import { retainValues } from "../resources.js";

const alphabets = {
  base64: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
  base64url: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
};
type ChunkMode = "loose" | "strict" | "stop-before-partial";
interface Base64Options {
  phase: string; alphabet?: string; omitPadding?: boolean; mode?: ChunkMode; property?: PropertyOperationState;
}
interface Base64DecodeState {
  phase: string; bytes: number[]; chunk: number[]; read: number; index: number; maxLength: number; final?: boolean; error?: string;
}

export function installUint8Base64(realmBudget: Budget, constructor: SandboxClosure, prototype: SandboxObject): void {
  const fromBase64 = createSandboxClosure({
    guest: true, sandbox: true, name: "fromBase64", length: 1,
    call: async ([text, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (typeof text !== "string") throw new TypeError("Base64 input must be a string.");
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {options: {phase: "alphabet"}} : frame.state ??= {options: {phase: "alphabet"}}) as {
        options: Base64Options; decode?: Base64DecodeState; value?: Uint8Array<ArrayBuffer>; lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [text, options, state as unknown as SandboxValue]);
      try {
        await base64Options(options, false, budget, state.options, context);
        const result = state.decode ??= {phase: "read", bytes: [], chunk: [], read: 0, index: 0, maxLength: Number.MAX_SAFE_INTEGER};
        decodeBase64(text, state.options.alphabet!, state.options.mode!, budget, result);
        if (result.error !== undefined) throw new SyntaxError(result.error);
        if (state.value === undefined) {
          budget.provisionDataUsage(result.bytes.length * 2 + 3)();
          state.value = new Uint8Array(result.bytes);
          setSandboxPrototype(state.value.buffer, getSandboxPrototype(state.value.buffer, budget), budget);
        }
        setSandboxPrototype(state.value, prototype, budget, true, state.lookup ??= {});
        return state.value;
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  Object.defineProperty(materializeFunctionProperties(constructor), "fromBase64", {
    value: fromBase64, writable: true, configurable: true
  });
  registerIntrinsicFunction(realmBudget, fromBase64);
  reflectionMethods.set(fromBase64, "Uint8Array.fromBase64");
  Object.defineProperties(prototype, {
    toBase64: {
      writable: true, configurable: true,
      value: createSandboxClosure({
        guest: true, sandbox: true, name: "toBase64", length: 0,
        call: async ([options], context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const value = requireUint8Array(context?.thisValue);
          const frame = context?.reflectionFrame;
          const state = (frame === undefined ? {phase: "options", options: {phase: "alphabet"}, index: 0, result: ""}
            : frame.state ??= {phase: "options", options: {phase: "alphabet"}, index: 0, result: ""}) as {
            phase: string; options: Base64Options; index: number; result: string; length?: number; pending?: string;
          };
          const release = retainValues(budget, () => [value, options, state as unknown as SandboxValue]);
          try {
            if (state.phase === "options") {
              await base64Options(options, true, budget, state.options, context);
              state.length = typedArrayStorage(value, true).length;
              state.phase = "reserve";
            }
            const {alphabet, omitPadding} = state.options, length = state.length!;
            if (state.phase === "reserve") {
              budget.provisionDataUsage(omitPadding ? Math.ceil(length * 4 / 3) : Math.ceil(length / 3) * 4)();
              state.phase = "read";
            }
            while (state.index < length) {
              if (state.phase === "read") {
                budget.visitNode();
                const index = state.index;
                const a = value[index], b = value[index + 1] ?? 0, c = value[index + 2] ?? 0;
                const chunk = alphabet![a >> 2] + alphabet![((a & 3) << 4) | (b >> 4)]
                  + (index + 1 < length ? alphabet![((b & 15) << 2) | (c >> 6)] : omitPadding ? "" : "=")
                  + (index + 2 < length ? alphabet![c & 63] : omitPadding ? "" : "=");
                state.pending = state.result + chunk;
                state.phase = "admit";
              }
              state.result = budget.allocateString(state.pending!);
              delete state.pending;
              state.index = Math.min(state.index + 3, length);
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
    setFromBase64: {
      writable: true, configurable: true,
      value: createSandboxClosure({
        guest: true, sandbox: true, name: "setFromBase64", length: 1,
        call: async ([text, options], context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const value = requireUint8Array(context?.thisValue);
          if (typeof text !== "string") throw new TypeError("Base64 input must be a string.");
          const frame = context?.reflectionFrame;
          const state = (frame === undefined ? {options: {phase: "alphabet"}} : frame.state ??= {options: {phase: "alphabet"}}) as {
            options: Base64Options; decode?: Base64DecodeState;
          };
          const release = retainValues(budget, () => [value, text, options, state as unknown as SandboxValue]);
          try {
            await base64Options(options, false, budget, state.options, context);
            const result = state.decode ??= {phase: "read", bytes: [], chunk: [], read: 0, index: 0, maxLength: typedArrayStorage(value, true).length};
            decodeBase64(text, state.options.alphabet!, state.options.mode!, budget, result);
            for (let index = 0; index < result.bytes.length; index++) value[index] = result.bytes[index];
            if (result.error !== undefined) throw new SyntaxError(result.error);
            return { read: result.read, written: result.bytes.length };
          } catch (error) {
            if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
            throw error;
          } finally { release(); }
        }
      })
    }
  });
  reflectionMethods.set(prototype.toBase64 as SandboxClosure, "Uint8Array.toBase64");
  reflectionMethods.set(prototype.setFromBase64 as SandboxClosure, "Uint8Array.setFromBase64");
}

async function base64Options(options: SandboxValue, encode: boolean, budget: Budget, state: Base64Options, context?: SandboxCallContext): Promise<void> {
  if (options !== undefined && (options === null || typeof options !== "object"))
    throw new TypeError("Base64 options must be an object.");
  if (state.phase === "alphabet") {
    const alphabet = options === undefined ? undefined : await sandboxGetProperty(options, "alphabet", options, budget, context, undefined, state.property ??= {phase: "init"});
    delete state.property;
    if (alphabet !== undefined && alphabet !== "base64" && alphabet !== "base64url")
      throw new TypeError("Invalid base64 alphabet.");
    state.alphabet = alphabets[alphabet ?? "base64"];
    state.phase = "option";
  }
  if (state.phase === "option") {
    const option = options === undefined ? undefined : await sandboxGetProperty(options, encode ? "omitPadding" : "lastChunkHandling", options, budget, context, undefined, state.property ??= {phase: "init"});
    delete state.property;
    if (encode) state.omitPadding = Boolean(option);
    else {
      if (option !== undefined && option !== "loose" && option !== "strict" && option !== "stop-before-partial")
        throw new TypeError("Invalid base64 lastChunkHandling.");
      state.mode = option ?? "loose";
    }
    state.phase = "done";
  }
}

function decodeBase64(text: string, alphabet: string, mode: ChunkMode, budget: Budget, state: Base64DecodeState): void {
  const {bytes, chunk, maxLength} = state;
  const skipWhitespace = () => {
    while (state.index < text.length) {
      const code = text.charCodeAt(state.index);
      if (code !== 9 && code !== 10 && code !== 12 && code !== 13 && code !== 32) break;
      budget.visitNode();
      state.index++;
    }
  };
  try {
    if (maxLength === 0) state.phase = "done";
    while (state.phase !== "done") {
      if (state.phase === "read") {
        skipWhitespace();
        if (state.index === text.length) {
          if (chunk.length === 0) {state.read = state.index; state.phase = "done"; continue;}
          if (mode === "stop-before-partial") {state.phase = "done"; continue;}
          if (mode === "strict" || chunk.length === 1) throw new SyntaxError("Incomplete base64 chunk.");
          state.final = true;
          state.phase = "append";
        } else {
          budget.visitNode();
          const char = text[state.index++];
          if (char === "=") {
            if (chunk.length < 2) throw new SyntaxError("Invalid base64 padding.");
            state.phase = "padding";
          } else {
            const digit = alphabet.indexOf(char);
            if (digit < 0) throw new SyntaxError("Invalid base64 character.");
            const remaining = maxLength - bytes.length;
            if ((remaining === 1 && chunk.length === 2) || (remaining === 2 && chunk.length === 3)) {state.phase = "done"; continue;}
            chunk.push(digit);
            if (chunk.length < 4) continue;
            state.final = false;
            state.phase = "append";
          }
        }
      }
      if (state.phase === "padding") {
        skipWhitespace();
        if (chunk.length === 2) {
          if (state.index === text.length) {
            if (mode === "stop-before-partial") {state.phase = "done"; continue;}
            throw new SyntaxError("Incomplete base64 padding.");
          }
          if (text[state.index] === "=") {budget.visitNode(); state.index++;}
          else throw new SyntaxError("Unexpected input after base64 padding.");
        }
        state.phase = "trailing";
      }
      if (state.phase === "trailing") {
        skipWhitespace();
        if (state.index < text.length) throw new SyntaxError("Unexpected input after base64 padding.");
        state.final = true;
        state.phase = "append";
      }
      if (state.phase === "append") {
        if (state.final && mode === "strict" && ((chunk.length === 2 && (chunk[1] & 15) !== 0) || (chunk.length === 3 && (chunk[2] & 3) !== 0)))
          throw new SyntaxError("Nonzero unused base64 bits.");
        const length = bytes.length + chunk.length - 1;
        budget.allocateArrayLength(length);
        budget.provisionDataUsage(length + 1)();
        bytes.push((chunk[0] << 2) | (chunk[1] >> 4));
        if (chunk.length > 2) bytes.push(((chunk[1] & 15) << 4) | (chunk[2] >> 2));
        if (chunk.length > 3) bytes.push(((chunk[2] & 3) << 6) | chunk[3]);
        chunk.length = 0;
        state.read = state.index;
        state.phase = state.final || bytes.length === maxLength ? "done" : "read";
        delete state.final;
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    state.error = error.message;
    delete state.final;
    state.phase = "done";
  }
}
