import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, type CommandContext } from "safe-bash-contracts";
import { DurableExecution } from "./index.js";

test("live pause waits for an active command to finish, then resume continues", async () => {
  const fs = createMemoryFuseFileSystem();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<{ exitCode: number }>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: () => {
    calls++;
    started.resolve();
    return calls === 1 ? finish.promise : { exitCode: 0 };
  } }]);
  const execution = new DurableExecution("work; work", { commands, fs });
  const completed = execution.run();
  await started.promise;
  let paused = false;
  const acknowledgement = execution.pause().then(() => { paused = true; });
  await Promise.resolve();
  assert.equal(paused, false);
  assert.equal(execution.executionState, "pausing");
  finish.resolve({ exitCode: 3 });
  await acknowledgement;
  assert.equal(execution.executionState, "paused");
  assert.equal(calls, 1);
  assert.doesNotThrow(() => execution.snapshot());
  execution.resume();
  assert.equal((await completed).exitCode, 0);
  assert.equal(calls, 2);
  assert.equal(execution.executionState, "finished");
  await fs.destroy();
});

test("an event callback can pause before dispatch, with the same result after restore", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const boundary = Promise.withResolvers<void>();
  const execution = new DurableExecution("work", { commands, fs });
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "before-dispatch") { boundary.resolve(); return "pause"; }
  } });
  await boundary.promise;
  await execution.pause();
  assert.equal(calls, 0);
  const restored = DurableExecution.restore("work", execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  assert.equal((await restored.run()).exitCode, 0);
  assert.equal(calls, 1);
  execution.resume();
  await completed;
  assert.equal(calls, 2); // Two deliberately independent execution branches.
  await fs.destroy();
});

test("abort wakes a paused run and preserves the caller's reason", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const controller = new AbortController();
  const reached = Promise.withResolvers<void>();
  const execution = new DurableExecution("missing", { commands, fs, signal: controller.signal });
  const completed = execution.run({ onBoundary: () => { reached.resolve(); return "pause"; } });
  const reason = new Error("stop");
  const rejected = assert.rejects(completed, error => error === reason);
  await reached.promise;
  await execution.pause();
  controller.abort(reason);
  await rejected;
  assert.equal(execution.executionState, "failed");
  await fs.destroy();
});

test("command output is closed when the command settles", async () => {
  const fs = createMemoryFuseFileSystem();
  let output: CommandContext["stdout"] | undefined;
  const commands = new CommandRegistry([{ name: "capture", execute: context => {
    output = context.stdout;
    return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution("capture", { commands, fs });
  await execution.run();
  const snapshot = execution.snapshot();
  await assert.rejects(output!.write(new Uint8Array([1])), /closed/i);
  assert.equal(execution.snapshot(), snapshot);
  await fs.destroy();
});

test("missing variable names cannot read inherited JavaScript object properties", async () => {
  const fs = createMemoryFuseFileSystem();
  let args: readonly string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { args = context.args; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record "$constructor" "$toString" "$__proto__"', { commands, fs });
  await execution.run();
  assert.deepEqual(args, ["", "", ""]);
  await fs.destroy();
});

test("a command cannot swallow an output-budget failure and continue the script", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: async context => {
    calls++;
    try { await context.stdout.write(new Uint8Array([1, 2])); } catch { /* Host command swallows the write failure. */ }
    return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution("work; work", { commands, fs, limits: { maxOutputBytes: 1 } });
  await assert.rejects(execution.run(), /limit/i);
  assert.equal(calls, 1);
  await fs.destroy();
});

test("concurrent run and step requests cannot advance a paused continuous run", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const reached = Promise.withResolvers<void>();
  const execution = new DurableExecution("missing", { commands, fs });
  const pending = execution.run({ onBoundary: event => {
    if (event.kind === "before-command") { reached.resolve(); return "pause"; }
  } });
  await reached.promise;
  await execution.pause();
  await assert.rejects(execution.step(), /running/i);
  await assert.rejects(execution.run(), /running/i);
  execution.resume();
  assert.equal((await pending).exitCode, 127);
  await fs.destroy();
});
