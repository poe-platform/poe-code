import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import type { JobSnapshot } from "../../../../src/shell/extensions/jobs/state.js";

function fixture(context: TestContext) {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 7 }; } });
  context.after(async () => {
    release();
    try { await session.exec("wait"); } finally { await shell.dispose(); }
  });
  return { session, release };
}

for (const count of [32, 64]) test(`bulk disown visits child PIDs linearly for ${count} jobs`, async context => {
  const { session } = fixture(context);
  assert.equal((await session.exec(`for i in {1..${count}}; do hold & done`)).exitCode, 0);
  let visited = 0;
  const iterate = Map.prototype[Symbol.iterator];
  Map.prototype[Symbol.iterator] = function* (this: Map<unknown, { jobId?: number }>) {
    for (const entry of iterate.call(this)) {
      if (typeof entry[0] === "number" && entry[1]?.jobId !== undefined) visited++;
      yield entry;
    }
    return undefined;
  };
  let result;
  try { result = await session.exec("disown -a"); }
  finally { Map.prototype[Symbol.iterator] = iterate; }
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await session.exec("jobs -p")).stdout, "");
  assert.equal((await session.exec("wait 1001")).exitCode, 127);
  assert.ok(visited <= count, `visited ${visited} child entries for ${count} jobs`);
});

test("bulk disown preserves saved children outside the listed selection", async context => {
  const { session } = fixture(context);
  await session.exec("false & saved=$!; wait %1; hold & hold &");
  const result = await session.exec("disown -a; jobs -p; wait \"$saved\"");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal((await session.exec("wait 1002")).exitCode, 127);
  assert.equal((await session.exec("wait 1003")).exitCode, 127);
});

test("bulk running-only disown preserves completed jobs and their saved status", async context => {
  const { session } = fixture(context);
  await session.exec("false & hold & hold &");
  await new Promise<void>(resolve => setImmediate(resolve));
  const result = await session.exec("disown -ar; jobs -p");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1001\n");
  assert.equal(result.stderr, "");
  assert.equal((await session.exec("wait 1001")).exitCode, 1);
  assert.equal((await session.exec("wait 1002")).exitCode, 127);
  assert.equal((await session.exec("wait 1003")).exitCode, 127);
});

test("bulk nohup marks selected jobs without removing their PIDs or wait status", async context => {
  const { session, release } = fixture(context);
  await session.exec("hold & hold &");
  const result = await session.exec("disown -ah");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const entries = new Map<number, JobSnapshot>();
  const freeze = Object.freeze;
  const mocked = context.mock.method(Object, "freeze", (value: object) => {
    if (value && "residency" in value && "handle" in value) {
      const entry = value as JobSnapshot;
      entries.set(entry.handle.jobId, entry);
    }
    return freeze(value);
  });
  let listing;
  try { listing = await session.exec("jobs -p"); }
  finally { mocked.mock.restore(); }
  assert.equal(listing.stdout, "1001\n1002\n");
  assert.deepEqual([...entries.values()].map(entry => entry.nohup), [true, true]);
  release();
  assert.equal((await session.exec("wait 1001")).exitCode, 7);
  assert.equal((await session.exec("wait 1002")).exitCode, 7);
});
