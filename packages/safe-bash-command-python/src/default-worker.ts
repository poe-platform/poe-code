import { defaultPythonWasmSource } from './default-wasm.js';
import { defaultPythonAsyncio } from './default-asyncio.js';

// Self-contained so both bundled public commands and the standalone package use
// the same worker without depending on a sibling JS file surviving bundling.
export const defaultPythonWorkerSource = String.raw`
const { parentPort, workerData: start } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { brotliDecompressSync } = require('node:zlib');
const { posix } = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { WASI, WASIProcExit, Fd, ConsoleStdout, wasi: defs } = await import(pathToFileURL(start.shim).href);
  const control = new Int32Array(start.shared, 0, 3), payload = new Uint8Array(start.shared, 12);
  // Same binary/JSON reply protocol as createPythonWorkerRequest, with an
  // independent cancellation word that a subsequent request cannot clear.
  function request(op, ...args) {
    if (args.some(value => typeof value === 'string' && value.length > 4096)) throw Object.assign(new Error('ENAMETOOLONG'), { code: 'ENAMETOOLONG' });
    Atomics.store(control, 0, 0);
    parentPort.postMessage({ op, args });
    while (Atomics.load(control, 0) === 0 && !Atomics.load(control, 2)) Atomics.wait(control, 0, 0);
    const length = Atomics.load(control, 1), status = Atomics.load(control, 0);
    if (length < 0 || length > payload.length) throw new Error('Invalid Python reply');
    if (Atomics.load(control, 2) || status < 0) throw new Error('Python execution cancelled');
    const bytes = payload.slice(0, length);
    if (status === 3) return bytes;
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (status !== 1) throw Object.assign(new Error(value.code), { code: value.code });
    return value;
  }
  let outputBytes = 0, writtenBytes = 0, growthBytes = 0;
  function output(type, bytes) {
    outputBytes += bytes.byteLength;
    if (outputBytes > 1024 * 1024) throw new Error('Python output byte limit exceeded');
    for (let offset = 0; offset < bytes.length; offset += start.maxTransferBytes) {
      request(type, bytes.slice(offset, offset + start.maxTransferBytes));
    }
  }
  const types = { file: defs.FILETYPE_REGULAR_FILE, directory: defs.FILETYPE_DIRECTORY,
    symlink: defs.FILETYPE_SYMBOLIC_LINK, character: defs.FILETYPE_CHARACTER_DEVICE,
    block: defs.FILETYPE_BLOCK_DEVICE, fifo: defs.FILETYPE_UNKNOWN, socket: defs.FILETYPE_SOCKET_STREAM };
  function stat(value) {
    const result = new defs.Filestat(BigInt(value.ino), types[value.type], BigInt(value.size));
    result.dev = BigInt(value.dev);
    result.nlink = BigInt(value.nlink ?? 1);
    for (const [field, wire] of [['atim', 'atime'], ['mtim', 'mtime'], ['ctim', 'ctime']]) {
      result[field] = value[wire + 'Ns'] === undefined ? BigInt(Math.trunc((value[wire + 'Ms'] ?? 0) * 1e6)) : BigInt(value[wire + 'Ns']);
    }
    // browser_wasi_shim 0.4.2 overlaps size and timestamps. Encode the
    // standard 64-byte preview1 filestat without narrowing any u64 fields.
    result.write_bytes = function(view, ptr) {
      view.setBigUint64(ptr, this.dev, true);
      view.setBigUint64(ptr + 8, this.ino, true);
      view.setUint8(ptr + 16, this.filetype);
      view.setBigUint64(ptr + 24, this.nlink, true);
      view.setBigUint64(ptr + 32, this.size, true);
      view.setBigUint64(ptr + 40, this.atim, true);
      view.setBigUint64(ptr + 48, this.mtim, true);
      view.setBigUint64(ptr + 56, this.ctim, true);
    };
    return result;
  }
  function number(value) {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(new Error('EFBIG'), { code: 'EFBIG' });
    return Number(value);
  }
  class CanonicalFd extends Fd {
    constructor(path, directory, id = null, append = false) {
      super(); this.path = path; this.directory = directory; this.id = id; this.append = append;
      this.position = 0n; this.cookie = 0n; this.last = null;
    }
    pathAt(path) {
      if (!this.directory) throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
      if (path.startsWith('/')) throw Object.assign(new Error('ENOTCAPABLE'), { code: 'ENOTCAPABLE' });
      // Do not normalize away symlink/.. components: SafeFS owns resolution.
      return this.path + (this.path.endsWith('/') ? '' : '/') + path;
    }
    fd_prestat_get() { return this.path === '/' && this.id === null ? { ret: 0, prestat: defs.Prestat.dir('/') } : super.fd_prestat_get(); }
    fd_fdstat_get() {
      const fdstat = new defs.Fdstat(this.directory ? defs.FILETYPE_DIRECTORY : defs.FILETYPE_REGULAR_FILE, this.append ? defs.FDFLAGS_APPEND : 0);
      fdstat.fs_rights_base = 0x1fffffffn;
      fdstat.fs_rights_inherited = this.directory ? 0x1fffffffn : 0n;
      return { ret: 0, fdstat };
    }
    fd_filestat_get() { return { ret: 0, filestat: stat(this.id === null ? request('stat', this.path) : request('fstat', this.id)) }; }
    fd_close() { if (this.id !== null) { request('close', this.id); this.id = null; } return 0; }
    fd_sync() { request('sync', this.id, false); return 0; }
    fd_read(size) {
      const result = this.fd_pread(size, this.position);
      this.position += BigInt(result.data.length); return result;
    }
    fd_pread(size, offset) { return { ret: 0, data: request('read', this.id, Math.min(size, start.maxTransferBytes), number(offset)) }; }
    fd_seek(offset, whence) {
      const position = whence === defs.WHENCE_SET ? offset : whence === defs.WHENCE_CUR ? this.position + offset
        : whence === defs.WHENCE_END ? BigInt(request('fstat', this.id).size) + offset : -1n;
      if (position < 0n) return { ret: defs.ERRNO_INVAL, offset: 0n };
      number(position); this.position = position; return { ret: 0, offset: position };
    }
    fd_tell() { return { ret: 0, offset: this.position }; }
    admitGrowth(end) {
      const current = BigInt(request('fstat', this.id).size);
      const growth = end > current ? end - current : 0n;
      if (growth > BigInt(start.maxFileBytes - growthBytes)) throw new Error('Python file byte limit exceeded');
      growthBytes += Number(growth);
    }
    fd_filestat_set_size(size) { this.admitGrowth(size); request('ftruncate', this.id, number(size)); return 0; }
    fd_allocate(offset, length) {
      const end = offset + length;
      if (end > BigInt(request('fstat', this.id).size)) return this.fd_filestat_set_size(end);
      return 0;
    }
    fd_write(data) {
      const result = this.fd_pwrite(data, this.append ? null : this.position);
      this.position = this.append ? BigInt(request('position', this.id)) : this.position + BigInt(result.nwritten);
      return result;
    }
    fd_pwrite(data, offset) {
      const bytes = data.slice(0, start.maxTransferBytes);
      if (writtenBytes + bytes.length > start.maxFileBytes) throw new Error('Python file write byte limit exceeded');
      this.admitGrowth((offset === null ? BigInt(request('fstat', this.id).size) : offset) + BigInt(bytes.length));
      const count = request('write', this.id, bytes, offset === null ? null : number(offset));
      writtenBytes += count;
      return { ret: 0, nwritten: count };
    }
    fd_readdir_single(cookie) {
      if (!this.directory) return { ret: defs.ERRNO_NOTDIR, dirent: null };
      if (this.id === null) this.id = request('directoryOpen', this.path);
      if (this.last && cookie === this.cookie - 1n) return { ret: 0, dirent: this.last };
      if (cookie === 0n && this.cookie !== 0n) { request('directoryRewind', this.id); this.cookie = 0n; }
      if (cookie !== this.cookie) return { ret: defs.ERRNO_INVAL, dirent: null };
      const entry = request('directoryNext', this.id);
      this.last = entry ? new defs.Dirent(++this.cookie, 0n, entry.name, types[entry.type]) : null;
      return { ret: 0, dirent: this.last };
    }
    path_filestat_get(flags, path) { return { ret: 0, filestat: stat(request(flags & 1 /* LOOKUPFLAGS_SYMLINK_FOLLOW */ ? 'stat' : 'lstat', this.pathAt(path))) }; }
    path_filestat_set_times(flags, path, atim, mtim, fstflags) {
      if (fstflags & ~(defs.FSTFLAGS_ATIM | defs.FSTFLAGS_ATIM_NOW | defs.FSTFLAGS_MTIM | defs.FSTFLAGS_MTIM_NOW)
        || (fstflags & defs.FSTFLAGS_ATIM) && (fstflags & defs.FSTFLAGS_ATIM_NOW)
        || (fstflags & defs.FSTFLAGS_MTIM) && (fstflags & defs.FSTFLAGS_MTIM_NOW)) return defs.ERRNO_INVAL;
      const absolute = this.pathAt(path), follow = flags & 1 /* LOOKUPFLAGS_SYMLINK_FOLLOW */;
      if (!fstflags) {
        request(follow ? 'stat' : 'lstat', absolute);
        return 0;
      }
      const now = BigInt(Date.now()) * 1000000n;
      request(follow ? 'utimes' : 'lutimes', absolute,
        fstflags & defs.FSTFLAGS_ATIM_NOW ? now : fstflags & defs.FSTFLAGS_ATIM ? atim : null,
        fstflags & defs.FSTFLAGS_MTIM_NOW ? now : fstflags & defs.FSTFLAGS_MTIM ? mtim : null);
      return 0;
    }
    path_open(dirflags, path, oflags, rights, inheriting, flags) {
      const absolute = this.pathAt(path);
      let entry;
      try { entry = request(dirflags & 1 /* LOOKUPFLAGS_SYMLINK_FOLLOW */ ? 'stat' : 'lstat', absolute); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (entry?.type === 'directory') {
        if (oflags & defs.OFLAGS_EXCL && oflags & defs.OFLAGS_CREAT) return { ret: defs.ERRNO_EXIST, fd_obj: null };
        if (oflags & defs.OFLAGS_TRUNC) return { ret: defs.ERRNO_ISDIR, fd_obj: null };
        return { ret: 0, fd_obj: new CanonicalFd(request('realpath', absolute), true) };
      }
      if (oflags & defs.OFLAGS_DIRECTORY) return { ret: entry ? defs.ERRNO_NOTDIR : defs.ERRNO_NOENT, fd_obj: null };
      const read = !!(rights & BigInt(defs.RIGHTS_FD_READ)), write = !!(rights & BigInt(defs.RIGHTS_FD_WRITE));
      const openFlags = (write ? read ? 2 : 1 : 0) | (oflags & defs.OFLAGS_CREAT ? 64 : 0)
        | (oflags & defs.OFLAGS_EXCL ? 128 : 0) | (oflags & defs.OFLAGS_TRUNC ? 512 : 0)
        | (flags & defs.FDFLAGS_APPEND ? 1024 : 0) | (dirflags & 1 /* LOOKUPFLAGS_SYMLINK_FOLLOW */ ? 0 : 131072);
      const id = request('open', absolute, openFlags, 0o666);
      return { ret: 0, fd_obj: new CanonicalFd(absolute, false, id, !!(flags & defs.FDFLAGS_APPEND)) };
    }
    path_readlink(path) { return { ret: 0, data: request('readlink', this.pathAt(path)) }; }
    path_create_directory(path) { request('mkdir', this.pathAt(path)); return 0; }
    path_remove_directory(path) { request('rmdir', this.pathAt(path)); return 0; }
    path_unlink_file(path) { request('rm', this.pathAt(path)); return 0; }
  }

  class Stdin extends Fd {
    fd_read(size) { return { ret: 0, data: size ? request('stdin', Math.min(size, start.maxTransferBytes)) : new Uint8Array() }; }
    fd_fdstat_get() { return { ret: 0, fdstat: new defs.Fdstat(defs.FILETYPE_UNKNOWN, 0) }; }
    fd_filestat_get() { return { ret: 0, filestat: new defs.Filestat(0n, defs.FILETYPE_UNKNOWN, 0n) }; }
    fd_seek() { return { ret: defs.ERRNO_SPIPE, offset: 0n }; }
  }

  const env = { ...start.env, PWD: start.cwd, PYTHONIOENCODING: start.env.PYTHONIOENCODING ?? 'utf-8' };
  // CPython resolves PYTHONPATH before the bootstrap can chdir. Resolve only a
  // nonempty value here; an empty component means cwd, but an empty value is unset.
  if (env.PYTHONPATH) env.PYTHONPATH = env.PYTHONPATH.split(':')
    .map(path => path.startsWith('/') ? path : posix.resolve(start.cwd, path)).join(':');
  // WASI libc starts in /; use CPython itself to enter the invocation directory.
  // Keep native startup flags, then execute the original command/module/source.
  const native = [], args = [...start.args];
  let mode = 'file', operand, informational = false, skipFirstLine = false;
  scan: while (args.length) {
    const option = args.shift();
    if (option === '--') { operand = args.shift(); break; }
    if (option === '-' || !option.startsWith('-')) { operand = option; break; }
    if (option.startsWith('--')) {
      informational = true; break;
    }
    for (let index = 1; index < option.length; index++) {
      const flag = option[index];
      if ('h?V'.includes(flag)) { informational = true; break scan; }
      if (flag === 'x') skipFirstLine = true;
      if (!'cmWX'.includes(flag)) continue;
      if (flag === 'W' || flag === 'X') {
        native.push(option);
        if (index === option.length - 1 && args.length) native.push(args.shift());
        continue scan;
      }
      if (index > 1) native.push('-' + option.slice(1, index));
      mode = flag;
      operand = option.slice(index + 1) || args.shift();
      if (operand === undefined) informational = true;
      break scan;
    }
    native.push(option);
  }
  const bootstrap = [
    'import os, sys',
    ...(env.PYTHONPATH !== start.env.PYTHONPATH
      ? ['os.environ["PYTHONPATH"] = ' + JSON.stringify(start.env.PYTHONPATH)] : []),
    'exec(' + JSON.stringify(${JSON.stringify(defaultPythonAsyncio)}) + ', {})',
    'os.chdir(' + JSON.stringify(start.cwd) + ')',
    'sys.orig_argv = ' + JSON.stringify([start.command, ...start.args]),
    'sys.argv = ' + JSON.stringify([mode === 'c' ? '-c' : operand ?? '', ...args]),
    'mode = ' + JSON.stringify(mode),
    'operand = ' + JSON.stringify(operand ?? '-'),
    'namespace = sys.modules["__main__"].__dict__',
    'importer = None',
    'try:',
    ' if mode == "m":',
    '  import runpy',
    '  if not sys.flags.safe_path: sys.path[0] = os.getcwd()',
    '  runpy._run_module_as_main(operand, alter_argv=True)',
    ' elif mode == "file" and operand != "-":',
    '  import runpy, pkgutil',
    '  path = os.path.abspath(operand)',
    '  try: file = open(path, "rb")',
    '  except IsADirectoryError: file = None',
    '  except OSError as error:',
    '   print(sys.orig_argv[0] + ": can\'t open file \'" + path + "\': [Errno " + str(error.errno) + "] " + error.strerror, file=sys.stderr)',
    '   sys.exit(2)',
    '  if file is not None: file.close()',
    '  importer = pkgutil.get_importer(path)',
    '  if importer is not None:',
    '   sys.path.insert(0, path)',
    '   runpy._run_module_as_main("__main__", alter_argv=False)',
    '  else:',
    '   if not sys.flags.safe_path: sys.path[0] = os.path.dirname(os.path.realpath(path))',
    '   namespace["__file__"] = path',
    '   namespace["__cached__"] = None',
    '   from importlib.machinery import SourceFileLoader',
    '   namespace["__loader__"] = SourceFileLoader("__main__", path)',
    ...(skipFirstLine ? [
      // Keep physical line numbers and let compile decode the source cookie.
      '   with open(path, "rb") as file:',
      '    code = pkgutil.read_code(file)',
      '    if code is None:',
      '     file.seek(0)',
      '     file.readline()',
      '     code = compile(b"\\n" + file.read(), path, "exec")',
    ] : ['   code, filename = runpy._get_code_from_file("__main__", path)']),
    '   exec(code, namespace)',
    ' else:',
    '  source = operand if mode == "c" else sys.stdin.buffer.read()',
    '  filename = "<string>" if mode == "c" else "<stdin>"',
    '  if mode != "c": namespace["__file__"] = filename; namespace["__cached__"] = None',
    '  exec(compile(source, filename, "exec"), namespace)',
    'except SystemExit:',
    ' raise',
    'except BaseException as error:',
    ' error.__traceback__ = error.__traceback__.tb_next',
    ' if mode == "file" and operand != "-" and importer is None:',
    '  while error.__traceback__ is not None and error.__traceback__.tb_frame.f_globals is vars(runpy):',
    '   error.__traceback__ = error.__traceback__.tb_next',
    ' sys.excepthook(type(error), error, error.__traceback__)',
    ' sys.exit(1)',
  ].join('\n');
  // Keep launcher state out of the actual __main__ module, including imports
  // of __main__ made by guest code. Only the launcher frame is removed from
  // unhandled errors; guest frames and native module-launch frames survive.
  const launcher = 'exec(' + JSON.stringify(bootstrap) + ', {})';
  const argv = informational ? [start.command, ...start.args] : [start.command, ...native, '-c', launcher];
  const wasi = new WASI(argv, Object.entries(env).map(([key, value]) => key + '=' + value), [
    new Stdin(),
    new ConsoleStdout(bytes => output('stdout', bytes)),
    new ConsoleStdout(bytes => output('stderr', bytes)),
    new CanonicalFd('/', true),
  ], { debug: false });
  // The shim's argv sizing counts UTF-16 units; WASI sizes are UTF-8 bytes.
  wasi.wasiImport.args_sizes_get = (argc, size) => {
    const view = new DataView(wasi.inst.exports.memory.buffer);
    view.setUint32(argc, argv.length, true);
    view.setUint32(size, argv.reduce((sum, arg) => sum + new TextEncoder().encode(arg).length + 1, 0), true);
    return 0;
  };
  wasi.wasiImport.environ_sizes_get = (count, size) => {
    const view = new DataView(wasi.inst.exports.memory.buffer);
    view.setUint32(count, wasi.env.length, true);
    view.setUint32(size, wasi.env.reduce((sum, value) => sum + new TextEncoder().encode(value).length + 1, 0), true);
    return 0;
  };
  // Clock-only waits retain the shim's descriptor restrictions. Its clock flags
  // overlap precision and it omits nevents; decode the preview1 layout directly.
  wasi.wasiImport.poll_oneoff = (input, output, count, nevents) => {
    if (count === 0) return defs.ERRNO_INVAL;
    if (count !== 1) return defs.ERRNO_NOTSUP;
    const view = new DataView(wasi.inst.exports.memory.buffer);
    if (view.getUint8(input + 8) !== defs.EVENTTYPE_CLOCK) return defs.ERRNO_NOTSUP;
    const clock = view.getUint32(input + 16, true);
    if (clock !== defs.CLOCKID_MONOTONIC && clock !== defs.CLOCKID_REALTIME) return defs.ERRNO_INVAL;
    const now = () => clock === defs.CLOCKID_MONOTONIC
      ? BigInt(Math.round(performance.now() * 1e6)) : BigInt(Date.now()) * 1000000n;
    const timeout = view.getBigUint64(input + 24, true);
    const flags = view.getUint16(input + 40, true);
    if (flags & ~defs.SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME) return defs.ERRNO_INVAL;
    const deadline = flags & defs.SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME ? timeout : now() + timeout;
    while (true) {
      const status = Atomics.load(control, 0);
      if (Atomics.load(control, 2)) throw new Error('Python execution cancelled');
      const remaining = deadline - now();
      if (remaining <= 0n) break;
      Atomics.wait(control, 0, status, Number(remaining) / 1e6);
    }
    const userdata = view.getBigUint64(input, true);
    new Uint8Array(view.buffer, output, 32).fill(0);
    view.setBigUint64(output, userdata, true);
    view.setUint8(output + 10, defs.EVENTTYPE_CLOCK);
    view.setUint32(nevents, 1, true);
    return 0;
  };
  const pathString = (pointer, length) => new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(wasi.inst.exports.memory.buffer, pointer, length));
  const directory = fd => {
    if (!(wasi.fds[fd] instanceof CanonicalFd)) throw Object.assign(new Error('EBADF'), { code: 'EBADF' });
    return wasi.fds[fd];
  };
  // The shim's rename emulates unlink/link, which cannot preserve canonical
  // atomicity, read-only checks, or failure behavior. Dispatch native operations.
  wasi.wasiImport.path_rename = (oldFd, oldPtr, oldLen, newFd, newPtr, newLen) => {
    request('rename', directory(oldFd).pathAt(pathString(oldPtr, oldLen)), directory(newFd).pathAt(pathString(newPtr, newLen))); return 0;
  };
  wasi.wasiImport.path_link = (oldFd, flags, oldPtr, oldLen, newFd, newPtr, newLen) => {
    let source = directory(oldFd).pathAt(pathString(oldPtr, oldLen));
    if (flags & 1 /* LOOKUPFLAGS_SYMLINK_FOLLOW */) source = request('realpath', source);
    request('link', source, directory(newFd).pathAt(pathString(newPtr, newLen))); return 0;
  };
  wasi.wasiImport.path_symlink = (oldPtr, oldLen, fd, newPtr, newLen) => {
    request('symlink', pathString(oldPtr, oldLen), directory(fd).pathAt(pathString(newPtr, newLen))); return 0;
  };
  wasi.wasiImport.path_open = (fd, dirflags, ptr, len, oflags, rights, inheriting, flags, result) => {
    let slot = wasi.fds.findIndex((value, index) => index >= 4 && value === undefined);
    if (slot < 0) slot = wasi.fds.length;
    if (slot >= 256) return defs.ERRNO_MFILE;
    const opened = directory(fd).path_open(dirflags, pathString(ptr, len), oflags, rights, inheriting, flags);
    if (opened.ret) return opened.ret;
    wasi.fds[slot] = opened.fd_obj;
    new DataView(wasi.inst.exports.memory.buffer).setUint32(result, slot, true);
    return 0;
  };
  for (const [name, operation] of Object.entries(wasi.wasiImport)) {
    wasi.wasiImport[name] = (...args) => {
      try { return operation(...args); }
      catch (error) {
        if (typeof error.code !== 'string') throw error;
        return defs['ERRNO_' + error.code.slice(1)] ?? defs.ERRNO_IO;
      }
    };
  }

  const boundPythonWasm = ${defaultPythonWasmSource};
  let exports, ticking = false, lastTick = performance.now();
  wasi.wasiImport.sched_yield = () => {
    if (Atomics.load(control, 2)) throw new Error('Python execution cancelled');
    if (exports && !ticking && performance.now() - lastTick >= 5 && exports.asyncify_get_state() === 0) {
      ticking = true;
      exports.fiber_tick(BigInt(Date.now()) * 1000000n);
      ticking = false;
      lastTick = performance.now();
    }
    return 0;
  };
  let module = start.module;
  if (!module) {
    module = await WebAssembly.compile(boundPythonWasm(brotliDecompressSync(readFileSync(new URL(start.wasm)))));
    parentPort.postMessage({ type: 'module', module });
  }
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasi.wasiImport,
    python_threads: { yield() {
      if (exports.asyncify_get_state() === 2) exports.asyncify_stop_rewind();
      else exports.asyncify_start_unwind(exports.fiber_data());
    } },
  });
  exports = instance.exports;
  const stacks = [exports.__stack_pointer.value];
  exports.__set_stack_limits(stacks[0], 128);
  let current = 0, exitCode = 0;
  try {
    while (true) {
      if (Atomics.load(control, 2)) throw new Error('Python execution cancelled');
      const status = current === 0 ? wasi.start(instance) : exports.fiber_run();
      if (exports.asyncify_get_state() === 1) exports.asyncify_stop_unwind();
      else if (current === 0) { exitCode = status; break; }
      while ((current = exports.fiber_next()) < 0) {
        if (Atomics.load(control, 2)) throw new Error('Python execution cancelled');
        Atomics.wait(control, 2, 0, 1);
      }
      const resume = exports.fiber_select(current);
      stacks[current] ??= exports.fiber_stack();
      exports.__set_stack_limits(stacks[current], current === 0 ? 128 : stacks[current] - 512 * 1024 + 128);
      exports.__stack_pointer.value = stacks[current];
      if (resume) exports.asyncify_start_rewind(exports.fiber_data());
    }
  } catch (error) {
    if (!(error instanceof WASIProcExit)) throw error;
    exitCode = error.code;
  }
  parentPort.postMessage({ type: 'exit', exitCode });
})().catch(error => parentPort.postMessage({ type: 'error', message: error.message }));
`;
