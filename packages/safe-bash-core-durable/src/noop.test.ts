import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test("colon expands its arguments once and returns success without invoking a registered override", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: string[][] = [];
  let expansions = 0;
  let overrides = 0;
  const commands = new CommandRegistry([
    { name: ":", execute: () => { overrides++; return { exitCode: 9 }; } },
    { name: "value", execute: async context => { expansions++; await context.stdout.write(new TextEncoder().encode("value\n")); return { exitCode: 7 }; } },
    { name: "record", execute: context => { observed.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=old; x=temp : "$(value)"; record "$?" "$x"; ! :; record "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["0", "old"], ["1"]]);
    assert.equal(expansions, 1);
    assert.equal(overrides, 0);
  } finally { await fs.destroy(); }
});

test("colon applies and releases redirections before the next command without retruncation", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("old"));
  const commands = new CommandRegistry([{ name: "write", execute: async context => {
    await context.stdout.write(new TextEncoder().encode("new")); return { exitCode: 0 };
  } }]);
  const source = ': > /out; write >> /out';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "new");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("colon loop conditions use the same cumulative command budget across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'while :; do :; done';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 5 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        assert.notEqual(event.kind, "finished");
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 50 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /command limit/i);
  } finally { await fs.destroy(); }
});
