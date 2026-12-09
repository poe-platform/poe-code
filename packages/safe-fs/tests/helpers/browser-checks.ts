import * as core from '../../src/core.js';
import { FsError as DirectFsError } from '../../src/contracts/errors.js';
import { createMemoryFuseFileSystem as directMemory } from '../../src/fs/memory/index.js';
import { platform, chargeScopedTransportCall, withScopedTransportBudget } from '../../src/platform/browser.js';

export async function runBrowserChecks(): Promise<string[]> {
  const checks: string[] = [];
  function check(name: string, condition: boolean): void {
    if (!condition) throw new Error(name);
    checks.push(name);
  }
  const bytes = (text: string) => new TextEncoder().encode(text);
  check('no Node globals', !['process', 'Buffer', 'require'].some(name => name in globalThis));
  check('one constructor graph', core.FsError === DirectFsError && core.createMemoryFuseFileSystem === directMemory);
  const error = new core.FsError('ENOENT', { path: '/missing' });
  check('explicit portable errno', Object.hasOwn(error, 'errno') && error.errno === undefined && error.code === 'ENOENT');
  check('strict error identity', core.toFsError(error) === error && !core.isFsError({ code: 'ENOENT' }));
  check('fixed policy operations', Object.isFrozen(platform));
  check('no exposed policy tables', Object.values(platform).every(value => !(value instanceof Map) && !(value instanceof WeakMap)));
  check('policy replacement refused', !Reflect.set(platform, 'errno', () => 0));

  const memory = core.createMemoryFuseFileSystem(), lower = core.createMemoryFuseFileSystem();
  const readonly = core.createReadOnlyFuseFileSystem(memory);
  const mounted = core.createMountFuseFileSystem([{ path: '/', core: lower, readOnly: false }, { path: '/readonly', core: readonly, readOnly: false }]);
  const overlay = core.createOverlayFuseFileSystem({ upper: memory, lower });
  let scoped: core.FuseFileSystem | undefined;
  try {
    const descriptor = await core.openFuseFile(memory, '/descriptor', { flag: 'wx' });
    try {
      await memory.write!(descriptor.ino, descriptor.fh, 0n, new Uint8Array(48).fill(11));
      await memory.write!(descriptor.ino, descriptor.fh, 48n, new Uint8Array(40).fill(22));
    } finally { await descriptor.release(); }
    const grown = await core.readFuseFile(memory, '/descriptor');
    check('descriptor growth preserves bytes without Node globals', grown.length === 88 && grown.every((value, index) => value === (index < 48 ? 11 : 22)));
    const partial = await core.openFuseFile(memory, '/partial', { flag: 'wx' });
    try {
      await memory.write!(partial.ino, partial.fh, 0n, Uint8Array.of(99, 1, 2, 3, 4, 88).subarray(1, 4));
      await memory.write!(partial.ino, partial.fh, 3n, Uint8Array.of(5, 6, 7).subarray(0, 2));
    } finally { await partial.release(); }
    check('partial writes preserve view bounds without Node globals', (await core.readFuseFile(memory, '/partial')).join(',') === '1,2,3,5,6');

    const budgetFailure = new Error('scoped operation limit');
    let charges = 0;
    scoped = core.scopeFuseFileSystem(memory, () => { if (++charges > 3) throw budgetFailure; }, new AbortController().signal);
    const entry = await scoped.lookup(scoped.root, bytes('partial'));
    const fh = await scoped.open(entry.ino);
    check('scoped browser stream bytes', (await scoped.read(entry.ino, fh, 0n, 1))[0] === 1);
    try { await scoped.getattr(entry.ino); throw new Error('expected scope budget failure'); }
    catch (failure) { check('scoped browser operations retain their budget', failure === budgetFailure && charges === 4); }
    await scoped.release(entry.ino, fh); await scoped.forget(entry.ino, 1);
    chargeScopedTransportCall();
    check('unscoped transport calls have no inherited budget', true);
    try { withScopedTransportBudget([], () => { throw new Error('unsupported callback ran'); }); }
    catch (failure) { check('foreign S3 transport frames are refused', failure instanceof core.FsError && failure.code === 'ENOTSUP'); }

    await core.linkFusePath(memory, '/descriptor', '/alias');
    const direct = await core.resolveFusePath(memory, '/descriptor'), alias = await core.resolveFusePath(mounted, '/readonly/alias');
    try {
      check('native authority survives readonly mounts', await core.compareFuseInodes(memory, direct.ino, mounted, alias.ino, {}) === true);
      try { await lower.getattr(direct.ino); throw new Error('foreign inode accepted'); }
      catch (failure) { check('foreign native authority is refused', failure instanceof core.FsError && failure.code === 'EBADF'); }
      const forged = { ...memory, async compareEntry() { throw new Error('obsolete callback invoked'); } };
      check('metadata and obsolete callbacks cannot grant native identity', await core.compareFuseInodes(forged, direct.ino, mounted, alias.ino, {}) === undefined);
      const controller = new AbortController(), reason = { cancelled: true };
      controller.abort(reason);
      try { await core.compareFuseInodes(memory, direct.ino, mounted, alias.ino, { signal: controller.signal }); throw new Error('cancelled comparison accepted'); }
      catch (failure) { check('cancellation reason identity', failure === reason); }
    } finally { await direct.forget(); await alias.forget(); }
    try { await core.writeFuseFile(mounted, '/readonly/alias', bytes('bad')); throw new Error('readonly write accepted'); }
    catch (failure) { check('readonly policy survives native mounts', failure instanceof core.FsError && failure.code === 'EROFS'); }
    await core.mkdirFusePath(lower, '/tree');
    await core.writeFuseFile(lower, '/tree/hidden', bytes('lower'));
    await core.removeFusePath(overlay, '/tree', { recursive: true });
    await core.mkdirFusePath(overlay, '/tree');
    check('overlay whiteouts and recreated directories never expose lower descendants', (await core.readFuseDirectory(overlay, '/tree')).length === 0);
  } finally {
    await scoped?.destroy(); await overlay.destroy(); await mounted.destroy(); await readonly.destroy(); await memory.destroy(); await lower.destroy();
  }
  return checks;
}
