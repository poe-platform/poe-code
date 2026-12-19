import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createChmodCommand } from "../../src/commands/chmod/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const depth of [1, 16]) {
  test(`relative hash validation adds no checkhash traversal at depth ${depth}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const cwd = "/d".repeat(depth);
    await mkdirFusePath(fs, cwd, { recursive: true });
    await writeFuseFile(fs, `${cwd}/job`, new TextEncoder().encode("#!/bin/bash\n:\n"), { mode: 0o755 });
    const shell = new Shell({ fs, cwd, env: { PATH: "." } });
    t.after(() => shell.dispose());
    assert.ok(fs.openSnapshot);
    const snapshot = t.mock.fn(fs.openSnapshot);
    fs.openSnapshot = snapshot;
    const counters = [...(["lookup", "forget", "access"] as const).map(method => t.mock.method(fs, method)), snapshot];
    let baseline: number[] | undefined;
    for (const option of ["shopt -u checkhash", "shopt -s checkhash", "set -o posix"]) {
      for (const counter of counters) counter.mock.resetCalls();
      const result = await shell.exec(`hash -p ./job job; ${option}; for i in {1..10}; do job || exit 1; done`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const counts = counters.map(counter => counter.mock.callCount());
      assert.equal(counts[3], 10);
      baseline ??= counts;
      assert.deepEqual(counts, baseline, option);
    }
  });
}

for (const change of ["rm ./job", "chmod -x ./job"]) {
  test(`relative hash validation observes ${change} between commands`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await mkdirFusePath(fs, "/bin");
    await writeFuseFile(fs, "/work/job", new TextEncoder().encode("echo local"), { mode: 0o755 });
    await writeFuseFile(fs, "/bin/job", new TextEncoder().encode("echo fallback"), { mode: 0o755 });
    const shell = new Shell({ fs, cwd: "/work", env: { PATH: "/bin" } })
      .register(basicCommands().find(command => command.name === "echo")!)
      .register(filesystemCommands().find(command => command.name === "rm")!)
      .register(createChmodCommand());
    t.after(() => shell.dispose());
    const result = await shell.exec(`hash -p ./job job; shopt -s checkhash; job; ${change}; job; hash -t job`);
    assert.equal(result.stdout, "local\nfallback\n/bin/job\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("relative hash validation observes cwd and file changes across executions", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/other");
  await writeFuseFile(fs, "/job", new TextEncoder().encode("echo first"), { mode: 0o755 });
  await writeFuseFile(fs, "/other/job", new TextEncoder().encode("echo second"), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "." } }).register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  const session = shell.createSession();
  const initial = await session.exec("hash -p ./job job; shopt -s checkhash; job; cd /other; job");
  assert.equal(initial.stdout, "first\nsecond\n");
  assert.equal(initial.stderr, "");
  assert.equal(initial.exitCode, 0);
  await writeFuseFile(fs, "/other/job", new TextEncoder().encode("echo replaced"), { mode: 0o755 });
  const replaced = await session.exec("job");
  assert.equal(replaced.stdout, "replaced\n");
  assert.equal(replaced.stderr, "");
  assert.equal(replaced.exitCode, 0);
  await removeFusePath(fs, "/other/job");
  const removed = await session.exec("job");
  assert.equal(removed.stdout, "");
  assert.match(removed.stderr, /job: command not found/);
  assert.equal(removed.exitCode, 127);
});
