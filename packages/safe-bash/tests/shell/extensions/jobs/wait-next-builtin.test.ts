import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";

test("bare wait -n drains jobs without snapshots or reverse PID searches", async context => {
  let waiting = false;
  let snapshots = 0;
  let childEntries = 0;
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
  const freeze = Object.freeze;
  context.mock.method(Object, "freeze", (value: unknown) => {
    if (waiting && value && typeof value === "object" && "residency" in value && "handle" in value) snapshots++;
    return freeze(value);
  });
  const entries = Map.prototype[Symbol.iterator];
  context.mock.method(Map.prototype, Symbol.iterator, function* (this: Map<unknown, unknown>) {
    for (const entry of entries.call(this)) {
      const [key, value] = entry;
      if (waiting && typeof key === "number" && value && typeof value === "object" && "jobId" in value && "completion" in value) childEntries++;
      yield entry;
    }
  });
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [extension] });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec("for i in {1..32}; do : & done; for i in {1..32}; do wait -n || echo failed; done; wait");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(snapshots, 0);
  assert.equal(childEntries, 0);
});
