import assert from "node:assert/strict";
import test from "node:test";
import { createJobState, type JobHandle } from "../../../../src/shell/extensions/jobs/state.js";

test("admitting a growing job pool traverses only a linear number of records", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  let visited = 0;
  const values = Map.prototype.values;
  const traversal = context.mock.method(Map.prototype, "values", function* (this: Map<unknown, unknown>) {
    for (const value of values.call(this)) {
      if (value && typeof value === "object" && "handle" in value && "state" in value) visited++;
      yield value;
    }
  });
  try {
    for (let jobId = 1; jobId <= 128; jobId++) {
      assert.equal((await jobs.start(() => ({ run: () => 0 }))).jobId, jobId);
      if (jobId === 64 || jobId === 128) {
        assert.ok(visited <= jobId * 4, `visited ${visited} records while admitting ${jobId} jobs`);
      }
    }
  } finally { traversal.mock.restore(); }
});

test("releasing the highest job skips gaps while nohup jobs keep their numbers", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const handles: JobHandle[] = [];
  for (let index = 0; index < 4; index++) handles.push(await jobs.start(() => ({ run: () => index })));
  assert.equal(jobs.disown(handles[0]!, true), true);
  for (const index of [1, 2, 3]) assert.equal(jobs.disown(handles[index]!), true);
  assert.equal((await jobs.start(() => ({ run: () => 0 }))).jobId, 2);
});

test("concurrent preparation reserves numbers until failed preparation finishes cleanup", async context => {
  const jobs = createJobState();
  let prepared!: () => void;
  const preparation = new Promise<void>(resolve => { prepared = resolve; });
  let cleaned!: () => void;
  const cleanup = new Promise<void>(resolve => { cleaned = resolve; });
  context.after(() => { prepared(); cleaned(); return jobs.close(); });
  const starting = jobs.start(async owner => {
    owner.registerCleanup(() => cleanup);
    await preparation;
    return { run: () => 7 };
  });
  const reason = new Error("preparation failed");
  const failing = assert.rejects(jobs.start(owner => {
    owner.registerCleanup(() => cleanup);
    throw reason;
  }), reason);
  const third = await jobs.start(() => ({ run: () => 9 }));
  assert.equal(third.jobId, 3);
  jobs.disown(third);
  const replacement = await jobs.start(() => ({ run: () => 11 }));
  assert.equal(replacement.jobId, 3);
  jobs.disown(replacement);
  cleaned();
  await failing;
  assert.equal((await jobs.start(() => ({ run: () => 13 }))).jobId, 2);
  prepared();
  assert.equal((await starting).jobId, 1);
});

test("settling an unlisted job cannot release a newer job with the same number", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const unlisted = await jobs.start(owner => {
    owner.registerCleanup(release);
    return { run: async () => { await pending; return 7; } };
  }, false);
  const listed = await jobs.start(() => ({ run: () => 9 }));
  assert.equal(unlisted.jobId, 1);
  assert.equal(listed.jobId, 1);
  release();
  await unlisted.completion;
  await jobs.wait([{ handle: unlisted }]);
  assert.equal((await jobs.start(() => ({ run: () => 0 }))).jobId, 2);
});

test("notified statuses release numbers before retirement without aliasing saved handles", async context => {
  const jobs = createJobState();
  const first = await jobs.start(() => ({ run: () => 7 }));
  await jobs.wait([{ jobId: 1 }]);
  assert.equal(jobs.listedJob(1), first);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  context.after(() => { release(); return jobs.close(); });
  const starting = jobs.start(async () => { await pending; return { run: () => 9 }; });
  assert.equal((await jobs.start(() => ({ run: () => 11 }))).jobId, 2);
  assert.equal(jobs.savedStatus(first), 7);
  release();
  const reused = await starting;
  assert.equal(reused.jobId, 1);
  assert.deepEqual((await jobs.wait([{ handle: first }])).outcome, { kind: "status", status: 7 });
  assert.equal(jobs.listedJob(1), reused);
});

test("notified failures keep their number until explicitly unlisted", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const reason = new Error("job failed");
  const failed = await jobs.start(() => ({ run() { throw reason; } }));
  assert.deepEqual((await jobs.wait([{ jobId: 1 }])).outcome, { kind: "failure", reason });
  const next = await jobs.start(() => ({ run: () => 0 }));
  assert.equal(next.jobId, 2);
  jobs.disown(next);
  await jobs.wait([{ handle: failed }]);
  assert.equal((await jobs.start(() => ({ run: () => 0 }))).jobId, 1);
});
