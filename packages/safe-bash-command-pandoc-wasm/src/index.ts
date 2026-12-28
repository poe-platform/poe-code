import { loadPandocAsset, createPandocWorker } from '#platform';
import { sendReply } from './transport.js';
import { workerSource } from './worker-source.js';
import { FsError, PythonFileSystem, PythonStatTranslator, listenForAbort, readBytes, type FuseEntry } from '@poe-code/safe-fs/core';
import { setattrFusePath } from '@poe-code/safe-fs/runtime-core';
import { commandRuntimeIdentity, type CommandDefinition, type VirtualShellPlugin } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { limitPandocMemory } from './wasm.js';
import { chunkedHtmlOutput, extractChunkedHtml } from './chunkedhtml.js';

export interface PandocLimits {
  memoryBytes: number;
  sourceBytes: number;
  outputBytes: number;
  fileBytes: number;
  operations: number;
  openFiles: number;
  directoryEntries: number;
  timeoutMs: number;
}
export { commandRuntimeIdentity };
export interface PandocCommandsOptions {
  readonly limits?: Partial<PandocLimits>;
  readonly replace?: boolean;
}
const defaults: PandocLimits = {
  memoryBytes: 256 * 1024 * 1024, sourceBytes: 32 * 1024 * 1024,
  outputBytes: 1024 * 1024, fileBytes: 64 * 1024 * 1024,
  operations: 1000000, openFiles: 128, directoryEntries: 10000, timeoutMs: 30000,
};
const encoder = new TextEncoder();

export function createPandocCommand(options: PandocCommandsOptions = {}): CommandDefinition {
  const limits = { ...defaults, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (!Object.hasOwn(defaults, name) || !Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid Pandoc limit: ${name}`);
  }
  if (limits.memoryBytes % 65536 || limits.memoryBytes > 2 ** 32) throw new RangeError('Pandoc memoryBytes must be a multiple of 65536, at most 4 GiB');
  let module: Promise<WebAssembly.Module> | undefined;
  return { name: 'pandoc', runtimeIdentity: commandRuntimeIdentity, description: 'Convert documents with upstream Pandoc WebAssembly', async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const releaseMemory = context.memoryBudget?.reserve(limits.memoryBytes + 2 * 65536);
    try {
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      let terminateWorker: (() => Promise<void>) | undefined;
      let service: PythonFileSystem | undefined;
      let output: ReturnType<typeof createOutputOperation> | undefined;
      let diagnostic: ReturnType<typeof createOutputOperation> | undefined;
      let closing: Promise<void> | undefined;
      let rejectRun: ((error: unknown) => void) | undefined;
      const shared = new SharedArrayBuffer(16 + 65536);
      const control = new Int32Array(shared, 0, 4), payload = new Uint8Array(shared, 16);
      const timer = setTimeout(() => controller.abort(new Error('Pandoc execution deadline exceeded')), limits.timeoutMs);
      let outputFailed = false, budgetFailed = false;
      let outputFailure: unknown, budgetFailure: unknown;
      const checkBudget = (inputBytes?: number) => {
        try {
          context.checkBudget?.();
          if (inputBytes !== undefined) context.inputBudget?.check(inputBytes);
        } catch (error) {
          budgetFailed = true; budgetFailure = error;
          controller.abort(error); throw error;
        }
      };
      const budgetTimer = context.checkBudget ? setInterval(() => {
        try { checkBudget(); } catch { /* Abort retires the worker. */ }
      }, 10) : undefined;
      const pending = new Set<Promise<void>>();
      const input = readBytes(context.stdin, signal)[Symbol.asyncIterator]();
      let fragment = new Uint8Array(), offset = 0, inputBytes = 0, outputBytes = 0, fileBytes = 0;
      const chunked = chunkedHtmlOutput(context.args);
      const archive: Uint8Array[] = [], archiveMemory: (() => void)[] = [];
      const close = (): Promise<void> => closing ??= (async () => {
        controller.abort(new Error('Pandoc interpreter closed'));
        Atomics.store(control, 1, 1);
        Atomics.store(control, 0, -1); Atomics.notify(control, 0);
        const termination = terminateWorker?.();
        const results = await Promise.allSettled([termination, service?.close(), ...pending, output?.close(), diagnostic?.close()]);
        for (const release of archiveMemory) release();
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
          const error = new Error(`Pandoc ${name} limit exceeded`);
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
        for (const argument of [...(chunked?.args ?? context.args), context.cwd, ...Object.entries(context.env).flat()]) {
          if (argument.includes('\0')) throw new TypeError('Pandoc arguments and environment cannot contain NUL');
          sourceBytes += encoder.encode(argument).length + 1;
          charge(sourceBytes, limits.sourceBytes, 'source');
        }
        module ??= loadPandocAsset(new URL('./runtime/pandoc.wasm', import.meta.url))
          .then(bytes => WebAssembly.compile(limitPandocMemory(bytes, limits.memoryBytes)));
        const compiled = await wait(module);
        signal.throwIfAborted();
        const metadata = new PythonStatTranslator(limits.operations);
        const dispatch = async (request: { op: string; args: any[] }): Promise<unknown> => {
          signal.throwIfAborted();
          checkBudget();
          const { op } = request;
          const directories: { directory?: number; targetDirectory?: number } = {};
          const args = request.args.map((value, index) => {
            if (!value || typeof value !== 'object' || !('directory' in value)) return value;
            directories[index === 1 && (op === 'rename' || op === 'link') ? 'targetDirectory' : 'directory'] = value.directory;
            return value.path;
          });
          if (op === 'stdin') {
            const length = args[0] as number;
            if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new TypeError('Invalid Pandoc input request');
            if (length === 0) return new Uint8Array();
            while (offset === fragment.length) {
              const next = await input.next();
              signal.throwIfAborted();
              if (next.done) return new Uint8Array();
              inputBytes += next.value.length;
              checkBudget(inputBytes);
              charge(inputBytes, limits.fileBytes, 'input');
              fragment = new Uint8Array(next.value); offset = 0;
            }
            const end = Math.min(fragment.length, offset + length);
            const bytes = fragment.slice(offset, end); offset = end;
            return bytes;
          }
          if (op === 'stdout' || op === 'stderr') {
            const bytes = args[0] as Uint8Array;
            if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new TypeError('Invalid Pandoc output request');
            if (chunked && op === 'stdout') {
              fileBytes += bytes.length; charge(fileBytes, limits.fileBytes, 'file');
              const release = context.memoryBudget?.reserve(bytes.length);
              if (release) archiveMemory.push(release);
              archive.push(bytes);
              return bytes.length;
            }
            outputBytes += bytes.length; charge(outputBytes, limits.outputBytes, 'output');
            try { await writeBytes(op === 'stdout' ? output!.output : diagnostic!.output, bytes, signal); }
            catch (error) { outputFailed = true; outputFailure = error; controller.abort(error); throw error; }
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
          if (op === 'read') {
            const size = (value as Uint8Array).length;
            fileBytes += size; charge(fileBytes, limits.fileBytes, 'file');
            inputBytes += size; checkBudget(inputBytes);
          }
          if (op === 'stat' || op === 'lstat' || op === 'fstat') {
            const entry = value as FuseEntry;
            const { ino, dev } = metadata.translate(entry);
            const { type, size, nlink, atimeNs, mtimeNs, ctimeNs } = entry.attr;
            return { ino: BigInt(ino), dev: BigInt(dev), attr: { type, size, nlink, atimeNs, mtimeNs, ctimeNs } };
          }
          return value;
        };
        const result = new Promise<number>((resolve, reject) => {
          rejectRun = reject;
          terminateWorker = createPandocWorker(workerSource, {
            module: compiled, shared, args: chunked?.args ?? [...context.args], cwd: context.cwd,
            env: { ...context.env }, operations: limits.operations, openFiles: limits.openFiles,
          }, message => {
            if (!message.op) {
              if (message.error) reject(new Error(message.error));
              else resolve(message.exitCode);
              return;
            }
            const task = (async () => {
              let value: unknown, failure: { message: string; code?: string } | undefined;
              try { value = await dispatch(message); }
              catch (error) {
                const code = (error as { code?: string }).code;
                failure = { message: String(error), ...(code === undefined ? {} : { code }) };
              }
              if (!signal.aborted && !closing) await sendReply(control, payload, value, failure);
            })();
            pending.add(task);
            void task.then(() => pending.delete(task), error => { pending.delete(task); controller.abort(error); });
          }, reject);
          if (signal.aborted) reject(signal.reason);
        });
        const exitCode = await result;
        if (exitCode === 0 && chunked) await extractChunkedHtml(archive, chunked.path, context, signal,
          limits.directoryEntries, bytes => {
            fileBytes += bytes; charge(fileBytes, limits.fileBytes, 'file');
          });
        return { exitCode };
      } catch (error) {
        if (context.signal.aborted) throw context.signal.reason;
        if (outputFailed) throw outputFailure;
        if (budgetFailed) throw budgetFailure;
        await writeBytes(context.stderr, encoder.encode(`pandoc: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
        return { exitCode: 1 };
      } finally {
        clearTimeout(timer);
        clearInterval(budgetTimer);
        signal.removeEventListener('abort', aborted);
        await close();
      }
    } finally { releaseMemory?.(); }
  } };
}

export function createPandocCommands(options: PandocCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPandocCommand(options)];
}
export function pandocCommands(options: PandocCommandsOptions = {}): VirtualShellPlugin {
  const command = createPandocCommand(options);
  return { name: 'pandoc-wasm-commands', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
