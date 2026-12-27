import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("prefix and suffix removal preserve shortest/longest matching, quoting and Unicode through every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][]][] = [
    ['x=abcabc; record "${x#a*c}" "${x##a*c}" "${x%a*c}" "${x%%a*c}"', [['abc', '', 'abc', '']]],
    ['x="a*b"; record "${x#*}" "${x##*}" "${x#\"*\"}" "${x#\\*}"', [['a*b', '', 'a*b', 'a*b']]],
    ['x=abc; p="a*"; record "${x#$p}" "${x#\"$p\"}" "${x#\'a*\'}" "${x#${missing:-a*}}"', [['bc', 'abc', 'abc', 'bc']]],
    ['x=🙂é; record "${x#?}" "${x%?}"; x=a12Z; record "${x#[[:lower:]]}" "${x%[[:upper:]]}"', [['é', '🙂'], ['12Z', 'a12']]],
    ['x=abc; record "${x#}" "${x##}" "${x%}" "${x%%}" "${x#nomatch}"', [['abc', 'abc', 'abc', 'abc', 'abc']]],
    ['set -- a b; record "${##}" "${##1}" "${#%2}" "${###*}" "${#%%*}" "${#?fallback}"', [['1', '2', '', '', '', '2']]],
    ['set -- a b; record "${###}" "${####}" "${##?}" "${###?}" "${#%%}" "${#%\"\"}"', [['2', '2', '', '', '2', '2']]],
    ['__proto__=abc; record "${__proto__#a}" "${constructor#x}"', [['bc', '']]],
    ['set -- aa ab ""; IFS=; x=${@#a}; y=${*#a}; record "$x" "$y"', [['a b ', 'ab']]],
    ['x=abcd; record "${x#${p:=a*}}" "$p"; y=ax; record "${x#${y%x}}" "${x#${x#z}}"', [['bcd', 'a*'], ['bcd', '']]],
    ['set -- xa xb; IFS=:; record "pre${@#x}post" "pre${*#x}post"', [['prea', 'bpost', 'prea:bpost']]],
    ['x="*abc"; record "${x#\\*}" "${x#\"*\"}" "${x#\'*\'}"', [['abc', 'abc', 'abc']]],
    ['x="a\\b"; p="a\\b"; record "${x#$p}" "${x#\"$p\"}"', [['a\\b', '']]],
  ];
  try {
    for (const [source, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 150; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.deepEqual(rows, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("removal skips empty scalar patterns but evaluates a positional vector pattern exactly once", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'pattern', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('a')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=; record "${x#$(pattern)}" "${missing%$(pattern)}" "${x#${x:=new}}" "${missing#${missing:=new}}"; record "$x" "${missing-unset}"; record "${@#$(pattern)}" "${*#$(pattern)}"; set -- "" ""; record "${@#$(pattern)}" "${*#$(pattern)}"; set -- ax ay ""; IFS=:; record "${@#$(pattern)}" "${*#$(pattern)}"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 4);
    assert.deepEqual(rows, [['', '', '', ''], ['', 'unset'], [''], ['', '', ' '], ['x', 'y', '', 'x:y:']]);
  } finally { await fs.destroy(); }
});

test("removal results use parent splitting and scalar modes in assignments, loops, patterns, documents and redirects", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'x="a b"; IFS=b; record ${x#a} "${x#a}"; set -- ax ay ""; IFS=:; record ${@#a} ${*#a}; IFS=; record ${@#a} ${*#a}; x=abc y=${x#a}; record "$y"; for item in ${x#a}; do record "$item"; done; case bc in ${x#a}) record selected;; esac; copy >"/${x#a}" <<END\n${x%bc}\nEND';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 200; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[' ', ' b'], ['x', 'y', 'x', 'y'], ['x', 'y', 'x', 'y'], ['bc'], ['bc'], ['selected']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/bc')), 'a\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("selected operands and completed patterns remain fixed across signals and dynamic-source restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'pattern', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('a')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const body = 'x=abc; trap "x=changed" USR1; trap "x=again" USR2; record "${x#$(pattern)}" "$x"';
  await writeFuseFile(fs, '/body', new TextEncoder().encode(body));
  const source = 'source /body';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let matched = false;
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/body', new TextEncoder().encode('record wrong'));
      if (event.kind === 'substitution-enter') execution.deliverSignal('USR1');
      if (event.kind === 'before-parameter-match') {
        assert.equal(event.source, body); assert.equal(event.name, 'x');
        assert.equal(event.offset, body.indexOf('record'));
        assert.equal(effects, 1); execution.deliverSignal('USR2'); matched = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.ok(matched);
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1);
    assert.deepEqual(rows, [['bc', 'again']]);
  } finally { await fs.destroy(); }
});

test("nounset removal diagnoses before pattern effects and retains its selected failure through signals and cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    for (const body of [': "${missing#$(effect)}"', 'for x in ${missing%a}; do effect; done', 'case x in ${missing#a}) effect;; esac', ': "${outer:-${missing#a}}"']) {
      rows.length = 0;
      const source = 'set -u; trap "missing=late; set +u" USR1; trap \'record "$?" "$missing"; exit 0\' EXIT; { ' + body + '; effect; } >/out';
      let execution = new DurableExecution(source, { commands, fs });
      let errors = 0;
      for (let count = 0; count < 170; count++) {
        const event = await execution.step();
        if (event.kind === 'before-unbound-variable') { assert.equal(event.name, 'missing'); errors++; execution.deliverSignal('USR1'); }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.exitCode, 0);
      assert.equal(errors, 1);
      assert.equal(effects, 0);
      assert.deepEqual(rows, [['127', 'late']]);
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'missing: unbound variable\n');
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("live removal pauses retain selected patterns and cumulative work limits", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'pattern', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('a*')); return { exitCode: 0 }; } }]);
  const source = 'x=abcabc; : "${x##$(pattern)}"';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxPatternSteps: 1000 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-parameter-match') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot();
    assert.equal(effects, 1);
    controller.abort(); await stopped;
    const spent = (JSON.parse(snapshot) as Snapshot).patternSteps;
    const limited = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxPatternSteps: spent + 1 } });
    await assert.rejects(limited.run(), /Pattern work limit/);
    await assert.rejects(limited.run(), /Pattern work limit/);
    let restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxPatternSteps: 10000 } });
    for (let count = 0; count < 40; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished');
    assert.equal(effects, 1);
    const state = JSON.parse(restored.snapshot()) as Snapshot;
    assert.equal(state.limits.maxPatternSteps, 1000);
    assert.ok(state.patternSteps > spent);
  } finally { controller.abort(); await fs.destroy(); }
});

test("removal snapshots validate phase, operands, pattern mode and nested AST ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'x=abc; : "${x#${pattern:-a*}}"';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-match') break;
    }
    const snapshot = execution.snapshot();
    for (const mutation of ['phase', 'operands', 'count', 'mode', 'part', 'path']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.at(-1)!;
      assert.equal(frame.kind, 'parameter');
      if (mutation === 'phase') Object.assign(frame, { phase: 'assign' });
      else if (mutation === 'operands') Object.assign(frame, { operands: [123] });
      else if (mutation === 'count') Object.assign(frame, { operands: [] });
      else if (mutation === 'mode') Object.assign(frame, { mode: 'fields' });
      else if (mutation === 'part') Object.assign(frame, { part: 0 });
      else Object.assign(frame, { path: [999] });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    for (const unsupported of ['${x#<(effect}', '${x%>(effect}', '${x#']) {
      assert.throws(() => new DurableExecution(': ' + unsupported, { commands, fs }), SyntaxError, unsupported);
    }
    const missingSource = 'set -u; : "${missing#x}"';
    const missing = new DurableExecution(missingSource, { commands, fs });
    for (let count = 0; count < 25; count++) {
      if ((await missing.step()).kind === 'before-unbound-variable') break;
    }
    const state = JSON.parse(missing.snapshot()) as Snapshot;
    state.frames.pop();
    assert.throws(() => DurableExecution.restore(missingSource, JSON.stringify(state), { commands, fs }), /snapshot/i);
  } finally { await fs.destroy(); }
});
