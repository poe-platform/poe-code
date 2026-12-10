import { listenForAbort } from "./io.js";

export interface AbortSignalScope {
  readonly signal: AbortSignal;
  dispose(): void;
}

export function composeAbortSignals(signals: readonly AbortSignal[]): AbortSignalScope {
  const controller = new AbortController();
  const listeners = new Map<AbortSignal, () => void>();
  const dispose = (): void => {
    for (const [signal, listener] of listeners) signal.removeEventListener("abort", listener);
    listeners.clear();
  };
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return { signal: controller.signal, dispose };
    }
  }
  try {
    for (const signal of new Set(signals)) {
      const listener = (): void => {
        dispose();
        controller.abort(signal.reason);
      };
      listeners.set(signal, listener);
      signal.addEventListener("abort", listener, { once: true });
      if (signal.aborted) listener();
      if (controller.signal.aborted) break;
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { signal: controller.signal, dispose };
}

export async function abortable<Value>(pending: Promise<Value>, signal?: AbortSignal): Promise<Value> {
  if (!signal) return pending;
  let dispose: (() => void) | undefined;
  try {
    return await new Promise<Value>((resolve, reject) => {
      pending.then(resolve, reject);
      dispose = listenForAbort(signal, () => reject(signal.reason));
      if (signal.aborted) reject(signal.reason);
    });
  } finally {
    dispose?.();
  }
}
