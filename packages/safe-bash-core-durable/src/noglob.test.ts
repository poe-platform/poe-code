import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('noglob disables pathname expansion while preserving splitting and shell pattern operators', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  for (const path of ['/a.txt', '/b.txt']) await writeFuseFile(fs, path, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `record *.txt; set -f; record *.txt; value='*.txt x'; record $value; value=abc; record "\${value#a*}" "\${value//?/X}";
case abc in a*) record matched;; esac; set +f; record *.txt; set -o noglob; record *.txt; set +o noglob; record *.txt; set -efu -- args; record *.txt "$@"`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [['a.txt', 'b.txt'], ['*.txt'], ['*.txt', 'x'], ['bc', 'XXX'], ['matched'], ['a.txt', 'b.txt'], ['*.txt'], ['a.txt', 'b.txt'], ['*.txt', 'args']]);
    }
  } finally { await fs.destroy(); }
});

test('noglob inherits into child tasks and restores parent options through exits and pipeline cleanup', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/a.txt', new Uint8Array());
  await writeFuseFile(fs, '/source', new TextEncoder().encode('set +f'));
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join('|'))); return { exitCode: 0 }; } },
  ]);
  const source = `f() { set -f; }; f; (record *.txt; set +f; record *.txt; exit); record *.txt;
record "$(emit *.txt; set +f; emit *.txt)"; { record *.txt; set +f; record *.txt; } | :; record *.txt; source /source; record *.txt`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['*.txt'], ['a.txt'], ['*.txt'], ['*.txta.txt'], ['*.txt'], ['a.txt'], ['*.txt'], ['a.txt']]);
  } finally { await fs.destroy(); }
});

test('signals cannot cancel a selected pathname traversal but affect later words', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  for (const path of ['/a.txt', '/b.txt']) await writeFuseFile(fs, path, new Uint8Array());
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'set -f' USR1; record *.txt *.txt`;
  let signalled = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-glob-directory' && !signalled) { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(signalled, true);
    assert.deepEqual(rows, [['a.txt', 'b.txt', '*.txt']]);
  } finally { await fs.destroy(); }
});

test('noglob applies to redirection targets and restores validated saved options', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'set -f; (set +f; exit); : >*.txt';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    let checked = false;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'exit') {
        const checkpoint = execution.snapshot();
        for (const mutate of [
          (state: { noglob?: unknown; frames: { kind: string; saved?: { noglob?: unknown } }[] }) => { state.noglob = 'false'; },
          (state: { noglob?: unknown; frames: { kind: string; saved?: { noglob?: unknown } }[] }) => { delete state.frames.find(frame => frame.kind === 'subshell')!.saved!.noglob; },
        ]) {
          const invalid = JSON.parse(checkpoint); mutate(invalid);
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(checked, true);
    assert.equal(JSON.parse(execution.snapshot()).noglob, true);
    assert.equal((await readFuseFile(fs, '/*.txt')).length, 0);
  } finally { await fs.destroy(); }
});
