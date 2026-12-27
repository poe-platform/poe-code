import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('parameter transforms retain scalar quoting, escape decoding and simple Unicode case maps', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v="a'b"; record "\${v@Q}"; v=''; record "\${v@Q}"; unset v; record "\${v@Q}" \${v@Q};
v=$'a\\nb\\tc\\x7f'; record "\${v@Q}"; v='éßİıﬀᾀ𐐨 aΣ'; record "\${v@U}" "\${v@u}" "\${v@L}" "\${v@Q}";
LC_ALL=C; record "\${v@U}" "\${v@u}" "\${v@L}" "\${v@Q}"; LC_ALL=C.UTF-8;
v='a\\nb\\x41\\u00e9\\cZtail'; record "\${v@E}"; v='before\\0after'; record "\${v@E}"; v='x\\q\\\\end'; record "\${v@E}"`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [["'a'\\''b'"], ["''"], [''], ["$'a\\nb\\tc\\177'"],
        ['ÉßİIﬀᾈ𐐀 AΣ', 'Éßİıﬀᾀ𐐨 aΣ', 'éßiıﬀᾀ𐐨 aσ', "'éßİıﬀᾀ𐐨 aΣ'"],
        ['éßİıﬀᾀ𐐨 AΣ', 'éßİıﬀᾀ𐐨 aΣ', 'éßİıﬀᾀ𐐨 aΣ', "$'\\303\\251\\303\\237\\304\\260\\304\\261\\357\\254\\200\\341\\276\\200\\360\\220\\220\\250 a\\316\\243'"],
        ['a\nbAé\x1atail'], ['before'], ['x\\q\\end']]);
    }
  } finally { await fs.destroy(); }
});

test('parameter transforms preserve positional fields and assignment and indirect joins', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- 'a b' '' 'c:d'; IFS=:; record "\${@@Q}" "\${*@Q}"; record \${@@Q}; record \${*@Q}; x="\${@@Q}"; record "$x";
ref=@; record "\${!ref@Q}"; set --; record "\${@@Q}" "\${*@Q}"; record "pre\${@@Q}post" "pre\${*@Q}post"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [["'a b'", "''", "'c:d'", "'a b':'':'c:d'"], ["'a b'", "''", "'c", "d'"], ["'a b'", "''", "'c", "d'"],
      ["'a b':'':'c:d'"], ["'a b' '' 'c:d'"], [''], ['prepost', 'prepost']]);
  } finally { await fs.destroy(); }
});

test('transform boundaries retain selected operands through signals and resume completed work once', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'v=changed' USR1; v=original; record "\${v@U}" "$v"`;
  let signalled = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-parameter-transform') { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['ORIGINAL', 'changed']]);
  } finally { await fs.destroy(); }
});

test('transform checkpoints reject malformed frames and retain work limits and nounset exits', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const source = 'v=abc; : "${v@Q}"';
    let execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-parameter-transform') { /* Save selected transform input. */ }
    const checkpoint = execution.snapshot();
    for (const mutate of [
      (frame: Record<string, unknown>) => { frame.operands = [2]; },
      (frame: Record<string, unknown>) => { frame.operands = ['a', 'b']; },
      (frame: Record<string, unknown>) => { frame.part = 1; },
      (frame: Record<string, unknown>) => { frame.phase = 'match'; },
    ]) {
      const invalid = JSON.parse(checkpoint); mutate(invalid.frames.at(-1));
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: JSON.parse(checkpoint).patternSteps } });
    await assert.rejects(execution.step(), /Pattern work limit exceeded/);
    for (const expression of ['${missing@Q}', '${!ref@E}']) {
      const unset = `ref=missing; trap ':' EXIT; set -u; : "${expression}"; :`;
      execution = new DurableExecution(unset, { fs, commands });
      for (let count = 0; count < 90 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(unset, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 127);
      assert.match(new TextDecoder().decode(execution.result.stderr), /unbound variable/);
    }
  } finally { await fs.destroy(); }
});

test('transformed positional assignments join with IFS even when the expansion is unquoted', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- 'a b' '' 'c:d'; IFS=:; a=\${@@Q}; b=\${@@U}; record "$a" "$b";
IFS=; a=\${@@Q}; b=\${@@U}; record "$a" "$b"; IFS=é; a=\${@@Q}; record "$a"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [["'a b':'':'c:d'", 'A B::C:D'], ["'a b' '' 'c:d'", 'A B  C:D'], ["'a b'é''é'c:d'"]]);
  } finally { await fs.destroy(); }
});

test('transforms preserve leading BOMs and multi-chunk Unicode, quotes and escapes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const long = '\ufeff' + 'é'.repeat(520) + "a'b\n" + '𐐨'.repeat(300);
  const source = 'record "${v@E}" "${v@U}" "${v@u}" "${v@L}" "${v@Q}"; v="${v@Q}"; eval "record $v"; record "${escape@E}"';
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { v: long, escape: 'a'.repeat(1023) + '\\u00e9\\0lost' } });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[long, '\ufeff' + 'É'.repeat(520) + "A'B\n" + '𐐀'.repeat(300), long, long,
      "$'" + '\ufeff' + 'é'.repeat(520) + "a\\'b\\n" + '𐐨'.repeat(300) + "'"], [long], ['a'.repeat(1023) + 'é']]);
  } finally { await fs.destroy(); }
});

test('unquoted indirect transforms unquote control markers in empty-IFS assignments', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `IFS=; ref=@; set -- $'a\\x01b' $'c\\x7fd' ''; a=\${!ref@U}; record "$a"; a="\${!ref@U}"; record "$a";
set -- $'\\x01' x; a=\${!ref@U}; record "$a"; IFS=:; a=\${!ref@U}; record "$a"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['AB CD '], ['A\x01B C\x7fD '], [' X'], ['\x01 X']]);
  } finally { await fs.destroy(); }
});
