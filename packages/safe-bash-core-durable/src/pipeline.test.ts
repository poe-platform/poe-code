import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("streaming pipeline stages restore every boundary and preserve binary bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const bytes = new Uint8Array([0, 255, 65, 10]);
  const commands = new CommandRegistry([
    { name: "produce", execute: async context => { calls.push("produce"); await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { calls.push("copy"); for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | copy | copy';
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === "pipeline-stage-enter" || event.kind === "pipeline-stage-leave") events.push(`${event.kind}:${event.index}`);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["produce", "copy", "copy"]);
    assert.deepEqual(execution.result.stdout, bytes);
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(events, ["pipeline-stage-enter:0", "pipeline-stage-enter:1", "pipeline-stage-enter:2", "pipeline-stage-leave:0", "pipeline-stage-leave:1", "pipeline-stage-leave:2"]);
  } finally { await fs.destroy(); }
});

test("pipeline stages isolate variables and inherit the original status", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: "fail", execute: () => ({ exitCode: 7 }) },
  ]);
  const source = 'x=outer; fail; { record "$?"; x=left; f() { record bad; }; } | { record "$?" "$x"; x=right; }; record "$x"; f';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["7"], ["7", "outer"], ["outer"]]);
    assert.equal(execution.result.exitCode, 127);
  } finally { await fs.destroy(); }
});

test("pipeline status comes from the last stage and child returns do not escape the pipeline", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: "fail", execute: () => ({ exitCode: 3 }) },
  ]);
  const source = `f() { { emit left; return 7; emit bad; } | copy; emit "$?"; }; f;
    fail | copy; emit "$?"; copy | fail; emit "$?"; ! copy | fail; emit "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "left\n0\n0\n3\n0\n");
  } finally { await fs.destroy(); }
});

test("stage redirections override pipe endpoints and duplicated stderr enters the pipe", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([
    { name: "both", execute: async context => { await context.stdout.write(new TextEncoder().encode("out")); await context.stderr.write(new TextEncoder().encode("err")); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'both > /file | copy; both 2>&1 | copy > /combined';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "out");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/combined")), "outerr");
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), "err");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("nested pipelines and substitutions retain their own buffers and capture destinations", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|"))); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'value=$(emit a | { copy | copy; }); emit "$value"; emit b | (copy)';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "ab");
  } finally { await fs.destroy(); }
});

test("retained pipeline buffers share a finite ceiling across nested stages and resumes", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    for (const source of ['emit abcd | copy', 'emit ab | copy | copy']) {
      let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 3 } });
      for (let count = 0; count < 140; count++) {
        const event = await execution.step();
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        assert.ok(Object.values(state.pipes).every(pipe => pipe.bytes.length <= 3));
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxPipelineBytes: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(new TextDecoder().decode(execution.result.stdout), source.includes('abcd') ? 'abcd' : 'ab');
    }
    const source = 'emit abc | copy';
    const execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 3 } });
    let reached = false;
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === "pipeline-stage-leave") { reached = true; break; }
    assert.equal(reached, true);
    assert.throws(() => DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxPipelineBytes: 2 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), "abc");
  } finally { await fs.destroy(); }
});

test("pipeline child handlers and signals cannot terminate the parent shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'emit root' EXIT; { trap 'emit child "$?"' EXIT; emit ready; emit bad; } | copy; emit "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[1] === "ready") execution.deliverSignal("TERM");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "child|143\n0\nroot\n");
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test("pipeline syntax validation rejects incomplete stages and unsupported pipe operators before effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const source of ['a |', '| a', 'a |& & b', 'a | ! b']) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
  } finally { await fs.destroy(); }
});

test("diagnostics redirected to a read-only pipe preserve shell status and continue", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record | missing 2>&0; record "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [[], ["127"]]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("signals at each pipeline entry mutate parent state before the child is installed", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=old; trap 'x=first; trap "x=second" USR1' USR1; record "$x" | record "$x"; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === "pipeline-stage-enter") execution.deliverSignal("USR1");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["first"], ["second"], ["second"]]);
  } finally { await fs.destroy(); }
});

test("termination at pipeline entry releases pending buffers and exits the parent", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "record", execute: async context => { calls++; await context.stdout.write(new Uint8Array([65])); return { exitCode: 0 }; } }]);
  const source = 'record | record; record';
  try {
    for (const stage of [0, 1]) {
      calls = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 90; count++) {
        const event = await execution.step();
        if (event.kind === "pipeline-stage-enter" && event.index === stage) execution.deliverSignal("TERM");
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(execution.result.exitCode, 143);
      assert.equal(calls, 0); // The invocation boundary gives termination a turn before either handler starts.
      const snapshot = JSON.parse(execution.snapshot()) as Snapshot;
      assert.equal(Object.values(snapshot.descriptions).some(value => value.kind === "pipe"), false);
    }
  } finally { await fs.destroy(); }
});

test("restore rejects malformed pipeline cursors, ownership, stages and modes before effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "record", execute: async context => { calls++; await context.stdout.write(new Uint8Array([65])); return { exitCode: 0 }; } }]);
  const source = 'record | record | record';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let reached = false;
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      if (event.kind === "pipeline-stage-enter" && event.index === 1) { reached = true; break; }
    }
    assert.equal(reached, true);
    const snapshot = execution.snapshot();
    for (const mutation of ["cursor", "mode", "ownership", "index", "orphan"] as const) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === "pipeline-join")!;
      assert.equal(frame.kind, "pipeline-join");
      const input = state.descriptions[frame.pipes[0]! + ":r"]!;
      assert.equal(input.kind, "pipe");
      if (mutation === "cursor") state.pipes[input.pipe]!.position = state.pipes[input.pipe]!.bytes.length + 1;
      else if (mutation === "mode") input.mode = "w";
      else if (mutation === "ownership") frame.pipes[1] = frame.pipes[0]!;
      else if (mutation === "index") frame.index = 3;
      else state.descriptions.orphan = { ...input, mode: "w" };
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test("syntax depth tightening traverses compound and substitution bodies inside pipeline stages", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const source of ['{ (missing); } | missing', 'missing | missing "$(missing "$(missing)")"', 'f() { (missing); }; f | missing']) {
      const execution = new DurableExecution(source, { commands, fs });
      const snapshot = execution.snapshot();
      assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth|snapshot/i, source);
      assert.doesNotThrow(() => DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxSyntaxDepth: 2 } }), source);
    }
  } finally { await fs.destroy(); }
});

test("a partially consumed pipe keeps its cursor and cumulative input budget across restore", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(65538).fill(65);
  bytes.set([66, 67], 65536);
  const reads: number[] = [];
  const commands = new CommandRegistry([
    { name: "produce", execute: async context => { await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: "first", execute: async context => { for await (const bytes of context.stdin) { reads.push(bytes.length); break; } return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | { first; copy; }';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxInputBytes: bytes.length } });
  try {
    let checkpoint: string | undefined;
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      if (event.kind === "after-command" && reads.length === 1 && checkpoint === undefined) checkpoint = execution.snapshot();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(reads, [65536]);
    assert.deepEqual(execution.result.stdout, new Uint8Array([66, 67]));
    assert.ok(checkpoint);
    const limited = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxInputBytes: 65537 } });
    await assert.rejects(limited.run(), /input byte limit/i);
  } finally { await fs.destroy(); }
});

test("pipeline local declarations and loop transfers remain within their child stage", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=root; f() { local x=parent; for i in a b; do
    { local x=child; break; record "$?" "$x"; } | record "$x";
    record "$i" "$x";
    done; }; f; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["parent"], ["0", "child"], ["a", "parent"], ["parent"], ["0", "child"], ["b", "parent"], ["root"]]);
  } finally { await fs.destroy(); }
});
