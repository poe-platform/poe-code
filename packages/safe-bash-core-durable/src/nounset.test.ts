import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("nounset distinguishes missing values from empty strings and lazy parameter operators", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, number, string[][], string][] = [
    ['record "$missing"; record wrong', 127, [], 'missing'],
    ['record ${missing}; record wrong', 127, [], 'missing'],
    ['f() { record "$1"; }; f; record wrong', 127, [], '1'],
    ['set -- a; record "${10}"', 127, [], '10'],
    ['x=; record "<$x>" "$#" "$@" "$*"', 0, [['<>', '0', '']], ''],
    ['record "${missing-default}" "${missing+alternate}" "${missing:+alternate}"; x=${missing:=}; record "<$x>" "<$missing>"', 0, [['default', '', ''], ['<>', '<>']], ''],
    ['x=present; record "${x:-$missing}" "${missing:+$another}"', 0, [['present', '']], ''],
    ['record "${x:-${y:-$missing}}"', 127, [], 'missing'],
    ['record "${x:?$missing}"', 127, [], 'missing'],
    ['x=outer; f() { local x; record "$x"; }; f', 127, [], 'x'],
    ['x=temp record "$x"', 127, [], 'x'],
    ['x=temp y=$x; record "$x" "$y"', 0, [['temp', 'temp']], ''],
    ['export x; record "$x"', 127, [], 'x'],
    ['__proto__=safe; record "$__proto__"; record "$constructor"', 127, [['safe']], 'constructor'],
  ];
  try {
    for (const [body, status, expected, missing] of fixtures) {
      const source = 'set -u; ' + body;
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      let errors = 0;
      for (let count = 0; count < 180; count++) {
        const event = await execution.step();
        if (event.kind === 'before-unbound-variable') { errors++; assert.equal(event.name, missing); }
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.exitCode, status, body);
      assert.deepEqual(rows, expected, body);
      assert.equal(errors, missing ? 1 : 0, body);
      assert.equal(new TextDecoder().decode(execution.result.stderr), missing ? `${missing}: unbound variable\n` : '', body);
    }
  } finally { await fs.destroy(); }
});

test("nounset exits the current shell scope even in conditions and preserves parent substitution behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, number, string[][]][] = [
    ['! record "$missing"; record wrong', 127, []],
    ['if record "$missing"; then record wrong; fi; record wrong', 127, []],
    ['record "$missing" || record wrong', 127, []],
    ['record "$(record "$missing")"; record after', 0, [[''], ['after']]],
    ['x=$(record "$missing"); record "$?"', 0, [['1']]],
    ['set -e; x=$(record "$missing"); record wrong', 1, []],
    ['(record "$missing"); record "$?"', 0, [['1']]],
    ['record "$missing" | :; record "$?"', 0, [['0']]],
    ['set -eo pipefail; record "$missing" | :; record wrong', 1, []],
    ['f() { record "$missing"; }; if f; then record wrong; fi; record wrong', 127, []],
  ];
  try {
    for (const [body, status, expected] of fixtures) {
      const source = 'set -u; ' + body;
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 180; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.exitCode, status, body);
      assert.deepEqual(rows, expected, body);
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n', body);
    }
  } finally { await fs.destroy(); }
});

test("nounset checkpoints compound expansion failures and releases retained redirects before EXIT", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|'))); return { exitCode: 0 };
  } }]);
  try {
    for (const body of ['for x in "$missing"; do record wrong; done', 'case "$missing" in x) :;; esac', 'case x in "$missing") :;; esac',
      '{ record wrong; } >"$missing"', ': <<END\n$missing\nEND', 'x=$missing', ': "${x:=$missing}"']) {
      const source = `set -u; trap 'record "\${local-unset}" "$?"; exit 0' EXIT; f() { local local=inside; ${body}\n}; f >/out; record wrong`;
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 180; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.exitCode, 0, body);
      assert.deepEqual(rows, [['unset', '127']], body);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '', body);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'unset|127', body);
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("nounset options retain positional arguments, child isolation and shared function/eval changes", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- original; set -u; record "$@"; (set +u; record "$missing"); x=$(set +o nounset; : "$missing"); : | set +u; set +u; record "$missing"; set -o nounset -- changed ''; record "$@"; f() { set +u; }; f; record "$missing"; eval 'set -euo pipefail'; record "$missing"; record wrong`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 220; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(rows, [['original'], [''], [''], ['changed', ''], ['']]);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.nounset, true);
    assert.equal(state.errexit, true);
    assert.equal(state.pipefail, true);
  } finally { await fs.destroy(); }
});

test("a selected unbound error survives signals changing the variable and option before its diagnostic", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/body', new TextEncoder().encode('record "${x:-$missing}"; record wrong'));
  const source = `set -u; trap 'missing=late; set +u; record signal' USR1; trap 'record "$missing" "$?"' EXIT; source /body; record wrong`;
  let execution = new DurableExecution(source, { commands, fs });
  let selected = false;
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unbound-variable') {
        assert.equal(selected, false); selected = true;
        assert.equal(event.source, 'record "${x:-$missing}"; record wrong');
        assert.equal(event.offset, 0);
        assert.equal(execution.result.stderr.length, 0);
        execution.deliverSignal('USR1');
        await writeFuseFile(fs, '/body', new TextEncoder().encode('record wrong'));
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.ok(selected);
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['signal'], ['late', '127']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
  } finally { await fs.destroy(); }
});

test("unbound errors stop EXIT handlers without replacing the status that entered them", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const status of [0, 7]) {
      const source = `set -u; trap ': "$missing"; effect' EXIT; exit ${status}`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, status);
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("signals before child installation preserve nounset changes and child option edits stay isolated", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    ['(set +u; record "$missing"); record "$missing"', 'subshell-enter'],
    ['x=$(set +u; : "$missing"); record "$missing"', 'substitution-enter'],
    [': | set +u; record "$missing"', 'pipeline-stage-enter'],
  ];
  try {
    for (const [body, boundary] of fixtures) {
      rows.length = 0;
      const source = `trap 'set -u' USR1; ${body}`;
      let execution = new DurableExecution(source, { commands, fs });
      let signalled = false;
      for (let count = 0; count < 120; count++) {
        const event = await execution.step();
        if (!signalled && event.kind === boundary) { execution.deliverSignal('USR1'); signalled = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.ok(signalled);
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 127);
      assert.deepEqual(rows, boundary === 'subshell-enter' ? [['']] : []);
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
    }
  } finally { await fs.destroy(); }
});

test("completed substitutions are not repeated before a later unbound value and diagnostics use retained files", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode('once')); return { exitCode: 0 };
  } }]);
  const source = 'set -u; { : "$(emit)$missing$(emit)"; } 2>/errors';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unbound-variable') {
        assert.equal(effects, 1);
        assert.equal((await readFuseFile(fs, '/errors')).length, 0);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.equal(effects, 1);
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/errors')), 'missing: unbound variable\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("unbound snapshots validate names, ownership, saved options and unwind origins", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'set -u; x=$(: "${fallback:-$missing}")';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 35; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unbound-variable') break;
    }
    const snapshot = execution.snapshot();
    assert.equal((JSON.parse(snapshot) as Snapshot).frames.at(-1)!.kind, 'unbound');
    for (const mutation of ['name', 'special', 'owner', 'part', 'option', 'saved']) {
      const state = JSON.parse(snapshot) as Snapshot;
      if (mutation === 'name') Object.assign(state.frames.at(-1)!, { name: 'different' });
      else if (mutation === 'special') Object.assign(state.frames.at(-1)!, { name: '@' });
      else if (mutation === 'owner') state.frames.splice(-2, 1);
      else if (mutation === 'part') Object.assign(state.frames.at(-2)!, { part: 99 });
      else if (mutation === 'option') Object.assign(state, { nounset: null });
      else Object.assign(state.frames.find(frame => frame.kind === 'substitution')!.saved, { nounset: 'yes' });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    execution = DurableExecution.restore(source, snapshot, { commands, fs });
    assert.equal((await execution.step()).kind, 'before-unwind');
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    Object.assign(state.frames.at(-1)!, { action: 'break' });
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i);
    await execution.run();
    assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test("live unbound pauses precede diagnostics and retain quotas after fresh restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'set -u; trap effect EXIT; : "$missing"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 3, maxOutputBytes: 26 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-unbound-variable') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(execution.result.stderr.length, 0);
    const snapshot = execution.snapshot();
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 100, maxOutputBytes: 100 } });
    for (let count = 0; count < 65; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished');
    assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(restored.result.stderr), 'missing: unbound variable\n');
    const state = JSON.parse(restored.snapshot()) as Snapshot;
    assert.equal(state.limits.maxCommands, 3);
    assert.equal(state.limits.maxOutputBytes, 26);
    assert.equal(state.outputBytes, 26);
    const limited = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxOutputBytes: 2 } });
    await assert.rejects(limited.run(), /output.*limit/i);
    assert.equal(effects, 1);
    await assert.rejects(limited.run(), /output.*limit/i);
  } finally { controller.abort(); await fs.destroy(); }
});
