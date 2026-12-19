import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("env shebang retains PATH miss reuse across commands and script invocations", async t => {
  const fs = createMemoryFuseFileSystem();
  const directory = "/d".repeat(24);
  await mkdirFusePath(fs, directory, { recursive: true });
  const lookup = t.mock.method(fs, "lookup");
  const shell = new Shell({ fs, commands: new CommandRegistry(basicCommands()), env: { PATH: `${directory}:/bin` } });
  t.after(() => shell.dispose());
  const counts: number[][] = [];
  for (const interpreter of ["/bin/bash", "/usr/bin/env bash"]) {
    const row: number[] = [];
    for (const iterations of [1, 64]) {
      await writeFuseFile(fs, "/job", Buffer.from(`#!${interpreter}\nfor ((i=0;i<${iterations};i++)); do command -v missing && break; done; echo $i\n`), { mode: 0o755 });
      lookup.mock.resetCalls();
      const result = await shell.exec("/job; /job");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${iterations}\n${iterations}\n`);
      row.push(lookup.mock.callCount());
    }
    counts.push(row);
  }
  t.diagnostic(`provider lookups for 1 and 64 iterations (direct, env): ${JSON.stringify(counts)}`);
  assert.equal(counts[0]![1], counts[0]![0]);
  assert.equal(counts[1]![1], counts[1]![0]);
  assert.deepEqual(counts[1], counts[0]);
});

test("env shebang observes PATH changes and files created after cached misses", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/first");
  await mkdirFusePath(fs, "/second");
  await writeFuseFile(fs, "/second/tool", Buffer.from(":"), { mode: 0o755 });
  await writeFuseFile(fs, "/job", Buffer.from(`#!/usr/bin/env bash
command -v tool || echo absent
PATH=/second
command -v tool
PATH=/first
command -v tool || echo absent
create
command -v tool
`), { mode: 0o755 });
  const shell = new Shell({ fs, commands: new CommandRegistry(basicCommands()), env: { PATH: "/first" } });
  t.after(() => shell.dispose());
  shell.register({ name: "create", async execute({ fs }) {
    await writeFuseFile(fs, "/first/tool", Buffer.from(":"), { mode: 0o755 });
    return { exitCode: 0 };
  } });
  const result = await shell.exec("/job");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "absent\n/second/tool\nabsent\n/first/tool\n");
});

test("nested env shebang cleanup restores parent PATH miss reuse", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/inner", Buffer.from("#!/usr/bin/env bash\ncommand -v missing; exit 7\n"), { mode: 0o755 });
  await writeFuseFile(fs, "/outer", Buffer.from("#!/usr/bin/env bash\n/inner; echo $?\n"), { mode: 0o755 });
  const lookup = t.mock.method(fs, "lookup");
  const shell = new Shell({ fs, commands: new CommandRegistry(basicCommands()), env: { PATH: "/absent:/also-absent" } });
  t.after(() => shell.dispose());
  const counts: number[] = [];
  for (const iterations of [1, 64]) {
    lookup.mock.resetCalls();
    const result = await shell.exec(`/outer; for ((i=0;i<${iterations};i++)); do command -v missing; done; echo $i`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `7\n${iterations}\n`);
    counts.push(lookup.mock.callCount());
  }
  assert.equal(counts[1], counts[0]);
});
