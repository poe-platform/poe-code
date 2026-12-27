import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test("EXIT handlers restore every boundary and run once on completion or explicit exit", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const ending of ["fail", "exit 7; record bad"]) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([
        { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
        { name: "fail", execute: () => ({ exitCode: 7 }) },
      ]);
      const source = `trap 'record first "$?"; record second' EXIT; record body; ${ending}`;
      let execution = new DurableExecution(source, { commands, fs });
      const events: string[] = [];
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (event.kind === "trap-enter" || event.kind === "trap-leave") events.push(event.kind);
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, [["body"], ["first", "7"], ["second"]]);
      assert.deepEqual(events, ["trap-enter", "trap-leave"]);
      assert.equal(execution.result.exitCode, 7);
      assert.equal((await execution.step()).kind, "finished");
      assert.equal(calls.length, 3);
    }
  } finally { await fs.destroy(); }
});

test("explicit exit runs the handler before function locals, eval bindings, and redirections unwind", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = `x=global; trap 'emit "$x" "$y" "$?"; emit handler' EXIT;
    f() { local x=local; y=temporary eval 'exit 6' > /out; emit bad; }; f; emit bad`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 6);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "local|temporary|6\nhandler\n");
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("child shells reset inherited EXIT traps and keep their own handlers and statuses", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|"))); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'record root "$?"' EXIT; (record child); value=$(emit captured);
    (trap 'record own "$?"' EXIT; exit 3); record child-status "$?" "$value";
    value=$(trap 'emit trap "$?"' 0; exit 4); record "$value" "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 190; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["child"], ["own", "3"], ["child-status", "3", "captured"], ["trap|4", "4"], ["root", "0"]]);
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test("handler exit and inherited return override status without reentering the trap", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const fixtures: [string, number, string][] = [
    [`trap 'record handler; exit 9; record bad' EXIT; exit 7`, 9, "handler\n"],
    [`trap 'record handler; return 8; record bad' EXIT; f() { exit 3; }; f; record bad`, 8, "handler\n"],
    [`trap 'record handler; return 8; record after' EXIT; exit 3`, 3, "handler\nafter\n"],
    [`trap 'g() { return 4; }; g; record "$?"' EXIT; exit 7`, 7, "4\n"],
    [`trap 'record handler; break; record after' EXIT; for x in a; do exit 3; done`, 3, "handler\nafter\n"],
    [`trap 'trap "record bad" EXIT; record once' EXIT`, 0, "once\n"],
  ];
  try {
    for (const [source, exitCode, stdout] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(execution.result.exitCode, exitCode, source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), stdout, source);
    }
  } finally { await fs.destroy(); }
});

test("trap reset, ignored actions and invalid handler syntax preserve exit status", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const source of [`trap effect EXIT; trap - EXIT; exit 7`, `trap '' EXIT; exit 7`, `trap 'effect; )' EXIT; exit 7`]) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(execution.result.exitCode, 7, source);
      assert.equal(calls, 0);
    }
  } finally { await fs.destroy(); }
});

test("live pause at trap entry happens before any handler effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect EXIT; exit 4`;
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "trap-enter") { reached.resolve(); return "pause"; }
  } });
  const done = completed.then(() => { reached.resolve(); });
  try {
    await reached.promise;
    assert.equal(execution.executionState, "paused");
    await execution.pause();
    assert.equal(effects, 0);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.equal(effects, 1);
    assert.equal(restored.result.exitCode, 4);
    execution.resume();
    await done;
  } finally { await fs.destroy(); }
});

test("trap commands consume the original cumulative budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect EXIT; effect`;
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 60; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 200 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /command limit/i);
    assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test("restore rejects malformed trap definitions and contradictory suspended exits", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect EXIT; exit 4`;
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let reached = false;
    for (let count = 0; count < 20; count++) if ((await execution.step()).kind === "trap-enter") { reached = true; break; }
    assert.equal(reached, true);
    const checkpoint = execution.snapshot();
    for (const tamper of [
      (value: Record<string, unknown>) => { value.exitTrapFired = false; },
      (value: Record<string, unknown>) => { value.traps = { EXIT: { source: "effect", script: 999, list: 0, command: 0 } }; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.status = 258; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.body = 0; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-2)!.action = "return"; },
    ]) {
      const snapshot = JSON.parse(checkpoint); tamper(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
      assert.equal(effects, 0);
    }
    await execution.run();
    assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test("a dynamically installed trap retains its source and child handlers cannot retrigger it", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `eval "trap 'record parent; (trap record-child EXIT; exit 8); record after' EXIT"; exit 4`;
  // A registry command with a hyphen keeps the nested trap's action one word.
  commands.register({ name: "record-child", execute: () => { calls.push(["child"]); return { exitCode: 0 }; } });
  let execution = new DurableExecution(source, { commands, fs });
  const origins: string[] = [];
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === "trap-enter") { assert.equal(typeof event.source, "string"); origins.push(event.source as string); }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 4);
    assert.deepEqual(calls, [["parent"], ["child"], ["after"]]);
    assert.deepEqual(origins, ["trap 'record parent; (trap record-child EXIT; exit 8); record after' EXIT", "record parent; (trap record-child EXIT; exit 8); record after"]);
  } finally { await fs.destroy(); }
});
