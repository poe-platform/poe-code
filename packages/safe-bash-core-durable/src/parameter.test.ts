import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("parameter defaults and alternatives select lazily and restore nested effects once", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { calls.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 7 }; } },
    { name: "record", execute: context => { calls.push(["record", ...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=ready; record "${x:-$(value skipped)}" "${absent:+$(value skipped)}" "${x:+${absent:-a$(value b)c$(value d)}}"; y=${absent-$(value result)}; record "$y" "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  const boundaries: string[] = [];
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      boundaries.push(event.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["value", "b"], ["value", "d"], ["record", "ready", "", "abcd"], ["value", "result"], ["record", "result", "7"]]);
    assert.equal(boundaries.filter(kind => kind === "parameter-enter").length, 5);
    assert.equal(boundaries.filter(kind => kind === "parameter-leave").length, 5);
  } finally { await fs.destroy(); }
});

test("parameter words preserve field splitting, inherited quotes and positional vectors", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][]][] = [
    ['record pre${x:-a b}post pre${x:-"a b"}post "${x:-\'a b\'}"', [["prea", "bpost", "prea bpost", "'a b'"]]],
    ['record ${x:-} "${x:-}" ${x+yes} "${x+yes}"; x=; record ${x+yes} ${x:+no} ${x-default} ${x:-default}; x=value; record ${x-no} ${x:-no} ${x+yes} ${x:+yes}', [["", ""], ["yes", "default"], ["value", "value", "yes", "yes"]]],
    ['f() { record ${x:-"$@"}; record "${x:-$@}"; record pre${x:-"$@"}post; }; f a b; f', [["a", "b"], ["a", "b"], ["prea", "bpost"], [], [""], ["prepost"]]],
    ['f() { record "${@:-fallback}" "${@-fallback}" "${*:-fallback}" "${*+yes}" "${@:+yes}"; }; f; f ""; f "" ""; f a ""', [["fallback", "fallback", "fallback", ""], ["fallback", "", "fallback", "yes", ""], ["", "", "", "", " ", "yes", "yes"], ["a", "", "a", "", "a ", "yes", "yes"]]],
    ['record ${x:-a\\ b} ${x:-\\ a\\ } "${x:-a\\}b}" ${x:-a" "b} ${x:-a;b|c} "${x:-$}"',  [["a b", " a ", "a}b", "a b", "a;b|c", "$"]]],
    ['f() { record "${1:-first}" "${10-tenth}" "${#:+count}" "${?:-no}"; }; f "" b c d e f g h i j', [["first", "j", "count", "0"]]],
    ['record "${x:-a\\qb}" "${x:-"a\\qb"}" ${x:-"a\\qb"} ${x:-"a\\}b"}', [["a\\qb", "aqb", "a\\qb", "a\\}b"]]],
    ['record "${x:-"${y:-a\\qb}"}" "${x:-"${y:-\'a b\'}"}"', [["a\\qb", "\'a b\'"]]],
    ['__proto__=safe; record "${__proto__:-bad}" "${constructor:-missing}" "${x:-${y:-nested}}"', [["safe", "missing", "nested"]]],
  ];
  try {
    for (const [source, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 250; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.deepEqual(rows, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("parameter frames work in scalar assignments, case patterns, for lists and retained redirects", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = `a='a b'; x=temporary y=\${x:-bad} record "$x"; record "$x";
    value=\${missing:-a b}; record "$value";
    for item in \${missing:-a b}; do record "$item"; done;
    case "$a" in \${missing:-"a*"}) record bad;; \${missing:-a*}) record pattern;; esac;
    { record \${missing:-first}; record \${missing:-second}; } >\${path:-/log};
    eval 'record "\${missing:-dynamic}"'`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 240; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [[""], [""], ["a b"], ["a"], ["b"], ["pattern"], ["first"], ["second"], ["dynamic"]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "first\nsecond\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("parameter frames reject malformed cursors and retain nested syntax ceilings", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'effect "${x:-${y:-$(effect)}}"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 15; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "substitution-enter") break;
    }
    const snapshot = execution.snapshot();
    for (const mutate of [
      (frame: Record<string, unknown>) => { frame.path = [999]; },
      (frame: Record<string, unknown>) => { frame.path = []; },
      (frame: Record<string, unknown>) => { frame.part = 999; },
      (frame: Record<string, unknown>) => { frame.phase = "enter"; },
      (frame: Record<string, unknown>) => { frame.fields = [42]; },
      (frame: Record<string, unknown>) => { frame.present = null; },
    ]) {
      const state = JSON.parse(snapshot) as { frames: Record<string, unknown>[] };
      mutate(state.frames.findLast(frame => frame.kind === "parameter")!);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i);
    }
    assert.equal(effects, 0);
    assert.throws(() => new DurableExecution(source, { commands, fs, limits: { maxSyntaxDepth: 2 } }), /depth/i);
    assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxSyntaxDepth: 2 } }), /depth|snapshot/i);
    for (const invalid of ['effect ${x:-', 'effect ${x:-"}', 'effect ${x:-<(effect}', 'effect ${x:->(effect}']) {
      assert.throws(() => new DurableExecution(invalid, { commands, fs }), SyntaxError, invalid);
    }
    await execution.run();
    assert.equal(effects, 2);
  } finally { await fs.destroy(); }
});

test("parameter selection and completed output survive signal handlers at their boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "x=changed" USR1; trap "x=late" USR2; record "${x:-fallback}" "$x"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === "parameter-enter") execution.deliverSignal("USR1");
      if (event.kind === "parameter-leave") execution.deliverSignal("USR2");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["changed", "late"]]);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).commands, 5);
  } finally { await fs.destroy(); }
});

test("a live parameter pause precedes fallback effects and restoration retains the command ceiling", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode("x")); return { exitCode: 0 };
  } }]);
  const source = ': "${missing:-$(effect)$(effect)}"; effect';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 3 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === "parameter-enter") { reached.resolve(); return "pause"; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise;
    await execution.pause();
    assert.equal(effects, 0);
    let restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 20 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort();
    await stopped;
    await assert.rejects(async () => {
      for (let count = 0; count < 70; count++) {
        await restored.step();
        restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, limits: { maxCommands: 20 }, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      }
    }, /command limit/i);
    assert.equal(effects, 2);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test("default termination during a parameter unwinds retained files and runs EXIT once", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode("cleanup")); return { exitCode: 0 };
  } }]);
  const source = 'trap effect EXIT; { : "${missing:-$(effect)}"; } >/out';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      if (event.kind === "parameter-enter") execution.deliverSignal("TERM");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 143);
    assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "cleanup");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("parameter frames preserve cumulative capture limits and lazy pathname expansion", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  let reads = 0;
  const readdir = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { if (args[3] > 0) reads++; return readdir(...args); };
  const commands = new CommandRegistry([{ name: "effect", execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode("xx")); return { exitCode: 0 };
  } }]);
  try {
    const source = ': "${missing:-$(effect)$(effect)}"';
    let execution = new DurableExecution(source, { commands, fs, limits: { maxOutputBytes: 3 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 60; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxOutputBytes: 20 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /output.*limit/i);
    assert.equal(effects, 2);
    await new DurableExecution('x=present; : ${x:-*} ${missing:+*}', { commands, fs }).run();
    assert.equal(reads, 0);
    await new DurableExecution(': ${missing:-*}', { commands, fs }).run();
    assert.equal(reads, 1);
    await new DurableExecution('IFS=:; : ${missing:-a:b}', { commands, fs }).run();
    await new DurableExecution('IFS=:; : "${missing:-a:b}"', { commands, fs }).run();
    assert.equal(effects, 2);
  } finally { await fs.destroy(); }
});

test("parameter decisions remain selected while nested substitutions inherit prefix assignments", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { rows.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "record", execute: context => { rows.push(["record", ...context.args, context.env.b ?? ""]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap "missing=late" USR1; a=temporary b=${missing:-first$(value "$a")last} record "$missing"; record "$missing"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 90; count++) {
      const event = await execution.step();
      if (event.kind === "substitution-enter") execution.deliverSignal("USR1");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["value", "temporary"], ["record", "", "firsttemporarylast"], ["record", "late", ""]]);
    const nested = ': ' + '${missing:-'.repeat(20) + 'value' + '}'.repeat(20);
    execution = new DurableExecution(nested, { commands, fs, limits: { maxSyntaxDepth: 20 } });
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(nested, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
  } finally { await fs.destroy(); }
});

test("an unset-only alternative never joins the unused positional value", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'IFS=:; f() { record "${*+yes}" "${@+yes}"; }; f a b; f';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    await execution.run();
    assert.deepEqual(rows, [["yes", "yes"], [""]]);
  } finally { await fs.destroy(); }
});
