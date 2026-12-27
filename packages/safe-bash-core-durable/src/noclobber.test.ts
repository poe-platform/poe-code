import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, removeFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import type { Snapshot } from './machine.js';
import { CommandRegistry, DurableExecution } from './index.js';

const fixtures = [
  {"source": "set -C; emit next >existing; record \"$?\"; record after", "status": 0, "stdout": "<1><after>", "stderr": "bash: line 1: existing: cannot overwrite existing file\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >fresh; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "existing": "old\n", "fresh": "next\n", "absent": false},
  {"source": "set -C; emit next >|existing; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "existing": "next\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >>existing; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "existing": "old\nnext\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next &>existing; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: existing: cannot overwrite existing file\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >link; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: link: cannot overwrite existing file\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >dangling; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: dangling: cannot overwrite existing file\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >cycle; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: cycle: cannot overwrite existing file\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >directory; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: directory: Is a directory\n", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -C; emit next >/dev/null; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "existing": "old\n", "fresh": null, "absent": false},
  {"source": "set -o noclobber; set +C; emit next >existing; record \"$?\"", "status": 0, "stdout": "<0>", "stderr": "", "existing": "next\n", "fresh": null, "absent": false},
  {"source": "set -C; (set +C; emit child >existing); emit parent >existing; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: existing: cannot overwrite existing file\n", "existing": "child\n", "fresh": null, "absent": false},
  {"source": "set -C; x=$(set +C; emit child >existing); emit parent >existing; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: existing: cannot overwrite existing file\n", "existing": "child\n", "fresh": null, "absent": false},
  {"source": "set -C; { set +C; emit child >existing; } | :; emit parent >existing; record \"$?\"", "status": 0, "stdout": "<1>", "stderr": "bash: line 1: existing: cannot overwrite existing file\n", "existing": "child\n", "fresh": null, "absent": false},
  {"source": "set -C; shopt -qo noclobber; record \"$?\"; [[ -o noclobber ]]; record \"$?\"; set +o noclobber", "status": 0, "stdout": "<0><0>", "stderr": "", "existing": "old\n", "fresh": null, "absent": false},
];
for (const fixture of fixtures) test('noclobber restores recorded output acquisition: ' + fixture.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  await writeFuseFile(fs, '/existing', new TextEncoder().encode('old\n')); await mkdirFusePath(fs, '/directory');
  for (const [name, target] of [['link', 'existing'], ['dangling', 'absent'], ['cycle', 'cycle']]) await symlinkFusePath(fs, target!, '/' + name!);
  let output = '';
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { output += context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } },
  ]);
  let execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/existing')), fixture.existing);
    if (fixture.fresh !== null) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/fresh')), fixture.fresh);
    else await assert.rejects(statFusePath(fs, '/fresh'), { code: 'ENOENT' });
    await assert.rejects(statFusePath(fs, '/absent'), { code: 'ENOENT' });
    assert.equal(Boolean(execution.result.stderr.length), Boolean(fixture.stderr));
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('noclobber uses exclusive creation when another writer wins after the missing-path lookup', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const create = fs.create!.bind(fs); let raced = false;
  fs.create = async (parent, name, options) => {
    assert.equal(options.flag, 'wx');
    if (!raced) {
      raced = true;
      const winner = await create(parent, name, options);
      try { await fs.write!(winner.ino, winner.fh, 0n, new TextEncoder().encode('winner')); }
      finally { await fs.release(winner.ino, winner.fh); await fs.forget(winner.ino, 1); }
    }
    return create(parent, name, options);
  };
  const source = 'set -C; : >fresh';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(raced, true);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/fresh')), 'winner');
  } finally { await fs.destroy(); }
});

test('noclobber opens the inspected device inode when its alias becomes a regular file', async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  await symlinkFusePath(fs, '/dev/null', '/alias');
  const open = fs.open.bind(fs); let swapped = false, effects = 0;
  fs.open = async (ino, options) => {
    if (options?.special === 'character' && !swapped) {
      swapped = true; await removeFusePath(fs, '/alias');
      await writeFuseFile(fs, '/alias', new TextEncoder().encode('protected'));
    }
    return open(ino, options);
  };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode('output')); return { exitCode: 0 };
  } }]);
  const source = 'set -C; emit >alias';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(effects, 1); assert.equal(swapped, true); assert.equal(execution.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/alias')), 'protected');
  } finally { await fs.destroy(); }
});

test('a retained noclobber device handle survives pause, restore and alias replacement', async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  await symlinkFusePath(fs, '/dev/null', '/alias');
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    effects++; await context.stdout.write(new Uint8Array([97])); return { exitCode: 0 };
  } }]);
  const source = 'set -C; emit >alias';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'after-redirection') { /* The output capability is retained. */ }
    assert.equal(execution.files.size, 1); assert.equal(effects, 0);
    await removeFusePath(fs, '/alias'); await writeFuseFile(fs, '/alias', new TextEncoder().encode('replacement'));
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(effects, 1); assert.equal(execution.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/alias')), 'replacement');
  } finally { await fs.destroy(); }
});

test('failed noclobber acquisition cannot hide ownership cleanup failure', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/existing', new Uint8Array([97]));
  const forget = fs.forget.bind(fs); let effects = 0;
  fs.forget = async (...args) => { await forget(...args); throw new FsError('EIO'); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('set -C; : >existing; record skipped', { fs, commands });
  try {
    await assert.rejects(execution.run()); assert.equal(execution.executionState, 'failed'); assert.equal(effects, 0);
  } finally { fs.forget = forget; await fs.destroy(); }
});

test('noclobber does not retry lookup after exclusive-open cleanup fails once', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/existing', new Uint8Array([97]));
  const forget = fs.forget.bind(fs); let forgets = 0, effects = 0;
  fs.forget = async (...args) => { await forget(...args); if (++forgets === 1) throw new FsError('EIO'); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('set -C; : >existing; record skipped', { fs, commands });
  try {
    await assert.rejects(execution.run(), { code: 'EEXIST' });
    assert.equal(execution.executionState, 'failed'); assert.equal(effects, 0); assert.equal(forgets, 1);
    assert.throws(() => execution.snapshot(), /failed/i);
  } finally { fs.forget = forget; await fs.destroy(); }
});

for (const failure of ['metadata', 'release', 'cancel', 'regular'] as const) test('noclobber retains device ownership through ' + failure, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const open = fs.open.bind(fs), getattr = fs.getattr.bind(fs), release = fs.release.bind(fs), forget = fs.forget.bind(fs);
  const controller = new AbortController(), primary = new FsError('EIO');
  let opened: Parameters<typeof fs.open>[0] | undefined, releases = 0, forgets = 0, effects = 0;
  fs.open = async (ino, options) => {
    const handle = await open(ino, options); opened = ino;
    if (failure === 'cancel') controller.abort(primary);
    return handle;
  };
  fs.getattr = async (ino, handle, options) => {
    if (opened === ino && handle !== undefined) {
      if (failure !== 'regular') throw primary;
      return { ...await getattr(ino, handle, options), type: 'file' };
    }
    return getattr(ino, handle, options);
  };
  fs.release = async (...args) => {
    releases++; await release(...args);
    if (failure === 'release') throw new FsError('EPERM');
  };
  fs.forget = async (...args) => { if (args[0] === opened) forgets++; await forget(...args); };
  const commands = new CommandRegistry([{ name: 'emit', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('set -C; emit >/dev/null', { fs, commands, signal: controller.signal });
  try {
    if (failure === 'release' || failure === 'cancel') await assert.rejects(execution.run(), error => error === primary);
    else assert.equal((await execution.run()).exitCode, 1);
    assert.equal(releases, 1); assert.equal(forgets, 1); assert.equal(effects, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('noclobber snapshots validate caller and saved child option settings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -C; (: >fresh)', execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-redirection') { /* Save before acquisition. */ }
    for (const scope of ['caller', 'child']) {
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      if (scope === 'caller') state.noclobber = null as unknown as boolean;
      else {
        const frame = state.frames.find(entry => entry.kind === 'subshell')!;
        if (frame.kind === 'subshell') Object.assign(frame.saved!, { noclobber: null });
      }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    await writeFuseFile(fs, '/fresh', new TextEncoder().encode('arrived while paused'));
    const resumed = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await resumed.run()).exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/fresh')), 'arrived while paused');
  } finally { await fs.destroy(); }
});

test('shopt can pause before enabling noclobber and then protect an existing output', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/existing', new Uint8Array([97]));
  const source = 'shopt -so noclobber; : >existing', execution = new DurableExecution(source, { fs, commands });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-shell-option') { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause(); const checkpoint = execution.snapshot();
    assert.equal((JSON.parse(checkpoint) as Snapshot).noclobber, false);
    execution.resume(); assert.equal((await running).exitCode, 1);
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await resumed.run()).exitCode, 1);
    assert.deepEqual([...await readFuseFile(fs, '/existing')], [97]);
  } finally { await fs.destroy(); }
});
