import { PythonFileSystem, PythonStatTranslator, type FuseEntry } from '@poe-code/safe-fs/core';
import type { CommandContext, CommandDefinition, CommandResult } from 'safe-bash-contracts/command';
import { readBytes, writeBytes } from 'safe-bash-contracts/io';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { yieldTurn } from 'safe-bash-contracts/yield';
import { defaultPythonWorkerSource } from './default-worker.js';
import { encodePythonReply } from './reply.js';

const encoder = new TextEncoder();
const maxTransferBytes = 65536;
const maxFileBytes = 32 * 1024 * 1024;
const maxActiveMs = 30_000;
// Share immutable compiled code only; each invocation owns its worker and memory.
let compiledModule: WebAssembly.Module | undefined;

async function executeDefaultPython(context: CommandContext): Promise<CommandResult> {
  context.signal.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([context.signal, controller.signal]);
  const service = new PythonFileSystem(context.fs, {
    cwd: context.cwd, signal, maxTransferBytes, maxOpenFiles: 252, maxDirectoryEntries: 4096,
    write: (bytes, perform) => writeFileOutputCounted(context, bytes, perform),
  });
  const metadata = new PythonStatTranslator(4096);
  let worker: import('node:worker_threads').Worker | undefined;
  const input = readBytes(context.stdin, signal);
  let fragment = new Uint8Array();
  let offset = 0, inputBytes = 0;
  let outputFailure: unknown;
  let pending: Promise<void> | undefined;
  let onAbort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = maxActiveMs, resumed = 0;
  let finished = false;
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer); timer = undefined;
    remaining -= performance.now() - resumed;
  };
  const resume = () => {
    if (finished || signal.aborted) return;
    if (remaining <= 0) { controller.abort(new Error('Python active execution limit exceeded (30 seconds)')); return; }
    resumed = performance.now();
    timer = setTimeout(() => controller.abort(new Error('Python active execution limit exceeded (30 seconds)')), remaining);
  };
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    finished = true;
    pause();
    controller.abort(new Error('Python execution closed'));
    const results = await Promise.allSettled([worker?.terminate(), service.close(), pending, input.return(undefined)]);
    fragment = new Uint8Array();
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  })();
  context.registerCleanup?.(close);
  try {
    // Resolve trusted runtime assets only. Guest code receives no Node or JS bridge.
    const moduleName = ['node', 'module'].join(':');
    const workerName = ['node', 'worker_threads'].join(':');
    const [{ createRequire }, { Worker }] = await Promise.all([import(moduleName), import(workerName)]);
    const require = createRequire(import.meta.url);
    const shared = new SharedArrayBuffer(12 + maxTransferBytes);
    const control = new Int32Array(shared, 0, 3), payload = new Uint8Array(shared, 12);
    signal.throwIfAborted();
    worker = new Worker(defaultPythonWorkerSource, {
      eval: true, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: {
        shim: require.resolve('@bjorn3/browser_wasi_shim'),
        wasm: new URL('../dist/vendor/python.wasm.br', import.meta.url).href,
        module: compiledModule,
        command: context.command, args: [...context.args], cwd: context.cwd, env: { ...context.env },
        shared, maxTransferBytes, maxFileBytes,
      },
    });
    resume();
    const exitCode = await new Promise<number>((resolve, reject) => {
      onAbort = () => {
        Atomics.store(control, 2, 1);
        Atomics.store(control, 0, -1); Atomics.notify(control, 0);
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      worker!.on('error', reject);
      worker!.on('exit', code => reject(new Error(`Python worker exited unexpectedly (${code})`)));
      worker!.on('message', (message: { type?: string; module?: WebAssembly.Module; exitCode?: number; message?: string; op: string; args: unknown[] }) => {
        if (finished || signal.aborted) return;
        if (message.type === 'module' && message.module instanceof WebAssembly.Module) { compiledModule ??= message.module; return; }
        if (message.type === 'error') { reject(new Error(message.message)); return; }
        if (message.type === 'exit' && !pending && Number.isInteger(message.exitCode)) { finished = true; pause(); resolve(message.exitCode!); return; }
        if (pending || typeof message.op !== 'string' || !Array.isArray(message.args)) { reject(new Error('Invalid Python worker request')); return; }
        const output = message.op === 'stdout' || message.op === 'stderr';
        // Canonical filesystem and stdin waits suspend the CPU budget. The Wasm guest
        // cannot send messages, signal readiness, or request an arbitrary pause.
        if (!output) { pause(); if (remaining <= 0) { resume(); return; } }
        pending = Promise.resolve().then(async () => {
          let value: unknown, status = 1;
          try {
            context.checkBudget?.();
            if (output) {
              const bytes = message.args[0];
              if (!(bytes instanceof Uint8Array) || bytes.length > maxTransferBytes) throw new Error('Invalid Python output request');
              try { await writeBytes(context[message.op as 'stdout' | 'stderr'], bytes, signal); }
              catch (error) { if (!signal.aborted) outputFailure = error; throw error; }
            } else if (message.op === 'stdin') {
              const length = message.args[0];
              if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > maxTransferBytes) throw new Error('Invalid Python input request');
              value = new Uint8Array();
              if (!context.stdinIsDefault) {
                let pulls = 0;
                while (offset === fragment.length) {
                  if (++pulls % 128 === 0) await yieldTurn(signal);
                  const next = await input.next();
                  if (next.done) break;
                  inputBytes += next.value.length;
                  context.inputBudget?.check(inputBytes);
                  if (inputBytes > Math.min(maxFileBytes, context.inputBudget?.maxBytes ?? Infinity)) throw new Error('Python input byte limit exceeded');
                  fragment = Uint8Array.from(next.value);
                  offset = 0;
                }
                const bytes = fragment.subarray(offset, offset + length);
                offset += bytes.length;
                value = bytes;
              }
            } else {
              value = await service.dispatch({ op: message.op, args: message.args });
              if (message.op === 'stat' || message.op === 'lstat' || message.op === 'fstat') value = metadata.translate(value as FuseEntry);
            }
          } catch (error) {
            signal.throwIfAborted();
            if (output || message.op === 'stdin' || typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') throw error;
            value = { code: error.code }; status = 2;
          }
          let bytes: Uint8Array;
          if (value instanceof Uint8Array && value.length <= payload.length) { bytes = value; status = 3; }
          else {
            try { bytes = encodePythonReply(value, payload.length); }
            catch (error) {
              if (!(error instanceof Error) || !('code' in error) || error.code !== 'EFBIG') throw error;
              bytes = encodePythonReply({ code: 'EFBIG' }, payload.length); status = 2;
            }
          }
          if (finished || signal.aborted) return;
          payload.set(bytes);
          pending = undefined;
          if (!output) resume();
          Atomics.store(control, 1, bytes.length);
          Atomics.store(control, 0, status);
          Atomics.notify(control, 0);
        }).catch(reject);
      });
    });
    signal.throwIfAborted();
    return { exitCode };
  } catch (error) {
    context.signal.throwIfAborted();
    if (outputFailure !== undefined) throw outputFailure;
    context.checkBudget?.();
    await writeBytes(context.stderr, encoder.encode(`python3: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
    return { exitCode: 1 };
  } finally {
    try { await close(); }
    finally { signal.removeEventListener('abort', onAbort); }
  }
}

export const defaultPythonCommands: readonly CommandDefinition[] = /* @__PURE__ */ Object.freeze(
  ['python', 'python3'].map(name => Object.freeze<CommandDefinition>({
    name, description: 'Isolated CPython WASI interpreter', execute: executeDefaultPython,
  })),
);
