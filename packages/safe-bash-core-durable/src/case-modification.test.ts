import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('parameter case operators preserve patterns, quoting and positional vectors across every boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v='aBa bC'; record "\${v^}" "\${v^^}" "\${v,}" "\${v,,}" "\${v^^[ab]}" "\${v^b}" "\${v^^??}";
p=''; record "\${v^^$p}" "\${v^^\"$p\"}" "\${v^^''}"; p='*'; record "\${v^^$p}" "\${v^^\"$p\"}";
set -- '' aB 'c D'; IFS=:; record "\${@^^}" "\${*,,}"; record pre\${@^^}post; v='a b'; IFS=' '; record \${v^^}`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['ABa bC', 'ABA BC', 'aBa bC', 'aba bc', 'ABA BC', 'aBa bC', 'aBa bC'],
      ['ABA BC', 'aBa bC', 'aBa bC'], ['ABA BC', 'aBa bC'],
      ['', 'AB', 'C D', ':ab:c d'], ['pre', 'AB', 'C Dpost'], ['A', 'B'],
    ]);
  } finally { await fs.destroy(); }
});

test('case conversion uses simple Unicode mappings and C locale precedence', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v='éßİıﬀᾀ𐐨 aΣ'; record "\${v^^}" "\${v,,}" "\${v^}";
LANG=C; record "\${v^^}"; LC_CTYPE=C.UTF-8; record "\${v^^}"; LC_ALL=POSIX; record "\${v^^}";
LC_ALL=''; record "\${v,,}"; LC_CTYPE=C; record "\${v,,}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [
      ['ÉßİIﬀᾈ𐐀 AΣ', 'éßiıﬀᾀ𐐨 aσ', 'Éßİıﬀᾀ𐐨 aΣ'],
      ['éßİıﬀᾀ𐐨 AΣ'], ['ÉßİIﬀᾈ𐐀 AΣ'], ['éßİıﬀᾀ𐐨 AΣ'],
      ['éßiıﬀᾀ𐐨 aσ'], ['éßİıﬀᾀ𐐨 aΣ'],
    ]);
  } finally { await fs.destroy(); }
});

test('case pattern effects run once for set empty variables and skip unset variables or empty vectors', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'pattern', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('[ab]')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `unset v; record "\${v^^$(pattern)}"; v=''; record "\${v^^$(pattern)}";
v=abc; record "\${v^^$(pattern)}" "\${v^^\${p:=''}}" "\${v^^\"\${unset:+}\"}";
set --; record "\${@^^$(pattern)}"; set -- ''; record "\${@^^$(pattern)}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(calls, 3);
    assert.deepEqual(rows, [[''], [''], ['ABc', 'ABC', 'abc'], [], ['']]);
  } finally { await fs.destroy(); }
});

test('case conversion retains pattern ceilings and nounset decisions across restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const source = 'v=abc; : "${v^^}"';
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 30; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-parameter-match') break;
    }
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxPatternSteps: JSON.parse(execution.snapshot()).patternSteps }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.step(), /Pattern work limit exceeded/);
    const unset = 'set -u; : "${missing^^}"; :';
    execution = new DurableExecution(unset, { fs, commands });
    for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(unset, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.result.exitCode, 127);
    assert.match(new TextDecoder().decode(execution.result.stderr), /missing: unbound variable/);
  } finally { await fs.destroy(); }
});
