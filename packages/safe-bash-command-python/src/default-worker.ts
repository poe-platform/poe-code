// Self-contained so both bundled public commands and the standalone package use
// the same worker without depending on a sibling JS file surviving bundling.
export const defaultPythonWorkerSource = String.raw`
const { parentPort, workerData: start } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');

(async () => {
  const { WASI, File, OpenFile, ConsoleStdout, PreopenDirectory, Directory } = await import(pathToFileURL(start.shim).href);
  const control = new Int32Array(start.control);
  let outputBytes = 0;
  function output(type, bytes) {
    outputBytes += bytes.byteLength;
    if (outputBytes > 1024 * 1024) throw new Error('Python output byte limit exceeded');
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      Atomics.store(control, 0, 0);
      parentPort.postMessage({ type, bytes: bytes.slice(offset, offset + 65536) });
      Atomics.wait(control, 0, 0);
    }
  }

  const root = new Map();
  const inodes = new Map(), ids = new Map();
  let nextId = start.files.size, fileBytes = 0;
  for (const [path, file] of start.files) {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    let directory = root;
    for (const part of parts) directory = directory.get(part).contents;
    if (file === null) {
      directory.set(name, new Directory(new Map()));
    } else {
      let inode = inodes.get(file.id);
      if (!inode) {
        inode = new File(file.data);
        inodes.set(file.id, inode);
        ids.set(inode, file.id);
        fileBytes += file.data.byteLength;
      }
      directory.set(name, inode);
    }
  }
  inodes.clear();
  let entries = start.files.size;
  start.files.clear();
  function admitGrowth(file, end) {
    const growth = end > BigInt(file.data.length) ? end - BigInt(file.data.length) : 0n;
    if (growth > BigInt(start.maxSnapshotBytes - fileBytes)) throw new Error('Python file byte limit exceeded');
    fileBytes += Number(growth);
  }
  // Enforce limits before the shim allocates sparse or extended file buffers.
  for (const method of ['fd_write', 'fd_pwrite', 'fd_filestat_set_size', 'fd_allocate']) {
    const original = OpenFile.prototype[method];
    OpenFile.prototype[method] = function(...args) {
      const end = method === 'fd_write' ? this.file_pos + BigInt(args[0].length)
        : method === 'fd_pwrite' ? args[1] + BigInt(args[0].length)
        : method === 'fd_allocate' ? args[0] + args[1] : args[0];
      admitGrowth(this.file, end);
      return original.apply(this, args);
    };
  }
  const createEntry = Directory.prototype.create_entry_for_path;
  Directory.prototype.create_entry_for_path = function(path, isDirectory) {
    if (++entries > start.maxEntries || path.length > 4096) throw new Error('Python file entry limit exceeded');
    return createEntry.call(this, path, isDirectory);
  };

  const env = { ...start.env, PWD: start.cwd, PYTHONIOENCODING: start.env.PYTHONIOENCODING ?? 'utf-8' };
  // WASI libc starts in /; use CPython itself to enter the invocation directory.
  // Keep native startup flags, then execute the original command/module/source.
  const native = [], args = [...start.args];
  let mode = 'file', operand, informational = false;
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
    'import os, sys, runpy',
    'os.chdir(' + JSON.stringify(start.cwd) + ')',
    'sys.orig_argv = ' + JSON.stringify(['python3', ...start.args]),
    'sys.argv = ' + JSON.stringify([mode === 'c' ? '-c' : operand ?? '', ...args]),
    'mode = ' + JSON.stringify(mode),
    'operand = ' + JSON.stringify(operand ?? '-'),
    'if mode == "m":',
    ' if not sys.flags.safe_path: sys.path[0] = os.getcwd()',
    ' runpy._run_module_as_main(operand, alter_argv=True)',
    'elif mode == "file" and operand != "-":',
    ' path = os.path.abspath(operand)',
    ' try: os.stat(path)',
    ' except OSError as error:',
    '  print("python3: cannot open " + repr(path) + ": " + str(error), file=sys.stderr)',
    '  sys.exit(2)',
    ' if not sys.flags.safe_path: sys.path[0] = os.path.dirname(os.path.realpath(path))',
    ' runpy.run_path(path, run_name="__main__")',
    'else:',
    ' source = operand if mode == "c" else sys.stdin.buffer.read()',
    ' filename = "<string>" if mode == "c" else "<stdin>"',
    ' namespace = {"__name__": "__main__", "__package__": None, "__spec__": None}',
    ' if mode != "c": namespace["__file__"] = filename',
    ' sys.modules["__main__"].__dict__.update(namespace)',
    ' exec(compile(source, filename, "exec"), sys.modules["__main__"].__dict__)',
  ].join('\n');
  const argv = informational ? ['python3', '-B', ...start.args] : ['python3', '-B', ...native, '-c', bootstrap];
  const wasi = new WASI(argv, Object.entries(env).map(([key, value]) => key + '=' + value), [
    new OpenFile(new File(start.stdin)),
    new ConsoleStdout(bytes => output('stdout', bytes)),
    new ConsoleStdout(bytes => output('stderr', bytes)),
    new PreopenDirectory('/', root),
  ], { debug: false });
  // The shim's argv sizing counts UTF-16 units; WASI sizes are UTF-8 bytes.
  wasi.wasiImport.args_sizes_get = (argc, size) => {
    const view = new DataView(wasi.inst.exports.memory.buffer);
    view.setUint32(argc, argv.length, true);
    view.setUint32(size, argv.reduce((sum, arg) => sum + new TextEncoder().encode(arg).length + 1, 0), true);
    return 0;
  };
  const pathOpen = wasi.wasiImport.path_open;
  wasi.wasiImport.path_open = (...args) => {
    if (wasi.fds.length >= 256) throw new Error('Python file open limit exceeded');
    return pathOpen(...args);
  };

  // This distribution defines unbounded linear memory. Add a real Wasm maximum
  // before compilation: V8 worker heap limits alone do not bound Wasm memory.
  let wasm = readFileSync(start.wasm);
  let position = 8;
  function readUint() {
    let value = 0, shift = 0, byte;
    do { byte = wasm[position++]; value += (byte & 127) * 2 ** shift; shift += 7; }
    while (byte & 128);
    return value;
  }
  function uint(value) {
    const bytes = [];
    do { const byte = value & 127; value >>>= 7; bytes.push(byte | (value ? 128 : 0)); } while (value);
    return bytes;
  }
  let bounded = false;
  while (position < wasm.length) {
    const section = position;
    const id = wasm[position++], size = readUint(), end = position + size;
    if (id === 5) {
      const count = readUint(), flags = readUint(), minimum = readUint();
      const maximum = flags === 1 ? readUint() : 4096;
      if (count !== 1 || flags > 1 || minimum > 4096 || position !== end) throw new Error('Unsupported Python WASI memory layout');
      const memory = [1, 1, ...uint(minimum), ...uint(Math.min(maximum, 4096))];
      wasm = Buffer.concat([wasm.subarray(0, section), Buffer.from([5, ...uint(memory.length), ...memory]), wasm.subarray(end)]);
      bounded = true;
      break;
    }
    position = end;
  }
  if (!bounded) throw new Error('Python WASI memory limit unavailable');
  const { instance } = await WebAssembly.instantiate(wasm, { wasi_snapshot_preview1: wasi.wasiImport });
  const exitCode = wasi.start(instance);
  const files = new Map();
  const directories = [['', root]];
  let finalBytes = 0;
  const finalFiles = new Map();
  for (const [prefix, directory] of directories) {
    for (const [name, inode] of directory) {
      const path = prefix + '/' + name;
      if (files.size >= start.maxEntries || path.length > 4096) throw new Error('Python snapshot entry limit exceeded');
      if (inode instanceof Directory) {
        files.set(path, null);
        directories.push([path, inode.contents]);
      } else {
        let file = finalFiles.get(inode);
        if (!file) {
          finalBytes += inode.data.length;
          if (finalBytes > start.maxSnapshotBytes) throw new Error('Python snapshot byte limit exceeded');
          file = { id: ids.get(inode) ?? nextId++, data: inode.data };
          finalFiles.set(inode, file);
        }
        files.set(path, file);
      }
    }
  }
  parentPort.postMessage({ type: 'exit', exitCode, files });
})().catch(error => parentPort.postMessage({ type: 'error', message: error.message }));
`;
