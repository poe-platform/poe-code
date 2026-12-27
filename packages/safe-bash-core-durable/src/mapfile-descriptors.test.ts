import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, statFusePath, type FuseDescriptorSource, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  { source: 'a=(old); mapfile a 0<&-; record "$?" "${a[@]}"', rows: [['0']] },
  { source: 'a=(old); mapfile -u1 a; record "$?" "${a[@]}"', rows: [['0']] },
  { source: 'a=(old); mapfile -u1 a >/output; record "$?" "${a[@]}"', rows: [['0']] },
  { source: 'cb(){ exec 0<&-; }; mapfile -tc1 -Ccb a; record "$?" "${a[@]}"', rows: [['0', 'one']] },
  { source: 'cb(){ exec 0<<<changed; }; mapfile -n2 -tc1 -Ccb a; record "$?" "${a[@]}"', rows: [['0', 'one', 'changed']] },
  { source: 'a=(old); mapfile -u0 a 0<&-; record "$?" "${a[@]}"', rows: [['1', 'old']], diagnostic: 'invalid file descriptor' },
];
for (const entry of cases) test('mapfile distinguishes descriptor selection from read-time EOF: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(entry.source, { fs, commands, stdin: 'one\ntwo\n' });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, entry.rows);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    if (entry.diagnostic) assert.ok(diagnostic.includes(entry.diagnostic), diagnostic); else assert.equal(diagnostic, '');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const code of ['EIO', 'EBADF'] as const) test('mapfile handles descriptor read failure without swallowing other backend errors: ' + code, async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let reads = 0, releases = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({ getattr: async () => attr, read: async () => { reads++; throw new FsError(code); }, release: async () => { releases++; } }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const execution = new DurableExecution('mapfile a </dev/fd/7', { fs, commands: new CommandRegistry() });
  try {
    // Backend failures are uncertain operations; they fail closed even when
    // the backend itself reports EBADF. Only a known local closed endpoint is EOF.
    await assert.rejects(execution.run(), { code });
    assert.equal(execution.executionState, 'failed'); assert.equal(reads, 1); assert.equal(releases, 1);
  } finally { await fs.destroy(); }
});
