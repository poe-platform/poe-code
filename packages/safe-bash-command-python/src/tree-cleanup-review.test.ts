import { openFuseFile, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { strict as assert } from 'node:assert';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import {
  createDeviceFuseFileSystem, createMountFuseFileSystem, FsError, createMemoryFuseFileSystem, PythonFileSystem,
  scopeFuseFileSystem, createQuotaFuseFileSystem,
} from '@poe-code/safe-fs/core';
import type { FuseFileSystem } from '@poe-code/safe-fs/core';

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function assertPending(work: Promise<unknown>) {
  let settled = false;
  void work.then(() => { settled = true; }, () => { settled = true; });
  await nextTurn();
  assert.equal(settled, false, 'close must drain admitted cleanup before settling');
}

test('tree cleanup preserves symlink targets and external hardlinks', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  await mkdirFusePath(fs, '/temporary/nested', { recursive: true });
  await mkdirFusePath(fs, '/outside');
  await writeFuseFile(fs, '/outside/keep', new Uint8Array([1, 2, 3]));
  await linkFusePath(fs, '/outside/keep', '/temporary/nested/first');
  await linkFusePath(fs, '/outside/keep', '/temporary/second');
  await symlinkFusePath(fs, '/outside', '/temporary/nested/link');
  await symlinkFusePath(fs, '/temporary', '/temporary/cycle');
  await symlinkFusePath(fs, '/missing', '/temporary/dangling');
  await service.dispatch({ op: 'rmtree', args: ['/temporary'] });
  await assert.rejects(statFusePath(fs, '/temporary', { followFinal: false }), { code: 'ENOENT' });
  assert.deepEqual(await readFuseFile(fs, '/outside/keep'), new Uint8Array([1, 2, 3]));
  assert.equal((await statFusePath(fs, '/outside/keep')).nlink, 1n);
});

for (const replacement of ['directory', 'symlink', 'missing'] as const) {
  test(`tree identity race refuses a ${replacement} substituted after lstat`, async context => {
    const fs = createMemoryFuseFileSystem();
    const core = fs;
    await mkdirFusePath(fs, '/temporary');
    await writeFuseFile(fs, '/temporary/owned', new Uint8Array([1]));
    await mkdirFusePath(fs, '/outside');
    await writeFuseFile(fs, '/outside/keep', new Uint8Array([2]));
    let replaced = false;
    const lookup = core.lookup;
    context.mock.method(core, 'lookup', async (...args: Parameters<typeof lookup>) => {
      const observed = await lookup(...args);
      if (!replaced && args[0] === core.root && new TextDecoder().decode(args[1]) === 'temporary') {
        replaced = true;
        await renameFusePath(fs, '/temporary', '/retained');
        if (replacement === 'directory') {
          await mkdirFusePath(fs, '/temporary');
          await writeFuseFile(fs, '/temporary/new', new Uint8Array([3]));
        } else if (replacement === 'symlink') await symlinkFusePath(fs, '/outside', '/temporary');
      }
      return observed;
    });
    const service = new PythonFileSystem(core, { cwd: '/' });
    context.after(() => service.close());
    await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'EAGAIN' });
    assert.deepEqual(await readFuseFile(fs, '/retained/owned'), new Uint8Array([1]));
    assert.deepEqual(await readFuseFile(fs, '/outside/keep'), new Uint8Array([2]));
    if (replacement === 'directory') assert.deepEqual(await readFuseFile(fs, '/temporary/new'), new Uint8Array([3]));
    if (replacement === 'symlink') assert.equal(await readlinkFusePath(fs, '/temporary'), '/outside');
    if (replacement === 'missing') await assert.rejects(statFusePath(fs, '/temporary', {followFinal:false}), { code: 'ENOENT' });
  });
}

test('parent replacement refuses deletion even when the selected tree inode is moved back', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/parent/tree', { recursive: true });
  await writeFuseFile(fs, '/parent/tree/keep', new Uint8Array([4]));
  const removeTree = core.removeTree!;
  core.removeTree = context.mock.fn(async (...args: Parameters<typeof removeTree>) => {
    await renameFusePath(fs, '/parent', '/old-parent');
    await mkdirFusePath(fs, '/parent');
    await renameFusePath(fs, '/old-parent/tree', '/parent/tree');
    return removeTree(...args);
  });
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/parent/tree'] }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, '/parent/tree/keep'), new Uint8Array([4]));
});

test('an ancestor symlink retargeted at the mutation boundary cannot redirect cleanup', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/owned/tree', { recursive: true });
  await mkdirFusePath(fs, '/outside/tree', { recursive: true });
  await writeFuseFile(fs, '/owned/tree/file', new Uint8Array([1]));
  await writeFuseFile(fs, '/outside/tree/file', new Uint8Array([2]));
  await symlinkFusePath(fs, '/owned', '/alias');
  const removeTree = core.removeTree!;
  core.removeTree = context.mock.fn(async (...args: Parameters<typeof removeTree>) => {
    await removeFusePath(fs, '/alias');
    await symlinkFusePath(fs, '/outside', '/alias');
    return removeTree(...args);
  });
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/alias/tree'] }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, '/owned/tree/file'), new Uint8Array([1]));
  assert.deepEqual(await readFuseFile(fs, '/outside/tree/file'), new Uint8Array([2]));
});

test('a child replaced by an outside symlink before atomic deletion is not traversed', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/temporary/child', { recursive: true });
  await mkdirFusePath(fs, '/outside');
  await writeFuseFile(fs, '/temporary/child/keep', new Uint8Array([1]));
  await writeFuseFile(fs, '/outside/keep', new Uint8Array([2]));
  const removeTree = core.removeTree!;
  core.removeTree = context.mock.fn(async (...args: Parameters<typeof removeTree>) => {
    await renameFusePath(fs, '/temporary/child', '/retained');
    await symlinkFusePath(fs, '/outside', '/temporary/child');
    return removeTree(...args);
  });
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'EAGAIN' });
  assert.equal(await readlinkFusePath(fs, '/temporary/child'), '/outside');
  assert.deepEqual(await readFuseFile(fs, '/retained/keep'), new Uint8Array([1]));
  assert.deepEqual(await readFuseFile(fs, '/outside/keep'), new Uint8Array([2]));
});

for (const [path, code] of [
  ['/alias', 'ENOTDIR'], ['/alias/', 'ENOTDIR'], ['/temporary/.', 'EINVAL'],
  ['/temporary/..', 'EINVAL'], ['/', 'EBUSY'],
] as const) {
  test(`cleanup rejects dangerous final spelling ${path} without deleting data`, async context => {
    const fs = createMemoryFuseFileSystem();
    const core = fs;
    await mkdirFusePath(fs, '/temporary');
    await writeFuseFile(fs, '/temporary/keep', new Uint8Array([5]));
    await symlinkFusePath(fs, '/temporary', '/alias');
    const service = new PythonFileSystem(core, { cwd: '/' });
    context.after(() => service.close());
    await assert.rejects(service.dispatch({ op: 'rmtree', args: [path] }), { code });
    assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), new Uint8Array([5]));
    assert.equal(await readlinkFusePath(fs, '/alias'), '/temporary');
  });
}

for (const phase of ['lookup', 'getattr', 'removeTree'] as const) {
  for (const reason of [new FsError('ENOENT'), null, false] as const) {
    test(`cancellation at ${phase} preserves reason ${String(reason)} and the entire tree`, async context => {
      const fs = createMemoryFuseFileSystem();
      const core = fs;
      await mkdirFusePath(fs, '/temporary');
      await writeFuseFile(fs, '/temporary/keep', new Uint8Array([6]));
      const controller = new AbortController();
      const entered = deferred<AbortSignal>();
      const release = deferred();
      if (phase === 'removeTree') {
        const original = core.removeTree!;
        core.removeTree = context.mock.fn(async (...args: Parameters<typeof original>) => {
          const signal = args[2]!.signal!; entered.resolve(signal);
          await release.promise;
          return original(...args);
        });
      } else if (phase === 'lookup') {
        const original = core.lookup;
        context.mock.method(core, phase, async (...args: Parameters<typeof original>) => {
          const observed = await original(...args);
          entered.resolve(args[2]!.signal!); await release.promise;
          return observed;
        });
      } else {
        const original = core.getattr;
        context.mock.method(core, phase, async (...args: Parameters<typeof original>) => {
          const observed = await original(...args);
          entered.resolve(args[2]!.signal!); await release.promise;
          return observed;
        });
      }
      const service = new PythonFileSystem(core, { cwd: '/', signal: controller.signal });
      const operation = assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), error => error === reason);
      try {
        const signal = await entered.promise;
        controller.abort(reason);
        assert.equal(signal.aborted, true);
        assert.equal(signal.reason, reason);
        release.resolve();
        await operation;
        assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), new Uint8Array([6]));
      } finally {
        release.resolve();
        await Promise.allSettled([operation, service.close()]);
      }
    });
  }
}

test('close drains admitted tree removal, rejects new work, and retires descriptors once', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', new Uint8Array([7]));
  const closed = context.mock.method(core, 'release', core.release);
  const entered = deferred<AbortSignal>();
  const release = deferred();
  const removeTree = core.removeTree!;
  core.removeTree = context.mock.fn(async (...args: Parameters<typeof removeTree>) => {
    const options = args[2]!;
    assert.ok(options.signal);
    entered.resolve(options.signal);
    await release.promise;
    return removeTree(...args);
  });
  const service = new PythonFileSystem(core, { cwd: '/' });
  const descriptor = await service.dispatch({ op: 'open', args: ['/temporary/keep', 0] });
  const operation = assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'ECANCELED' });
  try {
    const signal = await entered.promise;
    const closing = service.close();
    assert.equal(service.close(), closing);
    assert.equal(signal.aborted, true);
    await assertPending(closing);
    assert.equal(closed.mock.callCount(), 0);
    await assert.rejects(service.dispatch({ op: 'rmtreeSupported', args: ['/temporary'] }), { code: 'EBADF' });
    release.resolve();
    await Promise.all([operation, closing]);
    assert.equal(closed.mock.callCount(), 1);
    await assert.rejects(service.dispatch({ op: 'fstat', args: [descriptor] }), { code: 'EBADF' });
    assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), new Uint8Array([7]));
  } finally {
    release.resolve();
    await Promise.allSettled([operation, service.close()]);
  }
});

test('cancellation after deletion commits does not resurrect the tree or bypass close draining', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/file', new Uint8Array([1]));
  await writeFuseFile(fs, '/outside', new Uint8Array([2]));
  const committed = deferred();
  const release = deferred();
  const removeTree = core.removeTree!;
  core.removeTree = context.mock.fn(async (...args: Parameters<typeof removeTree>) => {
    const options = args[2]!;
    await removeTree(...args);
    committed.resolve();
    await release.promise;
    options.signal?.throwIfAborted();
  });
  const service = new PythonFileSystem(core, { cwd: '/' });
  const operation = assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'ECANCELED' });
  try {
    await committed.promise;
    const closing = service.close();
    await assertPending(closing);
    await assert.rejects(statFusePath(fs, '/temporary', { followFinal: false }), { code: 'ENOENT' });
    release.resolve();
    await Promise.all([operation, closing]);
    await assert.rejects(statFusePath(fs, '/temporary', { followFinal: false }), { code: 'ENOENT' });
    assert.deepEqual(await readFuseFile(fs, '/outside'), new Uint8Array([2]));
  } finally {
    release.resolve();
    await Promise.allSettled([operation, service.close()]);
  }
});

test('rmtree observes cancellation after an uncooperative retained lookup resolves', async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', new Uint8Array([3]));
  const core = fs, entered = deferred(), release = deferred();
  const lookup = core.lookup;
  context.mock.method(core, 'lookup', async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args); entered.resolve(); await release.promise; return entry;
  });
  const removed = core.removeTree = context.mock.fn(async () => { assert.fail('aborted lookup must not authorize deletion'); });
  const controller = new AbortController(), reason = new FsError('ENOENT');
  const service = new PythonFileSystem(core, { cwd: '/', signal: controller.signal });
  const operation = assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), error => error === reason);
  try {
    await entered.promise; controller.abort(reason); release.resolve(); await operation;
    assert.equal(removed.mock.callCount(), 0);
    assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), new Uint8Array([3]));
  } finally { release.resolve(); await Promise.allSettled([operation, service.close()]); }
});

test('successful deletion retains open file bytes until service retirement releases quota', async context => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 4 });
  const core = fs;
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/file', new Uint8Array([1, 2, 3, 4]));
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  const descriptor = await service.dispatch({ op: 'open', args: ['/temporary/file', 2] });
  assert.equal(typeof descriptor, 'number');
  await service.dispatch({ op: 'rmtree', args: ['/temporary'] });
  await assert.rejects(statFusePath(fs, '/temporary', { followFinal: false }), { code: 'ENOENT' });
  assert.deepEqual(await service.dispatch({ op: 'read', args: [descriptor, 4, 0] }), new Uint8Array([1, 2, 3, 4]));
  assert.equal(await service.dispatch({ op: 'write', args: [descriptor, new Uint8Array([9]), 0] }), 1);
  assert.deepEqual(await service.dispatch({ op: 'read', args: [descriptor, 4, 0] }), new Uint8Array([9, 2, 3, 4]));
  await assert.rejects(writeFuseFile(fs, '/next', new Uint8Array([5])), { code: 'ENOSPC' });
  await service.close();
  await writeFuseFile(fs, '/next', new Uint8Array([5, 6, 7, 8]));
  assert.deepEqual(await readFuseFile(fs, '/next'), new Uint8Array([5, 6, 7, 8]));
});

test('repeated wide and deep tree retirement reclaims metadata and retained allocations', async context => {
  const fs = createMemoryFuseFileSystem({ maxRetainedBytes: 2048, maxMetadataUnits: 100, maxBytes: 128 });
  const core = fs;
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  for (let iteration = 0; iteration < 40; iteration++) {
    const deepest = `/tree/${Array<string>(12).fill('child').join('/')}`;
    await mkdirFusePath(fs, deepest, { recursive: true });
    for (let index = 0; index < 8; index++) await writeFuseFile(fs, `${deepest}/${index}`, new Uint8Array(16).fill(index));
    const retained = await openFuseFile(fs, `${deepest}/0`, {flag:"r"});
    try {
      await service.dispatch({ op: 'rmtree', args: ['/tree'] });
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 16), new Uint8Array(16));
      assert.deepEqual(await readFuseDirectory(fs, '/'), []);
    } finally { await retained.release(); }
  }
});

test('readonly path capability selection survives device forwarding over a writable mount root', async context => {
  const root = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, '/tree');
  await writeFuseFile(backing, '/tree/keep', new Uint8Array([8]));
  await symlinkFusePath(root, '/readonly/tree', '/alias');
  const mount = createMountFuseFileSystem([{ path: '/', core: root, readOnly: false }, { path: '/readonly', core: backing, readOnly: true }]);
  const service = new PythonFileSystem(createDeviceFuseFileSystem(mount), { cwd: '/' });
  context.after(() => service.close());
  assert.equal(await service.dispatch({ op: 'rmtreeSupported', args: ['/readonly/tree'] }), false);
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/readonly/tree'] }), { code: 'EROFS' });
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/alias/'] }), { code: 'ENOTDIR' });
  assert.deepEqual(await readFuseFile(backing, '/tree/keep'), new Uint8Array([8]));
});

test('device forwarding permits owned tree cleanup without admitting reserved device deletion', async context => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, '/temporary/nested', { recursive: true });
  await writeFuseFile(backing, '/temporary/nested/file', new Uint8Array([1]));
  await mkdirFusePath(backing, '/dev');
  await writeFuseFile(backing, '/dev/keep', new Uint8Array([2]));
  const core = createDeviceFuseFileSystem(backing);
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  assert.equal(await service.dispatch({ op: 'rmtreeSupported', args: ['/temporary'] }), true);
  await service.dispatch({ op: 'rmtree', args: ['/temporary'] });
  await assert.rejects(statFusePath(backing, '/temporary', { followFinal: false }), { code: 'ENOENT' });
  for (const [path, code] of [['/dev', 'ENOTSUP'], ['/dev/null', 'ENOTDIR']]) {
    assert.equal(await service.dispatch({ op: 'rmtreeSupported', args: [path] }), false);
    await assert.rejects(service.dispatch({ op: 'rmtree', args: [path] }), { code });
  }
  const device = await core.lookup(core.root, new TextEncoder().encode('dev'));
  const empty = await core.lookup(device.ino, new TextEncoder().encode('null'));
  assert.equal(empty.attr.type, 'character');
  await core.forget(empty.ino, 1); await core.forget(device.ino, 1);
  assert.deepEqual(await readFuseFile(backing, '/dev/keep'), new Uint8Array([2]));
});

for (const path of ['/temporary', '/temporary/nested', '/alias/temporary'] as const) {
  test(`nested mount boundary refuses cleanup of ${path} without partial deletion`, async context => {
    const root = createMemoryFuseFileSystem();
    const mounted = createMemoryFuseFileSystem();
    await mkdirFusePath(root, '/temporary/nested', { recursive: true });
    await writeFuseFile(root, '/temporary/keep', new Uint8Array([1]));
    await symlinkFusePath(root, '/', '/alias');
    await writeFuseFile(mounted, '/keep', new Uint8Array([2]));
    const service = new PythonFileSystem(createMountFuseFileSystem([{ path: '/', core: root, readOnly: false }, { path: '/temporary/nested', core: mounted, readOnly: false }]), { cwd: '/' });
    context.after(() => service.close());
    await assert.rejects(service.dispatch({ op: 'rmtree', args: [path] }), { code: 'EBUSY' });
    assert.deepEqual(await readFuseFile(root, '/temporary/keep'), new Uint8Array([1]));
    assert.deepEqual(await readFuseFile(mounted, '/keep'), new Uint8Array([2]));
  });
}

test('scoped quota mount cleanup releases quota and leaves sibling prefixes untouched', async context => {
  const root = createMemoryFuseFileSystem();
  const mounted = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, '/tree');
  await writeFuseFile(mounted, '/tree/file', new Uint8Array([1]));
  await mkdirFusePath(root, '/mount-extra');
  await writeFuseFile(root, '/mount-extra/keep', new Uint8Array([2]));
  const quota = createQuotaFuseFileSystem((createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:'/mount',core:mounted,readOnly:false}])), { maxBytes: 2 });
  const controller = new AbortController();
  let charged = 0;
  const scoped = scopeFuseFileSystem(quota, () => { charged++; }, controller.signal);
  const service = new PythonFileSystem(scoped, { cwd: '/mount' });
  context.after(() => service.close());
  assert.equal(await service.dispatch({ op: 'rmtreeSupported', args: ['tree'] }), true);
  await service.dispatch({ op: 'rmtree', args: ['tree'] });
  assert.ok(charged >= 4);
  await assert.rejects(statFusePath(mounted, '/tree', {followFinal:false}), { code: 'ENOENT' });
  await writeFuseFile(quota, '/mount/next', new Uint8Array([3]));
  await assert.rejects(writeFuseFile(quota, '/mount/overflow', new Uint8Array([4])), { code: 'ENOSPC' });
  assert.deepEqual(await readFuseFile(root, '/mount-extra/keep'), new Uint8Array([2]));
  assert.equal(controller.signal.aborted, false);
});

test('cleanup refuses a missing atomic method without a recursive unlink fallback', async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', new Uint8Array([9]));
  const core: FuseFileSystem = { ...fs };
  delete core.removeTree;
  const removed = core.unlink = context.mock.fn(async () => { assert.fail('unchecked unlink must not be called'); });
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  assert.equal(await service.dispatch({ op: 'rmtreeSupported', args: ['/temporary'] }), false);
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'ENOTSUP' });
  assert.equal(removed.mock.callCount(), 0);
  assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), new Uint8Array([9]));
});

test('permission failure below the selected tree is atomic rather than partially deleting siblings', async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, '/temporary/allowed', { recursive: true });
  await mkdirFusePath(fs, '/temporary/denied');
  await writeFuseFile(fs, '/temporary/allowed/file', new Uint8Array([1]));
  await writeFuseFile(fs, '/temporary/denied/file', new Uint8Array([2]));
  await setattrFusePath(fs, '/temporary/denied', { mode: 0o555 });
  const service = new PythonFileSystem(core, { cwd: '/' });
  context.after(() => service.close());
  await assert.rejects(service.dispatch({ op: 'rmtree', args: ['/temporary'] }), { code: 'EACCES' });
  assert.deepEqual(await readFuseFile(fs, '/temporary/allowed/file'), new Uint8Array([1]));
  assert.deepEqual(await readFuseFile(fs, '/temporary/denied/file'), new Uint8Array([2]));
});
