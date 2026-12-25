import { mountPythonFileSystem } from '@poe-code/safe-fs/core';
import { receiveReply } from './transport.js';

// Emscripten's FS objects are its own dynamic ABI. Never expose a host filesystem.
interface Start { module: WebAssembly.Module; source: string; threaded: boolean;
  shared: SharedArrayBuffer; args: string[]; command: string; cwd: string;
  env: Record<string, string>; memoryBytes: number }
const errno: Record<string, number> = { EACCES: 2, EBADF: 8, EEXIST: 20, EFBIG: 22, EINVAL: 28,
  EIO: 29, EISDIR: 31, ELOOP: 32, EMFILE: 33, EMLINK: 34, ENAMETOOLONG: 37, ENODEV: 43,
  ENOENT: 44, ENOMEM: 48, ENOSPC: 51, ENOSYS: 52, ENOTDIR: 54, ENOTEMPTY: 55,
  EOVERFLOW: 61, ENOTSUP: 138, EPERM: 63, EPIPE: 64, EROFS: 69, ESPIPE: 70, EXDEV: 75 };

export async function run(start: Start, port: { postMessage(value: unknown): void; close(): void }): Promise<void> {
 try {
  const control = new Int32Array(start.shared, 0, 4), payload = new Uint8Array(start.shared, 16);
  const createRuntime = (globalThis as any).__mediaCreate;
  function request(op: string, ...args: unknown[]): any {
    if (Atomics.load(control, 1)) throw new Error('Media execution cancelled');
    Atomics.store(control, 0, 0);
    port.postMessage({ op, args });
    const reply = receiveReply(control, payload);
    if (reply.error) throw Object.assign(new Error(reply.error.message), {
      name: 'ErrnoError', errno: errno[reply.error.code ?? 'EIO'] ?? errno.EIO,
    });
    return reply.value;
  }
  const memory = new WebAssembly.Memory({ initial: 512, maximum: start.memoryBytes / 65536, shared: start.threaded });
  const runtime = await createRuntime({ noInitialRun: true, thisProgram: start.command, wasmMemory: memory,
    workerSource: start.source,
    mainScriptUrlOrBlob: new Blob([start.source], { type: 'text/javascript' }),
    preRun: [(module: any) => Object.assign(module.ENV, start.env, { HOME: start.env.HOME ?? start.cwd, TMPDIR: start.env.TMPDIR ?? start.cwd })],
    instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
      if (imports.env && 'safe_fs_link' in imports.env) {
        imports.env.safe_fs_link = (from: number, to: number) => {
          const absolute = (pointer: number) => {
            const path = runtime.SYSCALLS.getStr(pointer);
            return path.length === 0 || path.startsWith('/') ? path : `${runtime.FS.cwd()}/${path}`;
          };
          try { request('link', absolute(from), absolute(to)); return 0; }
          catch (error) {
            if ((error as { name?: string }).name === 'ErrnoError') return -(error as { errno: number }).errno;
            throw error;
          }
        };
      }
      // Instrumented CPU loops turn the negative cancellation sentinel into
      // a Wasm trap, which upstream C/C++ exception handlers cannot catch.
      const now = imports.env?.emscripten_get_now;
      if (typeof now === 'function') imports.env!.emscripten_get_now = () =>
        Atomics.load(control, 1) ? -1 : now();
      const getdents = imports.env?.__syscall_getdents64;
      if (typeof getdents === 'function') imports.env!.__syscall_getdents64 = (fd: number, pointer: number, length: number) => {
        try {
          const stream = runtime.FS.getStreamChecked(fd);
          return stream.stream_ops.getdents ? stream.stream_ops.getdents(stream, pointer, length) : getdents(fd, pointer, length);
        } catch (error) {
          if ((error as { name?: string }).name === 'ErrnoError') return -(error as { errno: number }).errno;
          throw error;
        }
      };
      // Emscripten's Node system() implementation launches a host shell.
      // ImageMagick delegates must never gain that ambient authority.
      if (imports.env && '_emscripten_system' in imports.env) {
        imports.env._emscripten_system = (command: number) => command === 0 ? 0 : -52;
      }
      const instance = new WebAssembly.Instance(start.module, imports);
      receive(instance, start.module); return instance.exports;
    },
    print(text: string) { request('stdout', new TextEncoder().encode(text + '\n')); },
    printErr(text: string) { request('stderr', new TextEncoder().encode(text + '\n')); },
    onExit(exitCode: number) { port.postMessage({ exitCode }); port.close(); },
  });
  const FS = runtime.FS;
  for (const [fd, op] of [[0, 'stdin'], [1, 'stdout'], [2, 'stderr']] as const) {
    const stream = FS.getStream(fd);
    const stat = FS.fstat(fd);
    // Supplied shell streams are capabilities, not files in the read-only
    // runtime mount. Their duplicated descriptors must stay writable too.
    stream.node = FS.createNode(null, op, stat.mode, stat.rdev);
    FS.destroyNode(stream.node);
    stream.seekable = false;
    // Shell byte streams are pipes; inherited Emscripten TTY metadata would
    // make tools emit terminal colors and interactive progress into pipelines.
    stream.tty = undefined;
    stream.stream_ops = {
      getattr() { return stat; },
      read(_stream: any, buffer: Uint8Array, offset: number, length: number) {
        const bytes = request(op, Math.min(length, 65536)); buffer.set(bytes, offset); return bytes.length;
      },
      write(_stream: any, buffer: Uint8Array, offset: number, length: number) {
        return request(op, Uint8Array.from(buffer.subarray(offset, offset + Math.min(length, 65536))));
      },
    };
  }
  let synchronizedOpen = false;
  mountPythonFileSystem(FS, { request: (op, ...args) => request(op === 'open' && synchronizedOpen ? 'openSynchronized' : op, ...args), cwd: start.cwd, runtimeMount: '/.media-runtime',
    maxTransferBytes: 65536, errno, synchronizationFlags: 1052672, runtimeModule: runtime });
  FS.synchronizedOpen = (path: string, flags: number, mode: number) => {
    synchronizedOpen = true;
    try { return FS.open(path, flags, mode).fd; }
    finally { synchronizedOpen = false; }
  };
  const result = runtime.callMain([...start.args]);
  if (!start.threaded) {
    port.postMessage({ exitCode: result ?? 0 }); port.close();
  }
 } catch (error) {
  port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  port.close();
 }
}
