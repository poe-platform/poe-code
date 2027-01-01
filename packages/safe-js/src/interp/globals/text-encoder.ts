import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { accessorAdapter } from "../accessors.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxString } from "../string-coercion.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { checkTypedArrayAllocation, nativeTypedArrayView, requireUint8Array, typedArrayStorage } from "../typed-array.js";
import { typedArrayPrototypes } from "../typed-array-prototypes.js";
import { allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

export const textEncoderInstances = new WeakSet<object>();

export function createTextEncoderGlobal(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const encoder = new TextEncoder();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "TextEncoder", length: 0,
    call: () => { throw new TypeError("TextEncoder requires new."); },
    construct: async (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
        phase: string; selected?: SandboxValue; result?: Record<string, SandboxValue>;
        property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state as unknown as SandboxValue]);
      try {
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          state.selected = await sandboxGetProperty(target, "prototype", target, budget, context, undefined, state.property ??= {phase: "init"});
          delete state.property;
          if (state.selected === null || typeof state.selected !== "object")
            state.selected = getFunctionRealmPrototype(target, "TextEncoder", prototype);
          state.result = createIntrinsicObject();
          state.phase = "link";
        }
        if (state.phase === "link") {
          setSandboxPrototype(state.result!, state.selected as object, budget, true, state.lookup ??= {});
          delete state.lookup;
          textEncoderInstances.add(state.result!);
          state.phase = "admit";
        }
        return allocateProducedSandboxValue(state.result!, budget);
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    },
  });
  reflectionMethods.set(constructor, "TextEncoder.create");
  const encoding = createSandboxClosure({
    guest: true, sandbox: true, name: "get encoding", length: 0,
    call: (_args, context) => {
      if (!textEncoderInstances.has(context?.thisValue as object)) throw new TypeError("Incompatible TextEncoder receiver.");
      return "utf-8";
    },
  });
  const methods = ["encode", "encodeInto"].map(name => createSandboxClosure({
    guest: true, sandbox: true, name, length: name === "encode" ? 0 : 2,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      if (!textEncoderInstances.has(receiver as object)) throw new TypeError("Incompatible TextEncoder receiver.");
      const frame = context?.reflectionFrame;
      const initial = {phase: "convert", value: name === "encode" && args[0] === undefined ? "" : args[0], index: 0, length: 0};
      const state = (frame === undefined ? initial : frame.state ??= initial) as {
        phase: string; value: SandboxValue; text?: string; index: number; length: number;
      };
      const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
      try {
        if (state.phase === "convert") {
          if (state.value !== null && typeof state.value === "object")
            state.value = await objectToPrimitive(state.value, budget, context, new Set(), "string", false,
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          if (frame !== undefined) delete frame.conversion;
          state.phase = "string";
        }
        if (state.phase === "string") {
          state.text = await sandboxString(state.value, budget, context);
          state.phase = name === "encodeInto" ? "destination" : "count";
        }
        const text = state.text!;
        if (name === "encodeInto") {
          const destination = requireUint8Array(args[1]);
          if (state.phase === "destination") {
            state.length = Math.min(text.length, typedArrayStorage(destination).length);
            state.phase = "charge";
          }
          while (state.index < state.length) {
            const cost = Math.min(state.length - state.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
            budget.visitNode(cost); state.index += cost;
          }
          budget.provisionDataUsage(6)();
          const { read, written } = encoder.encodeInto(text, nativeTypedArrayView(destination) as Uint8Array);
          const result = { read, written };
          setSandboxPrototype(result, getSandboxPrototype(result, budget), budget);
          return result;
        }
        // Count UTF-8 bytes before allocating; lone surrogates encode as U+FFFD.
        while (state.index < text.length) {
          budget.visitNode();
          const code = text.codePointAt(state.index)!;
          state.length += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
          state.index += code > 0xffff ? 2 : 1;
        }
        checkTypedArrayAllocation(state.length, budget, 1);
        const bytes = encoder.encode(text);
        setSandboxPrototype(bytes.buffer, getSandboxPrototype(bytes.buffer, budget), budget);
        const bytePrototype = typedArrayPrototypes.get(budget.realm)?.get(Uint8Array);
        if (bytePrototype !== undefined) setSandboxPrototype(bytes, bytePrototype, budget);
        return bytes;
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    },
  }));
  reflectionMethods.set(methods[0], "TextEncoder.encode");
  reflectionMethods.set(methods[1], "TextEncoder.encodeInto");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    encoding: { get: accessorAdapter(encoding, "get"), enumerable: true, configurable: true },
    [Symbol.toStringTag]: { value: "TextEncoder", configurable: true },
  });
  for (const method of methods) Object.defineProperty(prototype, method.name!, { value: method, writable: true, enumerable: true, configurable: true });
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerBuiltinIdentities(realmBudget, { TextEncoder: constructor });
  for (const closure of [constructor, encoding, ...methods]) registerIntrinsicFunction(realmBudget, closure);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
