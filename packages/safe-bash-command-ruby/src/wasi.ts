import { Directory, Fd, OpenDirectory, OpenFile, WASI, PreopenDirectory, type Inode, wasi } from '@bjorn3/browser_wasi_shim';

/** Structured-clone RPC keeps native byte arrays and bigint metadata intact. */
export type RubyCall = (operation: string, ...args: any[]) => any;
const fileTypes: Record<string, number> = { file: 4, directory: 3, symlink: 7 };
const errors: Record<string, number> = {
  EACCES: 2, EAGAIN: 6, EBADF: 8, EBUSY: 10, ECANCELED: 11, EEXIST: 20,
  EFBIG: 22, EINTR: 27, EINVAL: 28, EIO: 29, EISDIR: 31, ELOOP: 32,
  EMFILE: 33, ENAMETOOLONG: 37, ENOENT: 44, ENOMEM: 48, ENOSPC: 51,
  ENOSYS: 52, ENOTDIR: 54, ENOTEMPTY: 55, ENOTSUP: 58, EOPNOTSUPP: 58,
  EOVERFLOW: 61, EPERM: 63, EPIPE: 64, EROFS: 69, ESPIPE: 70, EXDEV: 75,
};

// The pinned shim writes timestamps at unaligned offsets and corrupts st_size.
class RubyFileStat extends wasi.Filestat {
  override write_bytes(view: DataView, pointer: number): void {
    view.setBigUint64(pointer, this.dev, true);
    view.setBigUint64(pointer + 8, this.ino, true);
    view.setUint8(pointer + 16, this.filetype);
    view.setBigUint64(pointer + 24, this.nlink, true);
    view.setBigUint64(pointer + 32, this.size, true);
    view.setBigUint64(pointer + 40, this.atim, true);
    view.setBigUint64(pointer + 48, this.mtim, true);
    view.setBigUint64(pointer + 56, this.ctim, true);
  }
}

function stat(entry: any): wasi.Filestat {
  const value = new RubyFileStat(entry.ino, fileTypes[entry.attr.type] ?? 0, entry.attr.size);
  value.dev = entry.dev;
  value.nlink = entry.attr.nlink ?? 1n;
  value.atim = entry.attr.atimeNs ?? 0n;
  value.mtim = entry.attr.mtimeNs ?? 0n;
  value.ctim = entry.attr.ctimeNs ?? 0n;
  return value;
}

function timestamps(atim: bigint, mtim: bigint, flags: number) {
  if ((flags & ~15) || (flags & 3) === 3 || (flags & 12) === 12) {
    throw Object.assign(new Error('Invalid timestamp flags'), { code: 'EINVAL' });
  }
  const now = BigInt(Date.now()) * 1000000n;
  return {
    ...(flags & 3 ? { atimeNs: flags & 2 ? now : BigInt.asUintN(64, atim) } : {}),
    ...(flags & 12 ? { mtimeNs: flags & 8 ? now : BigInt.asUintN(64, mtim) } : {}),
  };
}

class HostFile extends Fd {
  position = 0n;
  constructor(readonly call: RubyCall, readonly handle: number, public flags: number) { super(); }
  fd_close() { this.call('close', this.handle); return 0; }
  fd_fdstat_get() { return { ret: 0, fdstat: new wasi.Fdstat(4, this.flags) }; }
  fd_fdstat_set_flags(flags: number) {
    if (flags & ~31) return wasi.ERRNO_INVAL;
    if ((flags ^ this.flags) & wasi.FDFLAGS_APPEND) this.call('setAppend', this.handle, Boolean(flags & wasi.FDFLAGS_APPEND));
    this.flags = flags;
    return 0;
  }
  fd_filestat_get() { return { ret: 0, filestat: stat(this.call('fstat', this.handle)) }; }
  fd_filestat_set_times(atim: bigint, mtim: bigint, flags: number) { this.call('setTimes', this.handle, timestamps(atim, mtim, flags), true); return 0; }
  fd_filestat_set_size(size: bigint) { this.call('ftruncate', this.handle, this.offset(size)); return 0; }
  fd_sync() { this.call('sync', this.handle, false); return 0; }
  fd_tell() { return { ret: 0, offset: this.position }; }
  offset(value: bigint): number {
    if (value < 0n) throw Object.assign(new Error('Negative file offset'), { code: 'EINVAL' });
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(new Error('Invalid file offset'), { code: 'EOVERFLOW' });
    return Number(value);
  }
  fd_seek(offset: bigint, whence: number) {
    const base = whence === 0 ? 0n : whence === 1 ? this.position : whence === 2 ? this.call('fstat', this.handle).attr.size : undefined;
    if (base === undefined) return { ret: wasi.ERRNO_INVAL, offset: this.position };
    this.offset(base + offset);
    this.position = base + offset;
    return { ret: 0, offset: this.position };
  }
  fd_pread(size: number, offset: bigint) {
    const position = this.offset(offset);
    if (this.flags & wasi.FDFLAGS_RSYNC) this.call('sync', this.handle, Boolean(this.flags & wasi.FDFLAGS_DSYNC) && !(this.flags & wasi.FDFLAGS_SYNC));
    return { ret: 0, data: this.call('read', this.handle, Math.min(size, 65536), position) as Uint8Array };
  }
  fd_read(size: number) {
    const result = this.fd_pread(size, this.position);
    this.position += BigInt(result.data.length);
    return result;
  }
  fd_pwrite(data: Uint8Array, offset: bigint) {
    const position = this.offset(offset);
    const nwritten: number = this.call('write', this.handle, data.subarray(0, 65536), this.flags & wasi.FDFLAGS_APPEND ? null : position);
    if (this.flags & (wasi.FDFLAGS_SYNC | wasi.FDFLAGS_DSYNC)) this.call('sync', this.handle, !(this.flags & wasi.FDFLAGS_SYNC));
    return { ret: 0, nwritten };
  }
  fd_write(data: Uint8Array) {
    const result = this.fd_pwrite(data, this.position);
    this.position = this.flags & wasi.FDFLAGS_APPEND ? BigInt(this.call('position', this.handle)) : this.position + BigInt(result.nwritten);
    return result;
  }
}

class HostDirectory extends Fd {
  cookie = 0n;
  previous: wasi.Dirent | null = null;
  handle: number | undefined;
  constructor(readonly call: RubyCall, readonly path: string, readonly preopen = false) { super(); }
  resolve(path: string) {
    if (path.startsWith('/')) return path;
    return this.handle === undefined ? this.path + (this.path.endsWith('/') ? '' : '/') + path : { directory: this.handle, path };
  }
  fd_prestat_get() { return { ret: this.preopen ? 0 : wasi.ERRNO_BADF, prestat: this.preopen ? wasi.Prestat.dir(this.path) : null }; }
  fd_fdstat_get() {
    const fdstat = new wasi.Fdstat(3, 0);
    fdstat.fs_rights_base = fdstat.fs_rights_inherited = (1n << 28n) - 1n;
    return { ret: 0, fdstat };
  }
  fd_filestat_get() { return { ret: 0, filestat: stat(this.handle === undefined ? this.call('stat', this.path) : this.call('fstat', this.handle)) }; }
  fd_filestat_set_times(atim: bigint, mtim: bigint, flags: number) { this.call('setTimes', this.handle ?? this.path, timestamps(atim, mtim, flags), true); return 0; }
  fd_close() { if (this.handle !== undefined) this.call('close', this.handle); this.handle = undefined; return 0; }
  fd_readdir_single(cookie: bigint) {
    if (cookie < 0n) return { ret: wasi.ERRNO_INVAL, dirent: null };
    this.handle ??= this.call('directoryOpen', this.path);
    if (this.previous && cookie === this.cookie - 1n) return { ret: 0, dirent: this.previous };
    if (cookie < this.cookie) { this.call('directoryRewind', this.handle); this.cookie = 0n; this.previous = null; }
    while (this.cookie < cookie) {
      if (!this.call('directoryNext', this.handle)) return { ret: 0, dirent: null };
      this.cookie++;
      this.previous = null;
    }
    const entry = this.call('directoryNext', this.handle);
    this.previous = entry ? new wasi.Dirent(++this.cookie, 0n, entry.name, fileTypes[entry.type] ?? 0) : null;
    return { ret: 0, dirent: this.previous };
  }
  path_filestat_get(flags: number, path: string) { return { ret: 0, filestat: stat(this.call(flags & 1 ? 'stat' : 'lstat', this.resolve(path))) }; }
  path_filestat_set_times(flags: number, path: string, atim: bigint, mtim: bigint, fstFlags: number) {
    if (flags & ~1) return wasi.ERRNO_INVAL;
    this.call('setTimes', this.resolve(path), timestamps(atim, mtim, fstFlags), Boolean(flags & 1));
    return 0;
  }
  path_create_directory(path: string) { this.call('mkdir', this.resolve(path)); return 0; }
  path_remove_directory(path: string) { this.call('rmdir', this.resolve(path)); return 0; }
  path_unlink_file(path: string) { this.call('rm', this.resolve(path)); return 0; }
  path_readlink(path: string) { return { ret: 0, data: this.call('readlink', this.resolve(path)) as string }; }
  path_open(dirflags: number, path: string, oflags: number, rights: bigint, _inheriting: bigint, fdflags: number) {
    const resolved = this.resolve(path);
    if (oflags & wasi.OFLAGS_DIRECTORY) {
      if (oflags & (wasi.OFLAGS_CREAT | wasi.OFLAGS_EXCL | wasi.OFLAGS_TRUNC)) return { ret: wasi.ERRNO_INVAL, fd_obj: null };
      const entry = this.call(dirflags & 1 ? 'stat' : 'lstat', resolved);
      if (entry.attr.type !== 'directory') return { ret: wasi.ERRNO_NOTDIR, fd_obj: null };
      const directory = new HostDirectory(this.call, path);
      directory.handle = this.call('directoryOpen', resolved);
      return { ret: 0, fd_obj: directory };
    }
    const read = Boolean(rights & BigInt(wasi.RIGHTS_FD_READ));
    const write = Boolean(rights & BigInt(wasi.RIGHTS_FD_WRITE));
    const flags = (write ? read ? 2 : 1 : 0) | (oflags & wasi.OFLAGS_CREAT ? 64 : 0)
      | (oflags & wasi.OFLAGS_EXCL ? 128 : 0) | (oflags & wasi.OFLAGS_TRUNC ? 512 : 0)
      | (fdflags & wasi.FDFLAGS_APPEND ? 1024 : 0) | (dirflags & 1 ? 0 : 131072);
    const handle: number = this.call('open', resolved, flags, 0o666);
    return { ret: 0, fd_obj: new HostFile(this.call, handle, fdflags) };
  }
}

class StandardStream extends Fd {
  constructor(readonly call: RubyCall, readonly name: 'stdin' | 'stdout' | 'stderr') { super(); }
  fd_close() { return 0; }
  fd_fdstat_get() { return { ret: 0, fdstat: new wasi.Fdstat(wasi.FILETYPE_UNKNOWN, 0) }; }
  fd_filestat_get() { return { ret: 0, filestat: new wasi.Filestat(0n, wasi.FILETYPE_UNKNOWN, 0n) }; }
  fd_read(size: number) {
    return this.name === 'stdin' ? { ret: 0, data: this.call('stdin', Math.min(size, 65536)) as Uint8Array } : { ret: wasi.ERRNO_BADF, data: new Uint8Array() };
  }
  fd_write(data: Uint8Array) {
    return this.name === 'stdin' ? { ret: wasi.ERRNO_BADF, nwritten: 0 } : { ret: 0, nwritten: this.call(this.name, data.subarray(0, 65536)) as number };
  }
}

export function createRubyWasi(options: {
  args: string[]; env: string[]; runtime: Map<string, Inode>; libraries: Map<string, Inode>;
  call: RubyCall; operations: number; openFiles: number;
}): WASI {
  const { call } = options;
  const runtime = new WASI(options.args, options.env, [
    new StandardStream(call, 'stdin'), new StandardStream(call, 'stdout'), new StandardStream(call, 'stderr'),
    new HostDirectory(call, '/', true), new PreopenDirectory('/usr', new Map([
      ['local', new Directory(new Map([['lib', new Directory(options.runtime)]]))],
    ])),
    new PreopenDirectory('/.ruby-libraries', options.libraries),
  ], { debug: false });
  const view = () => new DataView(runtime.inst.exports.memory.buffer);
  const text = (pointer: number, length: number) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(runtime.inst.exports.memory.buffer, pointer, length));
  // The shim consumes a leading U+FEFF in path operands. Decode those here,
  // retaining its replacement behavior for invalid UTF-8 and its fd semantics.
  const pathDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const pathText = (pointer: number, length: number) => pathDecoder.decode(new Uint8Array(runtime.inst.exports.memory.buffer).subarray(pointer, pointer + length));
  const directory = (fd: number): HostDirectory => {
    const value = runtime.fds[fd];
    if (!(value instanceof HostDirectory)) throw Object.assign(new Error('Unsupported filesystem operation'), { code: 'ENOTSUP' });
    return value;
  };
  runtime.wasiImport.safe_bash_flock = (fd, operation) => {
    const file = runtime.fds[fd];
    if (!file) return wasi.ERRNO_BADF;
    if (!(file instanceof HostFile)) return wasi.ERRNO_NOTSUP;
    if (![1, 2, 8].includes(operation & ~4)) return wasi.ERRNO_INVAL;
    call('flock', file.handle, operation & ~4);
    return 0;
  };
  runtime.wasiImport.args_sizes_get = (argc, size) => {
    view().setUint32(argc, options.args.length, true);
    view().setUint32(size, options.args.reduce((total, arg) => total + new TextEncoder().encode(arg).length + 1, 0), true);
    return 0;
  };
  for (const name of ['path_create_directory', 'path_remove_directory', 'path_unlink_file'] as const) {
    runtime.wasiImport[name] = (fd, pointer, length) => runtime.fds[fd]?.[name](pathText(pointer, length)) ?? wasi.ERRNO_BADF;
  }
  runtime.wasiImport.path_filestat_get = (fd, flags, pointer, length, statPointer) => {
    const file = runtime.fds[fd];
    if (!file) return wasi.ERRNO_BADF;
    const { ret, filestat } = file.path_filestat_get(flags, pathText(pointer, length));
    filestat?.write_bytes(view(), statPointer);
    return ret;
  };
  runtime.wasiImport.path_filestat_set_times = (fd, flags, pointer, length, atim, mtim, fstFlags) =>
    runtime.fds[fd]?.path_filestat_set_times(flags, pathText(pointer, length), atim, mtim, fstFlags) ?? wasi.ERRNO_BADF;
  runtime.wasiImport.path_open = (fd, flags, pointer, length, oflags, rights, inheriting, fdflags, resultPointer) => {
    const file = runtime.fds[fd];
    if (!file) return wasi.ERRNO_BADF;
    const { ret, fd_obj } = file.path_open(flags, pathText(pointer, length), oflags, rights, inheriting, fdflags);
    if (ret !== 0) return ret;
    runtime.fds.push(fd_obj!);
    view().setUint32(resultPointer, runtime.fds.length - 1, true);
    return 0;
  };
  runtime.wasiImport.path_readlink = (fd, pointer, length, buffer, size, resultPointer) => {
    const file = runtime.fds[fd];
    if (!file) return wasi.ERRNO_BADF;
    const { ret, data } = file.path_readlink(pathText(pointer, length));
    if (data !== null) {
      const bytes = new TextEncoder().encode(data);
      if (bytes.length > size) { view().setUint32(resultPointer, 0, true); return wasi.ERRNO_BADF; }
      new Uint8Array(runtime.inst.exports.memory.buffer).set(bytes, buffer);
      view().setUint32(resultPointer, bytes.length, true);
    }
    return ret;
  };
  runtime.wasiImport.path_rename = (fd, pointer, length, targetFd, targetPointer, targetLength) => {
    call('rename', directory(fd).resolve(text(pointer, length)), directory(targetFd).resolve(text(targetPointer, targetLength)));
    return 0;
  };
  runtime.wasiImport.path_symlink = (pointer, length, fd, targetPointer, targetLength) => {
    call('symlink', text(pointer, length), directory(fd).resolve(text(targetPointer, targetLength)));
    return 0;
  };
  runtime.wasiImport.path_link = (fd, flags, pointer, length, targetFd, targetPointer, targetLength) => {
    if (flags !== 0) return wasi.ERRNO_NOTSUP;
    call('link', directory(fd).resolve(text(pointer, length)), directory(targetFd).resolve(text(targetPointer, targetLength)));
    return 0;
  };
  let operations = 0;
  for (const [name, invoke] of Object.entries(runtime.wasiImport)) runtime.wasiImport[name] = (...args) => {
    if (++operations > options.operations) throw new Error('Ruby operations limit exceeded');
    const fd = runtime.fds[args[0]];
    if (fd instanceof OpenDirectory || fd instanceof OpenFile) {
      if (['fd_allocate', 'fd_filestat_set_size', 'fd_filestat_set_times', 'fd_write', 'fd_pwrite', 'path_create_directory', 'path_remove_directory', 'path_unlink_file', 'path_filestat_set_times'].includes(name)) return wasi.ERRNO_ROFS;
      if (name === 'path_open' && ((args[4] & (wasi.OFLAGS_CREAT | wasi.OFLAGS_TRUNC)) || (args[5] & BigInt(wasi.RIGHTS_FD_WRITE)))) return wasi.ERRNO_ROFS;
    }
    if (name === 'path_open' && runtime.fds.filter(Boolean).length >= options.openFiles) return wasi.ERRNO_MFILE;
    try { return invoke(...args); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== undefined && errors[code] !== undefined) return errors[code];
      throw error;
    }
  };
  return runtime;
}
