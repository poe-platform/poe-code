/// <reference lib="dom" preserve="true" />
import { MessageChannel, Worker } from 'node:worker_threads';
import { PythonFileSystem, PythonStatTranslator, readBytes, type FuseEntry } from '@poe-code/safe-fs/core';
import { commandRuntimeIdentity, type CommandContext, type CommandResult } from 'safe-bash-contracts';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { writeBytes } from 'safe-bash-contracts/io';
import { workerSource } from './worker-source.js';

export { commandRuntimeIdentity };

export interface MediaWasmLimits {
  readonly memoryBytes: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFileBytes: number;
  readonly maxOpenFiles: number;
  readonly maxOperations: number;
  readonly timeoutMs: number;
}

export interface MediaWasmRuntime {
  readonly source: string;
  readonly module: WebAssembly.Module;
  readonly threaded: boolean;
}

export function mediaWasmLimits(values: Partial<MediaWasmLimits> = {}): MediaWasmLimits {
  const limits = { memoryBytes: 256 * 1024 * 1024, maxInputBytes: 512 * 1024 * 1024,
    maxOutputBytes: 512 * 1024 * 1024, maxFileBytes: 512 * 1024 * 1024,
    maxOpenFiles: 64, maxOperations: 1000000, timeoutMs: 300000, ...values };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`Invalid media limit: ${name}`);
  }
  if (limits.memoryBytes < 32 * 1024 * 1024 || limits.memoryBytes > 256 * 1024 * 1024 || limits.memoryBytes % 65536) {
    throw new RangeError('Media memoryBytes must be a multiple of 65536 between 32 and 256 MiB');
  }
  return limits;
}

export async function runMediaWasm(context: CommandContext, runtime: MediaWasmRuntime,
  limits: MediaWasmLimits, args: readonly string[] = context.args): Promise<CommandResult> {
  context.signal.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([context.signal, controller.signal]);
  const timeout = setTimeout(() => controller.abort(new Error('Media execution deadline exceeded')), limits.timeoutMs);
  const control = new Int32Array(new SharedArrayBuffer(8));
  const ports = new MessageChannel();
  const pending = new Set<Promise<void>>();
  let worker: Worker | undefined;
  let service: PythonFileSystem | undefined;
  let releaseMemory: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  let rejectRun: ((reason: unknown) => void) | undefined;
  const output = createOutputOperation({ signal }, context.stdout);
  const diagnostic = createOutputOperation({ signal }, context.stderr);
  const input = readBytes(context.stdin, signal)[Symbol.asyncIterator]();
  let fragment = new Uint8Array(), offset = 0, inputBytes = 0, outputBytes = 0, fileBytes = 0, operations = 0;
  const metadata = new PythonStatTranslator(limits.maxOperations);
  const close = (): Promise<void> => closing ??= (async () => {
    controller.abort(new Error('Media worker retired'));
    Atomics.store(control, 1, 1);
    Atomics.store(control, 0, -1);
    Atomics.notify(control, 0);
    const termination = worker?.terminate();
    ports.port1.close(); ports.port2.close();
    const results = await Promise.allSettled([termination, ...pending, service?.close(), output.close(), diagnostic.close(), input.return?.(undefined)]);
    releaseMemory?.();
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  })();
  const abort = () => {
    Atomics.store(control, 1, 1);
    Atomics.store(control, 0, -1);
    Atomics.notify(control, 0);
    rejectRun?.(signal.reason);
  };
  signal.addEventListener('abort', abort, { once: true });
  const charge = (value: number, maximum: number, kind: string) => {
    if (value <= maximum) return;
    const error = new Error(`Media ${kind} limit exceeded`);
    controller.abort(error);
    throw error;
  };
  try {
    // A worker heap limit does not cover Wasm. Reserve its hard linear-memory
    // ceiling before starting; the imported Memory enforces that same ceiling.
    releaseMemory = context.memoryBudget?.reserve(limits.memoryBytes + 2 * 65536);
    context.registerCleanup?.(close);
    service = new PythonFileSystem(context.fs, { cwd: context.cwd, signal,
      maxTransferBytes: 65536, maxOpenFiles: limits.maxOpenFiles, maxDirectoryEntries: 10000,
      write: (bytes, perform) => writeFileOutputCounted(context, bytes, perform) });
    const dispatch = async ({ op, args: requestArgs }: { op: string; args: unknown[] }): Promise<unknown> => {
      signal.throwIfAborted();
      context.checkBudget?.();
      charge(++operations, limits.maxOperations, 'operation');
      if (op === 'stdin') {
        const length = requestArgs[0] as number;
        if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new TypeError('Invalid media read');
        if (length === 0) return new Uint8Array();
        while (offset === fragment.length) {
          const next = await input.next();
          signal.throwIfAborted();
          if (next.done) return new Uint8Array();
          inputBytes += next.value.length;
          context.inputBudget?.check(inputBytes);
          charge(inputBytes, limits.maxInputBytes, 'input');
          fragment = new Uint8Array(next.value); offset = 0;
        }
        const end = Math.min(offset + length, fragment.length);
        const bytes = fragment.slice(offset, end); offset = end;
        return bytes;
      }
      if (op === 'stdout' || op === 'stderr') {
        const bytes = requestArgs[0];
        if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new TypeError('Invalid media write');
        outputBytes += bytes.length; charge(outputBytes, limits.maxOutputBytes, 'output');
        await writeBytes(op === 'stdout' ? output.output : diagnostic.output, bytes, signal);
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
      if (op === 'read') {
        inputBytes += (value as Uint8Array).length;
        context.inputBudget?.check(inputBytes);
        charge(inputBytes, limits.maxInputBytes, 'input');
      }
      if (op === 'stat' || op === 'lstat' || op === 'fstat' || op === 'directoryLookup') return metadata.translate(value as FuseEntry);
      return value;
    };
    ports.port1.on('message', request => {
      const task = (async () => {
        let reply: unknown;
        try { reply = { value: await dispatch(request) }; }
        catch (error) { reply = { error: { message: String(error), code: (error as { code?: string }).code } }; }
        if (!signal.aborted && !closing) {
          ports.port1.postMessage(reply);
          Atomics.store(control, 0, 1); Atomics.notify(control, 0);
        }
      })();
      pending.add(task);
      void task.then(() => pending.delete(task), error => { pending.delete(task); controller.abort(error); });
    });
    const result = new Promise<number>((resolve, reject) => {
      rejectRun = reject;
      worker = new Worker(runtime.source + '\nglobalThis.__mediaCreate = module.exports;\n' + workerSource, { eval: true, execArgv: [], workerData: {
        module: runtime.module, source: runtime.source, threaded: runtime.threaded,
        control, port: ports.port2, args: [...args], command: context.command, cwd: context.cwd,
        env: { ...context.env }, memoryBytes: limits.memoryBytes,
      }, transferList: [ports.port2] });
      worker.on('message', message => message.error ? reject(new Error(message.error)) : resolve(message.exitCode));
      worker.on('error', reject);
      worker.on('exit', code => reject(new Error(`Media worker exited unexpectedly (${code})`)));
      if (signal.aborted) reject(signal.reason);
    });
    return { exitCode: (await result) & 255 };
  } catch (error) {
    if (context.signal.aborted) throw context.signal.reason;
    await writeBytes(context.stderr, new TextEncoder().encode(`${context.command}: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
    return { exitCode: 1 };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    await close();
  }
}
