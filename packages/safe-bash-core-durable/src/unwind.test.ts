import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution, type Boundary } from "./index.js";

// Expected statuses are recorded shell behavior; tests never launch a host shell.
test("control transfers survive every boundary across nested loops and groups", async () => {
  const cases = [
    { source: 'for x in a b; do for y in 1 2; do record "$x$y"; break; record skipped; done; record "$x"; done', calls: ["a1", "a", "b1", "b"], status: 0 },
    { source: 'for x in a b; do { for y in 1 2; do record "$x$y"; break 2; done; record skipped; }; done; record end', calls: ["a1", "end"], status: 0 },
    { source: 'for x in a b; do for y in 1 2; do record "$x$y"; continue; record skipped; done; done', calls: ["a1", "a2", "b1", "b2"], status: 0 },
    { source: 'for x in a b; do { for y in 1 2; do record "$x$y"; continue 9; done; record skipped; }; done', calls: ["a1", "b1"], status: 0 },
    { source: 'for x in a; do ! { break; }; done', calls: [], status: 1 },
    { source: 'for x in a; do ! if pass; then break; fi; done', calls: [], status: 1 },
    { source: 'for x in a; do ! for y in 1; do break 2; done; done', calls: [], status: 1 },
    { source: 'for x in a; do ! for y in 1; do continue 2; done; done', calls: [], status: 1 },
    { source: '! for x in a; do break; done', calls: [], status: 1 },
    { source: 'for x in a; do ! continue; done', calls: [], status: 1 },
    { source: 'for x in a b; do record "$x"; break -- 1 && record skipped; done', calls: ["a"], status: 0 },
    { source: 'while ! break; do record skipped; done', calls: [], status: 0 },
    { source: 'until ! break; do record skipped; done', calls: [], status: 0 },
    { source: 'for x in a; do while ! break 2; do record skipped; done; done', calls: [], status: 0 },
    { source: 'while pass; do { record once; break; }; done', calls: ["once"], status: 0 },
    { source: 'until ! pass; do record once; break; done', calls: ["once"], status: 0 },
    { source: 'for x in a b; do while pass; do record "$x"; continue 2; done; record skipped; done', calls: ["a", "b"], status: 0 },
  ];
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of cases) for (const restore of [false, true]) {
      const calls: string[] = [];
      const commands = new CommandRegistry([
        { name: "record", execute: context => { calls.push(context.args.join(" ")); return { exitCode: 0 }; } },
        { name: "pass", execute: () => ({ exitCode: 0 }) },
      ]);
      let execution = new DurableExecution(fixture.source, { commands, fs });
      const events: Boundary[] = [];
      for (let count = 0; count < 300; count++) {
        const event = await execution.step();
        events.push(event);
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", fixture.source);
      assert.deepEqual(calls, fixture.calls, fixture.source);
      assert.equal(execution.result.exitCode, fixture.status, fixture.source);
      assert.equal(execution.result.stderr.length, 0, fixture.source);
      assert.ok(events.some(event => event.kind === "before-unwind"), fixture.source);
    }
  } finally { await fs.destroy(); }
});

test("continue returns to while and until conditions with saved body progress", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const kind of ["while", "until"]) {
      let probes = 0;
      const calls: string[] = [];
      const commands = new CommandRegistry([
        { name: "probe", execute: () => { const repeat = ++probes <= 2; return { exitCode: Number(kind === "while" ? !repeat : repeat) }; } },
        { name: "record", execute: context => { calls.push(context.args.join(" ")); return { exitCode: 0 }; } },
      ]);
      const source = `${kind} probe; do record body; ! continue; record skipped; done; record "$?"`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(probes, 3);
      assert.deepEqual(calls, ["body", "body", "1"]);
    }
  } finally { await fs.destroy(); }
});

test("exit saves its status while unwinding and never dispatches a registry override", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [argument, status] of [["", 7], ["--", 7], ["257", 1], ["-1", 255], ['"  +257 "', 1], ["-9223372036854775808", 0]] as const) {
      const commands = new CommandRegistry([
        { name: "fail", execute: () => ({ exitCode: 7 }) },
        { name: "exit", execute: () => { assert.fail("exit belongs to the interpreter"); } },
        { name: "skipped", execute: () => { assert.fail("unreachable command ran"); } },
      ]);
      const source = `for x in a b; do ! { fail; ! exit ${argument}; skipped; }; done; skipped`;
      let execution = new DurableExecution(source, { commands, fs });
      let transfers = 0;
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        if (event.kind === "before-unwind") transfers++;
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(execution.result.exitCode, status, argument);
      assert.ok(transfers > 1);
    }
  } finally { await fs.destroy(); }
});

test("invalid control arguments preserve recorded noninteractive shell behavior", async () => {
  const cases = [
    { command: "break nope", loop: false, status: 0, after: true, diagnostic: "only meaningful" },
    { command: "continue", loop: false, status: 0, after: true, diagnostic: "only meaningful" },
    { command: "break 0", loop: true, status: 1, after: true, diagnostic: "loop count out of range" },
    { command: "continue -2", loop: true, status: 1, after: true, diagnostic: "loop count out of range" },
    { command: "break nope", loop: true, status: 128, after: false, diagnostic: "numeric argument required" },
    { command: "continue 9223372036854775808", loop: true, status: 128, after: false, diagnostic: "numeric argument required" },
    { command: "break 1 extra", loop: true, status: 1, after: false, diagnostic: "too many arguments" },
    { command: "exit 1 extra", loop: false, status: 1, after: false, diagnostic: "too many arguments" },
    { command: "exit nope", loop: false, status: 2, after: false, diagnostic: "numeric argument required" },
    { command: "exit 0x10", loop: false, status: 2, after: false, diagnostic: "numeric argument required" },
    { command: 'exit "\u00a01\u00a0"', loop: false, status: 2, after: false, diagnostic: "numeric argument required" },
    { command: "exit 9223372036854775808", loop: false, status: 2, after: false, diagnostic: "numeric argument required" },
  ];
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of cases) {
      const calls: string[] = [];
      const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args.join(" ")); return { exitCode: 0 }; } }]);
      const source = (fixture.loop ? `for x in a b; do for y in 1 2; do ${fixture.command}; record skipped; done; record skipped; done` : fixture.command) + '; record "$?"';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, fixture.after ? [String(fixture.status)] : [], fixture.command);
      assert.equal(execution.result.exitCode, fixture.after ? 0 : fixture.status, fixture.command);
      assert.ok(new TextDecoder().decode(execution.result.stderr).includes(fixture.diagnostic), fixture.command);
    }
  } finally { await fs.destroy(); }
});

test("a live run can pause before unwinding and restore without repeating completed effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args.join(" ")); return { exitCode: 0 }; } }]);
  const source = 'for x in a b; do { record "$x"; break; record skipped; }; done; record end';
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  let pause = true;
  const completed = execution.run({ onBoundary: event => {
    if (pause && event.kind === "before-unwind") { pause = false; reached.resolve(); return "pause"; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.deepEqual(calls, ["a"]);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.deepEqual(calls, ["a", "end"]);
    execution.resume();
    await completed;
    assert.deepEqual(calls, ["a", "end", "end"]); // Deliberately resume both branches.
  } finally { await fs.destroy(); }
});

test("restore rejects malformed control transfers before calling host commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = "for x in a b; do break; done; exit 7";
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 15; count++) {
      const event = await execution.step();
      if (event.kind === "after-command") break;
    }
    const snapshot = execution.snapshot();
    const mutate: ((value: { version: number; frames: Record<string, unknown>[] }) => void)[] = [
      value => { value.version = 3; },
      value => { value.frames.at(-1)!.action = "return"; },
      value => { value.frames.at(-1)!.target = 0; },
      value => { value.frames.at(-1)!.target = -1; },
      value => { value.frames.at(-1)!.phase = "complete"; },
      value => { value.frames.at(-1)!.status = 257; },
      value => { value.frames.at(-1)!.command = 100; },
      value => { value.frames.at(-2)!.phase = "dispatch"; },
      value => { value.frames.at(-1)!.script = 0; value.frames.at(-1)!.list = 1; },
      value => { value.frames.push({ ...value.frames.at(-1) }); },
    ];
    for (const tamper of mutate) {
      const value = JSON.parse(snapshot);
      tamper(value);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(value), { commands, fs }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});

test("continue in a while condition charges loop entry once across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  let probes = 0;
  const commands = new CommandRegistry([
    { name: "probe", execute: () => ({ exitCode: Number(++probes > 2) }) },
    { name: "skipped", execute: () => { assert.fail("condition continued into its body"); } },
  ]);
  const source = "while probe && continue; do skipped; done";
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 6 } });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 0);
    assert.equal(probes, 3);
  } finally { await fs.destroy(); }
});
