import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("export and unset preserve values and export attributes through every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: { args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    observed.push({ args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const source = `private=hidden; export future; record "$private";
    future=ready; export value='a b' private; record;
    export -n private; record "$private"; unset value future; record`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [
      { args: ["hidden"], env: {} },
      { args: [], env: { future: "ready", value: "a b", private: "hidden" } },
      { args: ["hidden"], env: { future: "ready", value: "a b" } },
      { args: [], env: {} },
    ]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("export assignment words avoid field splitting and expand substitutions only once", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: Record<string, string>[] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode("two words\n")); return { exitCode: 7 }; } },
    { name: "record", execute: context => { observed.push({ ...context.env }); return { exitCode: 0 }; } },
  ]);
  const source = 'text="space * words"; export x=$text y=$(value); record';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [{ x: "space * words", y: "two words" }]);
    assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test("export and unset prefix assignments follow recorded non-POSIX shell behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: { args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    observed.push({ args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const source = `x=old; x=temp export y; record "$x";
    x=temp export x; record "$x";
    x=temp export -n x; record "$x";
    x=temp export -n x=new; record "$x";
    x=temp unset x; record "$x";
    unset x; x=temp export -n x; record "$x";
    x=temp export x=chosen; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [
      { args: ["old"], env: {} }, { args: ["temp"], env: { x: "temp" } },
      { args: ["temp"], env: { x: "temp" } }, { args: ["new"], env: { x: "new" } },
      { args: ["new"], env: { x: "new" } }, { args: [""], env: {} },
      { args: ["chosen"], env: { x: "chosen" } },
    ]);
  } finally { await fs.destroy(); }
});

test("environment edits respect local restoration and child scope isolation", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: { args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    observed.push({ args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const source = `export x=root; f() { local x=local; export -n x; record "$x";
    (export x=child; record); record "$x"; unset x; record "$x"; }; f;
    { unset x; export child=left; record; } | record; record`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 190; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [
      { args: ["local"], env: {} }, { args: [], env: { x: "child" } },
      { args: ["local"], env: {} }, { args: [""], env: {} },
      { args: [], env: { x: "root" } }, { args: [], env: { child: "left" } },
      { args: [], env: { x: "root" } },
    ]);
  } finally { await fs.destroy(); }
});

test("unset selects variables or functions and preserves active function bodies", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `f() { record function; }; f=value; unset f; f;
    f=value; unset -f f; record "$f"; f; record "$?";
    f() { unset -f f; record active; }; f; f; record "$?";
    f() { record kept; }; unset -v f; f; unset f; f; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["function"], ["value"], ["127"], ["active"], ["127"], ["kept"], ["127"]]);
  } finally { await fs.destroy(); }
});

test("export validates names, applies valid operands, and supports prototype-like variable names", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: { args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    observed.push({ args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const source = `export -- invalid-name good=value __proto__=safe constructor=also; record "$?";
    unset -- invalid-name good __proto__ constructor; record "$?";
    export -z forbidden=value; record "$?"; unset -z good; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    const expected: typeof observed = [
      { args: ["1"], env: { good: "value", ["__proto__"]: "safe", constructor: "also" } },
      { args: ["0"], env: {} }, { args: ["2"], env: {} }, { args: ["2"], env: {} },
    ];
    assert.deepEqual(observed, expected);
    assert.match(new TextDecoder().decode(execution.result.stderr), /export: `invalid-name': not a valid identifier/);
  } finally { await fs.destroy(); }
});

test("unset preserves a same-named function when an unassigned local shadows it", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = `f() { record alive; }; inner() { unset f; f; };
    outer() { local f; unset f; f; inner; }; outer; f`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, ["alive", "alive", "alive"]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("environment builtins obey command budgets and do not dispatch registry overrides", async () => {
  const fs = createMemoryFuseFileSystem();
  let overrides = 0;
  const commands = new CommandRegistry(["export", "unset"].map(name => ({ name, execute: () => { overrides++; return { exitCode: 0 }; } })));
  const source = 'export x=first; unset x; export x=last';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 30; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 20 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /command limit/i);
    assert.equal(overrides, 0);
  } finally { await fs.destroy(); }
});

test("exporting a missing function returns failure without creating a variable", async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['export -f name', 'export -fn name']) {
      const execution = new DurableExecution(source, { commands, fs });
      assert.equal((await execution.run()).exitCode, 1);
      assert.ok(new TextDecoder().decode(execution.result.stderr).includes('not a function'));
      assert.equal(Object.hasOwn(JSON.parse(execution.snapshot()).variables, 'name'), false);
    }
  } finally { await fs.destroy(); }
});

test("host environment entries survive snapshots even when their names are not shell identifiers", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed: Record<string, string>[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push({ ...context.env }); return { exitCode: 0 }; } }]);
  const env = { "feature-name": "enabled", "vendor.option": "value", ["__proto__"]: "plain" };
  const source = 'record; (record); record | record';
  let execution = new DurableExecution(source, { commands, fs, env });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [env, env, env, env]);
  } finally { await fs.destroy(); }
});
