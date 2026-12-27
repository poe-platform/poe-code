import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("case resumes subject and pattern substitutions exactly once and skips unneeded alternatives", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { calls.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push(["record", ...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'case "$(value target)" in nope|$(value missing)) record bad;; $(value target)|$(value skipped)) record matched;; *) record bad;; esac';
  let execution = new DurableExecution(source, { commands, fs });
  const patterns: number[][] = [];
  const branches: number[] = [];
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === "before-case-pattern") patterns.push([event.clause, event.pattern]);
      if (event.kind === "case-selected") branches.push(event.clause);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["value", "target"], ["value", "missing"], ["value", "target"], ["record", "matched"]]);
    assert.deepEqual(patterns, [[0, 0], [0, 1], [1, 0]]);
    assert.deepEqual(branches, [1]);
  } finally { await fs.destroy(); }
});

test("case expansion preserves quoting, spaces and wildcard provenance", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = String.raw`pattern='a*'; subject='a b';
    case $subject in "$pattern") record bad;; $pattern) record wildcard;; esac;
    case '*' in \*) record escaped;; esac;
    case 'a*' in "a"\*) record quoted;; esac;
    case 7 in [[:digit:]]) record digit;; esac;
    case z in [!a-c]) record range;; esac;
    case '' in '') record empty;; esac;
    case 'x+=y' in 'x+=y') record literal;; esac;
    case x in \*) record bad;; *) record literal-miss;; esac;
    prefix='\'; case '\a' in $prefix"a") record slash;; esac`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["wildcard", "escaped", "quoted", "digit", "range", "empty", "literal", "literal-miss", "slash"]);
  } finally { await fs.destroy(); }
});

test("case fallthrough skips patterns while retesting expands each later clause once", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { calls.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push(["record", ...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `case x in x) record first ;& $(value skipped)) record second ;;& $(value no)) record bad;; $(value x)) record third;; esac`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["record", "first"], ["record", "second"], ["value", "no"], ["value", "x"], ["record", "third"]]);
  } finally { await fs.destroy(); }
});

test("case status tracks the last executed body while expansions preserve incoming shell status", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "status", execute: context => ({ exitCode: Number(context.args[0]) }) },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `status 4; case x in x) record "$?";; esac;
    case x in $(status 7)x) record "$?";; esac;
    case $(status 8) in '') record "$?";; esac;
    case x in x) status 3 ;;& z) :;; esac; record "$?";
    status 4; case x in x) ;; esac; record "$?";
    case x in z) status 9;; esac; record "$?"; ! case x in esac; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["4"], ["7"], ["8"], ["3"], ["0"], ["0"], ["1"]]);
  } finally { await fs.destroy(); }
});

test("case bodies nest in functions and loops and unwind retained redirections", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = `f() { for x in a b c; do case $x in
    a) record a; continue;; b) case "$1" in yes) record b; return 7;; esac;; *) record bad;; esac >>/out; done; };
    f yes; record "$?"; eval 'case x in (x) record dynamic;; esac'`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 210; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "a\nb\n");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "7\ndynamic\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("case parsing rejects incomplete clauses and unsupported extended patterns before effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const source of ['case x x) :;; esac', 'case x in x :;; esac', 'case x in x) :;;', 'case x in |x) :;; esac', 'case x in @(a|b)) :;; esac']) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
  } finally { await fs.destroy(); }
});

test("case retains its expanded subject and selected branch while signal handlers change variables", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `subject=target; trap 'subject=changed; pattern=target' USR1; trap 'pattern=miss; flag=ready' USR2;
    case "$subject" in missing) record bad;; $pattern) record "$subject" "$flag";; esac`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      if (event.kind === "before-case-pattern" && event.clause === 0) execution.deliverSignal("USR1");
      if (event.kind === "case-selected") execution.deliverSignal("USR2");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["changed", "ready"]]);
  } finally { await fs.destroy(); }
});

test("case matching work survives checkpoints and cannot be raised on restore", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'case target in a|b|target) effect;; esac';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPatternSteps: 32 } });
  try {
    let spent = 0;
    await assert.rejects(async () => {
      for (let count = 0; count < 50; count++) {
        const event = await execution.step();
        if (event.kind === "before-case-pattern" && event.pattern === 1) {
          const snapshot = execution.snapshot();
          spent = (JSON.parse(snapshot) as Snapshot).patternSteps;
          assert.ok(spent > 0);
          assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxPatternSteps: spent - 1 } }), /snapshot/i);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxPatternSteps: 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /pattern work limit/i);
    assert.ok(spent > 0);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("case snapshot validation rejects invalid clauses, pattern cursors and body ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'case x in no) :;; x) effect;; esac';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    const checkpoints: string[] = [];
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      if (event.kind === "case-selected") checkpoints.push(execution.snapshot());
      if (event.kind === "before-dispatch" && event.args[0] === "effect") { checkpoints.push(execution.snapshot()); break; }
    }
    assert.equal(checkpoints.length, 2);
    for (const checkpoint of checkpoints) for (const mutation of ["clause", "pattern", "word", "phase", "counter"] as const) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === "case")!;
      assert.equal(frame.kind, "case");
      if (mutation === "clause") frame.clause = 2;
      else if (mutation === "pattern") frame.pattern = 10;
      else if (mutation === "word") frame.word = 0;
      else if (mutation === "phase") frame.phase = "subject";
      else state.patternSteps = -1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
    const nested = 'case x in x) case y in y) :;; esac;; esac';
    const snapshot = new DurableExecution(nested, { commands, fs }).snapshot();
    assert.throws(() => DurableExecution.restore(nested, snapshot, { commands, fs, limits: { maxSyntaxDepth: 1 } }), /depth|snapshot/i);
  } finally { await fs.destroy(); }
});

test("a live pause before a case pattern prevents its substitution from running", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "value", execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode("x")); return { exitCode: 0 }; } }]);
  const source = 'case x in $(value)) :;; esac';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === "before-case-pattern") { reached.resolve(); return "pause"; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise;
    await execution.pause();
    assert.equal(effects, 0);
    const snapshot = execution.snapshot();
    controller.abort();
    await stopped;
    await DurableExecution.restore(source, snapshot, { commands, fs }).run();
    assert.equal(effects, 1);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});
