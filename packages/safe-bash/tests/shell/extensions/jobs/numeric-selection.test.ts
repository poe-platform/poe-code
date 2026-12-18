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
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 0 }; } });
  context.after(async () => {
    release();
    try { await session.exec("wait"); } finally { await shell.dispose(); }
  });
  return session;
}

for (const count of [32, 64]) test(`numeric disown snapshots grow linearly for ${count} jobs`, async context => {
  const session = fixture(context);
  await session.exec(`for i in {1..${count}}; do hold & done`);
  let snapshots = 0;
  const freeze = Object.freeze;
  const mocked = context.mock.method(Object, "freeze", (value: object) => {
    if (value && "residency" in value && "handle" in value) snapshots++;
    return freeze(value);
  });
  let result;
  try { result = await session.exec(`disown -h %{1..${count}}`); }
  finally { mocked.mock.restore(); }
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.ok(snapshots <= count * 3, `${snapshots} snapshots for ${count} jobs`);
});

test("numeric disown marks only selected jobs and preserves membership", async context => {
  const session = fixture(context);
  await session.exec("hold & hold & hold & hold &");
  const result = await session.exec("disown -h %2 %04 %2");
  assert.equal(result.exitCode, 0);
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
  assert.equal(listing.stdout, "1001\n1002\n1003\n1004\n");
  assert.deepEqual([...entries.values()].map(entry => entry.nohup), [false, true, false, true]);
});

test("numeric disown rejects invalid and already unlisted operands", async context => {
  const session = fixture(context);
  await session.exec("hold & hold &");
  const result = await session.exec("disown %1 %1 %0 %2147483648 %1x");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, ["%1", "%0", "%2147483648", "%1x"]
    .map(operand => `shell: line 1: disown: ${operand}: no such job\n`).join(""));
  assert.equal((await session.exec("jobs -p")).stdout, "1002\n");
});

test("disown resolves current and previous jobs after each removal", async context => {
  const session = fixture(context);
  await session.exec("hold & hold & hold & hold &");
  const result = await session.exec("disown %4 %- %+; jobs -p");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1001\n");
});

test("numeric selection follows reused job numbers instead of disowned handles", async context => {
  const session = fixture(context);
  await session.exec("hold & disown %1; hold &");
  const selected = await session.exec("jobs -p %1; jobs -x printf '%s\\n' %1; kill -0 %1; disown 1; jobs -p");
  assert.equal(selected.exitCode, 0);
  assert.equal(selected.stderr, "");
  assert.equal(selected.stdout, "1002\n1002\n");
});

test("numeric wait rejects an unlisted job and resolves its replacement", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec("false & wait %1; wait %1; true & wait %1");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "shell: line 1: wait: `%1': no such job\n");
});
