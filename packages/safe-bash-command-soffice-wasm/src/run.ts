import { createSofficeWorker } from '#platform';
import { createDeviceFuseFileSystem, mkdirFusePath, removeFusePath } from '@poe-code/safe-fs/runtime-core';
import { sendReply } from './transport.js';
import { PythonFileSystem, PythonStatTranslator, readBytes, type FuseEntry } from '@poe-code/safe-fs/core';
import type { CommandContext, CommandResult } from 'safe-bash-contracts';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { writeBytes } from 'safe-bash-contracts/io';
import { workerSource } from './worker-source.js';
import type { preloadSofficeWasm, SofficeLimits, SofficeRuntime } from './index.js';
export async function runSofficeWasm(context: CommandContext, loadRuntime: typeof preloadSofficeWasm,
  limits: SofficeLimits, args: readonly string[] = context.args): Promise<CommandResult> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  const scratch = context.cwd + '/.soffice-' + crypto.randomUUID();
  // Reserve the fixed heap and two bounded asset copies before asset I/O or
  // compilation, including the first invocation in this process.
  const releaseMemory = context.memoryBudget?.reserve(limits.memoryBytes + 2 * 256 * 1024 * 1024 + 2 * 65536);
  let scratchCreated = false;
  try {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    let budgetFailed = false;
    let budgetFailure: unknown;
    const checkBudget = (inputBytes?: number) => {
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
      controller.abort(new Error('LibreOffice worker retired'));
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
    const timeout = setTimeout(() => controller.abort(new Error('LibreOffice execution deadline exceeded')), limits.timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    const charge = (value: number, maximum: number, kind: string) => {
      if (value <= maximum) return;
      const error = new Error(`LibreOffice ${kind} limit exceeded`);
      controller.abort(error);
      throw error;
    };
    try {
      context.registerCleanup?.(close);
      const runtime = await new Promise<SofficeRuntime>((resolve, reject) => {
        rejectRun = reject;
        void loadRuntime(undefined, undefined, signal).then(resolve, reject);
        if (signal.aborted) reject(signal.reason);
      });
      signal.throwIfAborted();
      await mkdirFusePath(context.fs, scratch, { mode: 0o700, signal });
      scratchCreated = true;
      signal.throwIfAborted();
      const filesystem = new Proxy(createDeviceFuseFileSystem(context.fs), { get(fs, key) {
        if (key === 'fsync' && fs.fsync) return async (ino: Parameters<NonNullable<typeof fs.fsync>>[0], fh: Parameters<NonNullable<typeof fs.fsync>>[1], dataOnly: boolean, options: Parameters<NonNullable<typeof fs.fsync>>[3]) => {
          await fs.flush?.(ino, fh, options);
          await fs.fsync!(ino, fh, dataOnly, options);
        };
        const value = Reflect.get(fs, key, fs);
        return typeof value === 'function' ? value.bind(fs) : value;
      } });
      service = new PythonFileSystem(filesystem, { cwd: context.cwd, signal,
        maxTransferBytes: 65536, maxOpenFiles: limits.maxOpenFiles, maxDirectoryEntries: 10000,
        write: (bytes, perform) => writeFileOutputCounted(context, bytes, perform) });
      const dispatch = async ({ op, args: requestArgs }: { op: string; args: unknown[] }): Promise<unknown> => {
        signal.throwIfAborted();
        checkBudget();
        charge(++operations, limits.maxOperations, 'operation');
        if (op === 'stdin') {
          const length = requestArgs[0] as number;
          if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new TypeError('Invalid LibreOffice read');
          if (length === 0) return new Uint8Array();
          while (offset === fragment.length) {
            const next = await input.next();
            signal.throwIfAborted();
            if (next.done) return new Uint8Array();
            inputBytes += next.value.length;
            checkBudget(inputBytes);
            charge(inputBytes, limits.maxInputBytes, 'input');
            fragment = new Uint8Array(next.value); offset = 0;
          }
          const end = Math.min(offset + length, fragment.length);
          const bytes = fragment.slice(offset, end); offset = end;
          return bytes;
        }
        if (op === 'stdout' || op === 'stderr') {
          const bytes = requestArgs[0];
          if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new TypeError('Invalid LibreOffice write');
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
        const value = await service!.dispatch({ op, args: requestArgs });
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
        terminateWorker = createSofficeWorker(workerSource, {
          wasm: runtime.wasm, source: runtime.source, data: runtime.data, metadata: runtime.metadata,
          shared, scratch, args: [...args], command: context.command, cwd: context.cwd,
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
              if (budgetFailed) return;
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
  } finally {
    try { if (scratchCreated) await removeFusePath(context.fs, scratch, { recursive: true, force: true }); }
    finally { releaseMemory?.(); }
  }
}
