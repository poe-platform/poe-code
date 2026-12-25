import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, readFuseDirectory, readFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";
import { Work } from "./shared.js";

for (const count of [16, 32]) test(`inode preflight charges linear work for ${count} independent targets`, async t => {
  const names = Array.from({ length: count }, (_, index) => `f${index}`);
  const memory = await fixture(Object.fromEntries(names.map(name => [name, "old\n"])));
  let scanning = false, inspected = false, charged = 0;
  const fs: FuseFileSystem = { ...memory,
    async lookup(...args) {
      const entry = await memory.lookup(...args);
      if (!inspected && Buffer.from(args[1]).toString() === names.at(-1)) scanning = inspected = true;
      return entry;
    },
    async access(...args) { scanning = false; return memory.access!(...args); },
  };
  const step = Work.prototype.step;
  t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
    step.call(this, amount);
    if (scanning) charged += amount;
  });
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n${names.map(name => `*** Delete File: ${name}\n`).join("")}*** End Patch\n` });
    assert.deepEqual(result, { exitCode: 0, stderr: "",
      stdout: "Success. Updated the following files:\n" + names.map(name => `D ${name}\n`).join("") });
    assert.deepEqual(await readFuseDirectory(memory, "/work"), []);
    // One charged lookup per retained inode, plus the first access call.
    assert.equal(charged, count + 1);
  } finally { await memory.destroy(); }
});

for (const operation of ["delete", "update", "move"] as const) test(`${operation} rejects inode aliases before any mutation`, async () => {
  const memory = await fixture({ independent: "old\n", source: "old\n" });
  await linkFusePath(memory, "/work/source", "/work/alias");
  let mutations = 0;
  const fs: FuseFileSystem = { ...memory,
    async publish(...args) { mutations++; return memory.publish!(...args); },
    async unlink(...args) { mutations++; return memory.unlink!(...args); },
  };
  const body = operation === "delete" ? "*** Delete File: source\n*** Delete File: alias\n"
    : operation === "move" ? "*** Update File: source\n*** Move to: alias\n@@\n-old\n+new\n"
    : "*** Update File: source\n@@\n-old\n+new\n*** Update File: alias\n@@\n-old\n+new\n";
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n*** Delete File: independent\n${body}*** End Patch\n` });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "apply_patch: patch operations refer to the same backing entry\n" });
    assert.equal(mutations, 0);
    for (const name of ["independent", "source", "alias"]) {
      assert.equal(Buffer.from(await readFuseFile(memory, `/work/${name}`)).toString(), "old\n");
    }
  } finally { await memory.destroy(); }
});

for (const failure of ["budget", "cancel"] as const) test(`interrupted inode admission preserves targets and releases resources: ${failure}`, async t => {
  const names = Array.from({ length: 16 }, (_, index) => `f${index}`);
  const memory = await fixture(Object.fromEntries(names.map(name => [name, "old\n"])));
  const controller = new AbortController(), reason = new Error("inode scan cancelled");
  let scanning = false, charged = 0, retained = 0, released = 0, diagnostic = "";
  const handles = new Set<unknown>();
  const fs: FuseFileSystem = { ...memory,
    async lookup(...args) {
      const entry = await memory.lookup(...args);
      retained++;
      if (Buffer.from(args[1]).toString() === names.at(-1)) scanning = true;
      return entry;
    },
    async forget(ino, count) { released += count; await memory.forget(ino, count); },
    async createAnonymous(...args) {
      const entry = await memory.createAnonymous!(...args);
      handles.add(entry.fh);
      return entry;
    },
    async release(...args) { handles.delete(args[1]); await memory.release(...args); },
    async unlink() { assert.fail("interrupted admission cannot remove targets"); },
  };
  const step = Work.prototype.step;
  t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
    step.call(this, amount);
    if (scanning && ++charged === 3) {
      if (failure === "cancel") controller.abort(reason);
      else step.call(this, this.limits.maxWork - Reflect.get(this, "units"));
    }
  });
  try {
    const operation = Promise.resolve(createApplyPatchCommand({ limits: { maxWork: 1_000_000 } }).execute({
      command: "apply_patch", args: [], cwd: "/work", env: {}, fs, signal: controller.signal,
      stdin: toByteSource(`*** Begin Patch\n${names.map(name => `*** Delete File: ${name}\n`).join("")}*** End Patch\n`),
      stdout: { async write() { assert.fail("interrupted admission cannot report success"); } },
      stderr: { async write(bytes) { diagnostic += Buffer.from(bytes); } },
    }));
    if (failure === "cancel") await assert.rejects(operation, error => error === reason);
    else {
      assert.equal((await operation).exitCode, 1);
      assert.equal(diagnostic, "apply_patch: maxWork limit exceeded\n");
    }
    assert.equal(charged, 3);
    assert.equal(released, retained);
    assert.equal(handles.size, 0);
    for (const name of names) assert.equal(Buffer.from(await readFuseFile(memory, `/work/${name}`)).toString(), "old\n");
  } finally { await memory.destroy(); }
});
