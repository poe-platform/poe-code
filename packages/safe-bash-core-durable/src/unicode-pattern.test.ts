import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('Unicode named classes work in replacement, case conversion and edge removal across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `v='a🙂éaz'; record "\${v//[[:lower:]]/X}" "\${v^^[[:lower:]]}";
v='éabcÉ'; record "\${v#[[:alpha:]]}" "\${v%[[:upper:]]}";
v='١2a'; record "\${v//[[:alpha:]]/X}" "\${v//[[:digit:]]/X}";
LC_ALL=C; v='a🙂éaz'; record "\${v//[[:lower:]]/X}"; LC_ALL=''; LC_CTYPE=POSIX; record "\${v//[[:lower:]]/X}";
LC_CTYPE=C.UTF-8; LANG=C; record "\${v//[[:lower:]]/X}"; LC_ALL=POSIX; record "\${v//[[:lower:]]/X}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['X🙂XXX', 'A🙂ÉAZ'], ['abcÉ', 'éabc'], ['X2X', '١Xa'], ['X🙂éXX'], ['X🙂éXX'], ['X🙂XXX'], ['X🙂éXX']]);
  } finally { await fs.destroy(); }
});

test('Unicode shell class membership follows recorded C.UTF-8 classifications', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const classes = ['alnum', 'alpha', 'lower', 'upper', 'digit', 'graph', 'print', 'punct', 'space', 'cntrl', 'blank'];
  const source = classes.map(name => `case "$value" in [[:${name}:]]) record ${name};; esac`).join('; ');
  const samples: [number, string][] = [
    [0x85, 'cntrl'], [0xa0, 'graph print punct'], [0x2007, 'graph print punct'],
    [0x2028, 'space cntrl'], [0x2029, 'space cntrl'], [0x200d, 'graph print punct'],
    [0x300, 'graph print punct'], [0x345, 'alnum alpha lower graph print'],
    [0x5b0, 'alnum alpha graph print'], [0x660, 'alnum alpha graph print'],
    [0x2160, 'alnum alpha upper graph print'], [0xb2, 'graph print punct'],
    [0x1885, 'alnum alpha graph print'], [0x1f600, 'graph print punct'],
    [0xe000, 'graph print punct'], [0x378, ''], [0x202f, 'graph print punct'],
    [0x2000, 'print space blank'], [0x1680, 'print space blank'], [0xfeff, 'graph print punct'],
  ];
  try {
    for (const [point, expected] of samples) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands, env: { value: String.fromCodePoint(point), LC_ALL: 'C.UTF-8' } });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(rows.join(' '), expected, point.toString(16));
    }
  } finally { await fs.destroy(); }
});

test('pathname matching saves its selected class locale across filesystem boundaries and signals', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  for (const path of ['/a', '/é', '/1']) await writeFuseFile(fs, path, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'LC_ALL=C' USR1; record [[:alpha:]]; record [[:alpha:]]`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-glob-directory' && !signalled) {
        const invalid = JSON.parse(execution.snapshot());
        invalid.frames.at(-1).unicode = 'true';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        signalled = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['a', 'é'], ['a']]);
  } finally { await fs.destroy(); }
});
