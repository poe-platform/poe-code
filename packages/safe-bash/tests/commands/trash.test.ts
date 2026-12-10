import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createDeviceFuseFileSystem } from "../../../safe-fs/src/core.js";
import { Shell } from "../../src/shell/index.js";
import { baseAgentCommands } from "../../src/registry-entry.js";

for (const mounted of [false, true]) test(`ordinary removal stays separate from explicit Trash through ${mounted ? 'mount/device' : 'direct'} shell`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, '/folder');
  await writeFuseFile(backing, '/folder/note', new TextEncoder().encode('saved'));
  await writeFuseFile(backing, '/file', new Uint8Array([1]));
  await writeFuseFile(backing, '/denied', new Uint8Array([1]));
  const puts: string[] = [];
  let stored = false;
  const core = backing;
  const backend = { ...core,
    async trashPut(parent: typeof core.root, name: Uint8Array) {
      assert.equal(parent, core.root);
      const path = '/' + new TextDecoder().decode(name);
      puts.push(path);
      if (path === '/denied') throw new Error('EACCES');
      await core.rename!(parent, name, core.root, new TextEncoder().encode('saved'));
      stored = true;
    },
    async trashList(directory: typeof core.root) {
      assert.equal(directory, core.root);
      return stored ? [{item: 'one', path: '/folder', deletionDate: '2026-11-25T12:00:00'}] : [];
    },
    async trashRestore(directory: typeof core.root, item: string) {
      assert.equal(directory, core.root);
      assert.equal(item, 'one');
      await core.rename!(core.root, new TextEncoder().encode('saved'), core.root, new TextEncoder().encode('folder'));
      stored = false;
    },
  };
  const cwd = mounted ? '/org' : '/';
  const fs = mounted ? createDeviceFuseFileSystem(createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: '/org', core: backend, readOnly: false}])) : backend;
  const shell = new Shell({fs, cwd}).use(baseAgentCommands());
  const directory = await core.lookup(core.root, new TextEncoder().encode('folder'));
  const entry = await core.lookup(directory.ino, new TextEncoder().encode('note'));
  const handle = await core.open(entry.ino);
  await core.forget(directory.ino, 1);
  await core.forget(entry.ino, 1);
  try {
    assert.equal((await shell.exec('rm folder')).exitCode, 1);
    assert.equal((await shell.exec('rm -f missing')).exitCode, 0);
    const fileRemoved = await shell.exec('rm file');
    assert.equal(fileRemoved.exitCode, 0, fileRemoved.stderr);
    assert.deepEqual(puts, []);
    const removed = await shell.exec('rm -rf folder && trash-list');
    assert.equal(removed.exitCode, 0, removed.stderr);
    assert.deepEqual(puts, []);
    assert.equal(removed.stdout, '');
    await assert.rejects(statFusePath(backing, '/file', {followFinal:false}), {code: 'ENOENT'});
    await assert.rejects(statFusePath(backing, '/folder', {followFinal:false}), {code: 'ENOENT'});
    assert.equal((await core.getattr(entry.ino, handle)).nlink, 0n);
    assert.equal(new TextDecoder().decode(await core.read(entry.ino, handle, 0n, 5)), 'saved');
    await mkdirFusePath(backing, '/folder');
    await writeFuseFile(backing, '/folder/note', new TextEncoder().encode('saved'));
    const declined = await shell.exec('rm -ri folder', { stdin: 'n\n' });
    assert.equal(declined.exitCode, 0, declined.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, '/folder/note')), 'saved');
    const interactive = await shell.exec('rm -ri folder', { stdin: 'y\ny\ny\n' });
    assert.equal(interactive.exitCode, 0, interactive.stderr);
    assert.match(interactive.stderr, /descend into directory/);
    assert.match(interactive.stderr, /remove regular file/);
    assert.deepEqual(puts, []);
    await assert.rejects(statFusePath(backing, '/folder', {followFinal:false}), {code: 'ENOENT'});
    await mkdirFusePath(backing, '/folder');
    await writeFuseFile(backing, '/folder/note', new TextEncoder().encode('saved'));
    const trashed = await shell.exec('trash-put folder && trash-list');
    assert.equal(trashed.exitCode, 0, trashed.stderr);
    assert.deepEqual(puts, ['/folder']);
    assert.match(trashed.stdout, /one/);
    const restored = await shell.exec('trash-restore one; cat folder/note');
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, 'saved');
    assert.equal((await shell.exec('trash-put folder')).exitCode, 0);
    const failed = await shell.exec('trash-put denied');
    assert.equal(failed.exitCode, 1, failed.stderr);
    assert.equal((await readFuseFile(backing, '/denied'))[0], 1);
    const ordinary = await shell.exec('rm denied && trash-list');
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.match(ordinary.stdout, /one/);
    assert.equal((await shell.exec('trash-restore one; cat folder/note')).stdout, 'saved');
  } finally {await core.release(entry.ino, handle); await shell.dispose();}
});

test('trash restore selects a mount without mutating its root and rejects read-only mounts', async () => {
  const backing = createMemoryFuseFileSystem();
  let restored = 0;
  const backend = { ...backing,
    async trashRestore(directory: typeof backing.root) { assert.equal(directory, backing.root); restored++; },
  };
  for (const readOnly of [false, true]) {
    const fs = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: '/org', core: backend, readOnly}]);
    const mounted = await fs.lookup(fs.root, new TextEncoder().encode('org'));
    try {
      if (readOnly) await assert.rejects(fs.trashRestore!(mounted.ino, 'item'), {code: 'EROFS'});
      else await fs.trashRestore!(mounted.ino, 'item');
      assert.equal(restored, 1);
    } finally { await fs.forget(mounted.ino, 1); await fs.destroy(); }
  }
});
