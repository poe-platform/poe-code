import { readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { MessageChannel, Worker } from 'node:worker_threads';
import { FsError, PythonFileSystem, PythonStatTranslator, listenForAbort, readBytes, type FuseEntry, type FuseFileHandle } from '@poe-code/safe-fs/core';
import { setattrFusePath } from '@poe-code/safe-fs/runtime-core';
import type { CommandDefinition, VirtualShellPlugin } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { yieldTurn } from 'safe-bash-contracts/yield';
import { limitRubyMemory } from './wasm.js';

export interface RubyLimits {
  memoryBytes: number;
  sourceBytes: number;
  outputBytes: number;
  fileBytes: number;
  operations: number;
  openFiles: number;
  directoryEntries: number;
  timeoutMs?: number;
}
export type RubyLibrary = Readonly<Record<string, () => Promise<ReadonlyMap<string, Uint8Array>>>>;
export interface RubyCommandsOptions {
  readonly libraries?: readonly RubyLibrary[];
  readonly limits?: Partial<RubyLimits>;
  readonly replace?: boolean;
}
const defaults: RubyLimits = {
  memoryBytes: 256 * 1024 * 1024, sourceBytes: 32 * 1024 * 1024,
  outputBytes: 1024 * 1024, fileBytes: 64 * 1024 * 1024,
  operations: 1000000, openFiles: 128, directoryEntries: 10000,
};
const encoder = new TextEncoder();
// This package owns one prepared artifact. Reuse its immutable module per memory
// maximum; Bun's first worker teardown is expensive for each new compiled module.
const modules = new Map<number, Promise<WebAssembly.Module>>();

export function createRubyCommand(options: RubyCommandsOptions = {}): CommandDefinition {
  const limits = { ...defaults, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if ((!Object.hasOwn(defaults, name) && name !== 'timeoutMs') || !Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid Ruby limit: ${name}`);
  }
  if (limits.memoryBytes % 65536 || limits.memoryBytes > 2 ** 32) throw new RangeError('Ruby memoryBytes must be a multiple of 65536, at most 4 GiB');
  const libraries = new Map<string, RubyLibrary[string]>();
  for (const selection of options.libraries ?? []) for (const [name, loader] of Object.entries(selection)) {
    if (!name || [...name].some(character => !'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'.includes(character))) throw new TypeError(`Invalid Ruby library: ${name}`);
    if (typeof loader !== 'function') throw new TypeError(`Invalid Ruby library loader: ${name}`);
    if (libraries.has(name) && libraries.get(name) !== loader) throw new TypeError(`Conflicting Ruby library: ${name}`);
    libraries.set(name, loader);
  }
  return { name: 'ruby', description: 'Run Ruby with virtual filesystem and shell I/O', async execute(context) {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    const timer = limits.timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(new Error('Ruby execution deadline exceeded')), limits.timeoutMs);
    let worker: Worker | undefined;
    let ports: MessageChannel | undefined;
    let service: PythonFileSystem | undefined;
    let output: ReturnType<typeof createOutputOperation> | undefined;
    let diagnostic: ReturnType<typeof createOutputOperation> | undefined;
    let closing: Promise<void> | undefined;
    let rejectRun: ((error: unknown) => void) | undefined;
    const control = new Int32Array(new SharedArrayBuffer(8));
    const pending = new Set<Promise<void>>();
    // A separate retained handle gives each open Ruby file its own lock owner.
    // SafeFS coordinates aliases and shared backing stores, not path strings.
    const locks = new Map<number, { ino: FuseEntry['ino']; fh: FuseFileHandle; writable: boolean }>();
    const releaseLock = async (handle: number) => {
      const lock = locks.get(handle);
      if (!lock) return;
      locks.delete(handle);
      try { await context.fs.releaseLocks!(lock.ino, lock.fh, lock); }
      finally { await context.fs.release(lock.ino, lock.fh); }
    };
    const input = readBytes(context.stdin, signal)[Symbol.asyncIterator]();
    let fragment = new Uint8Array(), offset = 0, inputBytes = 0, outputBytes = 0, fileBytes = 0;
    const close = (): Promise<void> => closing ??= (async () => {
      controller.abort(new Error('Ruby interpreter closed'));
      Atomics.store(control, 1, 1);
      Atomics.store(control, 0, -1); Atomics.notify(control, 0);
      const termination = worker?.terminate();
      ports?.port1.close(); ports?.port2.close();
      const results = await Promise.allSettled([termination, service?.close(), ...pending, output?.close(), diagnostic?.close()]);
      results.push(...await Promise.allSettled([...locks.keys()].map(releaseLock)));
      await input.return?.(undefined);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    })();
    context.registerCleanup?.(close);
    const aborted = () => {
      Atomics.store(control, 1, 1);
      Atomics.store(control, 0, -1); Atomics.notify(control, 0);
      rejectRun?.(signal.reason);
    };
    signal.addEventListener('abort', aborted, { once: true });
    const charge = (size: number, ceiling: number, name: string) => {
      if (size > ceiling) {
        const error = new Error(`Ruby ${name} limit exceeded`);
        controller.abort(error);
        throw error;
      }
    };
    const wait = async <T>(work: Promise<T>): Promise<T> => {
      let unsubscribe: (() => void) | undefined;
      try {
        return await new Promise<T>((resolve, reject) => {
          unsubscribe = listenForAbort(signal, () => reject(signal.reason));
          work.then(resolve, reject);
        });
      } finally { unsubscribe?.(); }
    };
    try {
      signal.throwIfAborted();
      output = createOutputOperation({ signal }, context.stdout);
      diagnostic = createOutputOperation({ signal }, context.stderr);
      // This existing service owns language-neutral file handles and FUSE operations.
      service = new PythonFileSystem(context.fs, { cwd: context.cwd, signal, maxTransferBytes: 65536,
        maxOpenFiles: limits.openFiles, maxDirectoryEntries: limits.directoryEntries,
        write: (bytes, perform) => writeFileOutputCounted(context, bytes, perform) });
      let sourceBytes = 0;
      for (const argument of context.args) { sourceBytes += encoder.encode(argument).length; charge(sourceBytes, limits.sourceBytes, 'source'); }
      const files = new Map<string, Uint8Array>();
      for (const load of libraries.values()) {
        signal.throwIfAborted();
        const payload = await wait(load());
        signal.throwIfAborted();
        for (const [path, bytes] of payload) {
          if (!path || path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..') || files.has(path)) throw new TypeError(`Invalid or conflicting Ruby library path: ${path}`);
          if (!(bytes instanceof Uint8Array)) throw new TypeError('Invalid Ruby library bytes');
          sourceBytes += bytes.byteLength; charge(sourceBytes, limits.sourceBytes, 'source');
          files.set(path, new Uint8Array(bytes));
        }
      }
      let module = modules.get(limits.memoryBytes);
      if (!module) {
        module = readFile(new URL('../dist/runtime/ruby.wasm.br', import.meta.url))
          .then(bytes => WebAssembly.compile(limitRubyMemory(brotliDecompressSync(bytes), limits.memoryBytes)))
          .catch(error => { modules.delete(limits.memoryBytes); throw error; });
        modules.set(limits.memoryBytes, module);
      }
      const compiled = await wait(module);
      signal.throwIfAborted();
      const metadata = new PythonStatTranslator(limits.operations);
      ports = new MessageChannel();
      const dispatch = async (request: { op: string; args: any[] }): Promise<unknown> => {
        signal.throwIfAborted();
        const { op } = request;
        const directories: { directory?: number; targetDirectory?: number } = {};
        const args = request.args.map((value, index) => {
          if (!value || typeof value !== 'object' || !('directory' in value)) return value;
          directories[index === 1 && (op === 'rename' || op === 'link') ? 'targetDirectory' : 'directory'] = value.directory;
          return value.path;
        });
        if (op === 'flock') {
          const [handle, operation] = args as [number, number];
          if (!context.fs.setlk || !context.fs.releaseLocks) throw new FsError('ENOTSUP');
          if (operation === 8) return releaseLock(handle);
          let lock = locks.get(handle);
          if (lock && operation === 2 && !lock.writable) { await releaseLock(handle); lock = undefined; }
          if (!lock) {
            const { ino } = await service!.dispatch({ op: 'fstat', args: [handle] }) as FuseEntry;
            const fh = await context.fs.open(ino, { access: operation === 2 ? 'readwrite' : 'read', signal });
            lock = { ino, fh, writable: operation === 2 };
            locks.set(handle, lock);
          }
          return context.fs.setlk(lock.ino, lock.fh, lock, { type: operation === 2 ? 'write' : 'read', start: 0n, end: null }, { signal });
        }
        if (op === 'close') {
          try { return await service!.dispatch({ op, args }); }
          finally { await releaseLock(args[0] as number); }
        }
        if (op === 'stdin') {
          const length = args[0] as number;
          if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new TypeError('Invalid Ruby input request');
          if (length === 0) return new Uint8Array();
          let pulls = 0;
          while (offset === fragment.length) {
            if (++pulls % 128 === 0) await yieldTurn(signal);
            const next = await input.next();
            signal.throwIfAborted();
            if (next.done) return new Uint8Array();
            inputBytes += next.value.length;
            context.inputBudget?.check(inputBytes);
            charge(inputBytes, limits.fileBytes, 'input');
            fragment = new Uint8Array(next.value); offset = 0;
          }
          const end = Math.min(fragment.length, offset + length);
          const bytes = fragment.slice(offset, end); offset = end;
          return bytes;
        }
        if (op === 'stdout' || op === 'stderr') {
          const bytes = args[0] as Uint8Array;
          if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new TypeError('Invalid Ruby output request');
          outputBytes += bytes.length; charge(outputBytes, limits.outputBytes, 'output');
          await writeBytes(op === 'stdout' ? output!.output : diagnostic!.output, bytes, signal);
          return bytes.length;
        }
        if (op === 'setTimes') {
          const [target, changes, followFinal] = args;
          if (typeof target === 'string') {
            const root = directories.directory === undefined ? undefined
              : (await service!.dispatch({ op: 'fstat', args: [directories.directory] }) as FuseEntry).ino;
            await setattrFusePath(context.fs, target, changes, { signal, followFinal, ...(root === undefined ? {} : { root }) });
            return;
          }
          const entry = await service!.dispatch({ op: 'fstat', args: [target] }) as FuseEntry;
          if (!context.fs.setattr) throw new FsError('ENOTSUP');
          await context.fs.setattr(entry.ino, changes, undefined, { signal });
          return;
        }
        if (op === 'ftruncate') charge(args[1] as number, limits.fileBytes, 'file size');
        if (op === 'write') {
          const size = (args[1] as Uint8Array).length;
          const position = args[2] === null ? ((await service!.dispatch({ op: 'fstat', args: [args[0]] })) as FuseEntry).attr.size : BigInt(args[2]);
          if (position + BigInt(size) > BigInt(limits.fileBytes)) charge(Infinity, limits.fileBytes, 'file size');
          fileBytes += size; charge(fileBytes, limits.fileBytes, 'file');
        }
        const value = await service!.dispatch({ op, args, ...directories });
        if (op === 'read') { fileBytes += (value as Uint8Array).length; charge(fileBytes, limits.fileBytes, 'file'); }
        if (op === 'stat' || op === 'lstat' || op === 'fstat') {
          const entry = value as FuseEntry;
          const { ino, dev } = metadata.translate(entry);
          const { type, size, nlink, atimeNs, mtimeNs, ctimeNs } = entry.attr;
          return { ino: BigInt(ino), dev: BigInt(dev), attr: { type, size, nlink, atimeNs, mtimeNs, ctimeNs } };
        }
        return value;
      };
      const port = ports.port1;
      port.on('message', request => {
        const task = (async () => {
          let reply: unknown;
          try { reply = { value: await dispatch(request) }; }
          catch (error) { reply = { error: { message: String(error), code: (error as { code?: string }).code } }; }
          if (!signal.aborted && !closing) { port.postMessage(reply); Atomics.store(control, 0, 1); Atomics.notify(control, 0); }
        })();
        pending.add(task);
        void task.then(() => pending.delete(task), error => { pending.delete(task); controller.abort(error); });
      });
      const result = new Promise<number>((resolve, reject) => {
        rejectRun = reject;
        worker = new Worker(new URL('../dist/worker.js', import.meta.url), { workerData: {
          module: compiled, control, port: ports!.port2, files, args: [...context.args], cwd: context.cwd,
          env: { ...context.env }, operations: limits.operations, openFiles: limits.openFiles,
        }, transferList: [ports!.port2], execArgv: [] });
        worker.on('message', message => message.error ? reject(new Error(message.error)) : resolve(message.exitCode));
        worker.on('error', reject);
        worker.on('exit', code => reject(new Error(`Ruby worker exited unexpectedly (${code})`)));
        if (signal.aborted) reject(signal.reason);
      });
      return { exitCode: await result };
    } catch (error) {
      if (context.signal.aborted) throw context.signal.reason;
      await writeBytes(context.stderr, encoder.encode(`ruby: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
      return { exitCode: 1 };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      await close();
    }
  } };
}

export function createRubyCommands(options: RubyCommandsOptions = {}): readonly CommandDefinition[] {
  return [createRubyCommand(options)];
}
export function rubyCommands(options: RubyCommandsOptions = {}): VirtualShellPlugin {
  const command = createRubyCommand(options);
  return { name: 'ruby-commands', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
