import type { PropertyOperationState } from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { sandboxIsExtensible, sandboxPreventExtensions } from "./guest-proxy-extensibility.js";
import { sandboxOwnKeys } from "./guest-proxy-own-keys.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { defineDataProperty } from "./globals/object-array.js";
import { retainValues } from "./resources.js";

export async function testGuestProxyIntegrity(
  value: SandboxValue, level: "sealed" | "frozen", budget: Budget, context?: SandboxCallContext
): Promise<boolean> {
  const frame = context?.reflectionFrame;
  const initial = {phase: "extensible", keys: [], index: 0};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: "extensible" | "keys" | "descriptor";
    keys: Array<string | symbol>; index: number; property?: PropertyOperationState;
  };
  const release = retainValues(budget, () => [value, state.keys, state.property]);
  try {
    if (state.phase === "extensible") {
      if (await sandboxIsExtensible(value, budget, context, state.property ??= {phase: "init"})) return false;
      delete state.property;
      state.phase = "keys";
    }
    if (state.phase === "keys") {
      state.keys = await sandboxOwnKeys(value, budget, context, state.property ??= {phase: "init"});
      delete state.property;
      state.phase = "descriptor";
    }
    for (; state.index < state.keys.length; state.index++) {
      if (state.property === undefined) budget.visitNode();
      const descriptor = await sandboxGetOwnPropertyDescriptor(value, state.keys[state.index], budget, context, state.property ??= {phase: "init"});
      delete state.property;
      if (descriptor === undefined) continue;
      if (descriptor.configurable || (level === "frozen" && "value" in descriptor && descriptor.writable))
        return false;
    }
    return true;
  } finally {
    release();
  }
}

export async function setGuestProxyIntegrity(
  value: SandboxValue, level: "sealed" | "frozen", budget: Budget, context?: SandboxCallContext
): Promise<SandboxValue> {
  const frame = context?.reflectionFrame;
  const initial = {phase: "prevent", keys: [], index: 0};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: "prevent" | "keys" | "descriptor" | "define";
    keys: Array<string | symbol>; index: number; property?: PropertyOperationState; writable?: false;
  };
  const release = retainValues(budget, () => [value, state.keys, state.property]);
  try {
    if (state.phase === "prevent") {
      if (!await sandboxPreventExtensions(value, budget, context, state.property ??= {phase: "init"}))
        throw new TypeError("Proxy refused preventExtensions.");
      delete state.property;
      state.phase = "keys";
    }
    if (state.phase === "keys") {
      state.keys = await sandboxOwnKeys(value, budget, context, state.property ??= {phase: "init"});
      delete state.property;
      state.phase = "descriptor";
    }
    for (; state.index < state.keys.length; state.index++) {
      const key = state.keys[state.index];
      if (state.phase === "descriptor") {
        if (state.property === undefined) budget.visitNode();
        if (level === "frozen") {
          const descriptor = await sandboxGetOwnPropertyDescriptor(value, key, budget, context, state.property ??= {phase: "init"});
          delete state.property;
          if (descriptor === undefined) continue;
          if ("value" in descriptor) state.writable = false;
        }
        state.phase = "define";
      }
      const attributes: PropertyDescriptor = {configurable: false};
      if (state.writable === false) attributes.writable = false;
      await defineDataProperty(value, key, attributes, budget, context, true, state.property ??= {phase: "init"});
      delete state.property;
      delete state.writable;
      state.phase = "descriptor";
    }
    return value;
  } finally {
    release();
  }
}
