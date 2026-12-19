import { writePythonStat } from './emscripten.js';

export interface PythonNativeSyscallOptions {
  readonly runtime: any;
  readonly dispatch: (request: { op: string; args: unknown[] }) => Promise<unknown>;
  readonly signal: AbortSignal;
  readonly cwd: string;
  readonly runtimeMount: string;
  readonly maxTransferBytes: number;
  readonly getUmask?: () => number;
  readonly original?: (name: string, args: readonly (number | bigint)[]) => number;
}

const errno: Record<string, number> = {
  EACCES: 2, EAGAIN: 6, EBADF: 8, EBUSY: 10, ECANCELED: 11, EEXIST: 20, EFBIG: 22,
  EINTR: 27, EINVAL: 28, EIO: 29, EISDIR: 31, ELOOP: 32, EMFILE: 33,
  ENAMETOOLONG: 37, ENFILE: 41, ENODEV: 43, ENOENT: 44, ENOMEM: 48, ENOSPC: 51,
  ENOSYS: 52, ENOTSUP: 138, EOPNOTSUPP: 138, ENOTDIR: 54, ENOTEMPTY: 55, ENOTTY: 59,
  EOVERFLOW: 61, EPERM: 63, EPIPE: 64, ERANGE: 68, EROFS: 69, ESPIPE: 70,
  ETIMEDOUT: 73, EXDEV: 75,
};

interface NativeDescriptor {
  readonly handle: number;
  readonly path: string;
  readonly flags: number;
  readonly capabilities: Record<string, boolean>;
  readonly seekable: boolean;
  readonly directory?: boolean;
  position: number;
  references: number;
}

export function createPythonNativeSyscalls(options: PythonNativeSyscallOptions): {
  invoke(name: string, args: readonly (number | bigint)[]): Promise<number>;
  metadata(path: string | number, follow: boolean): Promise<Record<string, any>>;
  close(): Promise<void>;
} {
  const { runtime, signal, maxTransferBytes, runtimeMount } = options;
  if (maxTransferBytes !== Infinity && (!Number.isSafeInteger(maxTransferBytes) || maxTransferBytes < 1)) throw new RangeError('Invalid native transfer limit');
  const descriptors = new Map<number, NativeDescriptor>();
  const closeOnExec = new Set<number>();
  const standardDescriptors = new Map([[0, 0], [1, 1], [2, 2]]);
  let cwd = options.cwd;
  let locksUsed = false;
  let closing: Promise<void> | undefined;
  let pending: Promise<unknown> | undefined;
  const fail = (code: string): never => { throw { code }; };
  const heap = (): Uint8Array => runtime.HEAPU8;
  const view = (): DataView => new DataView(heap().buffer, heap().byteOffset, heap().byteLength);
  const range = (pointer: number, length: number): void => {
    if (!Number.isSafeInteger(pointer) || !Number.isSafeInteger(length) || pointer < 0 || length < 0 || pointer + length > heap().byteLength) fail('EINVAL');
  };
  const text = (pointer: number): string => {
    range(pointer, 1);
    const end = heap().indexOf(0, pointer);
    if (end < 0) fail('EINVAL');
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(heap().subarray(pointer, end)); }
    catch { return fail('EINVAL'); }
  };
  const integer = (value: number | bigint): number => {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) fail('EOVERFLOW');
    return number;
  };
  const descriptor = (fd: number): NativeDescriptor => descriptors.get(fd) ?? fail('EBADF');
  const pathAt = (fd: number, pointer: number, allowEmpty = false): string => {
    const path = text(pointer);
    if (!path && !allowEmpty) fail('ENOENT');
    if (path.startsWith('/')) return path;
    const base = fd === -100 ? cwd : descriptor(fd).path;
    if (fd !== -100 && path) fail(descriptor(fd).directory ? 'ENOTSUP' : 'ENOTDIR');
    return path ? base + '/' + path : base;
  };
  const privatePath = (path: string): boolean => {
    const parts: string[] = [];
    for (const part of path.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const normalized = '/' + parts.join('/');
    const privateNamespace = normalized === runtimeMount || normalized.startsWith(runtimeMount + '/');
    if ((path === runtimeMount || path.startsWith(runtimeMount + '/')) && !privateNamespace) fail('EACCES');
    return privateNamespace;
  };
  const request = async (op: string, ...args: unknown[]): Promise<any> => {
    signal.throwIfAborted();
    const result = await options.dispatch({ op, args });
    signal.throwIfAborted();
    return result;
  };
  const original = (name: string, args: readonly (number | bigint)[]): number => options.original?.(name, args) ?? fail('ENOSYS');
  const privateDescriptor = (fd: number): boolean => {
    const stream = runtime.FS.getStream?.(fd);
    return !descriptors.has(fd) && !standardDescriptors.has(fd) && typeof stream?.path === 'string' && privatePath(stream.path);
  };
  const allocate = (entry: NativeDescriptor, fd = -1): number => {
    const refuse = () => fail('ENOTSUP');
    const stream = runtime.FS.createStream({ path: entry.path, flags: entry.flags,
      seekable: entry.seekable, position: entry.position,
      node: { mode: entry.directory ? 0o40000 : 0o100000 }, stream_ops: { read: refuse, write: refuse, close: refuse } }, fd);
    descriptors.set(stream.fd, entry);
    return stream.fd;
  };
  const closeDescriptor = async (fd: number): Promise<number> => {
    if (standardDescriptors.has(fd)) {
      const status = options.original?.('fd_close', [fd]) ?? 0;
      if (status !== 0) return status;
      standardDescriptors.delete(fd);
      closeOnExec.delete(fd);
      runtime.FS.closeStream(fd);
      return 0;
    }
    const entry = descriptor(fd);
    descriptors.delete(fd);
    closeOnExec.delete(fd);
    runtime.FS.closeStream(fd);
    if (--entry.references === 0) await options.dispatch({ op: 'close', args: [entry.handle] });
    else if (locksUsed && !entry.directory) await options.dispatch({ op: 'releaseLocks', args: [entry.handle] });
    return 0;
  };
  const duplicate = (fd: number, minimum: number): number => {
    const standard = standardDescriptors.get(fd);
    const entry = standard === undefined ? descriptor(fd) : undefined;
    if (minimum < 0 || minimum > runtime.FS.MAX_OPEN_FDS) fail('EINVAL');
    let target = minimum;
    while (target <= runtime.FS.MAX_OPEN_FDS && runtime.FS.getStream(target)) target++;
    if (target > runtime.FS.MAX_OPEN_FDS) fail('EMFILE');
    if (entry) {
      allocate(entry, target);
      entry.references++;
    } else {
      runtime.FS.createStream(runtime.FS.getStream(fd), target);
      standardDescriptors.set(target, standard!);
    }
    return target;
  };
  const project = (value: Record<string, any>): Record<string, any> => {
    const type = value.type === 'directory' ? 0o40000 : value.type === 'symlink' ? 0o120000 : value.type === 'character' ? 0o20000 : 0o100000;
    return { ...value, mode: value.mode | type, rdev: value.type === 'character' ? value.rdev : 0,
      blksize: value.ioBlockSize ?? value.preferredIoBlockSize,
      blocks: value.allocatedBytes === undefined ? undefined : Math.ceil(value.allocatedBytes / 512) };
  };
  const stat = (pointer: number, value: Record<string, any>): number => {
    try {
      return writePythonStat(heap(), pointer, project(value));
    } catch { return fail('EOVERFLOW'); }
  };
  const transfer = async (name: string, args: readonly (number | bigint)[]): Promise<number> => {
    const [fd, vectors, count] = args.map(integer) as [number, number, number];
    const positioned = name === 'fd_pread' || name === 'fd_pwrite';
    const output = integer(args[positioned ? 4 : 3]!);
    const writing = name === 'fd_write' || name === 'fd_pwrite';
    let position = positioned ? integer(args[3]!) : null;
    range(vectors, count * 8);
    range(output, 4);
    if (position !== null && position < 0) fail('EINVAL');
    const standard = standardDescriptors.get(fd);
    const entry = standard === undefined ? descriptor(fd) : undefined;
    if (entry?.directory) fail('EISDIR');
    if (!entry && (positioned || (writing ? standard === 0 : standard !== 0))) fail('EBADF');
    if (entry && (entry.flags & 3) === (writing ? 0 : 1)) fail('EBADF');
    if (entry && !positioned && (entry.capabilities.seekable && (!writing || !(entry.flags & 1024)))) position = entry.position;
    let total = 0;
    for (let index = 0; index < count; index++) {
      const pointer = view().getUint32(vectors + index * 8, true);
      const length = view().getUint32(vectors + index * 8 + 4, true);
      range(pointer, length);
      let offset = 0;
      while (offset < length) {
        const size = Math.min(length - offset, maxTransferBytes);
        let transferred: number;
        try {
          if (writing) {
            const bytes = Uint8Array.from(heap().subarray(pointer + offset, pointer + offset + size));
            transferred = entry ? await request('write', entry.handle, bytes, position)
              : (await request(standard === 1 ? 'stdout' : 'stderr', Array.from(bytes)), size);
          } else {
            const bytes = entry ? await request('read', entry.handle, size, position) : await request('stdin', size);
            if (!(bytes instanceof Uint8Array) && !Array.isArray(bytes) || bytes.length > size) fail('EIO');
            heap().set(bytes, pointer + offset);
            transferred = bytes.length;
          }
          if (!Number.isSafeInteger(transferred) || transferred < 0 || transferred > size) fail('EIO');
        } catch (error) {
          if (!total) throw error;
          view().setUint32(output, total, true);
          return 0;
        }
        total += transferred;
        offset += transferred;
        if (position !== null) position += transferred;
        if (entry && !positioned) entry.position = writing && entry.flags & 1024
          ? await request('position', entry.handle) : entry.position + transferred;
        if (transferred < size || !writing && !entry?.seekable) {
          view().setUint32(output, total, true);
          return 0;
        }
      }
    }
    view().setUint32(output, total, true);
    return 0;
  };
  const execute = async (name: string, args: readonly (number | bigint)[]): Promise<number> => {
    signal.throwIfAborted();
    const first = integer(args[0] ?? 0);
    const second = integer(args[1] ?? 0);
    const third = integer(args[2] ?? 0);
    const fourth = integer(args[3] ?? 0);
    if (name.startsWith('fd_') && privateDescriptor(first)) {
      if (name === 'fd_write' || name === 'fd_pwrite') fail('EROFS');
      return original(name, args);
    }
    switch (name) {
      case '_mmap_js': {
        const offset = integer(args[4]!);
        const allocated = integer(args[5]!);
        const address = integer(args[6]!);
        if (first < 1 || offset < 0) fail('EINVAL');
        if (!Number.isSafeInteger(offset + first)) fail('EOVERFLOW');
        range(allocated, 4); range(address, 4);
        if (privateDescriptor(fourth)) {
          if (second & 2 && !(third & 2)) fail('EROFS');
          return original(name, args);
        }
        if (standardDescriptors.has(fourth)) fail('ENODEV');
        const entry = descriptor(fourth);
        if ((entry.flags & 3) === 1 || second & 2 && !(third & 2) && (entry.flags & 3) !== 2) fail('EACCES');
        if (!entry.seekable || (await request('fstat', entry.handle)).type !== 'file') fail('ENODEV');
        const pointer = runtime.mmapAlloc(first);
        if (!pointer) fail('ENOMEM');
        try {
          range(pointer, first);
          let position = 0;
          while (position < first) {
            const length = Math.min(first - position, maxTransferBytes);
            const bytes = await request('read', entry.handle, length, offset + position);
            if (!(bytes instanceof Uint8Array) && !Array.isArray(bytes) || bytes.length > length) fail('EIO');
            if (!bytes.length) break;
            heap().set(bytes, pointer + position);
            position += bytes.length;
          }
          view().setUint32(allocated, 1, true);
          view().setUint32(address, pointer, true);
          return 0;
        } catch (error) { runtime._free(pointer); throw error; }
      }
      case '_msync_js': case '_munmap_js': {
        const fd = integer(args[4]!);
        const offset = integer(args[5]!);
        range(first, second);
        if (offset < 0) fail('EINVAL');
        if (!Number.isSafeInteger(offset + second)) fail('EOVERFLOW');
        if (!(third & 2) || fourth & 2) return 0;
        if (privateDescriptor(fd)) fail('EROFS');
        const entry = descriptor(fd);
        if ((entry.flags & 3) !== 2) fail('EACCES');
        let position = 0;
        while (position < second) {
          const length = Math.min(second - position, maxTransferBytes);
          const bytes = Uint8Array.from(heap().subarray(first + position, first + position + length));
          const written = await request('write', entry.handle, bytes, offset + position);
          if (!Number.isSafeInteger(written) || written < 1 || written > length) fail('EIO');
          position += written;
        }
        return 0;
      }
      case '__syscall_openat': {
        const path = pathAt(first, second);
        if (privatePath(path)) {
          if ((third & 3) !== 0 || (third & (64 | 512))) fail('EROFS');
          return original(name, args);
        }
        if ((third & 65536) && !(third & 0x400000)) {
          if (third & ~(65536 | 524288 | 32768)) fail('ENOTSUP');
          const handle = await options.dispatch({op:'directoryOpen',args:[path]}) as number;
          try {
            signal.throwIfAborted();
            const fd = allocate({handle,path,flags:third,capabilities:{},seekable:false,directory:true,position:0,references:1});
            if (third & 524288) closeOnExec.add(fd);
            return fd;
          } catch (error) {
            await options.dispatch({op:'close',args:[handle]}).catch(() => {});
            throw error;
          }
        }
        if (fourth) range(fourth, 4);
        const mode = (fourth ? view().getUint32(fourth, true) : 0o666) & ~(options.getUmask?.() ?? 0);
        const handle = await options.dispatch({op:'open', args:[path, third, mode]}) as number;
        try {
          signal.throwIfAborted();
          const capabilities = await request('fileInfo', handle);
          if ((third & 1024) && capabilities.appendPosition !== true) fail('ENOTSUP');
          const seekable = capabilities.seekable === true;
          const fd = allocate({handle, path, flags: third, capabilities, seekable, position: 0, references: 1});
          if (third & 524288) closeOnExec.add(fd);
          return fd;
        } catch (error) {
          await options.dispatch({op:'close', args:[handle]}).catch(() => {});
          throw error;
        }
      }
      case 'fd_read': case 'fd_pread': case 'fd_write': case 'fd_pwrite': return transfer(name, args);
      case 'fd_close':
        return closeDescriptor(first);
      case 'fd_seek': {
        if (first < 0) fail('EBADF');
        if (standardDescriptors.has(first)) fail('ESPIPE');
        const entry = descriptor(first);
        if (entry.directory) {
          if (second !== 0 || third !== 0) fail('ENOTSUP');
          range(fourth,8);
          await request('directoryRewind',entry.handle);
          entry.position = 0;
          view().setBigInt64(fourth,0n,true);
          return 0;
        }
        if (!entry.seekable) fail('ESPIPE');
        if (third < 0 || third > 2) fail('EINVAL');
        const position = second + (third === 0 ? 0 : third === 1 ? entry.position : (await request('fstat', entry.handle)).size);
        if (!Number.isSafeInteger(position) || position < 0) fail('EINVAL');
        range(fourth, 8);
        entry.position = position;
        view().setBigInt64(fourth, BigInt(position), true);
        return 0;
      }
      case 'fd_sync': case '__syscall_fdatasync':
        await request('sync', descriptor(first).handle, name === '__syscall_fdatasync'); return 0;
      case '__syscall_fstat64':
        if (first < 0) fail('EBADF');
        if (standardDescriptors.has(first) || privateDescriptor(first)) return original(name, args);
        return stat(second, await request('fstat', descriptor(first).handle));
      case '__syscall_stat64': case '__syscall_lstat64': {
        const path = pathAt(-100, first);
        if (privatePath(path)) return original(name, args);
        return stat(second, await request(name === '__syscall_stat64' ? 'stat' : 'lstat', path));
      }
      case '__syscall_newfstatat': {
        if (fourth & ~(256 | 4096)) fail('EINVAL');
        const path = pathAt(first, second, Boolean(fourth & 4096));
        if (privatePath(path)) return original(name, args);
        return stat(third, await request(fourth & 256 ? 'lstat' : 'stat', path));
      }
      case '__syscall_getcwd': {
        const bytes = new TextEncoder().encode(cwd + '\0');
        if (!second) fail('EINVAL');
        if (bytes.length > second) fail('ERANGE');
        range(first, bytes.length); heap().set(bytes, first); return bytes.length;
      }
      case '__syscall_chdir': {
        const path = pathAt(-100, first);
        if (privatePath(path)) fail('ENOTSUP');
        const resolved = await request('realpath', path);
        if ((await request('stat', resolved)).type !== 'directory') fail('ENOTDIR');
        cwd = resolved;
        runtime.FS.currentPath = cwd;
        return 0;
      }
      case '__syscall_ioctl':
        if (first < 0) fail('EBADF');
        if (!standardDescriptors.has(first) && !privateDescriptor(first)) descriptor(first);
        return fail('ENOTTY');
      case '__syscall_fcntl64': {
        if (first < 0) fail('EBADF');
        if (privateDescriptor(first)) return original(name, args);
        const entry = standardDescriptors.has(first) ? undefined : descriptor(first);
        if (second === 0 || second === 1030) {
          range(third, 4);
          const fd = duplicate(first, view().getInt32(third, true));
          if (second === 1030) closeOnExec.add(fd);
          return fd;
        }
        if (second === 1) return closeOnExec.has(first) ? 1 : 0;
        if (second === 2) {
          range(third, 4);
          if (view().getInt32(third, true) & 1) closeOnExec.add(first);
          else closeOnExec.delete(first);
          return 0;
        }
        if (second === 3) return entry?.flags ?? runtime.FS.getStream(first).flags;
        if (second === 12 || second === 13) {
          if (!entry || entry.directory) return fail('EBADF');
          range(third, 4);
          const pointer = view().getUint32(third, true);
          range(pointer, 32);
          const type = view().getInt16(pointer, true);
          const whence = view().getInt16(pointer + 2, true);
          if (![0, 1, 2].includes(type) || whence < 0 || whence > 2 || second === 12 && type === 2) fail('EINVAL');
          const offset = integer(view().getBigInt64(pointer + 8, true));
          const length = integer(view().getBigInt64(pointer + 16, true));
          const base = whence === 0 ? 0 : whence === 1 ? entry.position : (await request('fstat', entry.handle)).size;
          let start = integer(base + offset);
          const end = length === 0 ? null : length > 0 ? integer(start + length) : start;
          if (length < 0) start = integer(start + length);
          if (start < 0) fail('EINVAL');
          const conflict = await request(second === 12 ? 'getlk' : 'setlk', entry.handle, type, start, end);
          if (second === 13 && type !== 2) locksUsed = true;
          if (second === 12) {
            view().setInt16(pointer, conflict === null ? 2 : conflict.type, true);
            if (conflict !== null) {
              view().setInt16(pointer + 2, 0, true);
              view().setBigInt64(pointer + 8, BigInt(conflict.start), true);
              view().setBigInt64(pointer + 16, conflict.end === null ? 0n : BigInt(conflict.end - conflict.start), true);
              // The provider owner is opaque; no host process identifier crosses the boundary.
              view().setInt32(pointer + 24, -1, true);
            }
          }
          return 0;
        }
        return fail('ENOTSUP');
      }
      case '__syscall_dup': {
        if (privateDescriptor(first)) return original(name, args);
        return duplicate(first, 0);
      }
      case '__syscall_dup3': {
        if (first === second || third & ~524288) fail('EINVAL');
        if (second < 0 || second >= runtime.FS.MAX_OPEN_FDS) fail('EBADF');
        if (privateDescriptor(first)) fail('ENOTSUP');
        const standard = standardDescriptors.get(first);
        const entry = standard === undefined ? descriptor(first) : undefined;
        const stream = runtime.FS.getStream(first);
        if (runtime.FS.getStream(second)) {
          if (!descriptors.has(second) && !standardDescriptors.has(second)) fail('ENOTSUP');
          const status = await closeDescriptor(second);
          if (status !== 0) return -status;
        }
        signal.throwIfAborted();
        if (entry) {
          allocate(entry, second);
          entry.references++;
        } else {
          runtime.FS.createStream(stream, second);
          standardDescriptors.set(second, standard!);
        }
        if (third & 524288) closeOnExec.add(second);
        else closeOnExec.delete(second);
        return second;
      }
      case '__syscall_ftruncate64':
        await request('ftruncate', descriptor(first).handle, second); return 0;
      case '__syscall_getdents64': {
        if (privateDescriptor(first)) return original(name, args);
        const entry = descriptor(first);
        if (!entry.directory) fail('ENOTDIR');
        // Pinned wasm32 musl struct dirent: two u64s, u16 size, u8 type, char[256].
        if (third < 280) fail('EINVAL');
        range(second,third);
        let written = 0;
        while (written + 280 <= third) {
          const listed = await request('directoryNext',entry.handle);
          if (listed === null) break;
          const name = listed?.name;
          if (typeof name !== 'string') fail('EIO');
          const bytes = new TextEncoder().encode(name);
          if (bytes.length > 255) fail('ENAMETOOLONG');
          let info;
          try { info = await request('directoryLookup',entry.handle,name); }
          catch (error) { if ((error as {code?:string})?.code === 'ENOENT') continue; throw error; }
          if (!Number.isSafeInteger(info.ino) || info.ino < 1 || !Number.isSafeInteger(entry.position + 280)) fail('EOVERFLOW');
          const pointer = second + written;
          heap().fill(0,pointer,pointer + 280);
          view().setBigUint64(pointer,BigInt(info.ino),true);
          view().setBigInt64(pointer + 8,BigInt(entry.position + 280),true);
          view().setUint16(pointer + 16,280,true);
          heap()[pointer + 18] = info.type === 'directory' ? 4 : info.type === 'symlink' ? 10 : info.type === 'file' ? 8 : info.type === 'character' ? 2 : info.type === 'fifo' ? 1 : info.type === 'socket' ? 12 : 0;
          heap().set(bytes,pointer + 19);
          entry.position += 280;
          written += 280;
        }
        return written;
      }
      case '__syscall_faccessat': {
        if (fourth !== 0) fail('ENOTSUP');
        const path = pathAt(first, second);
        if (privatePath(path)) return third & 2 ? fail('EROFS') : original(name, args);
        await request('access', path, third); return 0;
      }
      case '__syscall_mkdirat': case '__syscall_unlinkat': {
        const path = pathAt(first, second);
        if (privatePath(path)) fail('EROFS');
        if (name === '__syscall_mkdirat') await request('mkdir', path, {mode:third & 0o7777 & ~(options.getUmask?.() ?? 0),exactMode:true});
        else {
          if (third !== 0 && third !== 512) fail('EINVAL');
          await request(third === 512 ? 'rmdir' : 'rm', path);
        }
        return 0;
      }
      case '__syscall_rmdir': case '__syscall_chmod': case '__syscall_truncate64': {
        const path = pathAt(-100, first);
        if (privatePath(path)) fail('EROFS');
        if (name === '__syscall_rmdir') await request('rmdir', path);
        else await request(name === '__syscall_chmod' ? 'chmod' : 'truncate', path, second);
        return 0;
      }
      case '__syscall_utimensat': {
        if (fourth !== 0) fail('ENOTSUP');
        const path = pathAt(first, second);
        if (privatePath(path)) fail('EROFS');
        if (third) range(third, 32);
        const now = Date.now();
        const timestamp = (offset: number): number | null => {
          if (!third) return now;
          const nanos = view().getInt32(third + offset + 8, true);
          if (nanos === 1073741823) return now;
          if (nanos === 1073741822) return null;
          if (nanos < 0 || nanos >= 1000000000) fail('EINVAL');
          const value = integer(view().getBigInt64(third + offset, true)) * 1000 + nanos / 1000000;
          if (Math.abs(value) > Number.MAX_SAFE_INTEGER) fail('EOVERFLOW');
          return value;
        };
        const atime = timestamp(0), mtime = timestamp(16);
        if (atime === null && mtime === null) return 0;
        const previous = atime === null || mtime === null ? await request('stat', path) : undefined;
        await request('utimes', path, atime ?? previous.atimeMs, mtime ?? previous.mtimeMs);
        return 0;
      }
      case '__syscall_renameat': {
        const source = pathAt(first, second);
        const destination = pathAt(third, fourth);
        if (privatePath(source) || privatePath(destination)) fail('EROFS');
        await request('rename', source, destination); return 0;
      }
      case '__syscall_symlinkat': {
        const destination = pathAt(second, third);
        if (privatePath(destination)) fail('EROFS');
        await request('symlink', text(first), destination); return 0;
      }
      case '__syscall_readlinkat': {
        const path = pathAt(first, second);
        if (privatePath(path)) return original(name, args);
        if (fourth < 1) fail('EINVAL');
        range(third, fourth);
        const bytes = new TextEncoder().encode(await request('readlink', path)).subarray(0, fourth);
        heap().set(bytes, third); return bytes.length;
      }
      default: return fail('ENOSYS');
    }
  };
  return {
    async metadata(path, follow) {
      if (closing || pending) fail('EBUSY');
      const operation = (async () => {
        signal.throwIfAborted();
        if (path === '') fail('ENOENT');
        if (typeof path === 'number' && path < 0) fail('EBADF');
        if (typeof path === 'number' && (standardDescriptors.has(path) || privateDescriptor(path)) || typeof path === 'string' && privatePath(path.startsWith('/') ? path : cwd + '/' + path)) {
          const value = typeof path === 'number' ? runtime.FS.fstat(path) : follow ? runtime.FS.stat(path) : runtime.FS.lstat(path);
          return {...value, atimeMs:value.atime.getTime(), mtimeMs:value.mtime.getTime(), ctimeMs:value.ctime.getTime()};
        }
        const value = typeof path === 'number' ? await request('fstat', descriptor(path).handle)
          : await request(follow ? 'stat' : 'lstat', path.startsWith('/') ? path : cwd + '/' + path);
        return project(value);
      })();
      pending = operation;
      try { return await operation; }
      finally { pending = undefined; }
    },
    invoke(name, args) {
      if (closing || pending) return Promise.resolve((name.startsWith('fd_') ? 1 : -1) * errno.EBUSY!);
      const operation = execute(name, args).catch(error => {
        const code = signal.aborted ? errno.ECANCELED! : errno[(error as {code?: string})?.code ?? ''] ?? errno.EIO!;
        return (name.startsWith('fd_') ? 1 : -1) * code;
      });
      pending = operation;
      void operation.then(() => { pending = undefined; });
      return operation;
    },
    close() {
      closing ??= (async () => {
        await pending?.catch(() => {});
        const failures: unknown[] = [];
        for (const fd of [...descriptors.keys(), ...[...standardDescriptors.keys()].filter(fd => fd > 2)]) {
          try {
            const status = await closeDescriptor(fd);
            if (status !== 0) failures.push(status);
          } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'Native Python descriptor cleanup failed');
      })();
      return closing;
    },
  };
}
