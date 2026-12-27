import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test("nested subshells restore every boundary while isolating variables, functions, and arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=global; original() { record original; }; f() {
    local x=outer;
    (local x; record "$x" "$1"; x=child; shift; original() { record changed; };
      (x=nested; record "$x" "$1"); record "$x" "$1"; original; return 7; record skipped);
    record "$x" "$1" "$?"; original;
  }; f first second; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === "subshell-enter" || event.kind === "subshell-leave") events.push(event.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["outer", "first"], ["nested", "second"], ["child", "second"], ["changed"], ["outer", "first", "7"], ["original"], ["global"]]);
    assert.deepEqual(events, ["subshell-enter", "subshell-enter", "subshell-leave", "subshell-leave"]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("subshell loop controls use child loops and child exit and return stop at their scope", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  // Recorded noninteractive Bash outcomes: parentheses reset inherited loops,
  // while return inside an inherited function ends only the child scope.
  const fixtures: [string, string, number][] = [
    ['for x in a b; do (break; record child "$x"); record parent "$x"; done', "child|a\nparent|a\nchild|b\nparent|b\n", 2],
    ['for x in a; do (continue; record child); record parent; done', "child\nparent\n", 1],
    ['for x in a; do (for y in b; do break 2; record bad; done; record after-inner); record parent; done', "after-inner\nparent\n", 0],
    ['f() { (g() { return 4; }; g; record "$?"; return 7; record bad); record "$?"; }; f', "4\n7\n", 0],
    ['(return 7; record after-return); record "$?"', "after-return\n0\n", 1],
    ['(record before; exit 4; record bad); record "$?"; ! (exit 9); record "$?"', "before\n4\n0\n", 0],
  ];
  try {
    for (const [source, stdout, diagnostics] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), stdout, source);
      assert.equal(new TextDecoder().decode(execution.result.stderr).split("\n").length - 1, diagnostics, source);
    }
  } finally { await fs.destroy(); }
});

test("subshells share retained file descriptions but restore descriptor mappings", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const chunks: number[] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "piece", execute: async context => { for await (const bytes of context.stdin) { chunks.push(bytes.length); break; } return { exitCode: 0 }; } },
  ]);
  await writeFuseFile(fs, "/in", new Uint8Array(70000));
  const source = '{ emit a; (emit b; emit c > /child; piece; exit 3); emit "$?"; piece; } > /out < /in; emit end';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(chunks, [65536, 4464]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "ab3");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/child")), "c");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "end");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("subshell stdout stays binary and nested substitutions retain their capture destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const recorded: string[][] = [];
  const commands = new CommandRegistry([
    { name: "binary", execute: async context => { await context.stdout.write(new Uint8Array([0, 255])); return { exitCode: 0 }; } },
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(" "))); return { exitCode: 0 }; } },
    { name: "record", execute: context => { recorded.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = '(binary); x=parent; value=$( (x=child; emit "$(emit "$x")"); emit "$x"); record "$value" "$x"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(execution.result.stdout, new Uint8Array([0, 255]));
    assert.deepEqual(recorded, [["childparent", "parent"]]);
  } finally { await fs.destroy(); }
});

test("live pause before subshell cleanup retains its pending outer scope restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=outer; (x=child; record "$x"); record "$x"';
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "subshell-leave") { reached.resolve(); return "pause"; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.deepEqual(calls, [["child"]]);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.deepEqual(calls, [["child"], ["outer"]]);
    execution.resume();
    await completed;
  } finally { await fs.destroy(); }
});

test("subshell snapshots reject invalid scope data and keep cumulative limits", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = '(effect); effect';
  const execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2 } });
  try {
    while ((await execution.step()).kind !== "subshell-enter") { /* Before child scope installation. */ }
    const checkpoint = execution.snapshot();
    for (const tamper of [
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.saved = {}; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.phase = "other"; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.locals = { bad: { value: 3, exported: false } }; },
    ]) {
      const snapshot = JSON.parse(checkpoint); tamper(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
    }
    const snapshot = JSON.parse(checkpoint);
    snapshot.frames.at(-1).saved.limits = { maxCommands: 100 };
    const restored = DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs, limits: { maxCommands: 200 } });
    await assert.rejects(restored.run(), /command limit/i);
    assert.equal(calls, 1);
    for (const source of ['()', '( )', '(effect', '((effect)', 'effect; (effect <<bad)', 'f() (effect']) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
    assert.throws(() => new DurableExecution('( (effect) )', { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth/i);
  } finally { await fs.destroy(); }
});
