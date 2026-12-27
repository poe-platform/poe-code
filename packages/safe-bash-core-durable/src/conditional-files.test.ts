import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, removeFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('conditional metadata tests use filesystem modes, timestamps and supplied caller identity', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', new Uint8Array([1])); await writeFuseFile(fs, '/old', new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args), old = new TextDecoder().decode(args[1]) === 'old';
    return { ...entry, attr: { ...entry.attr, mode: 0o066754, uid: 42, gid: 17, mtimeNs: old ? 5n : 20n, atimeNs: 10n } };
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `[[ -b /file && -u /file && -g /file && ! -k /file ]]; record "$?";
    [[ -O /file && -G /file ]]; record "$?"; [[ -N /file ]]; record "$?";
    [[ /file -nt /old ]]; record "$?"; [[ /missing -ot /file ]]; record "$?"; [[ /missing -nt /file ]]; record "$?"`;
  const options = { fs, commands, predicateIdentity: { effectiveUid: 42, effectiveGid: 17 } };
  let execution = new DurableExecution(source, options);
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { ...options, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'],['0'],['0'],['0'],['0'],['1']]);
  } finally { await fs.destroy(); }
});

test('conditional metadata and identity remain explicit capabilities instead of invented negative results', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args), attr = { ...entry.attr };
    delete attr.mode; delete attr.mtimeNs; delete attr.atimeNs;
    return { ...entry, attr };
  };
  const commands = new CommandRegistry();
  try {
    for (const expression of ['-u /file', '-b /file', '-N /file', '/file -nt /file', '-O /file', '-G /file']) {
      const execution = new DurableExecution(`[[ ${expression} ]]`, { fs, commands });
      await assert.rejects(execution.run(), reason => reason instanceof FsError && reason.code === 'ENOTSUP', expression);
      assert.equal(execution.executionState, 'failed');
    }
    const missing = new DurableExecution('[[ -O /missing ]]', { fs, commands });
    await missing.run(); assert.equal(missing.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('restoring a completed filesystem predicate preserves its result after file removal', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  let effects = 0, removed = false;
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = '[[ -e /file || $(effect) ]]; record "$?"; [[ -e /file ]]; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-conditional-test' && !removed) { await removeFusePath(fs, '/file'); removed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'],['1']]); assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test('conditional release errors are fatal even when they resemble a false lookup', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  const forget = fs.forget.bind(fs), reason = new FsError('EACCES');
  let forgets = 0;
  fs.forget = async (...args) => { forgets++; await forget(...args); throw reason; };
  const execution = new DurableExecution('[[ -e /file ]]', { fs, commands: new CommandRegistry() });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(forgets, 1); assert.equal(execution.executionState, 'failed'); assert.throws(() => execution.snapshot(), /failed/i);
  } finally { fs.forget = forget; await fs.destroy(); }
});

test('conditional identity failure retains the primary error and releases both lookups when cleanup also fails', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  const forget = fs.forget.bind(fs), sameInode = fs.sameInode;
  const primary = new FsError('EIO'), cleanup = [new FsError('EACCES'), new FsError('EPERM')];
  let forgets = 0;
  fs.sameInode = async () => { throw primary; };
  fs.forget = async (...args) => { await forget(...args); throw cleanup[forgets++]; };
  const execution = new DurableExecution('[[ /file -ef /file ]]', { fs, commands: new CommandRegistry() });
  try {
    await assert.rejects(execution.run(), error => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [primary, ...cleanup]);
      return true;
    });
    assert.equal(forgets, 2); assert.equal(execution.executionState, 'failed');
  } finally { fs.forget = forget; if (sameInode) fs.sameInode = sameInode; else delete fs.sameInode; await fs.destroy(); }
});

test('conditional access cancellation releases its lookup and cannot become a false predicate', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  const controller = new AbortController(), reason = new Error('Stop conditional lookup');
  const access = fs.access.bind(fs), forget = fs.forget.bind(fs);
  let forgets = 0;
  fs.access = async () => { controller.abort(reason); throw new FsError('EACCES'); };
  fs.forget = async (...args) => { forgets++; return forget(...args); };
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Cancelled predicate continued'); } }]);
  const execution = new DurableExecution('[[ -r /file ]] || effect', { fs, commands, signal: controller.signal });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(forgets, 1); assert.equal(execution.executionState, 'failed');
  } finally { fs.access = access; fs.forget = forget; await fs.destroy(); }
});
