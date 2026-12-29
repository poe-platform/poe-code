import type { ReflectionFrame } from "../reflection-frame.js";
import type { Budget } from "../budget.js";
import {
  createSandboxClosure,
  createSandboxSet,
  isSandboxClosure,
  isSandboxMap,
  type SandboxClosure,
  type SandboxMap,
  type SandboxSet,
  type SandboxValue
} from "../values.js";
import { assertCollectionMutable } from "../running-state.js";
import { createSandboxCollectionIterator } from "../collection-iterator.js";
import { enterKeyedCollectionCallback, updateKeyedCollectionCallbacks } from "./collection-callback.js";
import { retainValues } from "../resources.js";

export type MapMethodName =
  | "get"
  | "set"
  | "getOrInsert"
  | "getOrInsertComputed"
  | "has"
  | "delete"
  | "clear"
  | "forEach"
  | "keys"
  | "values"
  | "entries";

export type MapMethodOptions = {
  budget: Budget;
  callClosure: (
    closure: SandboxClosure,
    args: readonly SandboxValue[],
    stack: readonly string[],
    thisValue?: SandboxValue
  ) => Promise<SandboxValue>;
};

export const mapMethodNames = new Set<MapMethodName>([
  "get",
  "set",
  "getOrInsert",
  "getOrInsertComputed",
  "has",
  "delete",
  "clear",
  "forEach",
  "keys",
  "values",
  "entries"
]);

export function isMapMethodName(value: string | number): value is MapMethodName {
  return typeof value === "string" && mapMethodNames.has(value as MapMethodName);
}

export function getMapMember(
  target: SandboxMap,
  property: string | number,
  options: MapMethodOptions
): SandboxValue | undefined {
  if (property === "size") {
    return target.entries.size;
  }

  if (!isMapMethodName(property)) {
    return undefined;
  }

  return createSandboxClosure({
    sandbox: true,
    call: (args, context) => {
      const receiver = context?.thisValue;
      if (!isSandboxMap(receiver)) throw new TypeError(`Map#${property} requires a Map receiver.`);
      return callMapMethod(receiver, property, args, options, context?.stack ?? [], context?.reflectionFrame);
    },
    name: property
  });
}

export async function callMapMethod(
  target: SandboxMap,
  methodName: MapMethodName,
  args: readonly SandboxValue[],
  options: MapMethodOptions,
  stack: readonly string[] = [],
  frame?: ReflectionFrame
): Promise<SandboxValue> {
  switch (methodName) {
    case "get":
      return target.entries.get(args[0]);
    case "getOrInsert":
    case "getOrInsertComputed": {
      const callback = args[1];
      if (methodName === "getOrInsertComputed" && !isSandboxClosure(callback))
        throw new TypeError("Map.prototype.getOrInsertComputed requires a callback function.");
      const key = args[0] === 0 ? 0 : args[0];
      if (frame?.state === undefined && target.entries.has(key)) return target.entries.get(key);
      const state = (frame?.state ?? {phase: methodName === "getOrInsertComputed" ? "call" : "store", value: args[1]}) as {phase: string; value: SandboxValue};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(options.budget, () => [target, key, callback, state]);
      try {
        if (state.phase === "call") {
          state.value = await options.callClosure(callback as SandboxClosure, [key], stack);
          state.phase = "store";
        }
        // The callback can create, delete or replace this key. Update the live
        // entry in place, preserving its current insertion order.
        assertCollectionMutable(target);
        const exists = target.entries.has(key);
        options.budget.allocateCollectionEntries(target.entries.size + (exists ? 0 : 1));
        if (!exists) updateKeyedCollectionCallbacks(target, "add", key);
        target.entries.set(key, state.value);
        return state.value;
      } finally { release(); }
    }
    case "set": {
      assertCollectionMutable(target);
      const exists = target.entries.has(args[0]);
      const nextSize = exists ? target.entries.size : target.entries.size + 1;
      options.budget.allocateCollectionEntries(nextSize);
      if (!exists) updateKeyedCollectionCallbacks(target, "add", args[0]);
      target.entries.set(args[0], args[1]);
      return target;
    }
    case "has":
      return target.entries.has(args[0]);
    case "delete": {
      assertCollectionMutable(target);
      const deleted = target.entries.delete(args[0]);
      if (deleted) updateKeyedCollectionCallbacks(target, "delete", args[0]);
      return deleted;
    }
    case "clear":
      assertCollectionMutable(target);
      target.entries.clear();
      updateKeyedCollectionCallbacks(target, "clear");
      return undefined;
    case "forEach": {
      const callback = args[0];
      if (!isSandboxClosure(callback)) {
        throw new TypeError("Map.prototype.forEach requires a callback function.");
      }
      const callbackFrame = frame?.operation === "Map.forEach" ? frame : undefined;
      const state = (callbackFrame?.state ?? {phase: "init", pending: createSandboxSet()}) as {
        phase: "init" | "next" | "call"; pending: SandboxSet; key?: SandboxValue; value?: SandboxValue;
      };
      if (callbackFrame !== undefined) callbackFrame.state = state;
      const cursor = enterKeyedCollectionCallback(target, state.phase === "init" ? target.entries.keys() : [], options.budget, state.pending);
      if (state.phase === "init") state.phase = "next";
      const release = retainValues(options.budget, () => [target, ...args, state]);
      try {
        while (true) {
          if (state.phase === "next") {
            const entry = cursor.next();
            if (entry.done) return undefined;
            state.key = entry.value;
            state.value = target.entries.get(entry.value);
            state.phase = "call";
          }
          await options.callClosure(callback, [state.value, state.key, target], stack, args[1]);
          state.phase = "next";
          delete state.key;
          delete state.value;
        }
      } finally { release(); cursor.leave(); }
    }
    case "keys":
    case "values":
    case "entries":
      return createSandboxCollectionIterator(target, methodName, options.budget);
  }
}
