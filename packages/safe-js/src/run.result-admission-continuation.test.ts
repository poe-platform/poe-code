import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it("retains completed execution when final result data admission fails", async () => {
  const source = `const a=new Temporal.Instant(0n),b=new Temporal.Instant(1000000000n);let calls=0;
 const result=a.until(b,{get smallestUnit(){calls++;mark();return 'second'}});return [result.seconds,calls]`;
  let calls = 0;
  const write = vi.fn(async () => {});
  const task = run(source, {
    budget: new Budget({dataSize: 1967}),
    bindings: {mark: declareHostOperation(() => {calls++;}, "re-issue")},
    snapshotBackend: {read: async () => undefined, write, remove: async () => {}}
  });
  await expect(task).rejects.toMatchObject({budget: "dataSize", current: 1968});
  expect(calls).toBe(1);
  let snapshot = JSON.parse(await dump(task));
  expect(snapshot.execution).toBeDefined();
  expect(snapshot.completed).toBe(true);
  expect(JSON.parse(await dump(task, {onFailure: "checkpoint"}))).toEqual(snapshot);
  await expect(dump(task, {onFailure: "throw"})).rejects.toMatchObject({budget: "dataSize"});
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    completed: true, execution: expect.anything()
  }));
  for (let cycle = 0; cycle < 2; cycle++) {
    const result = await run(source, {
      snapshot,
      budget: new Budget({dataSize: 100000}),
      bindings: {mark: declareHostOperation(() => {throw new Error("Repeated completed call");}, "re-issue")}
    });
    expect(result).toMatchObject({ok: true, returnValue: [1, 1], stats: {nodeVisits: 0}});
    snapshot = JSON.parse(await dump(result));
    expect(snapshot.completed).toBe(true);
  }
});
