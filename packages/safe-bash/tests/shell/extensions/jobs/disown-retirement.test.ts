import assert from "node:assert/strict";
import test from "node:test";
import { createJobState, type JobHandle } from "../../../../src/shell/extensions/jobs/state.js";

for (const completedFirst of [false, true]) {
  test(`completed disowned batches release registry residency and quota: completed first ${completedFirst}`, async context => {
    const jobs = createJobState({ maxJobs: 8 });
    context.after(() => jobs.close());
    for (let batch = 0; batch < 3; batch++) {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const handles: JobHandle[] = [];
      try {
        for (let index = 0; index < 8; index++) {
          handles.push(await jobs.start(() => ({ run: async () => { await gate; return index; } })));
        }
        if (completedFirst) {
          release();
          await Promise.all(handles.map(handle => handle.completion));
        }
        for (const handle of handles) assert.equal(jobs.disown(handle), true);
        if (!completedFirst) assert.equal(jobs.snapshot().length, handles.length);
        release();
        await Promise.all(handles.map(handle => handle.completion));
        await jobs.wait();
        await jobs.wait();
        assert.deepEqual(jobs.snapshot(), []);
        assert.deepEqual((await jobs.waitNext()).outcome, { kind: "status", status: 127 });
        assert.deepEqual((await jobs.wait([{ handle: handles[0]! }])).outcome, { kind: "status", status: 127 });
      } finally { release(); }
    }
  });

  for (const cleanupFailure of [false, true]) {
    test(`disowned failures still reach finish: completed first ${completedFirst}, cleanup ${cleanupFailure}`, async () => {
      const jobs = createJobState();
      const reason = new Error("disowned job failed");
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const handle = await jobs.start(task => {
        if (cleanupFailure) task.registerCleanup(() => { throw reason; });
        return { run: async () => { await gate; if (!cleanupFailure) throw reason; return 0; } };
      });
      if (completedFirst) { release(); await handle.completion; }
      assert.equal(jobs.disown(handle), true);
      release();
      assert.deepEqual(await handle.completion, { kind: "failure", reason });
      await jobs.wait();
      assert.deepEqual((await jobs.waitNext()).outcome, { kind: "status", status: 127 });
      await assert.rejects(jobs.finish(), error => error === reason);
    });
  }
}

test("disowned jobs keep their quota until cleanup completes", async context => {
  const jobs = createJobState({ maxJobs: 1 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let cleaned = 0;
  context.after(async () => { release(); await jobs.close(); });
  const handle = await jobs.start(task => {
    task.registerCleanup(async () => { await gate; cleaned++; });
    return { run: () => 0 };
  });
  jobs.disown(handle);
  await assert.rejects(jobs.start(() => ({ run: () => 0 })), /maxJobs/u);
  assert.equal(jobs.snapshot().length, 1);
  assert.equal(cleaned, 0);
  release();
  await handle.completion;
  assert.equal(cleaned, 1);
  assert.deepEqual(jobs.snapshot(), []);
  const next = await jobs.start(() => ({ run: () => 0 }));
  await next.completion;
  assert.equal(next.jobId, 1);
});

test("closing still cancels and cleans running disowned jobs", async () => {
  const jobs = createJobState();
  let cleaned = 0;
  const handle = await jobs.start(task => ({
    run: () => new Promise<number>(resolve => {
      task.registerCleanup(() => { cleaned++; resolve(0); });
    }),
  }));
  jobs.disown(handle);
  const reason = new Error("session closed");
  await jobs.close(reason);
  assert.equal(cleaned, 1);
  assert.deepEqual(await handle.completion, { kind: "failure", reason });
});

test("nohup-only jobs remain listed and waitable after completion", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const handle = await jobs.start(() => ({ run: () => 7 }));
  assert.equal(jobs.disown(handle, true), true);
  await handle.completion;
  assert.equal(jobs.listedJob(handle.jobId), handle);
  assert.equal(jobs.snapshot()[0]?.nohup, true);
  assert.deepEqual((await jobs.waitNext()).outcome, { kind: "status", status: 7 });
});
