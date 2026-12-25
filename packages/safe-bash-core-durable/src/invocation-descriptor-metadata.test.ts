import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, scopeFuseFileSystem, compareFuseInodes } from '@poe-code/safe-fs/core';
import { resolveFusePath, writeFuseFile, renameFusePath, symlinkFusePath, linkFusePath } from 'safe-bash-contracts';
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

for (const restore of [false, true]) test(`command descriptors retain backing identity after rename (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', Uint8Array.of(65));
  await linkFusePath(fs, '/file', '/hard'); await symlinkFusePath(fs, '/dev/fd', '/alias');
  const open = fs.open.bind(fs); let inspecting = false, opens = 0, calls = 0;
  fs.open = async (...args) => { if (inspecting) opens++; return open(...args); };
  const commands = new CommandRegistry([
    { name: 'replace', execute: async () => { await renameFusePath(fs, '/file', '/retained'); await writeFuseFile(fs, '/file', Uint8Array.of(66)); return { exitCode: 0 }; } },
    { name: 'inspect', execute: async context => {
      calls++; inspecting = true;
      const first = await resolveFusePath(context.fs, '/dev/fd/3'), alias = await resolveFusePath(context.fs, '/alias/4');
      const retained = await resolveFusePath(context.fs, '/retained'), hard = await resolveFusePath(context.fs, '/hard'), replaced = await resolveFusePath(context.fs, '/file');
      const scope = scopeFuseFileSystem(context.fs, () => {}, new AbortController().signal);
      const scoped = await resolveFusePath(scope, '/retained');
      try {
        assert.deepEqual(await Promise.all([
          context.fs.sameInode!(first.ino, retained.ino), context.fs.sameInode!(retained.ino, alias.ino),
          context.fs.sameInode!(first.ino, hard.ino), context.fs.sameInode!(first.ino, replaced.ino),
          compareFuseInodes(context.fs, first.ino, scope, scoped.ino, {}),
        ]), [true, true, true, false, true]);
      } finally {
        await scoped.forget(); await scope.destroy(); await first.forget(); await alias.forget();
        await retained.forget(); await hard.forget(); await replaced.forget(); inspecting = false;
      }
      return { exitCode: 0 };
    } },
  ]);
  const source = 'exec 3</file; exec 4<&3; replace; inspect; exec 3<&-; exec 4<&-';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let step = 0; step < 160 && execution.executionState !== 'finished'; step++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1); assert.equal(opens, 0); assert.equal(execution.files.size, 0);
  } finally { fs.open = open; await fs.destroy(); }
});

test('command descriptor identity keeps an unavailable backing comparison explicit', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', Uint8Array.of(65));
  const compare = fs.sameInode; let comparisons = 0;
  fs.sameInode = async () => { comparisons++; return undefined; };
  const commands = new CommandRegistry([{ name: 'inspect', execute: async context => {
    const descriptor = await resolveFusePath(context.fs, '/dev/fd/3'), file = await resolveFusePath(context.fs, '/file');
    try { assert.equal(await context.fs.sameInode!(descriptor.ino, file.ino), undefined); }
    finally { await descriptor.forget(); await file.forget(); }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('inspect 3</file', { fs, commands });
    await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(comparisons, 1); assert.equal(execution.files.size, 0);
  } finally { if (compare) fs.sameInode = compare; else delete fs.sameInode; await fs.destroy(); }
});
