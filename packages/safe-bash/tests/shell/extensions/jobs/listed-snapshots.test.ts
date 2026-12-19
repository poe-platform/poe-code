import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";

test("empty jobs listings neither traverse nor snapshot saved wait statuses", async context => {
  let listing = false;
  let snapshots = 0;
  let visited = 0;
  let childEntries = 0;
  const extension = jobsExtension();
  const create = extension.create;
  context.mock.method(extension, "create", (...args: Parameters<typeof create>) => {
    const instance = create(...args);
    const builtin = instance.builtins!.find(builtin => builtin.name === "jobs")!;
    const execute = builtin.execute;
    context.mock.method(builtin, "execute", async (...args: Parameters<typeof execute>) => {
      listing = true;
      try { return await execute(...args); }
      finally { listing = false; }
    });
    return instance;
  });
  const freeze = Object.freeze;
  context.mock.method(Object, "freeze", (value: unknown) => {
    if (listing && value && typeof value === "object" && "residency" in value && "handle" in value) snapshots++;
    return freeze(value);
  });
  const values = Map.prototype.values;
  context.mock.method(Map.prototype, "values", function* (this: Map<unknown, unknown>) {
    for (const value of values.call(this)) {
      if (listing && value && typeof value === "object" && "handle" in value && "state" in value) visited++;
      yield value;
    }
  });
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [extension] });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  context.after(async () => { await session.dispose(); await shell.dispose(); });
  const prepared = await session.exec('for i in {1..32}; do false & last=$!; wait "$last"; done');
  assert.equal(prepared.exitCode, 1);
  assert.equal(prepared.stderr, "");
  const entries = Map.prototype[Symbol.iterator];
  Map.prototype[Symbol.iterator] = function* (this: Map<unknown, unknown>) {
    for (const entry of entries.call(this)) {
      const [key, value] = entry;
      if (listing && typeof key === "number" && value && typeof value === "object" && "jobId" in value && "completion" in value) childEntries++;
      yield entry;
    }
    return undefined;
  };
  let result;
  try { result = await session.exec("for i in {1..4}; do jobs -p; done"); }
  finally { Map.prototype[Symbol.iterator] = entries; }
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const waited = await session.exec('wait "$last"');
  assert.equal(waited.exitCode, 1);
  assert.equal(waited.stderr, "");
  assert.equal(snapshots, 0);
  assert.equal(visited, 0);
  assert.equal(childEntries, 0);
});

test("listed jobs preserve markers and parent fallback after saved job numbers are reused", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 0 }; } });
  context.after(async () => { release(); await session.dispose(); await shell.dispose(); });
  const prepared = await session.exec('false & saved=$!; wait "$saved"; hold first & hold second &');
  assert.equal(prepared.exitCode, 0);
  assert.equal(prepared.stderr, "");
  const listing = "[1]- 1002 Running                 hold first &\n"
    + "[2]+ 1003 Running                 hold second &\n";
  const result = await session.exec('jobs -l; (false & wait "$!"; jobs -l); jobs -p %- %+ %1; wait "$saved"');
  assert.equal(result.stdout, listing.repeat(2) + "1002\n1003\n1002\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
});
