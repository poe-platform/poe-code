import { mountPythonFileSystem } from '@poe-code/safe-fs/core';
import { parentPort, workerData, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';

// Emscripten's FS objects are its own dynamic ABI. Never expose a host filesystem.
const start = workerData as { module: WebAssembly.Module; source: string; threaded: boolean;
  control: Int32Array; port: MessagePort; args: string[]; command: string; cwd: string;
  env: Record<string, string>; memoryBytes: number };
const errno: Record<string, number> = { EACCES: 2, EBADF: 8, EEXIST: 20, EFBIG: 22, EINVAL: 28,
  EIO: 29, EISDIR: 31, ELOOP: 32, EMFILE: 33, ENAMETOOLONG: 37, ENODEV: 43,
  ENOENT: 44, ENOMEM: 48, ENOSPC: 51, ENOSYS: 52, ENOTDIR: 54, ENOTEMPTY: 55,
  EOVERFLOW: 61, ENOTSUP: 138, EPERM: 63, EPIPE: 64, EROFS: 69, ESPIPE: 70, EXDEV: 75 };

async function main() {
  const createRuntime = (globalThis as any).__mediaCreate;
  function request(op: string, ...args: unknown[]): any {
    if (Atomics.load(start.control, 1)) throw new Error('Media execution cancelled');
    Atomics.store(start.control, 0, 0);
    start.port.postMessage({ op, args });
    while (Atomics.load(start.control, 0) === 0 && !Atomics.load(start.control, 1)) Atomics.wait(start.control, 0, 0);
    if (Atomics.load(start.control, 1)) throw new Error('Media execution cancelled');
    const reply = receiveMessageOnPort(start.port)?.message;
    if (!reply) throw new Error('Media filesystem reply missing');
    if (reply.error) throw Object.assign(new Error(reply.error.message), {
      name: 'ErrnoError', errno: errno[reply.error.code] ?? errno.EIO,
    });
    return reply.value;
  }
  const memory = new WebAssembly.Memory({ initial: 512, maximum: start.memoryBytes / 65536, shared: start.threaded });
  const runtime = await createRuntime({ noInitialRun: true, thisProgram: start.command, wasmMemory: memory,
    workerSource: start.source,
    preRun: [(module: any) => Object.assign(module.ENV, start.env, { HOME: start.cwd, TMPDIR: start.env.TMPDIR ?? start.cwd })],
    instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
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
    onExit(exitCode: number) { parentPort!.postMessage({ exitCode }); start.port.close(); parentPort!.close(); },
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
  mountPythonFileSystem(FS, { request, cwd: start.cwd, runtimeMount: '/.media-runtime',
    maxTransferBytes: 65536, errno, synchronizationFlags: 1052672, runtimeModule: runtime });
  const result = runtime.callMain([...start.args]);
  if (!start.threaded) {
    parentPort!.postMessage({ exitCode: result ?? 0 }); start.port.close(); parentPort!.close();
  }
}
void main().catch(error => {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
  start.port.close(); parentPort!.close();
});
