import { loadTypstAsset, createTypstWorker } from '#platform';
import { FsError, collectBytes, resolvePath } from '@poe-code/safe-fs/core';
import { readFuseFile, readFuseDirectory, statFusePath, realpathFusePath, openFuseFile } from '@poe-code/safe-fs/runtime-core';
import { commandRuntimeIdentity, type CommandDefinition, type VirtualShellPlugin } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';
import { createOutputOperation } from 'safe-bash-contracts/output';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { workerSource } from './worker-source.js';
import { sendReply } from './transport.js';
import { help, parseTypstArguments } from './args.js';

export { commandRuntimeIdentity };
export interface TypstLimits {
  memoryBytes: number;
  inputBytes: number;
  outputBytes: number;
  operations: number;
  directoryEntries: number;
  timeoutMs: number;
}
export interface TypstCommandsOptions { readonly limits?: Partial<TypstLimits>; readonly replace?: boolean }
const defaults: TypstLimits = { memoryBytes: 256 * 1024 * 1024, inputBytes: 64 * 1024 * 1024,
  outputBytes: 64 * 1024 * 1024, operations: 100000, directoryEntries: 10000, timeoutMs: 30000 };
const encoder = new TextEncoder(), decoder = new TextDecoder();

export function createTypstCommand(options: TypstCommandsOptions = {}): CommandDefinition {
  const limits = { ...defaults, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (!Object.hasOwn(defaults, name) || !Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid Typst limit: ${name}`);
  }
  if (limits.memoryBytes % 65536 || limits.memoryBytes > 2 ** 32) throw new RangeError('Typst memoryBytes must be a multiple of 65536, at most 4 GiB');
  let assets: { wasm: Uint8Array | WebAssembly.Module; fonts: Uint8Array[] } | undefined;
  return { name: 'typst', runtimeIdentity: commandRuntimeIdentity, description: 'Compile PDFs, SVGs and PNGs and query documents with Typst WebAssembly', async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    // Pinned assets occupy 37 MiB; allow parent/worker copies, memory-cap patching
    // and transport overhead while compilation runs in the disposable worker.
    const releaseMemory = context.memoryBudget?.reserve(limits.memoryBytes + 2 * limits.inputBytes + limits.outputBytes + 128 * 1024 * 1024);
    let releaseImageMemory: (() => void) | undefined;
    try {
      const shared = new SharedArrayBuffer(16 + 65536);
      const control = new Int32Array(shared, 0, 4), payload = new Uint8Array(shared, 16);
      const controller = new AbortController(), signal = AbortSignal.any([context.signal, controller.signal]);
      const timer = setTimeout(() => controller.abort(new Error('Typst execution deadline exceeded')), limits.timeoutMs);
      let budgetFailed = false, outputFailed = false, budgetFailure: unknown, outputFailure: unknown;
      const checkBudget = (inputBytes?: number) => {
        try { context.checkBudget?.(); if (inputBytes !== undefined) context.inputBudget?.check(inputBytes); }
        catch (error) { budgetFailed = true; budgetFailure = error; controller.abort(error); throw error; }
      };
      const budgetTimer = context.checkBudget ? setInterval(() => {
        try { checkBudget(); } catch { /* Abort retires the worker. */ }
      }, 10) : undefined;
      const stdout = createOutputOperation({ signal }, context.stdout), stderr = createOutputOperation({ signal }, context.stderr);
      const pending = new Set<Promise<void>>();
      let terminate: (() => Promise<void>) | undefined, rejectRun: ((error: unknown) => void) | undefined;
      let opened: Awaited<ReturnType<typeof openFuseFile>> | undefined, position = 0n;
      let closing: Promise<void> | undefined, inputBytes = 0, outputBytes = 0, operations = 0, completed = false;
      const abort = () => {
        Atomics.store(control, 1, 1); Atomics.store(control, 0, -1); Atomics.notify(control, 0);
        rejectRun?.(signal.reason);
      };
      const close = () => closing ??= (async () => {
        const publish = completed && !signal.aborted;
        controller.abort(new Error('Typst worker retired')); abort();
        const results = await Promise.allSettled([terminate?.(), ...pending, stdout.close(), stderr.close()]);
        const failed = results.find(result => result.status === 'rejected');
        try { await opened?.release(publish && !failed ? undefined : { discard: true }); }
        catch (error) { if (completed && !failed) throw error; }
        if (completed && failed) throw failed.reason;
      })();
      signal.addEventListener('abort', abort, { once: true });
      const charge = (value: number, maximum: number, kind: string) => {
        if (value <= maximum) return;
        const error = new Error(`Typst ${kind} limit exceeded`); controller.abort(error); throw error;
      };
      const emit = async (bytes: Uint8Array, diagnostic = false) => {
        outputBytes += bytes.length; charge(outputBytes, limits.outputBytes, 'output');
        try { await writeBytes(diagnostic ? stderr.output : stdout.output, bytes, signal); }
        catch (error) { outputFailed = true; outputFailure = error; controller.abort(error); throw error; }
      };
      const operation = () => { signal.throwIfAborted(); checkBudget(); charge(++operations, limits.operations, 'operation'); };
      const read = async (path: string) => {
        const bytes = await readFuseFile(context.fs, path, { signal, maxBytes: limits.inputBytes - inputBytes });
        inputBytes += bytes.length; checkBudget(inputBytes); charge(inputBytes, limits.inputBytes, 'input');
        return bytes;
      };
      try {
        context.registerCleanup?.(close);
        let argumentBytes = 0;
        for (const value of [context.cwd, ...context.args]) {
          if (value.includes('\0')) throw new Error('Typst arguments cannot contain NUL');
          argumentBytes += encoder.encode(value).length + 1;
          charge(argumentBytes, limits.inputBytes, 'argument');
        }
        if (['--help', '-h'].includes(context.args[0]!) || context.args.length === 2
          && ['compile', 'query'].includes(context.args[0]!) && ['--help', '-h'].includes(context.args[1]!)) {
          await emit(encoder.encode(help)); completed = true; return { exitCode: 0 };
        }
        if (context.args.length === 1 && ['--version', '-V'].includes(context.args[0]!)) {
          await emit(encoder.encode('typst 0.14.2 (typst.ts 0.7.0 WebAssembly)\n')); completed = true; return { exitCode: 0 };
        }
        const args = parseTypstArguments(context.args, context.cwd);
        let renderer: Uint8Array | undefined, raster: Uint8Array | undefined;
        if (args.action === 'compile' && args.format !== 'pdf') {
          // Admit capped renderer memories plus vector bytes, UTF-16 SVG and
          // raster input/output copies; include packaged asset copies as well.
          releaseImageMemory = context.memoryBudget?.reserve((args.format === 'png' ? 8 : 4) * limits.memoryBytes + 32 * 1024 * 1024);
          renderer = await loadTypstAsset(new URL('./runtime/renderer.wasm', import.meta.url), { signal });
          if (args.format === 'png') raster = await loadTypstAsset(new URL('./runtime/raster.wasm', import.meta.url), { signal });
        }
        let input: Uint8Array | undefined;
        if (args.stdin) {
          input = await collectBytes(context.stdin, { signal, maxBytes: limits.inputBytes });
          inputBytes += input.length; checkBudget(inputBytes);
        } else {
          operation();
          try { await statFusePath(context.fs, args.input, { signal }); }
          catch (error) {
            if ((error as { code?: string }).code !== 'ENOENT') throw error;
            await emit(encoder.encode(`error: input file not found (searched at ${args.input})\n`), true);
            return { exitCode: 1 };
          }
        }
        if (!assets) {
          const directory = new URL('./runtime/', import.meta.url);
          // Await each cancellable read through settlement before releasing admission.
          // Only completed assets are shared; one caller cannot cancel another's load.
          const wasm = await loadTypstAsset(new URL('typst.wasm', directory), { signal });
          const list = await loadTypstAsset(new URL('fonts.json', directory), { signal });
          const fonts: Uint8Array[] = [];
          for (const name of JSON.parse(decoder.decode(list)) as string[]) {
            fonts.push(await loadTypstAsset(new URL(name, directory), { signal }));
          }
          signal.throwIfAborted();
          assets = { wasm, fonts };
        }
        signal.throwIfAborted();
        const dispatch = async ({ op, args: values }: { op: string; args: any[] }): Promise<unknown> => {
          operation();
          if (op === 'read') return read(values[0]);
          if (op === 'stat') {
            const stat = await statFusePath(context.fs, values[0], { signal });
            return { type: stat.type, mtimeNs: stat.mtimeNs };
          }
          if (op === 'realpath') return realpathFusePath(context.fs, values[0], { signal });
          if (op === 'fonts') {
            const queue = [...args.fontPaths], visited = new Set<string>(), fonts: string[] = [];
            let entries = 0;
            while (queue.length) {
              operation();
              let path: string;
              try { path = await realpathFusePath(context.fs, queue.pop()!, { signal }); }
              catch (error) {
                if ((error as { code?: string }).code === 'ENOENT') continue;
                throw error;
              }
              if (visited.has(path)) continue;
              visited.add(path);
              const stat = await statFusePath(context.fs, path, { signal });
              if (stat.type === 'directory') {
                const children = await readFuseDirectory(context.fs, path, { signal, maxEntries: limits.directoryEntries - entries });
                entries += children.length;
                for (const child of children) queue.push(resolvePath(path, decoder.decode(child.name)));
              } else if (stat.type === 'file' && ['.otf', '.ttf', '.ttc', '.otc'].some(suffix => path.toLowerCase().endsWith(suffix))) fonts.push(path);
            }
            return fonts;
          }
          if (op === 'stdout' || op === 'stderr' || op === 'output') {
            const bytes = values[0] as Uint8Array;
            if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new Error('Invalid Typst output');
            if (op !== 'output' || args.output === '-') await emit(bytes, op === 'stderr');
            else {
              charge(outputBytes + bytes.length, limits.outputBytes, 'output');
              opened ??= await openFuseFile(context.fs, args.output, { flag: 'w', signal });
              if (!context.fs.write) throw new FsError('ENOTSUP');
              try {
                const count = await writeFileOutputCounted(context, bytes, () => context.fs.write!(opened!.ino, opened!.fh, position, bytes, { signal }));
                if (count <= 0) throw new FsError('EIO');
                outputBytes += count; position += BigInt(count); return count;
              } catch (error) { outputFailed = true; outputFailure = error; controller.abort(error); throw error; }
            }
            return bytes.length;
          }
          throw new Error(`Unsupported Typst filesystem operation: ${op}`);
        };
        const exitCode = await new Promise<number>((resolve, reject) => {
          rejectRun = reject;
          terminate = createTypstWorker(workerSource, { ...assets, renderer, raster, memoryBytes: limits.memoryBytes, shared, args, input, outputBytes: limits.outputBytes }, message => {
            // Only immutable compiled code survives; instances and memories stay in the worker.
            if (message.module instanceof WebAssembly.Module) { assets!.wasm = message.module; return; }
            if (!message.op) { if (message.error) reject(new Error(message.error)); else resolve(message.exitCode); return; }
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
        checkBudget();
        signal.throwIfAborted();
        completed = exitCode === 0;
        return { exitCode };
      } catch (error) {
        if (context.signal.aborted) throw context.signal.reason;
        if (budgetFailed) throw budgetFailure;
        if (outputFailed) throw outputFailure;
        const failure = signal.aborted ? signal.reason : error;
        await writeBytes(context.stderr, encoder.encode(`typst: ${failure instanceof Error ? failure.message : String(failure)}\n`), context.signal);
        return { exitCode: 1 };
      } finally { clearTimeout(timer); clearInterval(budgetTimer); signal.removeEventListener('abort', abort); await close(); }
    } finally { releaseImageMemory?.(); releaseMemory?.(); }
  } };
}

export function createTypstCommands(options: TypstCommandsOptions = {}): readonly CommandDefinition[] { return [createTypstCommand(options)]; }
export function typstCommands(options: TypstCommandsOptions = {}): VirtualShellPlugin {
  const command = createTypstCommand(options);
  return { name: 'typst-wasm-commands', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
