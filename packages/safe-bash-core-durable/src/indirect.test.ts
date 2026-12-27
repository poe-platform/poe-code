import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('indirect scalar references compose with parameter operators and positional names across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `ref=value; value='abc def'; record "\${!ref}" "\${!ref:-fallback}" "\${!ref:1:3}" "\${!ref^^}" "\${!ref/def/X}" "\${!ref#* }";
set -- value ref; record "\${!1}" "\${!2}" "\${!#}"; ref=0; record "\${!ref}"; ref=00; record "\${!ref}"; ref=2; record "\${!ref}";
ref=missing; record "\${!ref-fallback}" "\${!ref:=assigned}" "$missing"; value=; ref=value; record "\${!ref-fallback}" "\${!ref:-fallback}";
ref=__proto__; record "\${!ref:=safe}" "\${!ref}"`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows, [['abc def', 'abc def', 'bc ', 'ABC DEF', 'abc X', 'def'], ['abc def', 'value', 'ref'], ['runner'], ['runner'], ['ref'],
        ['fallback', 'assigned', 'assigned'], ['', 'fallback'], ['safe', 'safe']]);
    }
  } finally { await fs.destroy(); }
});

test('indirection retains the selected target through signals and executes nested alternatives only once', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0, signalled = false;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('replacement')); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'ref=wrong; value=changed; wrong=WRONG' USR1; ref=value; value=original; record "\${!ref}";
ref=missing; record "\${!ref:=$(emit)}" "\${!ref:-$(emit)}" "$missing"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 240 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-reference' && !signalled) { signalled = true; assert.equal(event.target, 'value'); execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(signalled, true); assert.equal(effects, 1);
    assert.deepEqual(rows, [['changed'], ['replacement', 'replacement', 'replacement']]);
  } finally { await fs.destroy(); }
});

test('indirect references distinguish missing names, invalid targets and nounset while retaining EXIT cleanup', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    for (const [setup, expression, message] of [
      ['unset ref', '${!ref}', /ref: invalid indirect expansion/],
      ['ref=', '${!ref}', /: invalid variable name/],
      ["ref='bad name'", '${!ref:-fallback}', /bad name: invalid variable name/],
      ['ref=absent; set -u', '${!ref}', /!ref: unbound variable/],
      ['set -u; unset ref', '${!ref:-fallback}', /ref: invalid indirect expansion/],
      ['ref=absent', '${!ref:?required}', /absent: required/],
      ['ref=1; set --', '${!ref:=bad}', /cannot assign in this way/],
      ['set --; set -u', '${!1}', /!1: unbound variable/],
      ['set --; set -u', '${!@}', /!@: unbound variable/],
      ['set --', '${!1:=assigned}', /!1: invalid indirect expansion/],
      ['set --', '${!@:=assigned}', /\$!@: cannot assign in this way/],
    ] as const) {
      rows.length = 0;
      const source = `trap 'record "$?"' EXIT; ${setup}; record "${expression}"; record wrong`;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', expression);
      const status = message.source.includes('unbound variable') || expression === '${!ref:?required}' ? 127 : 1;
      assert.equal(execution.result.exitCode, status);
      assert.match(new TextDecoder().decode(execution.result.stderr), message);
      assert.deepEqual(rows, [[String(status)]]);
    }
  } finally { await fs.destroy(); }
});

test('unset positional references remain scalar and indirect word splitting uses a space for empty IFS', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set --; record "\${!1}" "\${!@}" "\${!*}" "\${!1:-fallback}" "\${!@+alt}" "\${!*+alt}";
set -- 'a b' 'c:d' ''; IFS=; ref=@; record \${!ref#*}; ref='*'; record "\${!ref: -1}";
set -- $'a\\tb' $'c\\nd'; ref=@; record \${!ref#*}`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['', '', '', 'fallback', '', ''], ['a', 'b', 'c:d'], [''], ['a\tb', 'c\nd']]);
  } finally { await fs.destroy(); }
});

test('empty-IFS indirect positional joins preserve Bash control-marker quoting', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `IFS=; ref=@; set -- $'a\\x01b' $'c\\x7fd' ''; record \${!ref#*}; record \${!ref%?};
set -- $'\\x7f' '' x; record \${!ref#*}; record "\${!ref#*}"; set -- $'\\x01' x; record \${!ref#*}`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['ab', 'cd'], ['a c'], ['', 'x'], ['\x7f', '', 'x'], [' x']]);
  } finally { await fs.destroy(); }
});

test('indirect values use the current prefix environment and preserve scalar, vector and outer quoting rules', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args, context.env.copy ?? '']); return { exitCode: 0 }; } }]);
  const source = `ref=value; value='a:b c'; IFS=:; record \${!ref} "\${!ref}"; value=new copy=\${!ref} record "$value";
f() { local value=local; record "\${!ref}"; }; f; record "\${!ref}";
set -- 'one two' '' three; ref=@; record "\${!ref}"; ref='*'; record "\${!ref}"; ref='#'; record "\${!ref}";
set -- value; record "\${!@}" "\${!*}"; ref='?'; record "\${!ref}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['a', 'b c', 'a:b c', ''], ['a:b c', 'new'], ['local', ''], ['a:b c', ''], ['one two', '', 'three', ''],
      ['one two::three', ''], ['3', ''], ['a:b c', 'a:b c', ''], ['0', '']]);
  } finally { await fs.destroy(); }
});

test('reference checkpoints validate selected targets and keep already charged lookup work', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'ref=value; value=ok; record "${!ref}"; record "${!ref}"';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'parameter-reference') { /* Retain resolved identity. */ }
    const checkpoint = execution.snapshot();
    for (const mutate of [
      (frame: Record<string, unknown>) => { frame.target = 2; },
      (frame: Record<string, unknown>) => { delete frame.target; },
      (frame: Record<string, unknown>) => { frame.operands = []; },
      (frame: Record<string, unknown>) => { frame.part = 1; },
      (frame: Record<string, unknown>) => { frame.phase = 'finish'; frame.target = null; },
    ]) {
      const invalid = JSON.parse(checkpoint); mutate(invalid.frames.at(-1));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    const state = JSON.parse(checkpoint);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(execution.run(), /pattern work limit/i);
    assert.deepEqual(rows, [['ok']]);
  } finally { await fs.destroy(); }
});

test('nounset unwinds an indirect special reference after a signal removes its selected positional target', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'set --' USR1; trap 'record "$?"' EXIT; set -u; set -- value; record "\${!#}"; record wrong`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-reference') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127);
    assert.match(new TextDecoder().decode(execution.result.stderr), /!#: unbound variable/);
    assert.deepEqual(rows, [['127']]);
  } finally { await fs.destroy(); }
});

test('indirect positional slices and edge removal retain recorded Bash joins and empty-argument behavior', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- abc def ghi; IFS=:; ref=@; record "\${!ref#*}" "\${!ref:1:2}" "\${!ref##*}"; record \${!ref%?};
ref='*'; record "\${!ref#*}" "\${!ref:1:2}" "\${!ref##*}"; IFS=; record "\${!ref%?}"; record \${!ref%?}; v="\${!ref##*}"; record "$v";
set --; i=0; ref=@; record "\${!ref:$((i++))}" "$i"; ref='*'; record "\${!ref:$((i++))}" "$i"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['abc def ghi', 'abc def', '  '], ['ab de gh'], ['abc def ghi', 'abc def', '\x7f \x7f \x7f'],
      ['ab de gh'], ['ab', 'de', 'gh'], ['  '], ['0'], ['', '0']]);
  } finally { await fs.destroy(); }
});
