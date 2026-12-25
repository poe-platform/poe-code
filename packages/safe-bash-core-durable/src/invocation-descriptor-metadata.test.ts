import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { resolveFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of [
  'inspect 3>&1 4>&3',
  'inspect 3<&0 4<&3',
  'inspect 3<<<data 4<&3',
  'inspect 3</input 4<&3',
  'inspect 3< <(:) 4<&3',
  'inspect 3> >(:) 4>&3',
  'inspect 3<> <(:) 4<&3',
  'exec {r}< <(:); wait "$!"; exec {w}>/dev/fd/$r; inspect 3<&"$r" 4>&"$w"; exec {r}<&-; exec {w}>&-',
]) test('command filesystem aliases share descriptor identity across restore: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  await writeFuseFile(fs, '/input', Uint8Array.of(65));
  const commands = new CommandRegistry([{ name: 'inspect', execute: async context => {
    calls++;
    const first = await resolveFusePath(context.fs, '/dev/fd/3');
    try {
      const second = await resolveFusePath(context.fs, '/dev/fd/4');
      try { assert.equal(await context.fs.sameInode!(first.ino, second.ino), true); }
      finally { await second.forget(); }
    } finally { await first.forget(); }
    return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: 'in' });
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

for (const source of ['inspect 3< <(:)', 'inspect 3> >(:)', 'inspect 3<> <(:)']) test('command pipe metadata matches the retained shell inode: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let created: number | undefined, calls = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: async context => {
    calls++; const entry = await resolveFusePath(context.fs, '/dev/fd/3');
    try {
      assert.equal(entry.attr.type, 'fifo'); assert.equal(entry.attr.mode, 0o010600);
      assert.equal(entry.attr.uid, 42); assert.equal(entry.attr.gid, 17);
      assert.ok(created !== undefined);
      const time = BigInt(created) * 1000000n;
      assert.equal(entry.attr.atimeNs, time); assert.equal(entry.attr.mtimeNs, time); assert.equal(entry.attr.ctimeNs, time);
      await context.fs.access(entry.ino, 6);
      await assert.rejects(context.fs.access(entry.ino, 1), { code: 'EACCES' });
    } finally { await entry.forget(); }
    return { exitCode: 0 };
  } }]);
  try {
    const options = { fs, commands, predicateIdentity: { effectiveUid: 42, effectiveGid: 17 } };
    let execution = new DurableExecution(source, options);
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step(), snapshot = execution.snapshot(), state = JSON.parse(snapshot) as Snapshot;
      if (event.kind === 'before-invocation') {
        const description = state.descriptions[state.fds['3']!]!; assert.equal(description.kind, 'pipe'); created = description.stat.created;
      }
      execution = DurableExecution.restore(source, snapshot, { ...options, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('distinct command pipe descriptors retain distinct identities', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: async context => {
    calls++; const first = await resolveFusePath(context.fs, '/dev/fd/3');
    try {
      const second = await resolveFusePath(context.fs, '/dev/fd/4');
      try { assert.equal(await context.fs.sameInode!(first.ino, second.ino), false); }
      finally { await second.forget(); }
    } finally { await first.forget(); }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('inspect 3< <(:) 4< <(:)', { fs, commands });
    await execution.run(); assert.equal(calls, 1); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
