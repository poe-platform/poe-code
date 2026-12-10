import type { FuseDirectoryHandle, FuseMutationOptions } from '@poe-code/safe-fs/contracts';
import { resolveFusePath, scopeFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseStat } from 'safe-bash-contracts';

/** SQLite's private filenames name anonymous backend files. No scratch pathname
 * is exposed to other callers; data and quota remain in the caller's storage. */
export async function createPrivateSqliteStorage(options: {
  fs: FuseFileSystem; directory: string; signal: AbortSignal; maxFiles: number;
}): Promise<{ directory: string; fs: FuseFileSystem; close(): Promise<void> }> {
  const { fs, signal, maxFiles } = options;
  signal.throwIfAborted();
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) throw new RangeError('Invalid SQLite private file count');
  if (!fs.createAnonymous || !fs.write || !fs.setattr) throw new FsError('ENOTSUP', { message: 'SQLite private storage requires anonymous native files' });
  const parent = await resolveFusePath(fs, options.directory, { signal });
  if (parent.attr.type !== 'directory' || parent.attr.anonymousFiles === false) {
    await parent.forget(); throw new FsError('ENOTSUP', { message: 'SQLite private storage requires anonymous native files' });
  }
  const leaf = `.sqlite-${crypto.randomUUID()}`, directory = '/' + leaf;
  const root = {} as FuseInode, dir = {} as FuseInode;
  type Node = { ino: FuseInode; refs: number; handles: number; linked: boolean };
  const nodes = new Map<FuseInode, Node>(), names = new Map<string, FuseInode>();
  const handles = new Map<FuseFileHandle, { ino: FuseInode; backing: FuseFileHandle; access: string }>();
  const directories = new Map<FuseDirectoryHandle, { ino: FuseInode; names: string[] }>();
  const lifetime = new AbortController();
  let queue = Promise.resolve(), closing: Promise<void> | undefined;
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation); queue = result.then(() => {}, () => {}); return result;
  };
  const name = (bytes: Uint8Array): string => {
    if (!bytes.length || bytes.includes(0) || bytes.includes(47)) throw new FsError('EINVAL');
    const value = bytes.join(',');
    if (value === '46' || value === '46,46') throw new FsError('EINVAL');
    return value;
  };
  const node = (ino: FuseInode): Node => { const value = nodes.get(ino); if (!value) throw new FsError('EBADF'); return value; };
  const handle = (ino: FuseInode, fh: FuseFileHandle, access?: 'read' | 'write') => {
    const value = handles.get(fh);
    if (!value || value.ino !== ino || access === 'read' && value.access === 'write' || access === 'write' && value.access === 'read') throw new FsError('EBADF');
    return value;
  };
  const retire = async (ino: FuseInode): Promise<void> => {
    const value = node(ino);
    if (!value.linked && !value.refs && !value.handles) { nodes.delete(ino); await fs.forget(value.ino, 1); }
  };
  const metadata = (): FuseStat => {
    const { revision: ignoredRevision, ...attr } = parent.attr;
    return { ...attr, size: 0n, mode: 0o700, nlink: 1n, treeRemoval: false, treeCleanup: false, anonymousFiles: false, atomicPublication: false, preserveIdentityPublication: false };
  };
  const guards = async (settings: FuseMutationOptions): Promise<void> => {
    for (const binding of settings.ancestors ?? []) {
      const key = name(binding.name);
      if (binding.parent === root ? key !== new TextEncoder().encode(leaf).join(',') || binding.ino !== dir : binding.parent !== dir || names.get(key) !== binding.ino) throw new FsError('EAGAIN');
    }
    for (const binding of settings.entries ?? []) {
      if (binding.parent !== dir) throw new FsError('EAGAIN');
      const ino = names.get(name(binding.name));
      if (binding.expected === null ? ino !== undefined : ino === undefined) throw new FsError('EAGAIN');
      if (binding.expected !== null) await fs.getattr(node(ino!).ino, undefined, { expected: binding.expected, ...(settings.signal ? { signal: settings.signal } : {}) });
    }
  };
  const core: FuseFileSystem = {
    root,
    async destroy() {},
    async lookup(ino, bytes) {
      const key = name(bytes);
      if (ino === root && key === new TextEncoder().encode(leaf).join(',')) return { ino: dir, attr: metadata() };
      if (ino !== root && ino !== dir) throw new FsError('ENOTDIR');
      const child = ino === dir ? names.get(key) : undefined;
      if (!child) throw new FsError('ENOENT');
      const value = node(child), attr = await fs.getattr(value.ino); value.refs++;
      return { ino: child, attr };
    },
    async forget(ino, count) {
      if (ino === root || ino === dir) return;
      const value = node(ino);
      if (!Number.isSafeInteger(count) || count < 1 || count > value.refs) throw new FsError('EINVAL');
      value.refs -= count; await retire(ino);
    },
    async access(ino, mask, settings) { if (ino !== root && ino !== dir) await fs.access(node(ino).ino, mask, settings); },
    async getattr(ino, fh, settings) {
      if (ino === root || ino === dir) {
        if (fh !== undefined) throw new FsError('EBADF');
        if (settings?.expected !== undefined) throw new FsError('ENOTSUP');
        return metadata();
      }
      return fs.getattr(node(ino).ino, fh === undefined ? undefined : handle(ino, fh).backing, settings);
    },
    async open(ino, settings) {
      if (settings?.ancestors?.length || settings?.entries?.length) throw new FsError('ENOTSUP');
      const value = node(ino), backing = await fs.open(value.ino, settings), fh = {} as FuseFileHandle;
      handles.set(fh, { ino, backing, access: settings?.access ?? 'read' }); value.handles++; return fh;
    },
    async fileInfo(ino, fh, settings) {
      if (!fs.fileInfo) throw new FsError('ENOTSUP');
      return fs.fileInfo(node(ino).ino, handle(ino, fh).backing, settings);
    },
    async read(ino, fh, offset, size, settings) { return fs.read(node(ino).ino, handle(ino, fh, 'read').backing, offset, size, settings); },
    async write(ino, fh, offset, bytes, settings) {
      if (settings?.ancestors?.length || settings?.entries?.length) throw new FsError('ENOTSUP');
      return fs.write!(node(ino).ino, handle(ino, fh, 'write').backing, offset, bytes, settings);
    },
    async setattr(ino, changes, fh, settings = {}) {
      await guards(settings);
      return fs.setattr!(node(ino).ino, changes, fh === undefined ? undefined : handle(ino, fh, 'write').backing,
        { ...(settings.signal ? { signal: settings.signal } : {}), ...(settings.expected !== undefined ? { expected: settings.expected } : {}) });
    },
    async flush(ino, fh, settings) { await fs.flush?.(node(ino).ino, handle(ino, fh).backing, settings); },
    async fsync(ino, fh, dataOnly, settings) { if (!fs.fsync) throw new FsError('ENOTSUP'); await fs.fsync(node(ino).ino, handle(ino, fh).backing, dataOnly, settings); },
    create(ino, bytes, settings) {
      const key = name(bytes);
      return serial(async () => {
        settings.signal?.throwIfAborted(); await guards(settings);
        if (settings.ownCleanup) throw new FsError('ENOTSUP');
        if (ino !== dir) throw new FsError('EACCES');
        let token = names.get(key), creation: 'created' | 'opened' | 'truncated' = 'created';
        if (settings.expected !== undefined && (settings.expected === null ? token !== undefined : token === undefined)) throw new FsError('EAGAIN');
        const controls = { ...(settings.signal ? { signal: settings.signal } : {}), ...(settings.expected != null ? { expected: settings.expected } : {}) };
        let backing: FuseFileHandle;
        if (token) {
          if (settings.expected != null) await fs.getattr(node(token).ino, undefined, controls);
          if (settings.flag.endsWith('x')) throw new FsError('EEXIST');
          creation = settings.flag === 'w' ? 'truncated' : 'opened';
          backing = await fs.open(node(token).ino, { access: settings.access ?? 'readwrite', ...(settings.signal ? { signal: settings.signal } : {}) });
          if (creation === 'truncated') try { await fs.setattr!(node(token).ino, { size: 0n }, backing, controls); }
          catch (error) { await fs.release(node(token).ino, backing, { discard: true }); throw error; }
        } else {
          if (names.size >= maxFiles) throw new FsError('EMFILE');
          const created = await fs.createAnonymous!(parent.ino, settings.mode ?? 0o600, { ...(settings.signal ? { signal: settings.signal } : {}) });
          token = {} as FuseInode; backing = created.fh;
          nodes.set(token, { ino: created.ino, refs: 0, handles: 0, linked: true }); names.set(key, token);
        }
        const value = node(token), fh = {} as FuseFileHandle;
        let attr: FuseStat;
        try { attr = await fs.getattr(value.ino, backing); } catch (error) { await fs.release(value.ino, backing, { discard: true }); throw error; }
        handles.set(fh, { ino: token, backing, access: settings.access ?? 'readwrite' }); value.handles++; value.refs++;
        return { ino: token, fh, creation, attr };
      });
    },
    unlink(ino, bytes, settings = {}) {
      const key = name(bytes);
      return serial(async () => {
        await guards(settings);
        if (ino !== dir) throw new FsError('EACCES');
        const token = names.get(key); if (!token) throw new FsError('ENOENT');
        const value = node(token);
        if (settings.expected !== undefined) await fs.getattr(value.ino, undefined, { expected: settings.expected, ...(settings.signal ? { signal: settings.signal } : {}) });
        names.delete(key); value.linked = false; await retire(token);
      });
    },
    async release(ino, fh, options) {
      const value = handle(ino, fh); handles.delete(fh); node(ino).handles--;
      try { await fs.release(node(ino).ino, value.backing, options); } finally { await retire(ino); }
    },
    async readlink() { throw new FsError('EINVAL'); },
    async opendir(ino) {
      if (ino !== root && ino !== dir) throw new FsError('ENOTDIR');
      const dh = {} as FuseDirectoryHandle; directories.set(dh, { ino, names: ino === root ? [new TextEncoder().encode(leaf).join(',')] : [...names.keys()] }); return dh;
    },
    async readdir(ino, dh, offset, maxEntries) {
      const value = directories.get(dh); if (!value || value.ino !== ino) throw new FsError('EBADF');
      if (offset < 0n || offset > BigInt(value.names.length) || !Number.isSafeInteger(maxEntries) || maxEntries < 0) throw new FsError('EINVAL');
      const start = Number(offset), selected = value.names.slice(start, start + maxEntries);
      return { entries: selected.map((key, index) => ({ name: Uint8Array.from(key.split(','), Number), type: ino === root ? 'directory' as const : 'file' as const, nextOffset: BigInt(start + index + 1) })), eof: maxEntries > 0 && start + selected.length === value.names.length };
    },
    async releasedir(ino, dh) { if (directories.get(dh)?.ino !== ino) throw new FsError('EBADF'); directories.delete(dh); },
  };
  const scoped = scopeFuseFileSystem(core, () => {}, AbortSignal.any([signal, lifetime.signal]));
  const destroy = scoped.destroy.bind(scoped);
  const close = (): Promise<void> => closing ??= (async () => {
    lifetime.abort(new FsError('EBADF'));
    const errors: unknown[] = [];
    try { await destroy(); } catch (error) { errors.push(error); }
    names.clear();
    for (const [ino, value] of nodes) { value.linked = false; try { await retire(ino); } catch (error) { errors.push(error); } }
    try { await parent.forget(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'SQLite private storage cleanup failed');
  })();
  scoped.destroy = close;
  return { directory, fs: scoped, close };
}
