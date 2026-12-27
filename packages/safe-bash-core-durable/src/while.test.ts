import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("while and until resume conditions and bodies at every boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const kind of ["while", "until"]) {
    const calls: string[] = [];
    let conditions = 0;
    const commands = new CommandRegistry([
      { name: "condition", execute: () => {
        calls.push("condition");
        const more = ++conditions <= 2;
        return { exitCode: Number(kind === "while" ? !more : more) };
      } },
      { name: "body", execute: () => { calls.push("body"); return { exitCode: 7 }; } },
    ]);
    const source = `${kind} condition; do { body; }; done`;
    let execution = new DurableExecution(source, { commands, fs });
    const iterations: number[] = [];
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      if (event.kind === "loop-body") iterations.push(event.index);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["condition", "body", "condition", "body", "condition"]);
    assert.deepEqual(iterations, [0, 1]);
    assert.equal(execution.result.exitCode, 7);
  }
  await fs.destroy();
});

test("zero iterations return success and do not execute a body", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "yes", execute: () => ({ exitCode: 0 }) },
    { name: "no", execute: () => ({ exitCode: 4 }) },
  ]);
  for (const source of ["while no; do missing; done", "until yes; do missing; done"]) {
    const result = await new DurableExecution(source, { commands, fs }).run();
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr.length, 0);
  }
  await fs.destroy();
});

test("while-loop admission uses the restored ceiling at the body boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "yes", execute: () => { calls.push("yes"); return { exitCode: 0 }; } }]);
  const source = "while yes; do yes; done";
  let execution = new DurableExecution(source, { commands, fs });
  for (let count = 0; count < 10; count++) {
    const event = await execution.step();
    if (event.kind === "loop-body") break;
  }
  execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxLoopIterations: 0 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  await assert.rejects(execution.run(), /iteration limit/i);
  assert.deepEqual(calls, ["yes"]);
  await fs.destroy();
});

test("nested for/while execution shares one cumulative iteration budget", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "yes", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "for x in a; do while yes; do yes; done; done";
  let execution = new DurableExecution(source, { commands, fs, limits: { maxLoopIterations: 3 } });
  await assert.rejects(async () => {
    for (let count = 0; count < 60; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
  }, /iteration limit/i);
  assert.equal(calls, 5); // Three conditions, two completed inner bodies.
  await fs.destroy();
});

test("restore validates while condition ownership and rejects incomplete loop syntax", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ["while; do work; done", "until condition; work; done", "while condition; do; done", "while condition; do work;"]) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
  const source = "while condition; do body; done";
  const execution = new DurableExecution(source, { commands, fs });
  await execution.step();
  assert.equal((await execution.step()).kind, "loop-condition");
  const snapshot = JSON.parse(execution.snapshot());
  snapshot.frames.at(-1).script = 2;
  assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
  await fs.destroy();
});
