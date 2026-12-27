import { getCommandArguments } from 'safe-bash-contracts';
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";

test("mid-word substitutions retain completed results across every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = 'record "x$(emit first)y$(emit second)z"';
  try {
    for (const restore of [false, true]) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([
        { name: "emit", execute: async context => { calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0] + "\n\n")); return { exitCode: 0 }; } },
        { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
      ]);
      let execution = new DurableExecution(source, { commands, fs });
      const boundaries: string[] = [];
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        if (event.kind === "substitution-enter" || event.kind === "substitution-leave") boundaries.push(event.kind);
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, [["first"], ["second"], ["xfirstysecondz"]]);
      assert.deepEqual(boundaries, ["substitution-enter", "substitution-leave", "substitution-enter", "substitution-leave"]);
      assert.equal(execution.result.stdout.length, 0);
    }
  } finally { await fs.destroy(); }
});

test("nested substitution scopes isolate variables and functions while preserving arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|"))); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=global; f() { local x=outer; value=$(local x; emit "$x" "$(x=child; emit "$x" "$1")"; f() { emit changed; }; return 7; emit skipped); record "$value" "$x" "$1" "$?"; }; f arg; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["outer|child|arg", "outer", "arg", "7"], ["global"]]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("substitution status flows through expansion and assignment-only commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "fail", execute: () => ({ exitCode: 1 }) },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'fail; record "$?$(exit 7)$?"; a=$(exit 8) b=$?; record "$a" "$b" "$?"; empty=$(); record "$empty" "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["17"], ["", "8", "8"], ["", "0"]]);
  } finally { await fs.destroy(); }
});

test("substitution splitting, prefix assignments and for values share saved expansion progress", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(" "))); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=outer; x=prefix y=$(emit "$x"); record "$x" "$y"; x=temporary record "$(emit "$x")"; record $(emit " a b ") "$(emit " a b ")"; for x in $(emit "c d"); do record "$x"; done';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["prefix", "prefix"], ["prefix"], ["a", "b", " a b "], ["c"], ["d"]]);
  } finally { await fs.destroy(); }
});

test("captured output consumes the cumulative output budget across resumes", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode("abc")); return { exitCode: 0 };
  } }]);
  const source = 'a=$(emit); b=$(emit)';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxOutputBytes: 5 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 70; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxOutputBytes: 50 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /output byte limit/i);
    assert.equal(calls, 2);
  } finally { await fs.destroy(); }
});

test("child exits and inherited loop transfers cannot unwind the parent shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(" "))); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'for x in a b; do value=$(emit "$x"; exit 7; emit skipped); record "$value" "$?"; value=$(break; emit skipped); record "$x" "$value"; done';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["a", "7"], ["a", ""], ["b", "7"], ["b", ""]]);
  } finally { await fs.destroy(); }
});

test("saved child environments cannot replace execution budgets or progress", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: "emit", execute: () => ({ exitCode: 0 }) },
    { name: "effect", execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = 'a=$(emit); effect';
  const execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2 } });
  try {
    for (let count = 0; count < 10; count++) if ((await execution.step()).kind === "substitution-enter") break;
    const snapshot = JSON.parse(execution.snapshot());
    snapshot.frames.at(-1).saved.limits = { maxCommands: 100 };
    const restored = DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs });
    await assert.rejects(restored.run(), /command limit/i);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("captured UTF-8 preserves BOMs, strips final newlines and diagnoses NUL once", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => {
      await context.stdout.write(new TextEncoder().encode("\ufeffa\0b\n\n"));
      await context.stderr.write(new TextEncoder().encode("stderr\n"));
      return { exitCode: 0 };
    } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'record "$(emit)"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["\ufeffab"]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), "stderr\ncommand substitution: ignored null byte in input\n");
  } finally { await fs.destroy(); }
});

test("a live pause before a second substitution retains the first captured result", async () => {
  const fs = createMemoryFuseFileSystem();
  const emitted: string[] = [];
  const recorded: string[] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { emitted.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "record", execute: context => { recorded.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const source = 'record "$(emit a)$(emit b)"';
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  let enters = 0;
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "substitution-enter" && ++enters === 2) { reached.resolve(); return "pause"; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.deepEqual(emitted, ["a"]);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.deepEqual(emitted, ["a", "b"]);
    assert.deepEqual(recorded, ["ab"]);
    execution.resume();
    await completed;
    assert.deepEqual(emitted, ["a", "b", "b"]);
  } finally { await fs.destroy(); }
});

test("substitution snapshots validate child ownership, saved state and output accounting", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'x=$(missing)';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 10; count++) if ((await execution.step()).kind === "substitution-enter") break;
    const snapshot = execution.snapshot();
    const mutate: ((value: { frames: Record<string, unknown>[]; outputBytes: number }) => void)[] = [
      value => { value.frames.at(-1)!.body = 0; },
      value => { value.frames.at(-1)!.capture = [256]; },
      value => { value.frames.at(-1)!.phase = "finish"; value.frames.at(-1)!.capture = [65]; },
      value => { value.frames.at(-1)!.saved = { variables: {} }; },
      value => { value.frames.at(-2)!.part = 100; },
      value => { value.outputBytes = -1; },
    ];
    for (const tamper of mutate) {
      const value = JSON.parse(snapshot); tamper(value);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(value), { commands, fs }), /snapshot/i);
    }
    assert.throws(() => new DurableExecution('x=$(emit "$(emit deep)")', { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth/i);
    assert.throws(() => new DurableExecution('x=$(missing', { commands, fs }), /unclosed/i);
  } finally { await fs.destroy(); }
});

test("restoring substitutions preserves filesystem effects and byte-valued results", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/log", new Uint8Array());
  const calls: string[] = [];
  const byteCalls: number[][] = [];
  const commands = new CommandRegistry([
    { name: "append", execute: async context => {
      const previous = await readFuseFile(fs, "/log");
      const next = new TextEncoder().encode(context.args[0]);
      const bytes = new Uint8Array(previous.length + next.length);
      bytes.set(previous); bytes.set(next, previous.length);
      await writeFuseFile(fs, "/log", bytes);
      await context.stdout.write(next);
      return { exitCode: 0 };
    } },
    { name: "record", execute: context => { calls.push(context.args[0]!); byteCalls.push([...getCommandArguments(context).bytes(0)!]); return { exitCode: 0 }; } },
    { name: "invalid", execute: async context => { await context.stdout.write(new Uint8Array([255])); return { exitCode: 0 }; } },
  ]);
  const source = 'record "$(append a)$(append b)"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["ab"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "ab");
    await new DurableExecution('record "$(invalid)"', { commands, fs }).run();
    assert.deepEqual(byteCalls, [[97, 98], [255]]);
  } finally { await fs.destroy(); }
});
