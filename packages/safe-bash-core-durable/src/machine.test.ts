import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("stops before each command and restores every boundary without repeating effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{
    name: "record",
    execute: async context => {
      calls.push([...context.args]);
      await context.stdout.write(new TextEncoder().encode(context.args.join(" ") + "\n"));
      return { exitCode: 0 };
    },
  }]);
  const source = "record first; record 'second item'\nrecord third";
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  for (let index = 0; index < 30; index++) {
    const event = await execution.step();
    events.push(event.kind);
    if (event.kind === "before-command") assert.equal(calls.length, Math.floor(events.length / 7));
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.deepEqual(events, [
    "before-command", "before-dispatch", "before-invocation", "command-started", "before-command-write", "after-command-write", "after-command",
    "before-command", "before-dispatch", "before-invocation", "command-started", "before-command-write", "after-command-write", "after-command",
    "before-source-unit",
    "before-command", "before-dispatch", "before-invocation", "command-started", "before-command-write", "after-command-write", "after-command", "finished",
  ]);
  assert.deepEqual(calls, [["first"], ["second item"], ["third"]]);
  assert.equal(new TextDecoder().decode(execution.result.stdout), "first\nsecond item\nthird\n");
  assert.equal((await execution.step()).kind, "finished");
  assert.equal(calls.length, 3);
  await fs.destroy();
});

test("retains assignments, quoted expansion, exit status and conditional-list position", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: "fail", execute: () => ({ exitCode: 7 }) },
  ]);
  const source = 'name="two words"; fail && record bad || record "$name" "$?"; record \'$name\'';
  let execution = new DurableExecution(source, { commands, fs });
  for (let count = 0; count < 30; count++) {
    const event = await execution.step();
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.deepEqual(calls, [["two words", "7"], ["$name"]]);
  assert.equal(execution.result.exitCode, 0);
  await fs.destroy();
});

test("rejects unsupported syntax before any command can run", () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ["record <| /out"]) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), /unsupported/i, source);
  }
});

test("rejects simultaneous scheduler steps and snapshots only after the current boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const deferred = Promise.withResolvers<{ exitCode: number }>();
  const commands = new CommandRegistry([{ name: "gate", execute: () => deferred.promise }]);
  const execution = new DurableExecution("gate", { commands, fs });
  await execution.step();
  await execution.step();
  const pending = execution.step();
  assert.throws(() => execution.snapshot(), /running/i);
  await assert.rejects(execution.step(), /running/i);
  assert.equal((await pending).kind, "before-invocation");
  assert.equal((await execution.step()).kind, "command-started");
  const restored = DurableExecution.restore("gate", execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  deferred.resolve({ exitCode: 4 });
  await restored.run();
  assert.equal(restored.result.exitCode, 4);
  await fs.destroy();
});

test("carries cumulative command and output budgets across restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    calls++;
    await context.stdout.write(new Uint8Array([0, 255]));
    return { exitCode: 0 };
  } }]);
  for (const limits of [{ maxCommands: 1 }, { maxOutputBytes: 3 }]) {
    const source = "record; record";
    let execution = new DurableExecution(source, { commands, fs, limits });
    while ((await execution.step()).kind !== 'after-command') { /* Save the first completed command. */ }
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.run(), /limit/i);
  }
  assert.equal(calls, 3);
  await fs.destroy();
});

test("validates snapshots and source before executing anything", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const execution = new DurableExecution("missing", { commands, fs });
  await execution.step();
  const snapshot = execution.snapshot();
  assert.throws(() => DurableExecution.restore("changed", snapshot, { commands, fs }), /source/i);
  for (const mutate of [
    (value: Record<string, unknown>) => { value.version = 999; },
    (value: Record<string, unknown>) => { value.frames = [{ kind: "script", list: -1 }]; },
    (value: Record<string, unknown>) => { value.status = 258; },
    (value: Record<string, unknown>) => { value.stdout = [999]; },
  ]) {
    const value = JSON.parse(snapshot) as Record<string, unknown>;
    mutate(value);
    assert.throws(() => DurableExecution.restore("missing", JSON.stringify(value), { commands, fs }), /snapshot/i);
  }
  await fs.destroy();
});

test("a rejected command cannot be retried by stepping the same execution", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const failure = new Error("external effect completion unknown");
  const commands = new CommandRegistry([{ name: "effect", execute: () => { calls++; throw failure; } }]);
  const execution = new DurableExecution("effect", { commands, fs });
  await assert.rejects(execution.run(), error => error === failure);
  await assert.rejects(execution.step(), error => error === failure);
  assert.throws(() => execution.snapshot(), /failed/i);
  assert.equal(calls, 1);
  await fs.destroy();
});
