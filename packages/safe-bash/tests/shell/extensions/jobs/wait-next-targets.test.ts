import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";

for (const count of [16, 64]) test(`explicit wait -n visits only requested records among ${count} saved and active jobs`, async context => {
  let waiting = false;
  let visits = 0;
  const visited = new Set<unknown>();
  const extension = jobsExtension();
  const create = extension.create;
  context.mock.method(extension, "create", (...args: Parameters<typeof create>) => {
    const instance = create(...args);
    const builtin = instance.builtins!.find(builtin => builtin.name === "wait")!;
    const execute = builtin.execute;
    context.mock.method(builtin, "execute", async (...args: Parameters<typeof execute>) => {
      waiting = args[0].args.includes("-n");
      try { return await execute(...args); }
      finally { waiting = false; }
    });
    return instance;
  });
  const observe = (value: unknown) => {
    if (waiting && value && typeof value === "object" && "handle" in value && "state" in value) {
      visits++;
      visited.add(value.handle);
    }
  };
  const values = Map.prototype.values;
  context.mock.method(Map.prototype, "values", function* (this: Map<unknown, unknown>) {
    for (const value of values.call(this)) { observe(value); yield value; }
  });
  const get = Map.prototype.get;
  Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
    const value = get.call(this, key);
    observe(value);
    return value;
  };
  context.after(() => { Map.prototype.get = get; });
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [extension] });
  for (const command of basicCommands()) shell.register(command);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "hold", async execute() { await gate; return { exitCode: 0 }; } });
  const session = shell.createSession();
  context.after(async () => { release(); await session.dispose(); await shell.dispose(); });
  const prepared = await session.exec(`for i in {1..${count}}; do : & wait "$!"; done;
    for i in {1..${count}}; do hold & done;
    ids=; for i in {1..4}; do : & ids+="$! "; done`);
  assert.equal(prepared.exitCode, 0, prepared.stderr);
  assert.equal(prepared.stderr, "");
  const result = await session.exec('for id in $ids; do wait -n "$id" || echo failed; done');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(visited.size, 4, "unrelated saved and active records must not be visited");
  assert.ok(visits <= 24, `${visits} record visits for four explicit PID waits`);
});
