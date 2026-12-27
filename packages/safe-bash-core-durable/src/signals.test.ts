import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test('termination at a pipeline endpoint boundary stays in the child and restores cleanup', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = 'set -o pipefail; : | :; record "$?"';
  let execution = new DurableExecution(source, { commands, fs }), delivered = false;
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-pipe-close') { execution.deliverSignal('TERM'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['143']);
  } finally { await fs.destroy(); }
});

test('a signal queued for a parent handler does not migrate into its later child scope', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = `trap 'record handler; (record child)' USR1; trap 'record parent' USR2; record ready; record done`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'ready') execution.deliverSignal('USR1');
      if (event.kind === 'before-dispatch' && event.args[1] === 'handler') execution.deliverSignal('USR2');
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['handler', 'child', 'parent', 'ready', 'done']);
  } finally { await fs.destroy(); }
});

test('child scopes can catch their own signals while the parent is inside an EXIT handler', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args.join('|')); return { exitCode: 0 }; } }]);
  try {
    for (const body of ["value=$(trap 'x=caught' USR1; record ready; record \"$x\")", "(trap 'x=caught' USR1; record ready; record \"$x\")", "{ trap 'x=caught' USR1; record ready; record \"$x\"; } | :"]) {
      rows.length = 0;
      const source = 'x=initial; trap ' + "'" + body.split("'").join("'\\''") + "' EXIT; :";
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-dispatch' && event.args[1] === 'ready') execution.deliverSignal('USR1');
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, ['ready', 'caught']);
    }
  } finally { await fs.destroy(); }
});

test("queued signals survive restore, coalesce, and preserve an interrupted command's expanded arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: "fail", execute: () => ({ exitCode: 7 }) },
  ]);
  const source = `x=before; trap 'record handler "$?"; x=after' SIGUSR1; fail; record body "$x"; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  let delivered = false;
  const events: string[] = [];
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[1] === "body") {
        execution.deliverSignal("USR1"); execution.deliverSignal("USR1"); delivered = true;
      }
      if (event.kind === "signal" || event.kind === "trap-enter" || event.kind === "trap-leave") events.push(event.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(delivered, true);
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["handler", "7"], ["body", "before"], ["after"]]);
    assert.deepEqual(events, ["signal", "trap-enter", "trap-leave"]);
    assert.throws(() => execution.deliverSignal("USR1"), /finished/i);
  } finally { await fs.destroy(); }
});

test("signals wait for opaque commands and handlers preserve the completed command's status", async () => {
  const fs = createMemoryFuseFileSystem();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "gate", execute: async () => { entered.resolve(); await finish.promise; calls.push("command"); return { exitCode: 7 }; } },
    { name: "record", execute: context => { calls.push(context.args.join("|")); return { exitCode: 0 }; } },
  ]);
  const execution = new DurableExecution(`trap 'record handler "$?"' TERM; gate; record "$?"`, { commands, fs });
  try {
    const completed = execution.run();
    await entered.promise;
    execution.deliverSignal("TERM");
    assert.deepEqual(calls, []);
    assert.throws(() => execution.snapshot(), /running/i);
    finish.resolve();
    await completed;
    assert.deepEqual(calls, ["command", "handler|7", "7"]);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('default termination is not blocked behind a caught signal waiting for a host command', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const ready = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let handled = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { ready.resolve(); await finish.promise; return { exitCode: 0 }; } },
    { name: 'handled', execute: () => { handled++; return { exitCode: 0 }; } },
  ]);
  const execution = new DurableExecution('trap handled USR1; gate', { commands, fs, signal: controller.signal });
  const running = execution.run(); void running.catch(() => {});
  try {
    await ready.promise;
    execution.deliverSignal('USR1'); execution.deliverSignal('TERM');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(execution.executionState, 'finished');
    await running; assert.equal(execution.result.exitCode, 143); assert.equal(handled, 0);
    assert.equal(execution.invocations.size, 0);
  } finally { finish.resolve(); controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test("default signal termination runs EXIT cleanup without dispatching the interrupted command", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'record cleanup "$?"' EXIT; { record bad; } > /out; record bad`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[1] === "bad") execution.deliverSignal("TERM");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 143);
    assert.deepEqual(calls, [["cleanup", "143"]]);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("signal handlers can return from functions, break loops, or exit with EXIT cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  const fixtures: [string, string[][], number][] = [
    [`trap 'return 7' USR1; f() { ready; record bad; }; f; record "$?"`, [["7"]], 0],
    [`trap 'break' USR1; for x in a b; do ready; record bad; done; record end`, [["end"]], 0],
    [`trap 'exit 9' USR1; trap 'record cleanup "$?"' EXIT; ready; record bad`, [["cleanup", "9"]], 9],
  ];
  try {
    for (const [source, expected, exitCode] of fixtures) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([
        { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
        { name: "ready", execute: () => { assert.fail("Interrupted command must not run"); } },
      ]);
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        if (event.kind === "before-dispatch" && event.args[0] === "ready") execution.deliverSignal("USR1");
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(execution.result.exitCode, exitCode, source);
      assert.deepEqual(calls, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("ignored signals stay ignored in child scopes while caught signals reset", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap '' TERM; trap 'record bad' USR1; (record ignored); (record killed); record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[1] === "ignored") execution.deliverSignal("TERM");
      if (event.kind === "before-dispatch" && event.args[1] === "killed") execution.deliverSignal("USR1");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["ignored"], ["138"]]);
  } finally { await fs.destroy(); }
});

test("signals queued during handlers wait until the current handler finishes", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = `trap 'record first; record last' USR1; trap 'record second' USR2; record body`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[1] === "body") execution.deliverSignal("USR1");
      if (event.kind === "before-dispatch" && event.args[1] === "first") execution.deliverSignal("USR2");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["first", "last", "second", "body"]);
  } finally { await fs.destroy(); }
});

test("default signal statuses work before any command without consuming command budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const statuses = { HUP: 129, INT: 130, QUIT: 131, USR1: 138, USR2: 140, PIPE: 141, ALRM: 142, TERM: 143 } as const;
  try {
    for (const signal of Object.keys(statuses) as (keyof typeof statuses)[]) {
      let execution = new DurableExecution("", { commands, fs, limits: { maxCommands: 0 } });
      execution.deliverSignal(signal);
      for (let count = 0; count < 15; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore("", execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(execution.result.exitCode, statuses[signal]);
    }
  } finally { await fs.destroy(); }
});

test("malformed signal queues and delivery frames reject before host effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = "effect";
  const execution = new DurableExecution(source, { commands, fs });
  try {
    execution.deliverSignal("TERM");
    const queued = execution.snapshot();
    for (const signals of [["BAD"], ["TERM", "TERM"], ["EXIT"], "TERM"]) {
      const snapshot = JSON.parse(queued); snapshot.signals = signals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
    }
    assert.equal((await execution.step()).kind, "signal");
    const dispatch = execution.snapshot();
    for (const tamper of [
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.signal = "BAD"; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.script = 0; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.phase = "finish"; },
      (value: { frames: Record<string, unknown>[] }) => { value.frames.at(-1)!.handler = {}; },
    ]) {
      const snapshot = JSON.parse(dispatch); tamper(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs }), /snapshot/i);
    }
    const restored = DurableExecution.restore(source, dispatch, { commands, fs });
    await restored.run();
    assert.equal(restored.result.exitCode, 143);
    assert.equal(effects, 0);
    const finished = JSON.parse(restored.snapshot()); finished.signals = ["TERM"];
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(finished), { commands, fs }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test("signal handlers share the interrupted execution's command ceiling", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = `trap 'record handler' USR1; record body`;
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 2 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        if (event.kind === "before-dispatch" && event.args[1] === "body") execution.deliverSignal("USR1");
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 200 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /command limit/i);
    assert.deepEqual(calls, ["handler"]);
  } finally { await fs.destroy(); }
});

test("signals at child entry operate in the parent scope until the child is installed", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const fixtures: [string, "subshell-enter" | "substitution-enter", string][] = [
    [`x=before; trap 'x=after' USR1; (record "$x"); record "$x"`, "subshell-enter", "after\nafter\n"],
    [`x=before; trap 'x=after' USR1; value=$(record "$x"); record "$value" "$x"`, "substitution-enter", "after|after\n"],
  ];
  try {
    for (const [source, boundary, stdout] of fixtures) {
      for (const signal of ["USR1", "TERM"] as const) {
        let execution = new DurableExecution(source, { commands, fs });
        for (let count = 0; count < 100; count++) {
          const event = await execution.step();
          if (event.kind === boundary) execution.deliverSignal(signal);
          execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
          if (event.kind === "finished") break;
        }
        assert.equal(execution.executionState, "finished");
        assert.equal(execution.result.exitCode, signal === "TERM" ? 143 : 0);
        assert.equal(new TextDecoder().decode(execution.result.stdout), signal === "TERM" ? "" : stdout);
      }
    }
  } finally { await fs.destroy(); }
});
