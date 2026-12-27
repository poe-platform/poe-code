import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test("eval restores dynamic AST frames and functions without repeating completed effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `eval 'record first; f() { record "$1"; }; eval "record nested"; record last'; f later; eval 'record nested'`;
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === "eval-enter" || event.kind === "eval-leave") events.push(event.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["first"], ["nested"], ["last"], ["later"], ["nested"]]);
    assert.deepEqual(events, ["eval-enter", "eval-enter", "eval-leave", "eval-leave", "eval-enter", "eval-leave"]);
    assert.equal(JSON.parse(execution.snapshot()).sources.length, 2);
  } finally { await fs.destroy(); }
});

test("eval shares locals and positional shifts while restoring prefix assignments", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args, context.env.x ?? "unexported"]); return { exitCode: 0 }; } }]);
  const source = `x=outer; x=temp eval 'record "$x"; x=changed; record "$x"'; record "$x";
    f() { eval 'shift; local y=inside'; record "$1" "$y"; eval 'return 7'; record bad; };
    f first second; record "$?" "$y"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["temp", "temp"], ["changed", "changed"], ["outer", "unexported"], ["second", "inside", "unexported"], ["7", "", "unexported"]]);
  } finally { await fs.destroy(); }
});

test("local declarations inside eval use temporary bindings without leaking into caller locals", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|"))); return { exitCode: 0 }; } },
  ]);
  const source = `x=global; f() {
    x=temp eval 'local x; record "$x"; local y=inside;
      (local x; local y; record "$x" "$y");
      value=$(local x; local y; emit "$x" "$y"); record "$value"';
    record "$x" "$y"; x=after;
  }; f; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["temp"], ["temp", "inside"], ["temp|inside"], ["global", "inside"], ["after"]]);
  } finally { await fs.destroy(); }
});

test("dynamic control transfers unwind eval assignments and redirection scopes", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = `x=outer; for item in a b; do x=temp eval 'emit "$item" "$x"; continue; emit bad' > /out; done;
    emit "$x"; (eval 'emit before; exit 7; emit bad'); emit "$?";
    f() { x=temp eval 'emit "$x"; return 6' >> /out; emit bad; }; f; emit "$x" "$?"`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "outer\nbefore\n7\nouter|6\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "b|temp\ntemp\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("eval syntax failures run no partial body, restore assignments, and return status two", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=outer; x=temp eval 'record bad; )'; record "$?" "$x"; eval -x; record "$?"; eval ''; record "$?"; eval -- record joined arguments`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["2", "outer"], ["2"], ["0"], ["joined", "arguments"]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr).split("eval:").length, 3);
  } finally { await fs.destroy(); }
});

test("dynamic-source depth and command ceilings survive every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    const source = `code='effect; eval "$code"'; eval "$code"`;
    for (const limits of [{ maxCommands: 6 }, { maxCallDepth: 2 }]) {
      effects = 0;
      let execution = new DurableExecution(source, { commands, fs, limits });
      await assert.rejects(async () => {
        for (let count = 0; count < 100; count++) {
          await execution.step();
          execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 200, maxCallDepth: 200 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        }
      }, /limit/i);
      assert.equal(effects, 2);
    }
    await assert.rejects(new DurableExecution(`eval '( (effect) )'`, { commands, fs, limits: { maxSyntaxDepth: 1 } }).run(), /depth/i);
  } finally { await fs.destroy(); }
});

test("dynamic boundaries identify their source and malformed source references reject before effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `eval 'f() { effect; }; effect'; f`;
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let reached = false;
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[0] === "effect") {
        assert.equal(event.source, 'f() { effect; }; effect');
        reached = true;
        break;
      }
    }
    assert.equal(reached, true);
    const checkpoint = execution.snapshot();
    for (const tamper of [
      (value: { sources: { source: string; script: number }[] }) => { value.sources[0]!.script = 0; },
      (value: { sources: { source: string; script: number }[] }) => { value.sources[0]!.source = "("; },
      (value: { sources: { source: string; script: number }[] }) => { value.sources = []; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.find(frame => frame.kind === "eval")!.body = 0; },
    ]) {
      const snapshot = JSON.parse(checkpoint); tamper(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
      assert.equal(effects, 0);
    }
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs });
    const sources: string[] = [];
    await restored.run({ onBoundary: event => { if (event.kind === "before-dispatch" && event.args[0] === "effect") { assert.equal(typeof event.source, "string"); sources.push(event.source as string); } } });
    assert.equal(effects, 2);
    assert.deepEqual(sources, ['f() { effect; }; effect']);
  } finally { await fs.destroy(); }
});

test("unwound scope events retain the source that owns their offset", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = `eval 'f() { return 7; }'; f; (eval 'exit 8'); x=$(eval 'exit 9')`;
  const execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  try {
    await execution.run({ onBoundary: event => {
      if (event.kind === "function-leave" || event.kind === "subshell-leave" || event.kind === "substitution-leave") {
        assert.equal(event.source, source);
        events.push(event.kind);
      }
      if (event.kind === "before-unwind") assert.ok(event.source === "exit 8" || event.source === "exit 9" || event.source === "f() { return 7; }");
    } });
    assert.deepEqual(events, ["function-leave", "subshell-leave", "substitution-leave"]);
  } finally { await fs.destroy(); }
});

test("a live pause at eval entry precedes source parsing and execution", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `eval 'effect; effect'`;
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "eval-enter") { reached.resolve(); return "pause"; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.equal(effects, 0);
    const checkpoint = execution.snapshot();
    assert.deepEqual(JSON.parse(checkpoint).sources, []);
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs });
    await restored.run();
    assert.equal(effects, 2);
    execution.resume();
    await completed;
  } finally { await fs.destroy(); }
});
