import { mountPythonFileSystem } from '@poe-code/safe-fs/core';
import { receiveReply } from './transport.js';

interface Start { wasm: Uint8Array<ArrayBuffer>; source: string; data: Uint8Array<ArrayBuffer>; metadata: unknown;
  shared: SharedArrayBuffer; args: string[]; command: string; cwd: string; scratch: string;
  env: Record<string, string>; memoryBytes: number }
const errno: Record<string, number> = { EACCES: 2, EBADF: 8, EEXIST: 20, EFBIG: 22, EINVAL: 28,
  EIO: 29, EISDIR: 31, ELOOP: 32, EMFILE: 33, ENAMETOOLONG: 37, ENODEV: 43,
  ENOENT: 44, ENOMEM: 48, ENOSPC: 51, ENOSYS: 52, ENOTDIR: 54, ENOTEMPTY: 55,
  EOVERFLOW: 61, ENOTSUP: 138, EPERM: 63, EPIPE: 64, EROFS: 69, ESPIPE: 70, EXDEV: 75 };

export async function run(start: Start, port: { postMessage(value: unknown): void; close(): void }): Promise<void> {
 try {
  let inputs = 0, conversion = false, information = false;
  for (let index = 0; index < start.args.length; index++) {
    const arg = start.args[index]!;
    if (arg === '--convert-to' || arg === '--outdir') {
      if (!start.args[++index] || start.args[index]!.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      if (arg === '--convert-to') conversion = true;
    } else if (arg === '--help' || arg === '--version' || arg === '-h') information = true;
    else if (['--headless', '--nologo', '--nodefault', '--norestore', '--nolockcheck', '--nofirststartwizard'].includes(arg) || arg.startsWith('--infilter=')) continue;
    else if (arg.startsWith('-')) throw new Error(`Unsupported LibreOffice WASM option: ${arg}; use --convert-to, --help or --version`);
    else inputs++;
  }
  if (!information && (!conversion || !inputs)) throw new Error('LibreOffice WASM requires --convert-to FORMAT and at least one input file');
  if (typeof (WebAssembly as any).Suspending !== 'function') throw new Error('LibreOffice requires WebAssembly JSPI (Node 26 or a JSPI-capable browser)');
  const control = new Int32Array(start.shared, 0, 4), payload = new Uint8Array(start.shared, 16);
  function request(op: string, ...args: unknown[]): any {
    if (Atomics.load(control, 1)) throw new Error('LibreOffice execution cancelled');
    Atomics.store(control, 0, 0);
    port.postMessage({ op, args });
    const reply = receiveReply(control, payload);
    if (reply.error) throw Object.assign(new Error(reply.error.message), {
      name: 'ErrnoError', errno: errno[reply.error.code ?? 'EIO'] ?? errno.EIO,
    });
    return reply.value;
  }
  // Compile in the disposable worker so cancellation also retires compilation.
  const module = await WebAssembly.compile(start.wasm);
  const memory = new WebAssembly.Memory({ initial: start.memoryBytes / 65536, maximum: start.memoryBytes / 65536, shared: true });
  const waiters = new Map<number, { resolve(value: number): void; timer?: ReturnType<typeof setTimeout> }[]>();
  const park = (address: number, timeout: bigint) => new Promise<number>(resolve => {
    const pending: { resolve(value: number): void; timer?: ReturnType<typeof setTimeout> } = { resolve };
    const queue = waiters.get(address) ?? [];
    waiters.set(address, queue); queue.push(pending);
    if (timeout >= 0n) pending.timer = setTimeout(() => {
      queue.splice(queue.indexOf(pending), 1);
      if (!queue.length) waiters.delete(address);
      resolve(2);
    }, Number(timeout / 1000000n));
  });
  const coop = {
    setMemory() { /* Every realm receives this invocation's one fixed memory. */ },
    wait32: new (WebAssembly as any).Suspending((address: number, expected: number, timeout: bigint) =>
      Atomics.load(new Int32Array(memory.buffer), address >> 2) !== expected ? 1 : park(address, timeout)),
    wait64: new (WebAssembly as any).Suspending((address: number, expected: bigint, timeout: bigint) =>
      Atomics.load(new BigInt64Array(memory.buffer), address >> 3) !== expected ? 1 : park(address, timeout)),
    notify(address: number, count: number) {
      let notified = 0;
      const queue = waiters.get(address);
      while (queue?.length && (count < 0 || notified < count)) {
        const pending = queue.shift()!; clearTimeout(pending.timer); pending.resolve(0); notified++;
      }
      if (!queue?.length) waiters.delete(address);
      return notified + Atomics.notify(new Int32Array(memory.buffer), address >> 2, count < 0 ? Infinity : Math.max(0, count - notified));
    },
  };
  // Each cooperative pthread needs separate Emscripten globals, but shares the
  // event loop and memory. No Window, iframe, native subprocess or host FS exists.
  const keys = ['self', 'window', 'globalThis', 'WorkerGlobalScope', 'Worker', 'fetch', 'navigator', 'location',
    'importScripts', 'postMessage', 'Module', 'process', 'require', 'document', 'XMLHttpRequest', 'WebSocket', 'console'];
  const exposed = ['FS', 'ENV', 'ASM_CONSTS', 'proxiedFunctionTable', 'PThread', 'callMain', 'HEAPU8', 'SYSCALLS', 'mmapAlloc', '_free'];
  const load = new Function(...keys, start.source + ';Object.defineProperties(self,{' +
    exposed.map(key => key + ':{get:()=>'+ key +'}').join(',') + '});');
  const fail = (error: unknown) => {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'ExitStatus' && 'status' in error && typeof error.status === 'number') finish(error.status);
    else port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  };
  function realm(name = ''): any {
    const scope: any = { encodeURIComponent, name, location: { href: 'soffice.js', pathname: '/soffice.js' },
      navigator: { hardwareConcurrency: 4 }, Worker: CoopWorker, __coop: coop, Module: {},
      console: { log: (...args: unknown[]) => line('stderr', args.join(' ')), warn: (...args: unknown[]) => line('stderr', args.join(' ')), error: (...args: unknown[]) => line('stderr', args.join(' ')) },
      fetch: async (url: string) => {
        if (url !== 'soffice.data.js.metadata') throw new Error('LibreOffice network access is disabled');
        return { ok: true, json: async () => start.metadata };
      } };
    scope.self = scope; scope.globalThis = scope;
    if (name) scope.WorkerGlobalScope = function WorkerGlobalScope() {}; else scope.window = scope;
    scope.importScripts = (...urls: string[]) => {
      for (const url of urls) {
        if (url !== 'soffice.js') throw new Error('LibreOffice script loading is disabled');
        load(...keys.map(key => scope[key]));
      }
    };
    return scope;
  }
  class CoopWorker {
    scope: any; onmessage?: (event: any) => void; dead = false;
    constructor(_url: unknown, options: { name: string }) {
      if (realms.size >= 32) throw new Error('LibreOffice thread limit exceeded');
      realms.add(this);
      this.scope = realm(options.name); this.scope.__coopMain = main;
      this.scope.postMessage = (data: unknown, ports: unknown[] = []) => setTimeout(() => {
        if (!this.dead) this.onmessage?.({ data, ports });
      }, 0);
      setTimeout(() => { try { if (!this.dead) this.scope.importScripts('soffice.js'); } catch (error) { fail(error); } }, 0);
    }
    postMessage(data: unknown, ports: unknown[] = []) {
      setTimeout(() => { try { if (!this.dead) this.scope.onmessage?.({ data, ports }); } catch (error) { fail(error); } }, 0);
    }
    terminate() { this.dead = true; realms.delete(this); }
    unref() {} ref() {}
  }
  const realms = new Set<CoopWorker>();
  const main = realm();
  const targets: string[] = []; let errors = 0, settled = 0, finished = false;
  function observe(text: string) {
    const arrow = text.indexOf(' -> '), filter = text.lastIndexOf(' using filter');
    if (text.startsWith('convert ') && arrow >= 0 && filter > arrow) targets.push(text.slice(arrow + 4, filter));
    if (text.startsWith('Error:')) {
      errors++;
      const index = targets.findIndex(target => text.includes('file://' + target));
      if (index >= 0) targets.splice(index, 1);
    }
  }
  function line(op: string, text: string) {
    observe(text);
    const bytes = new TextEncoder().encode(text + '\n');
    for (let offset = 0; offset < bytes.length; offset += 65536) request(op, bytes.subarray(offset, offset + 65536));
  }
  const finish = (exitCode: number) => { if (!finished) { finished = true; port.postMessage({ exitCode }); port.close(); } };
  await new Promise<void>((resolve, reject) => {
    main.Module = { noInitialRun: true, thisProgram: '/instdir/program/soffice', wasmMemory: memory,
      preRun: [() => Object.assign(main.ENV, start.env, { HOME: start.scratch, TMPDIR: start.scratch, XDG_CACHE_HOME: start.scratch + '/cache' })],
      locateFile: (name: string) => name, getPreloadedPackage: () => start.data.buffer,
      instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        const getdents = imports.env?.__syscall_getdents64;
        if (typeof getdents === 'function') imports.env!.__syscall_getdents64 = (fd: number, pointer: number, length: number) => {
          try {
            const stream = main.FS.getStreamChecked(fd);
            return stream.stream_ops.getdents ? stream.stream_ops.getdents(stream, pointer, length) : getdents(fd, pointer, length);
          } catch (error) {
            if ((error as { name?: string }).name === 'ErrnoError') return -(error as { errno: number }).errno;
            throw error;
          }
        };
        WebAssembly.instantiate(module, imports).then(instance => receive(instance, module), reject); return {};
      },
      print: (text: string) => line('stdout', text), printErr: (text: string) => line('stderr', text),
      onRuntimeInitialized: resolve, onAbort: (reason: unknown) => { const error = new Error(String(reason)); reject(error); fail(error); }, onExit: finish,
    };
    main.importScripts('soffice.js');
  });
  const FS = main.FS;
  for (const [fd, op] of [[0, 'stdin'], [1, 'stdout'], [2, 'stderr']] as const) {
    const stream = FS.getStream(fd), stat = FS.fstat(fd);
    stream.node = FS.createNode(null, op, stat.mode, stat.rdev); FS.destroyNode(stream.node);
    stream.seekable = false; stream.tty = undefined;
    const decoder = new TextDecoder(); let pending = '';
    stream.stream_ops = { getattr() { return stat; },
      read(_stream: any, buffer: Uint8Array, offset: number, length: number) {
        const bytes = request(op, Math.min(length, 65536)); buffer.set(bytes, offset); return bytes.length;
      },
      write(_stream: any, buffer: Uint8Array, offset: number, length: number) {
        const bytes = Uint8Array.from(buffer.subarray(offset, offset + Math.min(length, 65536)));
        pending += decoder.decode(bytes, { stream: true });
        let newline: number;
        while ((newline = pending.indexOf('\n')) >= 0) { observe(pending.slice(0, newline)); pending = pending.slice(newline + 1); }
        if (pending.length > 65536) pending = pending.slice(-65536);
        return request(op, bytes);
      } };
  }
  FS.root = FS.lookupPath('/instdir').node;
  FS.root.parent = FS.root;
  mountPythonFileSystem(FS, { request, cwd: start.cwd, runtimeMount: '/instdir',
    maxTransferBytes: 65536, errno, synchronizationFlags: 1052672, runtimeModule: main });
  const args = ['--headless', '-env:UserInstallation=file://' + start.scratch + '/profile', ...start.args];
  try { main.callMain(args); } catch (error) { fail(error); return; }
  // The upstream WASM CLI keeps its event loop alive after conversion. A job is
  // complete only after every native conversion/error line and closed output.
  setInterval(() => {
    try {
      const quiet = inputs > 0 && targets.length + errors >= inputs
        && targets.every(path => { try { return FS.stat(path).size > 0; } catch { return false; } })
        && !FS.streams.some((stream: any) => stream && targets.includes(stream.path))
        && [...realms].every(worker => !worker.scope.__coopLoopBusy);
      settled = quiet ? settled + 1 : 0;
      if (settled >= 2) finish(errors ? 1 : 0);
    } catch (error) { fail(error); }
  }, 25);
 } catch (error) { port.postMessage({ error: error instanceof Error ? error.message : String(error) }); port.close(); }
}
