import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../../../src/shell/shell.js";
import { basicCommands } from "../../../../src/commands/basic.js";

for (const completed of [false, true]) test(`ordinary checkpoints do not snapshot ${completed ? "completed" : "running"} background jobs`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 0 }; } });
  context.after(async () => {
    release();
    try { await session.exec("wait"); } finally { await shell.dispose(); }
  });
  await session.exec("for i in {1..16}; do hold & done");
  if (completed) {
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  let counting = false;
  let snapshots = 0;
  shell.register({ name: "count", execute() { counting = true; return { exitCode: 0 }; } });
  const freeze = Object.freeze;
  context.mock.method(Object, "freeze", (value: unknown) => {
    if (counting && value && typeof value === "object" && "residency" in value && "handle" in value) snapshots++;
    return freeze(value);
  });
  const result = await session.exec("for warm in 1; do :; done; count; for i in {1..32}; do :; done");
  counting = false;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(snapshots, 0);
});

test("checkpoint cleanup drops retired command text while keeping saved status and reused job IDs", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  context.after(() => shell.dispose());
  const deleted: string[] = [];
  const remove = Map.prototype.delete;
  context.mock.method(Map.prototype, "delete", function (this: Map<unknown, unknown>, key: unknown) {
    const value = this.get(key);
    if (typeof value === "string" && key && typeof key === "object" && "jobId" in key) deleted.push(value);
    return remove.call(this, key);
  });
  const first = await session.exec("(exit 7) & old=$!; wait $old; for checkpoint in 1; do :; done; wait $old");
  assert.equal(first.exitCode, 7);
  assert.equal(first.stderr, "");
  assert.deepEqual(deleted, ["( exit 7 ) &"]);
  const second = await session.exec("(exit 9) & new=$!; jobs; wait $new; for checkpoint in 1; do :; done; wait $old");
  assert.equal(second.exitCode, 7);
  assert.equal(second.stderr, "");
  assert.ok(second.stdout.startsWith("[1]+ "), second.stdout);
  assert.ok(second.stdout.includes("exit 9"), second.stdout);
  assert.deepEqual(deleted, ["( exit 7 ) &", "( exit 9 ) &"]);
});
