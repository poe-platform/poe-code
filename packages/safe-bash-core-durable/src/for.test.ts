import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("for loops expand their values once and resume before every iteration", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = 'items="first second"; for item in $items "third item"; do record "$item"; items=changed; done; record "$item"';
  let execution = new DurableExecution(source, { commands, fs });
  const values: string[] = [];
  for (let count = 0; count < 60; count++) {
    const event = await execution.step();
    if (event.kind === "loop-iteration") {
      assert.equal(typeof event.value, 'string');
      values.push(event.value as string);
      assert.equal(calls.length, values.length - 1);
    }
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.equal(execution.executionState, "finished");
  assert.deepEqual(values, ["first", "second", "third item"]);
  assert.deepEqual(calls, [["first"], ["second"], ["third item"], ["third item"]]);
  await fs.destroy();
});

test("nested loops retain outer and inner iteration positions", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push(context.args.join("")); return { exitCode: 0 };
  } }]);
  const source = 'for x in a b; do { for y in 1 2; do record "$x$y"; done; }; done';
  let execution = new DurableExecution(source, { commands, fs });
  for (let count = 0; count < 100; count++) {
    const event = await execution.step();
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.deepEqual(calls, ["a1", "a2", "b1", "b2"]);
  assert.equal(execution.executionState, "finished");
  await fs.destroy();
});

test("empty loops return zero, preserve the iteration variable, and skip their body", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('x=before; for x in; do missing; done; record "$x" "$?"', { commands, fs });
  await execution.run();
  assert.deepEqual(calls, [["before", "0"]]);
  await fs.destroy();
});

test("loop iteration budgets survive repeated restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "for item in a b c; do work; done";
  let execution = new DurableExecution(source, { commands, fs, limits: { maxLoopIterations: 2 } });
  await assert.rejects(async () => {
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxLoopIterations: 20 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") assert.fail("Expected iteration limit");
    }
  }, /iteration limit/i);
  assert.equal(calls, 2);
  await fs.destroy();
});

test("loop status, quoting, newlines and conditional skipping follow shell control flow", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "fail", execute: () => { calls++; return { exitCode: 7 }; } }]);
  const source = '! for x in "do" \'done\'\ndo\nfail\ndone && for y in a; do fail; done';
  assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, 7);
  assert.equal(calls, 3);
  await fs.destroy();
});

test("inconsistent loop cursors and unsupported headers are rejected", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ['for x invalid; do work; done', 'for x in a; work; done', 'for x in a; do work;', 'for x in a; do; done']) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
  const source = "for x in a; do missing; done";
  const execution = new DurableExecution(source, { commands, fs });
  await execution.step();
  await execution.step();
  const snapshot = JSON.parse(execution.snapshot());
  snapshot.frames.at(-1).index = 10;
  assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
  await fs.destroy();
});

test("tightening a limit at the iteration boundary prevents the pending iteration", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "work", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "for x in a; do work; done";
  const execution = new DurableExecution(source, { commands, fs });
  await execution.step();
  assert.equal((await execution.step()).kind, "loop-iteration");
  const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxLoopIterations: 0 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  await assert.rejects(restored.run(), /iteration limit/i);
  assert.equal(calls, 0);
  await fs.destroy();
});
