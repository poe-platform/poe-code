import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("custom IFS splitting preserves empty fields, adjacent expansions and quoted boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[]][] = [
    ['IFS=:; x=:a::b:; record $x', ['', 'a', '', 'b']],
    ['IFS=:; x=:; record pre${x}post', ['pre', 'post']],
    ['IFS=:; x=a:; y=:b; record $x$y', ['a', '', 'b']],
    ['IFS=" :"; x="a "; y=":b"; record $x$y', ['a', 'b']],
    ['IFS=" :"; x="a "; y=":b"; record ${x}""${y}', ['a', '', 'b']],
    ['IFS=" :"; x=" :a: :b: "; record $x', ['', 'a', '', 'b']],
    ['IFS=:; x=a:; record ${x}""', ['a', '']],
    ['IFS=:; x=:; record "$x" $x ""$x $x""', [':', '', '', '', '']],
    ['IFS=λ; x=aλλbλ; record $x', ['a', '', 'b']],
    ['IFS="*?["; x="a*b?c[d"; record $x', ['a', 'b', 'c', 'd']],
    ['IFS=; x=" a b "; record $x $absent "$absent"', [' a b ', '']],
    ['IFS=:; x=a:b; IFS=, record $x', ['a', 'b']],
    ['IFS=:; record a:b "a:b" a\\:b', ['a:b', 'a:b', 'a:b']],
  ];
  try {
    for (const [source, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 50; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.deepEqual(rows, [expected], source);
    }
  } finally { await fs.destroy(); }
});

test("positional vectors and joined values obey IFS in arguments and scalar assignments", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][]][] = [
    ['IFS=:; f() { record $@ "$@" $* "$*"; x=$@; y=$*; record "$x" "$y"; }; f "a:b" "" c', [['a', 'b', '', 'c', 'a:b', '', 'c', 'a', 'b', '', 'c', 'a:b::c'], ['a:b  c', 'a:b::c']]],
    ['IFS=; f() { record $@ "$@" $* "$*"; }; f "a b" "" c', [['a b', 'c', 'a b', '', 'c', 'a b', 'c', 'a bc']]],
    ['IFS=:; f() { record $@; record $*; }; f ""; f "" ""; f a ""; f "" a', [[], [], [''], [''], ['a'], ['a'], ['', 'a'], ['', 'a']]],
    ['IFS=; f() { record pre$*post; record pre$@post; }; f a b; f "" ""; f', [['prea', 'bpost'], ['prea', 'bpost'], ['pre', 'post'], ['pre', 'post'], ['prepost'], ['prepost']]],
    ['IFS=; f() { record ${@:+yes} ${*:+yes}; }; f "" ""', [['yes', 'yes']]],
    ['IFS=; f() { x=${*:-fallback}; record "$x"; case ${*:-fallback} in fallback) record scalar;; esac; }; f "" ""', [['fallback'], ['scalar']]],
    ['IFS=λ; f() { record "$*"; x=$*; y=$@; record "$x" "$y"; }; f a b', [['aλb'], ['aλb', 'a b']]],
    ['IFS=; f() { record "${*:-fallback}" "${*:+yes}" "${@:-fallback}" "${@:+yes}"; }; f; f ""; f "" ""; f a ""', [['fallback', '', 'fallback'], ['fallback', '', 'fallback', ''], ['fallback', '', '', '', 'yes'], ['a', 'yes', 'a', '', 'yes']]],
  ];
  try {
    for (const [source, expected] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 200; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.deepEqual(rows, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("split progress crosses nested parameters and substitutions without repeating effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const source = `IFS=' :'; x='a '; record \${x}$(emit :b); record \${x}\${missing:-:b}; record \${missing:-a }$(emit :b); record \${x}\${missing:-""}:b; record \${missing:-\${nested:-a:b}}; record \${assigned:=a:b} "$assigned"; record \${unused:+$(emit skipped)}`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 2);
    assert.deepEqual(rows, [['a', 'b'], ['a', 'b'], ['a', 'b'], ['a', ':b'], ['a', 'b'], ['a', 'b', 'a:b'], []]);
  } finally { await fs.destroy(); }
});

test("IFS modes remain distinct in loops, patterns, redirections, documents and error messages", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = `IFS=:; x=a:b; for item in $x; do record "$item"; done; case $x in a:b) record case;; esac; : >$x; record "$?"; copy >"$x" <<EOF\n$x\nEOF\n: \${missing:?literal:message $x}`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['a'], ['b'], ['case'], ['1']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a:b')), 'a:b\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '$x: ambiguous redirect\nmissing: literal:message a b\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("signals during split words preserve completed fields and selected prefixes", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const source = `IFS=' :'; trap 'x=changed' USR1; x='original '; record \${x}$(emit :tail) "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 70; count++) {
      const event = await execution.step();
      if (event.kind === 'substitution-enter') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['original', 'tail', 'changed']]);
  } finally { await fs.destroy(); }
});

test("split words cannot bypass command and captured-output limits through restore", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(':part')); return { exitCode: 0 }; } },
  ]);
  const source = `IFS=:; : $(emit)$(emit)`;
  try {
    for (const limits of [{ maxCommands: 2 }, { maxOutputBytes: 5 }]) {
      effects = 0;
      let execution = new DurableExecution(source, { commands, fs, limits });
      await assert.rejects(async () => {
        for (let count = 0; count < 60; count++) {
          assert.notEqual((await execution.step()).kind, 'finished');
          execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxCommands: 100, maxOutputBytes: 1000 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        }
      }, /limit/i);
      assert.equal(effects, limits.maxCommands ? 1 : 2);
    }
  } finally { await fs.destroy(); }
});

test("malformed saved word splitting progress rejects before command effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `IFS=' :'; x='a '; : \${x}$(emit)`;
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'substitution-enter') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['missing', 'type', 'present', 'value']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'word')!;
      assert.equal(frame.kind, 'word');
      if (mutation === 'missing') Reflect.deleteProperty(frame, 'whitespace');
      else if (mutation === 'type') Object.assign(frame, { whitespace: 'yes' });
      else if (mutation === 'present') frame.present = true;
      else frame.value = 'contradiction';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});
