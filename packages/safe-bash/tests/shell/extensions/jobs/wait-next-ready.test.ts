import assert from "node:assert/strict";
import test from "node:test";
import { createJobState, type JobHandle } from "../../../../src/shell/extensions/jobs/state.js";

test("draining ready jobs does not repeatedly traverse or sort the job pool", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const handles: JobHandle[] = [];
  for (let index = 0; index < 64; index++) handles.push(await jobs.start(() => ({ run: () => index % 256 })));
  await Promise.all(handles.map(handle => handle.completion));
  let visited = 0;
  let ordered = 0;
  const values = Map.prototype.values;
  const sort = Array.prototype.sort;
  context.mock.method(Map.prototype, "values", function* (this: Map<unknown, unknown>) {
    for (const value of values.call(this)) {
      if (value && typeof value === "object" && "handle" in value && "state" in value) visited++;
      yield value;
    }
  });
  Array.prototype.sort = function (compare) {
    if (this[0]?.handle) ordered += this.length;
    return sort.call(this, compare);
  };
  context.after(() => { Array.prototype.sort = sort; });
  for (const handle of handles) assert.equal((await jobs.waitNext()).handle, handle);
  assert.deepEqual((await jobs.waitNext()).outcome, { kind: "status", status: 127 });
  assert.ok(visited <= handles.length, `visited ${visited} job records while draining ${handles.length} jobs`);
  assert.ok(ordered <= handles.length, `ordered ${ordered} job entries while draining ${handles.length} jobs`);
});

test("ready selection follows job IDs rather than completion order", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  const handles: JobHandle[] = [];
  const complete: (() => void)[] = [];
  for (let index = 0; index < 12; index++) {
    const gate = new Promise<void>(resolve => complete.push(resolve));
    handles.push(await jobs.start(() => ({ run: async () => { await gate; return index; } })));
  }
  for (const index of [7, 1, 11, 3, 9, 0, 10, 2, 8, 4, 6, 5]) {
    complete[index]!();
    await handles[index]!.completion;
  }
  await jobs.wait([{ handle: handles[2]! }]);
  jobs.disown(handles[7]!);
  assert.equal((await jobs.waitNext([{ handle: handles[9]! }, { handle: handles[5]! }])).handle, handles[5]);
  for (const index of [0, 1, 3, 4, 6, 8, 9, 10, 11]) assert.equal((await jobs.waitNext()).handle, handles[index]);
  assert.deepEqual((await jobs.waitNext()).outcome, { kind: "status", status: 127 });
});

test("equal job IDs retain admission order for unlisted jobs", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { complete = resolve; });
  const first = await jobs.start(() => ({ run: async () => { await gate; return 7; } }), false);
  const second = await jobs.start(() => ({ run: () => 9 }), false);
  assert.equal(first.jobId, second.jobId);
  await second.completion;
  complete();
  await first.completion;
  assert.equal((await jobs.waitNext()).handle, first);
  assert.equal((await jobs.waitNext()).handle, second);
});

test("a pending implicit wait does not select jobs admitted after it started", async context => {
  const jobs = createJobState();
  context.after(() => jobs.close());
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { complete = resolve; });
  const first = await jobs.start(() => ({ run: async () => { await gate; return 7; } }));
  const waiting = jobs.waitNext();
  const second = await jobs.start(() => ({ run: () => 9 }));
  await second.completion;
  complete();
  assert.equal((await waiting).handle, first);
  assert.equal((await jobs.waitNext()).handle, second);
});
