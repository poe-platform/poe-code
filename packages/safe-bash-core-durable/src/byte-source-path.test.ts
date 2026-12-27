import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('source and dot preserve raw file operands and PATH candidates through every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const encoder = new TextEncoder();
  await writeFuseFile(fs, '/raw-file', encoder.encode('record "$1"'));
  await mkdirFusePath(fs, '/raw-directory');
  await writeFuseFile(fs, '/raw-directory/script', encoder.encode('record "$1"'));
  // The pinned memory backend only stores UTF-8 names; the FUSE boundary still
  // receives and checks the exact raw path components used by the interpreter.
  const lookup = fs.lookup.bind(fs);
  let rawLookups = 0;
  fs.lookup = (parent, name, options) => {
    if (name.length === 1 && (name[0] === 255 || name[0] === 254)) {
      rawLookups++;
      return lookup(parent, encoder.encode(name[0] === 255 ? 'raw-file' : 'raw-directory'), options);
    }
    return lookup(parent, name, options);
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `source $'/\\xff' $'\\xfd'; . $'\\xff' $'\\xfc'; PATH=$'/missing:/\\xfe' source script $'\\xfb'`;
  let execution = new DurableExecution(source, { fs, commands });
  const entered: (string | number[])[] = [];
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') {
        entered.push(structuredClone(event.path));
        assert.ok(Array.isArray(event.path)); event.path.fill(0);
        for (const path of [[256], [65], [255]]) {
          const state = JSON.parse(execution.snapshot()) as Snapshot;
          const frame = state.frames.find(frame => frame.kind === 'source')!;
          assert.equal(frame.kind, 'source'); frame.path = path;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [[[253]], [[252]], [[251]]]);
    // Namespace resolution and source acquisition each inspect the raw name once;
    // restoring the completed source boundary repeats neither lookup.
    assert.equal(rawLookups, 6);
    assert.deepEqual(entered, [[47,255], [47,47,255], [47,254,47,115,99,114,105,112,116]]);
  } finally { await fs.destroy(); }
});

test('raw missing source paths produce byte-preserving shell failures and continue', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `source $'/\\xff'; record "$?"; :`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1']]);
    assert.deepEqual([...execution.result.stderr.slice(0, 11)], [115,111,117,114,99,101,58,32,47,255,58]);
  } finally { await fs.destroy(); }
});
