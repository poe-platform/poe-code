import { assert, expect, it } from "vitest";
import { Budget } from "../interp/budget.js";
import { attachPendingPromiseReaction, createPendingPromiseCapability, pendingPromiseFulfillers } from "../interp/promise.js";
import { linkPromiseAggregateProducer, promiseContinuations, thenableContinuations } from "../interp/promise-continuations.js";
import { SandboxJobQueue } from "../interp/jobs.js";
import { unrepresentedPromiseContinuations } from "../interp/promise-tracker.js";
import { inMemoryRunSnapshots, serializeSafeJSSnapshot } from "./dump-format.js";

it("keeps unresolved replay metadata exclusive to trusted in-memory snapshots", () => {
  const {promise} = createPendingPromiseCapability(new Budget());
  unrepresentedPromiseContinuations.add(promise);
  const snapshot = {sourceHash: "source", promise};
  expect(() => serializeSafeJSSnapshot(snapshot)).toThrow("unrepresented promise continuation");
  inMemoryRunSnapshots.set(snapshot, undefined);
  expect(() => serializeSafeJSSnapshot(snapshot)).not.toThrow();
  expect(() => serializeSafeJSSnapshot({...snapshot, trustedRunReplay: true}))
    .toThrow("unrepresented promise continuation");
});

it("retains the guest promise target of a settled resolver in trusted replay", async () => {
  const {promise, resolve} = createPendingPromiseCapability(new Budget());
  unrepresentedPromiseContinuations.add(promise);
  resolve.call([7]);
  expect(await promise.promise).toBe(7);
  const snapshot = {sourceHash: "source", promise, resolve};
  inMemoryRunSnapshots.set(snapshot, undefined);
  const dumped = JSON.parse(serializeSafeJSSnapshot(snapshot)) as {
    heap: Record<string, {kind: string; promise?: {id: number}}>
  };
  const resolver = Object.values(dumped.heap).find(node => node.kind === "promise-resolver");
  assert(resolver?.promise !== undefined);
  expect(dumped.heap[String(resolver.promise.id)].kind).toBe("guest-promise");
});

it("keeps pending resolvers on the same trusted metadata path as their target", () => {
  const {promise, resolve} = createPendingPromiseCapability(new Budget());
  unrepresentedPromiseContinuations.add(promise);
  const snapshot = {sourceHash: "source", promise, resolve};
  inMemoryRunSnapshots.set(snapshot, undefined);
  const dumped = JSON.parse(serializeSafeJSSnapshot(snapshot)) as {heap?: Record<string, {kind: string}>};
  expect(Object.values(dumped.heap ?? {}).some(node => node.kind === "promise-resolver")).toBe(false);
});

it("keeps a replay-dependent producer graph exclusive to trusted snapshots", () => {
  const budget = new Budget();
  const source = createPendingPromiseCapability(budget);
  const result = createPendingPromiseCapability(budget);
  const reaction = createPendingPromiseCapability(budget);
  unrepresentedPromiseContinuations.add(source.promise);
  attachPendingPromiseReaction(source.promise, reaction, result.resolve, result.reject, budget);
  linkPromiseAggregateProducer(reaction.promise, result.promise);
  const snapshot = {sourceHash: "source", promise: result.promise, resolve: result.resolve};
  expect(() => serializeSafeJSSnapshot(snapshot)).toThrow("unrepresented promise continuation");
  inMemoryRunSnapshots.set(snapshot, undefined);
  const dumped = JSON.parse(serializeSafeJSSnapshot(snapshot)) as {heap?: Record<string, {kind: string}>};
  expect(Object.values(dumped.heap ?? {}).some(node =>
    ["pending-promise", "promise-reaction", "promise-resolver"].includes(node.kind))).toBe(false);
  expect(() => serializeSafeJSSnapshot({...snapshot})).toThrow("unrepresented promise continuation");
});

it("rejects running reaction components even in trusted snapshots", () => {
  const budget = new Budget();
  const source = createPendingPromiseCapability(budget);
  const result = createPendingPromiseCapability(budget);
  const reaction = createPendingPromiseCapability(budget);
  attachPendingPromiseReaction(source.promise, reaction, result.resolve, result.reject, budget);
  linkPromiseAggregateProducer(reaction.promise, result.promise);
  const continuation = promiseContinuations.get(reaction.promise);
  assert(continuation?.kind === "reaction");
  continuation.phase = "running";
  const snapshot = {sourceHash: "source", promise: result.promise, resolve: result.resolve};
  expect(() => serializeSafeJSSnapshot(snapshot)).toThrow("active promise reaction");
  inMemoryRunSnapshots.set(snapshot, undefined);
  expect(() => serializeSafeJSSnapshot(snapshot)).toThrow("active promise reaction");
  expect(() => serializeSafeJSSnapshot({...snapshot})).toThrow("active promise reaction");
});

it("keeps a nested intrinsic adoption of an opaque promise on the trusted legacy path", async () => {
  const budget = new Budget();
  const jobs = new SandboxJobQueue();
  const first = createPendingPromiseCapability(budget);
  const second = createPendingPromiseCapability(budget);
  const opaque = createPendingPromiseCapability(budget);
  unrepresentedPromiseContinuations.add(opaque.promise);
  await jobs.run(async () => {
    await first.resolve.call([second.promise]);
    pendingPromiseFulfillers.get(second.promise)!(opaque.promise);
  });
  await jobs.drain();
  expect(thenableContinuations.get(first.promise)?.source).toBe(opaque.promise);
  const snapshot = {sourceHash: "source", promise: first.promise, resolve: first.resolve};
  expect(() => serializeSafeJSSnapshot(snapshot)).toThrow("unrepresented promise continuation");
  inMemoryRunSnapshots.set(snapshot, undefined);
  try {
    const dumped = JSON.parse(serializeSafeJSSnapshot(snapshot));
    expect(Object.values(dumped.heap ?? {}).some((node: any) => node.kind === "pending-promise")).toBe(false);
  } finally {
    await opaque.resolve.call([7]);
    expect(await first.promise.promise).toBe(7);
  }
});
