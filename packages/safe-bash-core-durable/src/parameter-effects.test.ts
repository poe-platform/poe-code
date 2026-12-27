import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("assignment expansions retain exact scalars and never repeat nested effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { rows.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 7 }; } },
    { name: "record", execute: context => { rows.push(["record", ...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'record pre${x:=" a  b "}post "$x"; record ${x:=$(value skipped)}; x=; record "${x=skipped}" "${x:=a$(value b)c$(value d)}" "$x"; y=${z:=$(value done)}; record "$?" "$y" "$z"; f() { unset x; record "${x:="$@"}" "$x"; }; f a b; f';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 230; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [
      ["record", "pre", "a", "b", "post", " a  b "], ["record", "a", "b"],
      ["value", "b"], ["value", "d"], ["record", "", "abcd", "abcd"],
      ["value", "done"], ["record", "7", "done", "done"], ["record", "a b", "a b"], ["record", "", ""],
    ]);
  } finally { await fs.destroy(); }
});

test("assignment defaults preserve exports, locals, prefix bindings and case pattern text", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    rows.push([...context.args, context.env.x ?? "", context.env.a ?? ""]);
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = 'export x; x=outer; x= a=${x:=changed} record; record "$x"; f() { local x=; : ${x:=local}; record "$x"; }; f; record "$x"; ( unset x; : ${x:=child}; record "$x"; ); record "$x"; case target in ${pattern:="t*"}) record matched "$pattern";; esac; { record saved; } >${path:=/log}; record "$path"; : ${__proto__:=safe}; record "$__proto__"';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 230; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["changed", "changed"], ["changed", "changed", ""], ["local", "local", ""], ["changed", "changed", ""], ["child", "", ""], ["changed", "changed", ""], ["matched", "t*", "changed", ""], ["saved", "changed", ""], ["/log", "changed", ""], ["safe", "changed", ""]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "saved\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("assignment boundary retains its chosen value while signals change the target", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "x=late" USR1; record "${x:=chosen}" "$x"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      if (event.kind === "parameter-leave") {
        assert.equal(Object.hasOwn((JSON.parse(execution.snapshot()) as Snapshot).variables, "x"), false);
        execution.deliverSignal("USR1");
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["chosen", "chosen"]]);
  } finally { await fs.destroy(); }
});

test("parameter errors resume diagnostics and EXIT cleanup from every expansion owner", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const bodies = [': ${missing:?required}', 'for x in ${missing:?required}; do record bad; done', 'case ${missing:?required} in x) record bad;; esac', 'case x in ${missing:?required}) record bad;; esac', '{ record bad; } >${missing:?required}'];
  try {
    for (const body of bodies) {
      calls.length = 0;
      const source = 'trap \'record cleanup "$?" "$localValue"\' EXIT; f() { local localValue=held; { ' + body + '; record bad; } >/log; }; f; record bad';
      let execution = new DurableExecution(source, { commands, fs, files });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", body);
      assert.equal(execution.result.exitCode, 127, body);
      assert.equal(new TextDecoder().decode(execution.result.stderr), "missing: required\n", body);
      assert.deepEqual(calls, [["cleanup", "127", ""]], body);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "", body);
      assert.equal(new TextDecoder().decode(execution.result.stdout), "cleanup|127|\n", body);
      assert.equal(files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("error messages keep explicit quoting, normalize expanded fields and skip unused words", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "value", execute: async context => { calls.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } }]);
  const fixtures: [string, string][] = [
    [': ${x?}', "x: parameter not set\n"], [': ${x:?}', "x: parameter null or not set\n"],
    [': ${x:?""}', "x: \n"], [': ${x:? a  b }', "x:  a  b \n"],
    [': "${x:?\'a b\'}"', "x: a b\n"],
    [': "${x:?$(value \'  two   words  \')}"', "x: two words\n"],
    [': ${x:?"  two   words  "}', "x:   two   words  \n"],
    [': ${x:?${y:- a  b }}', "x: a b\n"],
    [': "${x:?$(value \'*\')}"', "x: *\n"],
  ];
  try {
    for (const [source, diagnostic] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 90; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(execution.result.exitCode, 127, source);
      assert.equal(new TextDecoder().decode(execution.result.stderr), diagnostic, source);
    }
    const source = 'x=; : "${x?$(value skipped)}"; x=ready; : "${x:?$(value skipped)}"';
    assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, 0);
    assert.deepEqual(calls, ["  two   words  ", "*"]);
  } finally { await fs.destroy(); }
});

test("parameter errors stop only their installed shell scope and cannot be negated away", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap \'record outer "$?"\' EXIT; ( trap \'record child "$?"\' EXIT; ! : ${missing:?child} || record bad ); record "$?"; x=$( : ${missing:?substitution}; record bad ); record "$?" "$x"; : ${missing:?stage} | record last; record "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 240; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, [["child", "1"], ["1"], ["1", ""], ["last"], ["0"], ["outer", "0"]]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), "missing: child\nmissing: substitution\nmissing: stage\n");
  } finally { await fs.destroy(); }
});

test("invalid special-parameter assignment rejects before its fallback effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "effect", execute: () => { effects++; return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    for (const name of ["1", "@", "*"]) {
      const source = 'trap \'record EXIT "$?"\' EXIT; : ${' + name + ':=$(effect)}; effect';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 60; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(execution.result.exitCode, 1);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '$' + name + ': cannot assign in this way\n');
    }
    assert.equal(effects, 0);
    assert.deepEqual(calls, [["EXIT", "1"], ["EXIT", "1"], ["EXIT", "1"]]);
    const source = 'f() { record "${1:=$(effect)}" "${@=$(effect)}" "${#:=bad}" "${?:=bad}"; }; f ready';
    assert.equal((await new DurableExecution(source, { commands, fs }).run()).exitCode, 0);
    assert.deepEqual(calls.at(-1), ["ready", "ready", "1", "0"]);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("live assignment pauses retain unapplied values and resume without repeating captures", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "value", execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode("chosen")); return { exitCode: 0 };
  } }]);
  const source = ': "${x:=$(value)}"; : "$x"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === "parameter-leave") { reached.resolve(); return "pause"; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise;
    await execution.pause();
    const snapshot = execution.snapshot();
    assert.equal(Object.hasOwn((JSON.parse(snapshot) as Snapshot).variables, "x"), false);
    assert.equal(effects, 1);
    controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, snapshot, { commands, fs });
    await restored.run();
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).variables.x, "chosen");
    assert.equal(effects, 1);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test("malformed parameter effect modes and unwind origins reject before host effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const source of [': ${x:=chosen}; effect', ': ${x:?required}; effect']) {
      const execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 8; count++) if ((await execution.step()).kind === "parameter-leave") break;
      const snapshot = execution.snapshot();
      for (const mutate of [
        (frame: Record<string, unknown>) => { frame.mode = "fields"; },
        (frame: Record<string, unknown>) => { frame.phase = frame.phase === "assign" ? "error" : "assign"; },
        (frame: Record<string, unknown>) => { frame.part = 0; },
        (frame: Record<string, unknown>) => { frame.phase = "invalid"; },
      ]) {
        const state = JSON.parse(snapshot) as { frames: Record<string, unknown>[] };
        mutate(state.frames.at(-1)!);
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i);
      }
    }
    const source = 'for x in ${missing:?required}; do effect; done';
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 12; count++) if ((await execution.step()).kind === "before-unwind") break;
    const snapshot = execution.snapshot();
    for (const mutation of ["interrupt", "action", "target", "command"]) {
      const state = JSON.parse(snapshot) as Snapshot;
      const unwind = state.frames.at(-1)!;
      assert.equal(unwind.kind, "unwind");
      if (mutation === "interrupt") unwind.interrupt = null;
      else if (mutation === "action") unwind.action = "return";
      else if (mutation === "target") unwind.target = state.frames.length - 2;
      else unwind.command = 200;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("nested assignments and errors retain dynamic source and EXIT override behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][], number, string][] = [
    ['record "${x:=${x:=inner}outer}" "$x"', [["innerouter", "innerouter"]], 0, ""],
    ['trap \'record cleanup "$?"; exit 9\' EXIT; eval \': ${missing:?dynamic}\'; record bad', [["cleanup", "127"]], 9, "missing: dynamic\n"],
    ['trap \': ${missing:?handler}; record wrong\' EXIT; exit 7', [], 7, "missing: handler\n"],
    ['trap \': ${missing:?handler}; record wrong\' EXIT; exit 0', [], 0, "missing: handler\n"],
    ['trap \': ${1:=value}; record wrong\' EXIT; exit 7', [], 7, "$1: cannot assign in this way\n"],
    ['trap \'x=$(: ${missing:?child}); record "$?"\' EXIT; exit 7', [["1"]], 7, "missing: child\n"],
    ['trap \'record cleanup "$?"\' EXIT; : ${x:=${missing:?nested}}; record bad', [["cleanup", "127"]], 127, "missing: nested\n"],
    ['trap \'record cleanup "$?"\' EXIT; ( : ${missing:?quiet}; ) 2>&-; record "$?"', [["1"], ["cleanup", "0"]], 0, ""],
  ];
  try {
    for (const [source, expected, status, diagnostic] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.deepEqual(rows, expected, source);
      assert.equal(execution.result.exitCode, status, source);
      assert.equal(new TextDecoder().decode(execution.result.stderr), diagnostic, source);
    }
  } finally { await fs.destroy(); }
});

test("parameter diagnostics and cleanup retain output and command ceilings", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    const source = 'trap effect EXIT; : ${missing:?required}';
    let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 1 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 70; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /command limit/i);
    assert.equal(effects, 0);
    execution = new DurableExecution(source, { commands, fs, limits: { maxOutputBytes: 1 } });
    await assert.rejects(execution.run(), /output.*limit/i);
    assert.equal(execution.executionState, "failed");
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("a paused parameter error remains selected before diagnostics and signal cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "x=late" USR1; trap \'record "$?" "$x"\' EXIT; : ${x:?required}';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === "parameter-leave") { reached.resolve(); return "pause"; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(rows, []);
    const snapshot = execution.snapshot();
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, snapshot, { commands, fs });
    restored.deliverSignal("USR1");
    for (let count = 0; count < 100; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(restored.executionState, "finished");
    assert.equal(restored.result.exitCode, 127);
    assert.equal(new TextDecoder().decode(restored.result.stderr), "x: required\n");
    assert.deepEqual(rows, [["127", "late"]]);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});
