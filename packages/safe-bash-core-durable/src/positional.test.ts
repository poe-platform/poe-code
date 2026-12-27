import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("implicit for lists capture arguments once while shifts survive restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const separator of ["; ", "\n", " "]) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([{ name: "record", execute: context => {
        calls.push([...context.args]); return { exitCode: 0 };
      } }]);
      const source = `f() { for x${separator}do shift; record "$x" "$#" "$1"; done; }; f "a b" "" c; record "$#"`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 90; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, [["a b", "2", ""], ["", "1", "c"], ["c", "0", ""], ["0"]]);
      assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test("shift status, count parsing and invalid arguments match recorded shell behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const cases = [
    { args: "", values: ["0", "1", "b"], status: 0 },
    { args: "--", values: ["0", "1", "b"], status: 0 },
    { args: "0", values: ["0", "2", "a", "b"], status: 0 },
    { args: '" +1 "', values: ["0", "1", "b"], status: 0 },
    { args: "2", values: ["0", "0"], status: 0 },
    { args: "3", values: ["1", "2", "a", "b"], status: 0 },
    { args: "-1", values: ["1", "2", "a", "b"], status: 0 },
    { args: "nope", values: ["1", "2", "a", "b"], status: 0 },
    { args: "9223372036854775808", values: ["1", "2", "a", "b"], status: 0 },
    { args: "1 extra", values: null, status: 1 },
  ];
  try {
    for (const fixture of cases) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([{ name: "record", execute: context => {
        calls.push([...context.args]); return { exitCode: 0 };
      } }]);
      const source = `f() { shift ${fixture.args}; record "$?" "$#" "$@"; }; f a b`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, fixture.values === null ? [] : [fixture.values], fixture.args);
      assert.equal(execution.result.exitCode, fixture.status, fixture.args);
    }
  } finally { await fs.destroy(); }
});

test("nested shifting restores the caller's already-shifted argument vector", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = 'inner() { shift 2; record inner "$@"; }; outer() { shift; inner "$@"; record outer "$@"; }; outer a b c d';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["inner", "d"], ["outer", "b", "c", "d"]]);
  } finally { await fs.destroy(); }
});

test("an implicit for list with no arguments skips its body", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "effect", execute: () => { assert.fail("empty argument list ran its body"); } }]);
  try {
    assert.equal((await new DurableExecution("for x; do effect; done", { commands, fs }).run()).exitCode, 0);
    assert.equal((await new DurableExecution("shift", { commands, fs }).run()).exitCode, 1);
  } finally { await fs.destroy(); }
});
