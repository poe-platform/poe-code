import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("if and elif resume condition and selected-body frames without repeating commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "fail", execute: () => { calls.push("fail"); return { exitCode: 7 }; } },
    { name: "ok", execute: () => { calls.push("ok"); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const source = 'if fail; then record bad; elif ok; then { record selected; if fail; then record bad; else record nested; fi; }; else record bad; fi';
  let execution = new DurableExecution(source, { commands, fs });
  const branches: number[] = [];
  for (let count = 0; count < 70; count++) {
    const event = await execution.step();
    if (event.kind === "branch-selected") branches.push(event.branch);
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (event.kind === "finished") break;
  }
  assert.equal(execution.executionState, "finished");
  assert.deepEqual(calls, ["fail", "ok", "selected", "fail", "nested"]);
  assert.deepEqual(branches, [1, 1]);
  await fs.destroy();
});

test("if status comes from its selected body, or zero when no body is selected", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "ok", execute: () => ({ exitCode: 0 }) },
    { name: "fail", execute: () => ({ exitCode: 7 }) },
  ]);
  for (const [source, expected] of [
    ["if fail; then ok; fi", 0],
    ["if ok; then fail; fi", 7],
    ["if fail; then ok; else fail; fi", 7],
    ["! if ok; then fail; fi", 0],
  ] as const) {
    assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, expected, source);
  }
  await fs.destroy();
});

test("compound commands delimit nested bodies without an extra semicolon", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "ok", execute: () => { calls++; return { exitCode: 0 }; } }]);
  for (const source of ["{ { ok; } }", "if ok; then { ok; } fi", "for x in a; do if ok; then ok; fi done"]) {
    assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, 0);
  }
  assert.equal(calls, 5);
  await fs.destroy();
});

test("restore rejects a condition frame pointing at the selected body", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = "if condition; then body; fi";
  const execution = new DurableExecution(source, { commands, fs });
  await execution.step();
  assert.equal((await execution.step()).kind, "before-condition");
  const snapshot = JSON.parse(execution.snapshot());
  snapshot.frames.at(-1).script = 2;
  assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
  await fs.destroy();
});

test("incomplete conditions and unsupported commands in skipped branches fail preflight", () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  for (const source of ["if ok; then body;", "if; then body; fi", "if ok; then; fi", "if ok; then body; else; fi", "if ok; then body; else record <<file; fi"]) {
    assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
  }
});

test("a forged child script without a compound parent fails snapshot validation", () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = "if condition; then body; fi";
  const execution = new DurableExecution(source, { commands, fs });
  const snapshot = JSON.parse(execution.snapshot());
  snapshot.frames[0].list = 1;
  snapshot.frames.push({ kind: "script", script: 1, list: 0 });
  assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /invalid.*snapshot/i);
});
