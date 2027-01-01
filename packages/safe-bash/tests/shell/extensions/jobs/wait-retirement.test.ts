import assert from "node:assert/strict";
import test from "node:test";
import { createJobState, type JobHandle } from "../../../../src/shell/extensions/jobs/state.js";

for (const count of [16, 64]) test(`explicit waits retire ${count} completed jobs with linear record visits`, async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const handles: JobHandle[] = [];
  for (let index = 0; index < count; index++) handles.push(await jobs.start(() => ({ run: () => index % 10 })));
  await Promise.all(handles.map(handle => handle.completion));
  let release!: () => void;
  const pending = new Promise<number>(resolve => { release = () => resolve(0); });
  const active = await jobs.start(owner => {
    owner.registerCleanup(release);
    return { run: () => pending };
  });
  let visited = 0;
  const values = Map.prototype.values;
  const iterator = Set.prototype[Symbol.iterator];
  context.mock.method(Map.prototype, "values", function* (this: Map<unknown, unknown>) {
    for (const value of values.call(this)) {
      if (value && typeof value === "object" && "handle" in value && "state" in value) visited++;
      yield value;
    }
  });
  Set.prototype[Symbol.iterator] = function* (this: Set<unknown>) {
    for (const value of iterator.call(this)) {
      if (value && typeof value === "object" && "handle" in value && "state" in value) visited++;
      yield value;
    }
    return undefined;
  };
  try {
    for (const [index, handle] of handles.entries()) {
      assert.deepEqual(await jobs.wait([{ handle }]), { outcome: { kind: "status", status: index % 10 }, unknown: [] });
    }
    assert.ok(visited <= count, `visited ${visited} records for ${count} explicit waits`);
    assert.equal(jobs.savedStatus(handles.at(-1)!), undefined);
    assert.equal(jobs.savedStatus(handles.at(-2)!), (count - 2) % 10);
    assert.equal(jobs.listedJob(active.jobId), active);
    visited = 0;
    for (const [index, handle] of handles.entries()) {
      assert.deepEqual(await jobs.wait([{ handle }]), { outcome: { kind: "status", status: index % 10 }, unknown: [] });
    }
    assert.ok(visited <= 1, `repeated waits visited ${visited} records`);
    assert.equal(jobs.savedStatus(handles.at(-1)!), (count - 1) % 10);
  } finally { Set.prototype[Symbol.iterator] = iterator; }
});

test("retirement preserves concurrent wait results, last notification and saved-status quota", async context => {
  const jobs = createJobState({ maxJobs: 2 });
  context.after(() => jobs.close());
  let release!: () => void;
  const pending = new Promise<number>(resolve => { release = () => resolve(7); });
  const first = await jobs.start(owner => {
    owner.registerCleanup(release);
    return { run: () => pending };
  });
  const waits = [jobs.wait([{ handle: first }]), jobs.wait([{ jobId: first.jobId }])];
  release();
  for (const result of await Promise.all(waits)) assert.deepEqual(result, { outcome: { kind: "status", status: 7 }, unknown: [] });
  assert.equal(jobs.savedStatus(first), 7);
  const second = await jobs.start(() => ({ run: () => 9 }));
  assert.equal(second.jobId, first.jobId);
  await jobs.wait([{ jobId: second.jobId }]);
  assert.equal(jobs.savedStatus(second), undefined);
  await jobs.wait([{ handle: first }]);
  assert.equal(jobs.savedStatus(second), undefined);
  assert.equal(jobs.listedJob(second.jobId), second);
  jobs.retireNotified();
  assert.equal(jobs.savedStatus(second), 9);
  await assert.rejects(jobs.start(() => ({ run: () => 0 })), /maxJobs/);
  await jobs.wait();
  assert.deepEqual(jobs.snapshot(), []);
  const reused = await jobs.start(() => ({ run: () => 3 }));
  assert.equal(reused.jobId, 1);
});

test("forgetting a notified job removes its pending retirement", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  for (const forget of [() => jobs.wait(), (handle: JobHandle) => jobs.disown(handle)]) {
    const handle = await jobs.start(() => ({ run: () => 7 }));
    await jobs.wait([{ jobId: handle.jobId }]);
    await forget(handle);
    jobs.retireNotified();
    assert.equal(jobs.savedStatus(handle), undefined);
    assert.deepEqual(jobs.snapshot(), []);
    assert.deepEqual((await jobs.wait([{ handle }])).outcome, { kind: "status", status: 127 });
  }
});

test("pipeline process metadata cannot replace a cleanup failure", async () => {
  const jobs = createJobState();
  const reason = new Error("pipeline cleanup failed");
  const handle = await jobs.start(owner => {
    owner.registerCleanup(() => { throw reason; });
    return { run: () => 7, processStatus: 0 };
  });
  assert.deepEqual((await jobs.wait([{ handle }])).outcome, { kind: "failure", reason });
  jobs.retireNotified();
  assert.equal(jobs.savedStatus(handle), undefined);
  assert.deepEqual((await jobs.wait([{ handle }])).outcome, { kind: "failure", reason });
  await assert.rejects(jobs.finish(), error => error === reason);
});

test("termination during cleanup overrides the completed pipeline process status", async context => {
  const jobs = createJobState();
  let cleanupStarted!: () => void;
  const cleaning = new Promise<void>(resolve => { cleanupStarted = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  context.after(async () => { release(); await jobs.close(); });
  const handle = await jobs.start(owner => {
    owner.registerCleanup(() => { cleanupStarted(); return gate; });
    return { run: () => 7, processStatus: 0 };
  });
  await cleaning;
  assert.equal(jobs.signal(handle, 15), true);
  release();
  assert.deepEqual((await jobs.wait([{ handle }])).outcome, { kind: "status", status: 143 });
  jobs.retireNotified();
  assert.equal(jobs.savedStatus(handle), 143);
  assert.deepEqual((await jobs.wait([{ handle }])).outcome, { kind: "status", status: 143 });
});
