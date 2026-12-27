import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('parameter replacement selects longest matches, anchors and global occurrences across every boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v=abcabc; record "\${v/a/X}" "\${v//a/X}" "\${v/#a/X}" "\${v/%c/X}" "\${v//*/X}" "\${v//?/&-}";
v=abc; record "\${v//}" "\${v///X}" "\${v/#/X}" "\${v/%/X}" "\${v/b*/X}" "\${v/xx/X}";
v='a🙂é🙂z'; record "\${v//🙂/_}" "\${v/?/&-}" "\${v//[éz]/_}"; v='///'; record "\${v//\\//X}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['Xbcabc', 'XbcXbc', 'Xbcabc', 'abcabX', 'X', 'a-b-c-a-b-c-'],
      ['abc', 'abc', 'Xabc', 'abcX', 'aX', 'abc'],
      ['a_é_z', 'a-🙂é🙂z', 'a🙂_🙂_'], ['XXX'],
    ]);
  } finally { await fs.destroy(); }
});

test('replacement quoting protects literal ampersands, slashes and expanded backslashes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = String.raw`v=aba; r='\q&'; record "\${v//a/\&}" "\${v//a/'&'}" "\${v//a/"&"}" "\${v//a/\\&}" "\${v//a/$r}" "\${v//a/"$r"}";
p='a'; record "\${v//$p/X}" "\${v//"$p"/X}"; p='*'; record "\${v//$p/X}" "\${v//"$p"/X}";
v=abc; record "\${v/b/a/b}" "\${v/b/}" "\${v/b}"`.split('\\${').join('${');
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['&b&', '&b&', '&b&', '\\ab\\a', '\\qab\\qa', '\\q&b\\q&'], ['XbX', 'XbX'], ['X', 'aba'], ['aa/bc', 'ac', 'ac']]);
  } finally { await fs.destroy(); }
});

test('replacement effects and positional results survive restoration without replay', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[1] ?? '')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `unset v; record "\${v/$(emit skip a)/$(emit skip X)}";
v=''; record "\${v/$(emit empty a)/$(emit replacement X)}" "\${v/*/X}";
v=aba; record "\${v//$(emit pattern a)/$(emit replacement X)}" "\${v//a/\${replacement:-&}}";
set -- '' aba 'a b'; IFS=:; record "\${@//a/X}" "\${*//a/X}"; record pre\${@//a/X}post;
unset IFS; v='a b'; record \${v/a/a b} "\${v/a/a b}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, ['empty', 'replacement', 'pattern', 'replacement']);
    assert.deepEqual(rows, [[''], ['', 'X'], ['XbX', 'aba'], ['', 'XbX', 'X b', ':XbX:X b'], ['pre', 'XbX', 'X bpost'], ['a', 'b', 'b', 'a b b']]);
  } finally { await fs.destroy(); }
});

test('replacement work ceilings and nounset remain effective after restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const source = 'v=abc; : "${v//?/<&>}"';
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-parameter-match') break;
    }
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxPatternSteps: JSON.parse(execution.snapshot()).patternSteps }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.step(), /Pattern work limit exceeded/);
    const unset = 'set -u; : "${missing/a/b}"';
    execution = new DurableExecution(unset, { fs, commands });
    for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(unset, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.result.exitCode, 127);
    assert.match(new TextDecoder().decode(execution.result.stderr), /missing: unbound variable/);
  } finally { await fs.destroy(); }
});

test('literal global replacement stays within the normal pattern budget for ordinary text', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    const source = 'record "${value//a/z}" "${value//ab/Z}"';
    const value = 'ab'.repeat(2048);
    await new DurableExecution(source, { fs, commands, env: { value } }).run();
    assert.deepEqual(rows, [['zb'.repeat(2048), 'Z'.repeat(2048)]]);
  } finally { await fs.destroy(); }
});

test('replacement snapshots retain the selected pattern, replacement and subject through signals', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'v=aba; p=a; r=X; trap "v=changed; p=b; r=Y" USR1; record "${v//$p/$r}" "$v" "$p" "$r"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-match') {
        const saved = execution.snapshot();
        for (const alter of [
          (frame: Record<string, unknown>) => { delete frame.search; },
          (frame: Record<string, unknown>) => { frame.search = 1; },
          (frame: Record<string, unknown>) => { frame.mode = 'pattern'; },
        ]) {
          const state = JSON.parse(saved); alter(state.frames.at(-1));
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        }
        execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['XbX', 'changed', 'b', 'Y']]);
  } finally { await fs.destroy(); }
});

test('nested positional defaults in replacements test the joined star value', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'v=a; set -- "" ""; IFS=""; record "${v/a/${*:+X}}" "${v/a/${*:-Y}}" "${v/a/${@:+X}}" "${v/a/${@:-Y}}"; set --; record "${v/a/${@:+X}}" "${v/a/${@:-Y}}"; set -- "" ""; IFS=:; record "${v/a/${*:+X}}" "${v/a/${*:-Y}}" "${v/a/${@:+X}}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['', 'Y', 'X', ' '], ['', 'Y'], ['X', ':', 'X']]);
  } finally { await fs.destroy(); }
});
