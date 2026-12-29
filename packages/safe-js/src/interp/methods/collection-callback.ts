import type { Budget } from "../budget.js";
import { enterRunningState } from "../running-state.js";
import { createSandboxSet, type SandboxSet, type SandboxValue } from "../values.js";

type CallbackCursor = {
  budget: Budget;
  pending: SandboxSet;
};

const activeCallbacks = new WeakMap<
  object,
  { cursors: Set<CallbackCursor>; leaveRunning: () => void }
>();

export function enterKeyedCollectionCallback(
  target: object,
  keys: Iterable<SandboxValue>,
  budget: Budget,
  pending?: SandboxSet
): { pending: SandboxSet; next(): IteratorResult<SandboxValue>; leave(): void } {
  let state = activeCallbacks.get(target);
  if (state === undefined) {
    state = { cursors: new Set(), leaveRunning: enterRunningState(target) };
    activeCallbacks.set(target, state);
  }
  const cursor: CallbackCursor = { budget, pending: pending ?? createSandboxSet() };
  state.cursors.add(cursor);
  const leave = () => {
    if (!state.cursors.delete(cursor)) return;
    budget.setRetainedDataUsage(cursor, 0);
    budget.setRetainedValues(cursor, undefined);
    if (state.cursors.size === 0) {
      activeCallbacks.delete(target);
      state.leaveRunning();
    }
  };
  try {
    budget.setRetainedDataUsage(cursor, 1 + cursor.pending.values.size);
    budget.setRetainedValues(cursor, () => cursor.pending.values);
    for (const key of keys) {
      if (!cursor.pending.values.has(key)) {
        budget.visitNode();
        updatePendingKeys(cursor, "add", key);
      }
    }
  } catch (error) {
    leave();
    throw error;
  }
  return {
    pending: cursor.pending,
    next: () => {
      budget.visitNode();
      for (const key of cursor.pending.values) {
        cursor.pending.values.delete(key);
        budget.setRetainedDataUsage(cursor, 1 + cursor.pending.values.size);
        return { done: false, value: key };
      }
      return { done: true, value: undefined };
    },
    leave
  };
}

export function updateKeyedCollectionCallbacks(
  target: object,
  mutation: "add" | "delete" | "clear",
  key?: SandboxValue
): void {
  const state = activeCallbacks.get(target);
  if (state === undefined) return;
  for (const cursor of state.cursors) updatePendingKeys(cursor, mutation, key);
}

function updatePendingKeys(
  cursor: CallbackCursor,
  mutation: "add" | "delete" | "clear",
  key: SandboxValue
): void {
  const { budget } = cursor;
  const pending = cursor.pending.values;
  // Collection mutation and its cursor bookkeeping form one synchronous operation.
  // Charge initialization and traversal steps at their saved continuation points.
  if (mutation === "add") {
    const nextSize = pending.has(key) ? pending.size : pending.size + 1;
    budget.allocateCollectionEntries(nextSize);
    budget.setRetainedDataUsage(cursor, 1 + nextSize);
    pending.add(key);
  } else {
    if (mutation === "delete") pending.delete(key);
    else pending.clear();
    budget.setRetainedDataUsage(cursor, 1 + pending.size);
  }
}
