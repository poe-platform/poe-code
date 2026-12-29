/// <reference lib="dom" preserve="true" />
import { createMediaWorker } from '#platform';
import { sendReply } from './transport.js';
export { loadMediaAssets, readMediaBytes, readCompressedMediaBytes } from '#platform';
import { PythonFileSystem, PythonStatTranslator, readBytes, FsError, type FuseEntry } from '@poe-code/safe-fs/core';
import { commandRuntimeIdentity, type CommandContext, type CommandResult } from 'safe-bash-contracts';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { writeBytes } from 'safe-bash-contracts/io';
import { yieldTurn } from 'safe-bash-contracts/yield';

export { commandRuntimeIdentity };
import type { MediaWasmLimits } from './options.js';
export { mediaWasmLimits, type MediaWasmLimits, type MediaWasmByteLoader } from './options.js';

export interface MediaWasmRuntime {
  readonly source: string;
  readonly module: WebAssembly.Module | Promise<WebAssembly.Module>;
  readonly threaded: boolean;
}

export async function runMediaWasm(context: CommandContext, runtimeOrLoader: MediaWasmRuntime | ((signal: AbortSignal) => Promise<MediaWasmRuntime>),
  limits: MediaWasmLimits, args: readonly string[] = context.args): Promise<CommandResult> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  // Admit the Wasm ceiling and transport before allocating or starting workers.
  // Keep caller rejection outside command-error handling.
  const releaseMemory = context.memoryBudget?.reserve(limits.memoryBytes + 2 * 65536);
  try {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    let budgetFailed = false;
    let budgetFailure: unknown;
    const checkBudget = (inputBytes?: number) => {
      if (budgetFailed) throw budgetFailure;
      try {
        context.checkBudget?.();
        if (inputBytes !== undefined) context.inputBudget?.check(inputBytes);
      }
      catch (error) {
        budgetFailed = true;
        budgetFailure = error;
        controller.abort(error);
        throw error;
      }
    };
    const shared = new SharedArrayBuffer(16 + 65536);
    const control = new Int32Array(shared, 0, 4), payload = new Uint8Array(shared, 16);
    const pending = new Set<Promise<void>>();
    let terminateWorker: (() => Promise<void>) | undefined;
    let service: PythonFileSystem | undefined;
    let closing: Promise<void> | undefined;
    let rejectRun: ((reason: unknown) => void) | undefined;
    let outputFailed = false;
    let outputFailure: unknown;
    const output = createOutputOperation({ signal }, context.stdout);
    const diagnostic = createOutputOperation({ signal }, context.stderr);
    const input = readBytes(context.stdin, signal)[Symbol.asyncIterator]();
    let fragment = new Uint8Array(), offset = 0, inputBytes = 0, outputBytes = 0, fileBytes = 0, operations = 0;
    const metadata = new PythonStatTranslator(limits.maxOperations);
    const inputFiles = new Map<number, { size: number; type: FuseEntry['attr']['type']; charged: boolean }>();
    const inputHandles = new Map<number, number>();
    const close = (): Promise<void> => closing ??= (async () => {
      controller.abort(new Error('Media worker retired'));
      Atomics.store(control, 1, 1);
      Atomics.store(control, 0, -1);
      Atomics.notify(control, 0);
      const termination = terminateWorker?.();
      const results = await Promise.allSettled([termination, ...pending, service?.close(), output.close(), diagnostic.close(), input.return?.(undefined)]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    })();
    const abort = () => {
      clearInterval(budgetTimer);
      Atomics.store(control, 1, 1);
      Atomics.store(control, 0, -1);
      Atomics.notify(control, 0);
      rejectRun?.(signal.reason);
    };
    // Wasm can compute without making a filesystem or output request.
    const budgetTimer = context.checkBudget ? setInterval(() => {
      try { checkBudget(); } catch { /* The abort listener retires the worker. */ }
    }, 10) : undefined;
    const timeout = limits.timeoutMs === Infinity ? undefined : setTimeout(() => controller.abort(new Error('Media execution deadline exceeded')), limits.timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    const charge = (value: number, maximum: number, kind: string) => {
      if (value <= maximum) return;
      const error = new Error(`Media ${kind} limit exceeded`);
      controller.abort(error);
      throw error;
    };
    try {
      context.registerCleanup?.(close);
      const runtime = typeof runtimeOrLoader === 'function' ? await runtimeOrLoader(signal) : runtimeOrLoader;
      signal.throwIfAborted();
      const module = await new Promise<WebAssembly.Module>((resolve, reject) => {
        rejectRun = reject;
        signal.throwIfAborted();
        // Retire this invocation without cancelling a shared compilation.
        Promise.resolve(runtime.module).then(resolve, reject);
      });
      signal.throwIfAborted();
      // The worker waits for each reply, so acquisition admission is scoped to
      // one open request and never changes ordinary reads or later writes.
      let synchronizedOpen = false;
      const filesystem = new Proxy(context.fs, { get(fs, key) {
        if (key === 'open') return (ino: Parameters<typeof fs.open>[0], options: Parameters<typeof fs.open>[1]) =>
          fs.open(ino, synchronizedOpen ? { ...options, synchronization: 'all' } : options);
        if (key === 'create' && fs.create) return (parent: Parameters<NonNullable<typeof fs.create>>[0], name: Uint8Array, options: Parameters<NonNullable<typeof fs.create>>[2]) =>
          fs.create!(parent, name, synchronizedOpen ? { ...options, synchronization: 'all' } : options);
        if (key === 'access') return (ino: Parameters<typeof fs.access>[0], mask: number, options: Parameters<typeof fs.access>[2]) =>
          fs.access(ino, mask, synchronizedOpen ? { ...options, synchronization: 'all' } : options);
        if (key === 'fsync' && fs.fsync) return async (ino: Parameters<NonNullable<typeof fs.fsync>>[0], fh: Parameters<NonNullable<typeof fs.fsync>>[1], dataOnly: boolean, options: Parameters<NonNullable<typeof fs.fsync>>[3]) => {
          await fs.flush?.(ino, fh, options);
          await fs.fsync!(ino, fh, dataOnly, options);
        };
        const value = Reflect.get(fs, key, fs);
        return typeof value === 'function' ? value.bind(fs) : value;
      } });
      service = new PythonFileSystem(filesystem, { cwd: context.cwd, signal,
        maxTransferBytes: 65536, maxOpenFiles: limits.maxOpenFiles, maxDirectoryEntries: limits.maxDirectoryEntries ?? Infinity,
        write: (bytes, perform) => writeFileOutputCounted(context, bytes, perform) });
      const dispatch = async ({ op, args: requestArgs }: { op: string; args: unknown[] }): Promise<unknown> => {
        signal.throwIfAborted();
        checkBudget();
        charge(++operations, limits.maxOperations, 'operation');
        if (op === 'stdin') {
          const length = requestArgs[0] as number;
          if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new TypeError('Invalid media read');
          if (length === 0) return new Uint8Array();
          let pulls = 0;
          while (offset === fragment.length) {
            // Ready empty chunks consume no byte budget but must let host cancellation run.
            if (pulls === 64) { await yieldTurn(signal); pulls = 0; }
            pulls++;
            const next = await input.next();
            signal.throwIfAborted();
            if (next.done) return new Uint8Array();
            inputBytes += next.value.length;
            checkBudget(inputBytes);
            charge(inputBytes, limits.maxInputBytes, 'input');
            fragment = new Uint8Array(next.value); offset = 0;
          }
          const end = Math.min(offset + length, fragment.length);
          const bytes = fragment.subarray(offset, end); offset = end;
          if (offset === fragment.length) { fragment = new Uint8Array(); offset = 0; }
          return bytes;
        }
        if (op === 'stdout' || op === 'stderr') {
          const bytes = requestArgs[0];
          if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new TypeError('Invalid media write');
          outputBytes += bytes.length; charge(outputBytes, limits.maxOutputBytes, 'output');
          try {
            await writeBytes(op === 'stdout' ? output.output : diagnostic.output, bytes, signal);
          } catch (error) {
            outputFailed = true;
            outputFailure = error;
            controller.abort(error);
            throw error;
          }
          return bytes.length;
        }
        if (op === 'truncate' || op === 'ftruncate') charge(requestArgs[1] as number, limits.maxFileBytes, 'file');
        if (op === 'write') {
          const bytes = requestArgs[1] as Uint8Array;
          fileBytes += bytes.length; charge(fileBytes, limits.maxFileBytes, 'file write');
          const position = requestArgs[2];
          if (typeof position === 'number') charge(position + bytes.length, limits.maxFileBytes, 'file');
        }
        if (op === 'openSynchronized') {
          if (!context.fs.fsync) throw new FsError('ENOTSUP');
          synchronizedOpen = true;
          op = 'open';
        }
        let value: unknown;
        try { value = await service!.dispatch({ op, args: requestArgs }); }
        finally { synchronizedOpen = false; }
        if (op === 'open') {
          const entry = metadata.translate(await service!.dispatch({ op: 'fstat', args: [value] }) as FuseEntry);
          inputHandles.set(value as number, entry.ino);
          // Retain the initial size across seeks and reopen. A file created by
          // this invocation starts empty; reading its scratch is not new input.
          if (!inputFiles.has(entry.ino)) inputFiles.set(entry.ino, { size: entry.size, type: entry.type, charged: false });
        }
        if (op === 'close') inputHandles.delete(requestArgs[0] as number);
        if (op === 'read' && (value as Uint8Array).length) {
          const file = inputFiles.get(inputHandles.get(requestArgs[0] as number)!)!;
          if (file.type !== 'file' || !file.charged) {
            file.charged = true;
            inputBytes += file.type === 'file' ? file.size : (value as Uint8Array).length;
            checkBudget(inputBytes);
            charge(inputBytes, limits.maxInputBytes, 'input');
          }
        }
        if (op === 'stat' || op === 'lstat' || op === 'fstat' || op === 'directoryLookup') return metadata.translate(value as FuseEntry);
        return value;
      };
      const result = new Promise<number>((resolve, reject) => {
        rejectRun = reject;
        terminateWorker = createMediaWorker(runtime, {
          module, source: runtime.source, threaded: runtime.threaded,
          shared, args: [...args], command: context.command, cwd: context.cwd,
          env: { ...context.env }, memoryBytes: limits.memoryBytes,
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
              checkBudget();
              if (budgetFailed || signal.aborted) return;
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
      const exitCode = (await result) & 255;
      checkBudget();
      return { exitCode };
    } catch (error) {
      if (budgetFailed) throw budgetFailure;
      if (context.signal.aborted) throw context.signal.reason;
      if (outputFailed) throw outputFailure;
      await writeBytes(context.stderr, new TextEncoder().encode(`${context.command}: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
      return { exitCode: 1 };
    } finally {
      clearInterval(budgetTimer);
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      await close();
    }
  } finally { releaseMemory?.(); }
}
