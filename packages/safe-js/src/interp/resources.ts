import { AsyncLocalStorage } from "#safe-js-platform";
import type { Budget } from "./budget.js";

export type RunResources = {
  signal: AbortSignal;
  functionSourceText?: boolean;
  hostDataMetadata?: boolean;
  identifyHostReference?: (value: object) => string | undefined;
  // Ordinary run() data must remain directly cloneable by native structuredClone.
  nativeDataResults?: boolean;
  sourceLocation?: (position: { line: number; column: number }) => { filename: string; line: number; column: number } | undefined;
  // Explicit host authority for suspending a guest agent, never the host event loop.
  canBlock?: boolean;
  // Cancellation is catchable; suspended references survive until disposal.
  referenceReleases: Set<() => void>;
  queuedPromiseJobs?: Set<import("./values.js").SandboxPromise | import("./values.js").SandboxClosure>;
  promiseTracker?: import("./promise-tracker.js").SandboxPromiseRejectionTracker;
  reportError?: (reason: unknown) => void;
  add(close: () => Promise<void>): void | (() => void);
};

export const runResources = new AsyncLocalStorage<RunResources>();

export function retainValues(
  budget: Budget,
  values: () => Iterable<unknown>
): () => void {
  const retained = {};
  budget.setRetainedValues(retained, values);
  const pending = runResources.getStore()?.referenceReleases;
  const release = () => {
    budget.setRetainedValues(retained, undefined);
    pending?.delete(release);
  };
  pending?.add(release);
  return release;
}

export async function withRunResources<Result>(
  signal: AbortSignal | undefined,
  execute: () => Promise<Result>
): Promise<Result> {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  const cleanups = new Set<() => Promise<void>>();
  let failure: { reason: unknown } | undefined;
  const resources: RunResources = {
    signal: controller.signal,
    nativeDataResults: true,
    referenceReleases: new Set(),
    reportError(reason) {
      failure ??= { reason };
      controller.abort(failure.reason);
    },
    add(close) {
      cleanups.add(close);
      return () => { cleanups.delete(close); };
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  let result!: Result;
  let errors: unknown[] = [];
  try {
    result = await runResources.run(resources, execute);
  } catch (error) {
    failure ??= { reason: error };
  } finally {
    signal?.removeEventListener("abort", cancel);
    controller.abort(new Error("SafeJS run finished."));
    for (const release of resources.referenceReleases) release();
    resources.referenceReleases.clear();
    const outcomes = await Promise.allSettled(
      [...cleanups].map((close) => Promise.resolve().then(close))
    );
    errors = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []));
  }
  if (failure !== undefined) throw failure.reason;
  if (errors.length > 0) throw new AggregateError(errors, "SafeJS resource cleanup failed.");
  return result;
}
