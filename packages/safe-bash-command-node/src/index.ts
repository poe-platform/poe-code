import { readFuseFile, writeFuseFile, renameFusePath, linkFusePath, symlinkFusePath, statFusePath, setattrFusePath, mkdirFusePath, rmdirFusePath, removeFusePath, accessFusePath, realpathFusePath, resolveFusePath, openFuseFile, iterateFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { newQuickJSAsyncWASMModuleFromVariant, newVariant, type QuickJSAsyncContext, type QuickJSHandle } from 'quickjs-emscripten-core';
import { collectBytes, readBytes, resolvePath, dirname, posixPath, isFsError, listenForAbort } from '@poe-code/safe-fs/core';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { createSubtleBridge } from './subtle.js';
import { bootstrap } from './runtime.js';
import { createModuleResolver } from './module-resolution.js';
import { callGuestFunction, executePendingJob, trackPromiseRejections, GuestError, unwrapGuestResult } from './async-jobs.js';
import { byteLength, decodeBytes, encodeBytes, isByteEncoding } from 'safe-bash-io-engine/byte-encoding';
import { UsageError } from 'safe-bash-io-engine/internal';
import { nodeInvocation } from './commands/node/options.js';
import { nodeEnvironment } from './commands/node/environment.js';
import { DEFAULT_NODE_VERSION } from './safejs-runtime.js';
import { RustHash } from 'safe-bash-checksum-engine/hash';
import { createNodeCodec, type NodeCodecOptions } from './compression.js';
import { ByteCodecError } from '@poe-code/compression';
import { transcode } from './transcode.js';

export const NODE_HELP_TEXT = 'Usage: node [--check | -e SOURCE | -p EXPRESSION] [FILE | -] [ARG...]\nExecute JavaScript with QuickJS-NG and virtual filesystem/shell I/O.\nSupports --input-type=module/commonjs, --require/-r, --env-file and --env-file-if-exists.\nLibraries are selected by the application; scripts use ordinary import/require names.\n';

export interface NodeLimits {
  memoryBytes: number;
  sourceBytes: number;
  outputBytes: number;
  fileBytes: number;
  /** Stdin allowance, defaulting to fileBytes. */
  inputBytes?: number;
  operations: number;
  /** Optional wall-clock deadline in milliseconds. Omitted means no deadline. */
  timeoutMs?: number;
  /** Optional cumulative active milliseconds, excluding trusted host calls and module loading. Omitted means no limit. */
  cpuTimeMs?: number;
}
export type NodeLibrary = Readonly<Record<string, () => Promise<{ source: string; names: readonly string[] }>>>;
export interface NodeCommandsOptions {
  /** Omitted quotas and Infinity impose no policy cap. */
  readonly limits?: Partial<NodeLimits>;
  readonly replace?: boolean;
  readonly libraries?: readonly NodeLibrary[];
  /** Host-only batch boundary. Renews time, operation and stream allowances; retains heap and module limits. */
  readonly onExecution?: (resetLimits: () => void) => void;
}
const defaults: NodeLimits = { memoryBytes: Infinity, sourceBytes: Infinity, outputBytes: Infinity, fileBytes: Infinity, operations: Infinity };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function commonJsModuleSource(name: string, exports: readonly string[] = []): string {
  return `const value = globalThis.require(${JSON.stringify(name)}); export default value;\n` +
    exports.filter(name => name !== 'default').map((name, index) => `const e${index} = value[${JSON.stringify(name)}]; export { e${index} as ${JSON.stringify(name)} };`).join('\n');
}

export function createNodeCommand(options: NodeCommandsOptions = {}): CommandDefinition {
  const libraries = new Map<string, NodeLibrary[string]>();
  for (const library of options.libraries ?? []) for (const [name, loader] of Object.entries(library)) {
    if (!name || name.startsWith('.') || name.startsWith('/') || name.startsWith('#') || name.startsWith('node:') || name.includes('\0') ||
      ['fs', 'fs/promises', 'https', 'child_process', 'path', 'process', 'buffer', 'crypto', 'os', 'util', 'url', 'v8', 'assert', 'assert/strict', 'stream', 'stream/promises', 'stream/web', 'events', 'string_decoder', 'module', 'zlib', 'perf_hooks', 'constants', 'timers', 'timers/promises'].includes(name)) throw new TypeError(`Invalid library name: ${name}`);
    if (typeof loader !== 'function') throw new TypeError(`Invalid library loader: ${name}`);
    if (libraries.has(name) && libraries.get(name) !== loader) throw new TypeError(`Conflicting library: ${name}`);
    libraries.set(name, loader);
  }
  const limits = { ...defaults, ...options.limits };
  for (const [key, value] of Object.entries(limits)) {
    if ((!Object.hasOwn(defaults, key) && key !== 'timeoutMs' && key !== 'cpuTimeMs' && key !== 'inputBytes') || value !== Infinity && (!Number.isSafeInteger(value) || value <= 0)) throw new TypeError(`Invalid node limit: ${key}`);
  }
  return { name: 'node', description: 'Execute JavaScript in QuickJS-NG with safe-fs and safe-bash', async execute(context) {
    const timeOrigin = performance.now();
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    let timeout = limits.timeoutMs === undefined || limits.timeoutMs === Infinity ? undefined : setTimeout(() => controller.abort(new Error('Node execution deadline exceeded')), limits.timeoutMs);
    let deadline = limits.timeoutMs === undefined || limits.timeoutMs === Infinity ? undefined : Date.now() + limits.timeoutMs;
    let closeRequested = false;
    let finished = false;
    let completed!: () => void;
    const completion = new Promise<void>(resolve => { completed = resolve; });
    context.registerCleanup?.(async () => { closeRequested = true; controller.abort(); await completion; });
    let vm: QuickJSAsyncContext | undefined;
    let callbackError: QuickJSHandle | undefined;
    let formatError: QuickJSHandle | undefined;
    const timers = new Map<number, { callback: QuickJSHandle; at: number; immediate: boolean; referenced: boolean }>();
    let requestedExit: number | undefined;
    let childEventsCallback: QuickJSHandle | undefined;
    const childEvents: { id: number; type: string; bytes?: number[]; code?: number | null; signal?: string | null; error?: {message:string;code?:string} }[] = [];
    const children = new Map<number, { controller: AbortController; input: Uint8Array[]; ended: boolean; wake?: () => void; task?: Promise<void>; signal: string | null }>();
    let childId = 0;
    let childInputBytes = 0;
    let wakeChildren: (() => void) | undefined;
    const nextTicks: QuickJSHandle[] = [];
    const textDecoders = new Map<number, TextDecoder>();
    // Retain only the last formatter: repeated record grouping is cheap, while
    // guest construction and limit renewal cannot accumulate native ICU objects.
    let dateTimeFormat: { key: string; formatter: Intl.DateTimeFormat } | undefined;
    const hashes = new Map<number, RustHash>();
    const codecs = new Map<number, { codec: Awaited<ReturnType<typeof createNodeCodec>>; iterator?: Generator<Uint8Array> | AsyncGenerator<Uint8Array>; input: number; output: number }>();
    let codecId = 0;
    const files = new Map<number, { file: Awaited<ReturnType<typeof openFuseFile>>; readable: boolean; writable: boolean; append: boolean; position: bigint | undefined; bytes: number; flushed: boolean }>();
    let fileId = 2;
    let failed = false;
    let setupComplete = false;
    let exitEmitted = false;
    let hashId = 0;
    let timerId = 0;
    let outputBytes = 0;
    let childOutputBytes = 0;
    let sourceBytes = 0;
    let operations = 0;
    const input = readBytes(context.stdin, signal);
    let inputChunk: Uint8Array = new Uint8Array();
    let inputOffset = 0;
    let inputBytes = 0;
    let cwd = context.cwd;
    let limitFailure: Error | undefined;
    let cpuTime = 0;
    let cpuStarted: number | undefined;
    let budgetFailure: { reason: unknown } | undefined;
    const memoryReleases: (() => void)[] = [];
    const checkBudget = () => {
      if (budgetFailure) throw budgetFailure.reason;
      try { if ('checkBudget' in context && typeof context.checkBudget === 'function') context.checkBudget(); }
      catch (reason) { budgetFailure = { reason }; throw reason; }
    };
    const loadedLibraries = new Map<string, Awaited<ReturnType<NodeLibrary[string]>>>();
    const loadLibrary = async (name: string) => {
      if (loadedLibraries.has(name)) return loadedLibraries.get(name)!;
      const loader = libraries.get(name);
      if (!loader) throw Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND' });
      let stopListening: (() => void) | undefined;
      let library: Awaited<ReturnType<NodeLibrary[string]>>;
      try {
        library = await new Promise<Awaited<ReturnType<NodeLibrary[string]>>>((resolve, reject) => {
          stopListening = listenForAbort(signal, () => reject(signal.reason));
          Promise.resolve().then(() => { check(); return loader(); }).then(resolve, reject);
        });
      } finally { stopListening?.(); }
      check();
      // UTF-8 uses at least one byte per UTF-16 code unit, including lone surrogates.
      bound(library.source.length, limits.sourceBytes - sourceBytes, 'source');
      sourceBytes += encoder.encode(library.source).length;
      bound(sourceBytes, limits.sourceBytes, 'source');
      loadedLibraries.set(name, library);
      return library;
    };
    const check = () => {
      checkBudget(); signal.throwIfAborted();
      if (closeRequested || (deadline !== undefined && Date.now() > deadline)) throw new Error('Node execution deadline exceeded');
      if (limits.cpuTimeMs !== undefined && cpuStarted !== undefined && cpuTime + performance.now() - cpuStarted >= limits.cpuTimeMs) {
        limitFailure ??= new Error('Node active execution time limit exceeded');
      }
      if (limitFailure) throw limitFailure;
    };
    const bound = (size: number, max: number, name: string) => { if (size > max) { limitFailure = new Error(`Node ${name} limit exceeded`); throw limitFailure; } };
    const subtle = createSubtleBridge((size, resource) => bound(size, resource === 'crypto' ? limits.fileBytes : limits.operations * 1000, resource));
    const path = (value: unknown) => {
      if (typeof value !== 'string' || value.includes('\0')) throw new TypeError('Expected a virtual path');
      if (!value) throw Object.assign(new Error('No such path'), { code: 'ENOENT' });
      return value.startsWith('/') ? value : cwd + '/' + value;
    };
    const fs = context.fs;
    const closeFile = async (id: number, discard: boolean) => {
      const entry = files.get(id);
      if (!entry) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
      files.delete(id);
      let flushFailed = false;
      let flushError: unknown;
      try {
        if (!discard && entry.writable && !entry.flushed) await fs.flush?.(entry.file.ino, entry.file.fh, { signal });
      } catch (error) { flushFailed = true; flushError = error; }
      try { await entry.file.release(discard || flushFailed ? { discard: true } : undefined); }
      catch (error) { if (!flushFailed) throw error; }
      if (flushFailed) throw flushError;
    };
    const closeResources = async () => {
      const closed = await Promise.allSettled([input.return(undefined), ...[...files.keys()].map(id => closeFile(id, failed || signal.aborted))]);
      if (budgetFailure) throw budgetFailure.reason;
      context.signal.throwIfAborted();
      const failure = closed.find(result => result.status === 'rejected');
      if (!failed && failure?.status === 'rejected') throw failure.reason;
    };
    const dispose = async () => {
      finished = true;
      try {
        for (const child of children.values()) { child.controller.abort(); child.wake?.(); }
        await Promise.allSettled([...children.values()].map(child => child.task));
        childEventsCallback?.dispose();
        for (const timer of timers.values()) timer.callback.dispose();
        timers.clear();
        for (const callback of nextTicks) callback.dispose();
        nextTicks.length = 0;
        textDecoders.clear();
        dateTimeFormat = undefined;
        for (const hash of hashes.values()) hash.destroy();
        hashes.clear();
        for (const entry of codecs.values()) { try { await entry.iterator?.return(undefined); } finally { entry.codec.close(); } }
        codecs.clear();
        callbackError?.dispose();
        formatError?.dispose();
        if (vm?.alive) vm.dispose();
      } catch (error) { if (!failed) { failed = true; throw error; } }
      finally { try { await closeResources(); } finally {
        for (const release of memoryReleases) release();
        if (timeout !== undefined) clearTimeout(timeout);
        completed();
      } }
    };
    const readInputChunk = async (size: number, source = false): Promise<Uint8Array> => {
      check();
      while (inputOffset === inputChunk.length) {
        inputChunk = new Uint8Array(); inputOffset = 0;
        const next = await input.next();
        check();
        if (next.done) return inputChunk;
        inputBytes += next.value.length;
        bound(inputBytes, source ? limits.sourceBytes : (limits.inputBytes ?? limits.fileBytes), source ? 'source' : 'input');
        inputChunk = next.value;
      }
      const bytes = inputChunk.subarray(inputOffset, inputOffset + size);
      inputOffset += bytes.length;
      return bytes;
    };
    const readInput = (source = false) => collectBytes({ async *[Symbol.asyncIterator]() {
      while (true) {
        const bytes = await readInputChunk(65536, source);
        if (!bytes.length) return;
        yield bytes;
      }
    } }, { signal, maxBytes: source ? limits.sourceBytes : (limits.inputBytes ?? limits.fileBytes) });
    const read = async (name: unknown, source = false) => {
      check();
      const bytes = await readFuseFile(fs, path(name), { signal, maxBytes: source ? limits.sourceBytes - sourceBytes : limits.fileBytes }).catch(error => {
        if (isFsError(error, 'EFBIG')) {
          limitFailure = new Error(`Node ${source ? 'source' : 'file'} limit exceeded`);
          throw limitFailure;
        }
        throw error;
      });
      bound(bytes.length, source ? limits.sourceBytes - sourceBytes : limits.fileBytes, source ? 'source' : 'file');
      if (source) sourceBytes += bytes.length;
      return bytes;
    };
    const builtinNames = new Set<string>();
    const commonJsSources = new Map<string, string>();
    const modules = createModuleResolver(fs, signal, async filename => decoder.decode(await read(filename, true)),
      () => { check(); bound(++operations, limits.operations, 'operations'); }, libraries, builtinNames);
    const emit = async (value: string | Uint8Array, stderr: boolean) => {
      const bytes = typeof value === 'string' ? encoder.encode(value) : value; outputBytes += bytes.length; bound(outputBytes, limits.outputBytes, 'output');
      await (stderr ? context.stderr : context.stdout).write(bytes); check();
    };
    const emitExit = async (failure = false) => {
      check();
      if (!vm || !setupComplete || exitEmitted) return;
      exitEmitted = true;
      unwrapGuestResult(await vm.evalCodeAsync(`${failure ? 'process.exitCode = 1;' : ''}process._exiting = true; process.emit('exit', process.exitCode ?? 0);`, '[exit]')).dispose();
      check();
    };
    try {
      options.onExecution?.(() => {
        if (finished) throw new Error('Node execution finished');
        check();
        cpuTime = 0;
        if (cpuStarted !== undefined) cpuStarted = performance.now();
        operations = 0;
        inputBytes = 0;
        outputBytes = 0;
        childOutputBytes = 0;
        if (limits.timeoutMs !== undefined && limits.timeoutMs !== Infinity) {
          clearTimeout(timeout);
          deadline = Date.now() + limits.timeoutMs;
          timeout = setTimeout(() => controller.abort(new Error('Node execution deadline exceeded')), limits.timeoutMs);
        }
      });
      const selected = nodeInvocation(context.args, { version: DEFAULT_NODE_VERSION }, false);
      if (selected.help || selected.output !== undefined) {
        await emit(selected.help ? NODE_HELP_TEXT : selected.output!, false);
        return { exitCode: 0 };
      }
      const inputType = selected.inputType;
      const args = selected.args;
      let source: string;
      let filename = '[stdin]';
      const argv = ['/virtual/bin/node'];
      const print = selected.print;
      if (selected.source !== undefined) { source = selected.source; filename = '[eval]'; }
      else if (selected.file !== '-') {
        if (inputType) throw new UsageError('--input-type can only be used with eval or stdin');
        filename = resolvePath(cwd, path(selected.file));
        argv.push(filename);
        check(); bound(++operations, limits.operations, 'operations');
        filename = await realpathFusePath(fs, filename, { signal });
        source = decoder.decode(await read(filename, true));
      } else {
        source = decoder.decode(await readInput(true));
        if (!selected.implicitStdin) argv.push('-');
      }
      argv.push(...args);
      if (filename[0] === '[') sourceBytes = encoder.encode(source).length;
      bound(sourceBytes, limits.sourceBytes, 'source');
      if (source.startsWith('#!')) { const end = source.indexOf('\n'); source = end < 0 ? '' : source.slice(end); }
      const moduleMode = inputType === 'module' || filename.startsWith('/') && await modules.format(filename) === 'module';
      const env = await nodeEnvironment(selected.envFiles ?? [], context.env, context.cwd,
        async filename => decoder.decode(await read(filename, true)), signal, limits.sourceBytes - sourceBytes);
      check();
      const [{ QuickJSAsyncFFI }, { default: loader }, { default: wasmModule }] = await Promise.all([
        import('@jitl/quickjs-ng-wasmfile-release-asyncify/ffi'), import('#node-engine'), import('#node-wasm'),
      ]);
      let wasmMemory: WebAssembly.Memory | undefined;
      if (context.memoryBudget) {
        const reserve = (bytes: number) => {
          if (budgetFailure) throw budgetFailure.reason;
          try { return context.memoryBudget!.reserve(bytes); }
          catch (reason) { budgetFailure = { reason }; throw reason; }
        };
        // Match the pinned engine loader's actual initial memory and Wasm maximum.
        const release = reserve(16777216);
        try { wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: 32768 }); }
        catch (error) { release(); throw error; }
        memoryReleases.push(release);
        const grow = wasmMemory.grow.bind(wasmMemory);
        wasmMemory.grow = pages => {
          if (!pages) return grow(pages);
          const release = reserve(pages * 65536);
          try {
            const previous = grow(pages);
            memoryReleases.push(release);
            return previous;
          } catch (error) { release(); throw error; }
        };
      }
      let nextYield = performance.now() + 20, copyingWriteChunk = false;
      const engine = await newQuickJSAsyncWASMModuleFromVariant(newVariant({
        type: 'async', importFFI: async () => QuickJSAsyncFFI, importModuleLoader: async () => module => loader({
          ...module,
          nodeInterrupt(resume: (interrupted: number) => void, interrupted: () => number) {
            const stop = interrupted();
            // The bounded write callback uses the synchronous QuickJS API;
            // suspending its stack would corrupt the enclosing Asyncify call.
            if (stop || copyingWriteChunk || performance.now() < nextYield) { resume(stop); return; }
            // Suspend the existing guest stack, without running guest timers or
            // microtasks. Host scheduling time is not active guest CPU time.
            if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
            setTimeout(() => {
              const now = performance.now();
              nextYield = now + 20;
              if (limits.cpuTimeMs !== undefined) cpuStarted = now;
              resume(interrupted());
            }, 0);
          },
        }),
      }, { wasmModule, ...(wasmMemory && { wasmMemory }) }));
      const contextVm = engine.newContext();
      vm = contextVm;
      vm.runtime.setMemoryLimit(limits.memoryBytes === Infinity ? -1 : limits.memoryBytes);
      vm.runtime.setMaxStackSize(0);
      vm.runtime.setInterruptHandler(() => {
        // QuickJS must receive a boolean; rethrow the owning budget failure after it returns.
        try { check(); return requestedExit !== undefined; } catch { return true; }
      });
      const checkUnhandledRejections = trackPromiseRejections(vm);
      if (selected.check) {
        // QuickJS resolves module edges while compiling. Syntax checks must not
        // read or execute dependencies; export linkage is checked only on run.
        vm.runtime.setModuleLoader(() => '');
        if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
        unwrapGuestResult(await vm.evalCodeAsync(source, filename, { compileOnly: true,
          ...(moduleMode ? { type: 'module' } : {}) })).dispose();
        check();
        return { exitCode: 0 };
      }
      const hrtime = vm.newFunction('__hrtime', () => {
        check();
        return contextVm.newNumber(performance.now());
      });
      vm.setProp(vm.global, '__hrtime', hrtime); hrtime.dispose();
      const schedule = vm.newFunction('__schedule', (callback, delay, immediate, referenced, existingId) => {
        check(); bound(++operations, limits.operations, 'operations');
        if (contextVm.typeof(callback) !== 'function') throw new TypeError('Timer callback must be a function');
        const milliseconds = contextVm.getNumber(delay);
        const duration = milliseconds >= 1 && milliseconds <= 2147483647 ? Math.trunc(milliseconds) : 1;
        const id = contextVm.getNumber(existingId) || ++timerId;
        timers.get(id)?.callback.dispose();
        timers.set(id, { callback: callback.dup(), at: Date.now() + duration, immediate: contextVm.dump(immediate) === true, referenced: contextVm.dump(referenced) === true });
        return contextVm.newNumber(id);
      });
      vm.setProp(vm.global, '__schedule', schedule); schedule.dispose();
      const timerRef = vm.newFunction('__timerRef', (id, referenced) => {
        const timer = timers.get(contextVm.getNumber(id));
        if (timer) timer.referenced = contextVm.dump(referenced) === true;
      });
      vm.setProp(vm.global, '__timerRef', timerRef); timerRef.dispose();
      const exitProcess = vm.newFunction('__exitProcess', code => {
        requestedExit = contextVm.getNumber(code) & 255;
        exitEmitted = true;
      });
      vm.setProp(vm.global, '__exitProcess', exitProcess); exitProcess.dispose();
      const childEventsHandler = vm.newFunction('__childEvents', callback => {
        childEventsCallback = callback.dup();
      });
      vm.setProp(vm.global, '__childEvents', childEventsHandler); childEventsHandler.dispose();
      const nextTick = vm.newFunction('__nextTick', callback => {
        check(); bound(++operations, limits.operations, 'operations');
        if (contextVm.typeof(callback) !== 'function') throw new TypeError('Callback must be a function');
        nextTicks.push(callback.dup());
      });
      vm.setProp(vm.global, '__nextTick', nextTick); nextTick.dispose();
      const cancelTimer = vm.newFunction('__cancelTimer', id => {
        const key = contextVm.getNumber(id);
        timers.get(key)?.callback.dispose();
        timers.delete(key);
      });
      vm.setProp(vm.global, '__cancelTimer', cancelTimer); cancelTimer.dispose();
      const reportCallbackError = vm.newFunction('__reportCallbackError', error => {
        callbackError ??= error.dup();
      });
      vm.setProp(vm.global, '__reportCallbackError', reportCallbackError); reportCallbackError.dispose();
      const bufferEquals = vm.newFunction('__bufferEquals', (left, right) => {
        check(); bound(++operations, limits.operations, 'operations');
        // getArrayBuffer owns a WASM copy. Release the first before requesting
        // the second, whose allocation may grow and detach the WASM heap.
        const a = contextVm.getArrayBuffer(left).consume(bytes => new Uint8Array(bytes.value));
        return contextVm.getArrayBuffer(right).consume(bytes => {
          const b = bytes.value;
          if (a.length !== b.length) return contextVm.false;
          for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return contextVm.false;
          check();
          return contextVm.true;
        });
      });
      vm.setProp(vm.global, '__bufferEquals', bufferEquals); bufferEquals.dispose();
      let hashChunks = 0;
      const updateHash = contextVm.newAsyncifiedFunction('__hashUpdate', async (id, buffer, length) => {
        check();
        const hash = hashes.get(contextVm.getNumber(id));
        if (!hash) throw new Error('Invalid hash handle');
        const count = contextVm.getNumber(length);
        if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid hash update length');
        if (contextVm.typeof(buffer) === 'undefined') {
          // Admission uses primitive arguments, independent of guest JSON hooks.
          bound(++operations, limits.operations, 'operations');
          bound(count, limits.fileBytes, 'crypto');
          return;
        }
        // getArrayBuffer copies into a temporary WASM allocation. The private guest
        // bridge supplies at most 64 KiB; release it before yielding or re-entering JS.
        const bytes = contextVm.getArrayBuffer(buffer);
        try {
          bound(bytes.value.length, 65536, 'crypto transfer');
          if (count < 1 || count > bytes.value.length) throw new RangeError('Invalid hash chunk length');
          check();
          hash.update(bytes.value.subarray(0, count));
          check();
        } finally { bytes.dispose(); }
        // Asyncify suspends the guest update, preserving synchronous Node semantics.
        // Yield periodically so host abort callbacks can run during large updates.
        if (++hashChunks % 16 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        check();
      });
      vm.setProp(vm.global, '__hashUpdate', updateHash); updateHash.dispose();
      const host = contextVm.newAsyncifiedFunction('__host', async (operation, payload, binary, length) => {
        check();
        // Asyncify suspends the guest until this trusted callback settles.
        if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
        try {
          bound(++operations, limits.operations, 'operations');
          const op = contextVm.getString(operation);
          const values: unknown[] = JSON.parse(contextVm.getString(payload));
          let value: unknown = null;
          switch (op) {
            case 'performanceNow': value = performance.now() - timeOrigin; break;
            case 'dateTimeFormat': {
              const [locales, options, method, time] = values as [string[], Intl.DateTimeFormatOptions, string, number];
              const key = JSON.stringify([locales, options]);
              if (dateTimeFormat?.key !== key) dateTimeFormat = { key, formatter: new Intl.DateTimeFormat(locales, options) };
              const formatter = dateTimeFormat.formatter;
              if (method === 'resolvedOptions') value = formatter.resolvedOptions();
              else if (method === 'format') value = formatter.format(time);
              else if (method === 'formatToParts') value = formatter.formatToParts(time);
              else throw new TypeError('Invalid DateTimeFormat operation');
              break;
            }
            case 'input': {
              const size = values[0];
              if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > 65536) throw new RangeError('Invalid input read size');
              value = await readInputChunk(size); break;
            }
            case 'inputClose': {
              inputChunk = new Uint8Array(); inputOffset = 0;
              await input.return(undefined); break;
            }
            case 'fileOpen': {
              const [name, flags, writable, position, mode] = values;
              if (typeof flags !== 'string' || typeof writable !== 'boolean' ||
                !(writable ? ['w','wx','a','ax','r+','w+','wx+','a+','ax+'] : ['r','r+']).includes(flags) ||
                typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0 ||
                (mode !== null && (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 0o7777))) throw new TypeError('Invalid file stream options');
              if (writable) bound(position, limits.fileBytes, 'file');
              const append = flags.startsWith('a');
              const canWrite = flags !== 'r';
              const file = await openFuseFile(fs, path(name), {
                flag: (flags.endsWith('+') ? flags.slice(0, -1) : flags) as 'r' | 'w' | 'wx' | 'a' | 'ax',
                access: flags.endsWith('+') ? 'readwrite' : writable ? 'write' : 'read',
                ...(canWrite ? { writeOperation: append ? 'append' as const : 'write' as const } : {}), ...(mode === null ? {} : { mode }), signal,
              });
              value = ++fileId;
              files.set(fileId, { file, readable: flags.startsWith('r') || flags.endsWith('+'), writable: canWrite, append, position: 0n, bytes: 0, flushed: flags.startsWith('r') });
              break;
            }
            case 'fileRead': {
              const entry = files.get(Number(values[0])), size = values[1];
              if (!entry?.readable) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) throw new RangeError('Invalid file read size');
              if (values[2] != null && (typeof values[2] !== 'number' || !Number.isSafeInteger(values[2]) || values[2] < 0)) throw new RangeError('Invalid file position');
              const position = values[2] == null ? entry.position : BigInt(values[2] as number);
              if (position === undefined) throw Object.assign(new Error('File position is unavailable'), { code: 'ESPIPE' });
              const bytes = await fs.read(entry.file.ino, entry.file.fh, position, Math.min(size, limits.fileBytes - entry.bytes + 1), { signal });
              if (!(bytes instanceof Uint8Array) || bytes.length > size) throw Object.assign(new Error('Invalid filesystem read'), { code: 'EIO' });
              entry.bytes += bytes.length;
              bound(entry.bytes, limits.fileBytes, 'file');
              if (values[2] == null) entry.position = position + BigInt(bytes.length);
              value = bytes; break;
            }
            case 'fileWrite': {
              const entry = files.get(Number(values[0])), data = values[1];
              if (!entry?.writable) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              if (typeof data !== 'number' || !Number.isSafeInteger(data) || data < 0) throw new TypeError('Expected byte length');
              if (values[2] != null && (typeof values[2] !== 'number' || !Number.isSafeInteger(values[2]) || values[2] < 0)) throw new RangeError('Invalid file position');
              const position = values[2] == null ? entry.position : BigInt(values[2] as number);
              if (!entry.append && position === undefined) throw Object.assign(new Error('File position is unavailable'), { code: 'ESPIPE' });
              bound(entry.bytes + data, limits.fileBytes, 'file');
              if (data === 0) { value = 0; break; }
              const end = (entry.append ? (await fs.getattr(entry.file.ino, entry.file.fh, { signal })).size : position!) + BigInt(data);
              if (entry.file.attr.type === 'file') bound(Number(end), limits.fileBytes, 'file');
              // Only bridge copies are chunked: one writeSync owns one filesystem request.
              check();
              const bytes = new Uint8Array(data);
              for (let offset = 0; offset < data; offset += 65536) {
                const index = contextVm.newNumber(offset);
                let chunk: QuickJSHandle;
                copyingWriteChunk = true;
                try { chunk = contextVm.unwrapResult(contextVm.callFunction(binary, contextVm.undefined, index)); }
                finally { copyingWriteChunk = false; index.dispose(); }
                try {
                  const transfer = contextVm.getArrayBuffer(chunk);
                  try {
                    if (transfer.value.length !== Math.min(data - offset, 65536)) throw new RangeError('Invalid file transfer length');
                    bytes.set(transfer.value, offset);
                  } finally { transfer.dispose(); }
                } finally { chunk.dispose(); }
                check();
              }
              const appended = entry.append ? await fs.append!(entry.file.ino, entry.file.fh, bytes, { signal }) : undefined;
              const count = appended ? appended.count : await fs.write!(entry.file.ino, entry.file.fh, position!, bytes, { signal });
              if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length) throw Object.assign(new Error('Invalid filesystem write'), { code: 'EIO' });
              if (values[2] == null) entry.position = appended ? appended.position : position! + BigInt(count);
              entry.bytes += count; entry.flushed = false;
              value = count; break;
            }
            case 'fileTruncate': {
              const entry = files.get(values[0] as number), size = values[1];
              if (!entry) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              if (!entry.writable) throw Object.assign(new Error('File is not writable'), { code: 'EINVAL' });
              if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new RangeError('Invalid file length');
              bound(size, limits.fileBytes, 'file');
              if (!fs.setattr) throw Object.assign(new Error('File truncation is unavailable'), { code: 'ENOTSUP' });
              await fs.setattr(entry.file.ino, { size: BigInt(size) }, entry.file.fh, { signal });
              entry.flushed = false;
              break;
            }
            case 'fileFlush': {
              const entry = files.get(Number(values[0]));
              if (!entry?.writable) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              await fs.flush?.(entry.file.ino, entry.file.fh, { signal }); entry.flushed = true; break;
            }
            case 'fileClose': await closeFile(Number(values[0]), values[1] === true); break;
            case 'zlibOpen': {
              const [direction, format, level, chunkSize, extended] = values;
              if ((direction !== 'encode' && direction !== 'decode') ||
                (format !== 'raw' && format !== 'zlib' && format !== 'gzip' && format !== 'zlib-or-gzip' && format !== 'brotli') ||
                typeof level !== 'number' || !Number.isInteger(level) || level < -1 || level > 9 ||
                typeof chunkSize !== 'number' || !Number.isSafeInteger(chunkSize) || chunkSize < 64) throw new TypeError('Invalid compression arguments');
              if (Array.isArray((extended as Partial<NodeCodecOptions>)?.dictionary)) bound((extended as NodeCodecOptions).dictionary!.length,limits.fileBytes,'compression');
              const codec = await createNodeCodec({ ...extended as Partial<NodeCodecOptions>, direction, format, level, chunkSize }, limits.fileBytes, size => bound(size, limits.fileBytes, 'compression'));
              value = ++codecId; codecs.set(codecId, { codec, input: 0, output: 0 }); break;
            }
            case 'zlibPush': {
              const entry = codecs.get(Number(values[0])), data = values[1];
              if (!entry) throw new Error('Invalid compression handle');
              if (entry.iterator) throw new Error('Compression output is still pending');
              if (!Array.isArray(data) || data.length > 65536 || !data.every(n => Number.isInteger(n) && n >= 0 && n <= 255) || typeof values[2] !== 'boolean') throw new TypeError('Expected bounded compression input');
              entry.input += data.length; bound(entry.input, limits.fileBytes, 'compression');
              if (!entry.codec.complete) entry.iterator = entry.codec.push(new Uint8Array(data), values[2]);
              break;
            }
            case 'zlibNext': {
              const entry = codecs.get(Number(values[0]));
              if (!entry) throw new Error('Invalid compression handle');
              try {
                const next = await entry.iterator?.next();
                if (!next || next.done) { delete entry.iterator; value = null; break; }
                entry.output += next.value.length; bound(entry.output, limits.fileBytes, 'compression');
                value = Array.from(next.value);
              } catch (error) {
                try { await entry.iterator?.return(undefined); } finally { entry.codec.close(); codecs.delete(Number(values[0])); }
                if (error instanceof ByteCodecError) throw Object.assign(new Error(error.message), { code: error.code === 'truncated' ? 'Z_BUF_ERROR' : 'Z_DATA_ERROR' });
                throw error;
              }
              break;
            }
            case 'zlibClose': {
              const id = Number(values[0]), entry = codecs.get(id);
              if (entry) { try { await entry.iterator?.return(undefined); } finally { entry.codec.close(); codecs.delete(id); } }
              break;
            }
            case 'zlibSync': {
              const [direction, format, data, level, chunkSize, maxOutputLength, extended] = values;
              if ((direction !== 'encode' && direction !== 'decode') ||
                (format !== 'raw' && format !== 'zlib' && format !== 'gzip' && format !== 'zlib-or-gzip' && format !== 'brotli') ||
                !Array.isArray(data) || !data.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ||
                typeof level !== 'number' || !Number.isInteger(level) || level < -1 || level > 9 ||
                typeof chunkSize !== 'number' || !Number.isSafeInteger(chunkSize) || chunkSize < 64 ||
                (maxOutputLength !== null && (typeof maxOutputLength !== 'number' || !Number.isSafeInteger(maxOutputLength) || maxOutputLength < 1))) throw new TypeError('Invalid compression arguments');
              bound(data.length, limits.fileBytes, 'compression');
              const maximum = maxOutputLength === null ? limits.fileBytes : Math.min(maxOutputLength as number,limits.fileBytes);
              if (Array.isArray((extended as Partial<NodeCodecOptions>)?.dictionary)) bound((extended as NodeCodecOptions).dictionary!.length,limits.fileBytes,'compression');
              const codec = await createNodeCodec({ ...extended as Partial<NodeCodecOptions>, direction, format, level, chunkSize }, maximum, size => {
                if (maxOutputLength !== null && maxOutputLength <= limits.fileBytes && size > maxOutputLength) throw Object.assign(new RangeError('Compression output exceeds maxOutputLength'), {code:'ERR_BUFFER_TOO_LARGE'});
                bound(size,limits.fileBytes,'compression');
              });
              const chunks: Uint8Array[] = []; let length = 0;
              try {
                for await (const chunk of codec.push(new Uint8Array(data), true)) {
                  check(); length += chunk.length;
                  if (maxOutputLength !== null && maxOutputLength <= limits.fileBytes && length > maxOutputLength) throw Object.assign(new RangeError('Compression output exceeds maxOutputLength'), { code: 'ERR_BUFFER_TOO_LARGE' });
                  bound(length, limits.fileBytes, 'compression');
                  chunks.push(chunk);
                }
              } catch (error) {
                if (error instanceof ByteCodecError) throw Object.assign(new Error(error.message), { code: error.code === 'truncated' ? 'Z_BUF_ERROR' : 'Z_DATA_ERROR' });
                throw error;
              } finally { codec.close(); }
              const output = new Uint8Array(length); let offset = 0;
              for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
              value = Array.from(output); break;
            }
            case 'cryptoSource': value = (await import('#node-crypto')).default; break;
            case 'cryptoBound': bound(Number(values[0]),limits.fileBytes,'crypto'); break;
            case 'subtle': {
              let stopListening: (() => void) | undefined;
              try {
                value = await new Promise((resolve,reject) => {
                  stopListening = listenForAbort(signal,()=>reject(signal.reason));
                  subtle(String(values[0]),values[1]).then(resolve,reject);
                });
              } finally { stopListening?.(); }
              break;
            }
            case 'hashCreate': {
              if (typeof values[0] !== 'string') throw new TypeError('Expected a hash algorithm');
              const algorithm = values[0].toLowerCase().replaceAll('-', '');
              if (algorithm !== 'md5' && algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha384' && algorithm !== 'sha512') throw new Error('Unsupported hash algorithm');
              const key = values[1] as number[] | null;
              if (key !== null) bound(key.length, limits.fileBytes, 'crypto');
              bound(hashes.size + 1, limits.operations, 'hash handles');
              const hash = new RustHash(algorithm, 512, key === null ? undefined : new Uint8Array(key));
              hashes.set(++hashId, hash); value = [hashId, hash.outputLen]; break;
            }
            case 'hashCopy': {
              const hash = hashes.get(Number(values[0]));
              if (!hash) throw new Error('Invalid hash handle');
              // Live handles remain bounded even when the host renews operation allowances.
              bound(hashes.size + 1, limits.operations, 'hash handles');
              const copy = hash.clone();
              value = ++hashId; hashes.set(hashId, copy); break;
            }
            case 'hashDestroy':
            case 'hashDigest': {
              const id = Number(values[0]);
              const hash = hashes.get(id);
              if (!hash) throw new Error('Invalid hash handle');
              try { if (op === 'hashDigest') value = Array.from(hash.digest()); }
              finally { hash.destroy(); hashes.delete(id); }
              break;
            }
            case 'randomUUID': value = globalThis.crypto.randomUUID(); break;
            case 'randomBytes': {
              const size = values[0];
              if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new RangeError('Invalid random byte count');
              bound(size, limits.fileBytes, 'crypto');
              const bytes = new Uint8Array(size);
              for (let offset = 0; offset < size; offset += 65536) globalThis.crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
              value = Array.from(bytes); break;
            }
            case 'read': {
              if (typeof values[0] === 'number' && values[0] !== 0) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              value = values[0] === 0 ? await readInput() : await read(values[0]); break;
            }
            case 'moduleResolve': value = await modules.resolve(String(values[1]), String(values[0]), 'require'); break;
            case 'source': {
              const filename = String(values[0]);
              if (await modules.format(filename) === 'module') throw Object.assign(new Error(`require() of ES Module ${filename} is not supported`), { code: 'ERR_REQUIRE_ESM' });
              if (filename.endsWith('.node')) throw Object.assign(new Error('Native modules are not supported'), { code: 'ERR_DLOPEN_FAILED' });
              value = commonJsSources.get(filename) ?? decoder.decode(await read(filename, true));
              commonJsSources.delete(filename);
              break;
            }
            case 'package': {
              value = (await loadLibrary(String(values[0]))).source;
              break;
            }
            case 'write': {
              if (!Array.isArray(values[1]) || !values[1].every(n => Number.isInteger(n) && n >= 0 && n <= 255)) throw new TypeError('Expected bytes');
              bound(values[1].length, limits.fileBytes, 'file');
              if (values[0] === 1 || values[0] === 2) { await emit(new Uint8Array(values[1]), values[0] === 2); break; }
              if (typeof values[0] === 'number') throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              await writeFuseFile(fs, path(values[0]), new Uint8Array(values[1]), { signal }); break;
            }
            case 'readlink': {
              const entry = await resolveFusePath(fs, path(values[0]), { signal, followFinal: false });
              let readFailed = false;
              let readError: unknown;
              try {
                const bytes = await fs.readlink(entry.ino, { signal });
                check(); bound(bytes.length, limits.fileBytes, 'link target');
                value = Array.from(bytes);
              } catch (error) { readFailed = true; readError = error; }
              try { await entry.forget(); }
              catch (error) { if (!readFailed) throw error; }
              if (readFailed) throw readError;
              break;
            }
            case 'utimes':
            case 'futimes': {
              const entry = op === 'futimes' ? files.get(values[0] as number) : undefined;
              if (op === 'futimes' && !entry) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              const times = values.slice(1).map(seconds => {
                if (typeof seconds !== 'number' || !Number.isFinite(seconds)) throw new TypeError('Expected finite file time');
                return BigInt(Math.trunc(seconds)) * 1000000000n + BigInt(Math.trunc((seconds % 1) * 1000000)) * 1000n;
              });
              const changes = { atimeNs: times[0]!, mtimeNs: times[1]! };
              if (entry) {
                if (!fs.setattr) throw Object.assign(new Error('File timestamps are unavailable'), { code: 'ENOTSUP' });
                await fs.setattr(entry.file.ino, changes, entry.file.fh, { signal });
              } else await setattrFusePath(fs, path(values[0]), changes, { signal });
              break;
            }
            case 'stat':
            case 'lstat':
            case 'fstat': {
              const entry = op === 'fstat' ? files.get(values[0] as number) : undefined;
              if (op === 'fstat' && !entry) throw Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
              const stat = entry ? await fs.getattr(entry.file.ino, entry.file.fh, { signal })
                : await statFusePath(fs, path(values[0]), { signal, followFinal: op === 'stat' });
              const bigint = values[1] === true;
              const result: Record<string, unknown> = { type: stat.type, size: bigint ? String(stat.size) : Number(stat.size), mode: stat.mode };
              for (const field of ['ino','nlink'] as const) {
                if (stat[field] !== undefined) result[field] = bigint ? String(stat[field]) : Number(stat[field]);
              }
              for (const field of ['atime','mtime','ctime'] as const) {
                const timestamp = stat[`${field}Ns`];
                if (timestamp !== undefined) {
                  result[`${field}Ms`] = bigint ? String(timestamp / 1000000n) : Number(timestamp / 1000000n) + Number(timestamp % 1000000n) / 1000000;
                  if (bigint) result[`${field}Ns`] = String(timestamp);
                }
              }
              value = result; break;
            }
            case 'readdir': {
              const entries: { name: number[]; type: string; parentPath?: string }[] = [];
              const root = path(values[0]), pending = [{ directory: root, relative: '', display: String(values[0]) }];
              let bytes = 2;
              bound(bytes, limits.fileBytes, 'directory');
              for (let index = 0; index < pending.length; index++) {
                const { directory, relative, display } = pending[index]!;
                for await (const entry of iterateFuseDirectory(fs, directory, { signal })) {
                  check();
                  bound(entry.name.length, limits.fileBytes - bytes, 'directory');
                  const name = decoder.decode(entry.name), child = relative ? relative + '/' + name : name;
                  const result = { name: Array.from(values[1] && !values[2] ? encoder.encode(child) : entry.name), type: entry.type,
                    ...(values[1] ? { parentPath: display } : {}) };
                  bytes += encoder.encode(JSON.stringify(result)).length + (entries.length ? 1 : 0);
                  bound(bytes, limits.fileBytes, 'directory');
                  entries.push(result);
                  if (values[1] && entry.type === 'directory') pending.push({ directory: directory + '/' + name, relative: child, display: posixPath.join(display, name) });
                }
              }
              value = entries; break;
            }
            case 'rename': await renameFusePath(fs, path(values[0]), path(values[1]), { signal }); break;
            case 'link': await linkFusePath(fs, path(values[0]), path(values[1]), { signal }); break;
            case 'symlink': {
              const target = values[0];
              if (typeof target !== 'string' || target.includes('\0')) throw new TypeError('Expected a virtual path');
              bound(encoder.encode(target).length, limits.fileBytes, 'link target');
              await symlinkFusePath(fs, target, path(values[1]), { signal }); break;
            }
            case 'copyFile': {
              const source = path(values[0]), destination = path(values[1]), mode = values[2];
              if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError('Invalid copy mode');
              if (mode & 4) throw Object.assign(new Error('Copy-on-write cloning is unavailable'), { code: 'ENOTSUP' });
              const sourceEntry = await resolveFusePath(fs, source, { signal });
              try {
                let destinationEntry;
                try { destinationEntry = await resolveFusePath(fs, destination, { signal }); }
                catch (error) { if (!isFsError(error) || error.code !== 'ENOENT') throw error; }
                if (destinationEntry) {
                  try {
                    if (mode & 1) throw Object.assign(new Error('Destination exists'), { code: 'EEXIST' });
                    if (destinationEntry.ino === sourceEntry.ino || await fs.sameInode?.(sourceEntry.ino, destinationEntry.ino, { signal })) break;
                  } finally { await destinationEntry.forget(); }
                }
                const bytes = await read(source);
                await writeFuseFile(fs, destination, bytes, { signal, flag: mode & 1 ? 'wx' : 'w', ...(sourceEntry.attr.mode === undefined ? {} : { mode: sourceEntry.attr.mode & 0o7777 }) });
              } finally { await sourceEntry.forget(); }
              break;
            }
            case 'realpath': {
              const [name, native] = values;
              if (typeof name !== 'string' || name.includes('\0')) throw new TypeError('Expected a virtual path');
              if (native && !name) throw Object.assign(new Error('No such path'), { code: 'ENOENT' });
              const target = native ? name.startsWith('/') ? name : cwd + '/' + name : resolvePath(cwd, name);
              value = await realpathFusePath(fs, target, { signal }); break;
            }
            case 'chdir': {
              const directory = values[0];
              if (typeof directory !== 'string' || directory.includes('\0')) throw new TypeError('Expected a virtual path');
              if (!directory) throw Object.assign(new Error('No such directory'), { code: 'ENOENT' });
              const next = await realpathFusePath(fs, directory.startsWith('/') ? directory : cwd + '/' + directory, { signal });
              const stat = await statFusePath(fs, next, { signal });
              if (stat.type !== 'directory') throw Object.assign(new Error('Not a directory'), { code: 'ENOTDIR' });
              cwd = next; value = cwd; break;
            }
            case 'mkdir': await mkdirFusePath(fs, path(values[0]), { signal, recursive: values[1] === true }); break;
            case 'rmdir': await rmdirFusePath(fs, path(values[0]), { signal }); break;
            case 'unlink': await removeFusePath(fs, path(values[0]), { signal }); break;
            case 'access': {
              const mode = values[1];
              if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError('Invalid access mode');
              await accessFusePath(fs, path(values[0]), mode, { signal }); break;
            }
            case 'output': await emit(Array.isArray(values[0]) ? new Uint8Array(values[0]) : String(values[0]), values[1] === true); break;
            case 'encode': {
              const encoding = values[1] == null || values[1] === '' ? 'utf8' : String(values[1]);
              bound(byteLength(String(values[0]), encoding), limits.fileBytes, 'encoding');
              const bytes = encodeBytes(String(values[0]), encoding);
              return contextVm.newArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
            }
            case 'decode':
            case 'transcode':
            case 'decodeText': {
              const count = contextVm.getNumber(length);
              if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid decode length');
              bound(count, limits.fileBytes, 'encoding');
              const decode = (bytes: Uint8Array) => {
                if (bytes.length !== count) throw new RangeError('Invalid decode length');
                if (op === 'transcode') return transcode(bytes, values[0], values[1], size => bound(size, limits.fileBytes, 'encoding'));
                if (op === 'decode') return decodeBytes(bytes, values[0] == null || values[0] === '' ? 'utf8' : String(values[0]));
                return textDecoders.get(Number(values[0]))!.decode(bytes, { stream: values[1] === true });
              };
              if (count === 0) value = decode(new Uint8Array());
              else {
                // Release the temporary WASM copy before allocating the guest result,
                // including when decoding throws (invalid encoding or fatal input).
                const transfer = contextVm.getArrayBuffer(binary);
                try { value = decode(transfer.value); }
                finally { transfer.dispose(); }
              }
              break;
            }
            case 'isEncoding': value = typeof values[0] === 'string' && isByteEncoding(values[0]); break;
            case 'byteLength': value = byteLength(String(values[0]), typeof values[1] === 'string' ? values[1] : 'utf8'); break;
            case 'encodeInto': {
              const length = Number(values[1]);
              bound(length, limits.fileBytes, 'encoding');
              const text = String(values[0]);
              // UTF-8 needs at most three bytes per UTF-16 code unit.
              const bytes = new Uint8Array(Math.min(length, text.length * 3));
              const result = encoder.encodeInto(text, bytes);
              value = { ...result, bytes: Array.from(bytes.subarray(0, result.written)) }; break;
            }
            case 'createDecoder': {
              const decoder = new TextDecoder(String(values[0]), { fatal: values[1] === true, ignoreBOM: values[2] === true });
              const id = textDecoders.size + 1;
              textDecoders.set(id, decoder);
              value = { id, encoding: decoder.encoding }; break;
            }
            case 'resolve': value = resolvePath(String(values[0]), String(values[1])); break;
            case 'dirname': value = dirname(String(values[0])); break;
            case 'path': {
              const method = values[0];
              if (method === 'join') value = posixPath.join(...values.slice(1) as string[]);
              else if (method === 'basename') value = posixPath.basename(values[1] as string, values[2] == null ? undefined : values[2] as string);
              else if (method === 'normalize') {
                if (typeof values[1] !== 'string') throw new TypeError('Expected string path');
                value = posixPath.normalize(values[1]);
              }
              else if (method === 'parse') {
                const name = values[1];
                if (typeof name !== 'string') throw new TypeError('Expected string path');
                const root = name.startsWith('/') ? '/' : '';
                let end = name.length;
                while (end > 0 && name[end - 1] === '/') end--;
                const start = name.lastIndexOf('/', end - 1) + 1, base = name.slice(start, end);
                const ext = posixPath.extname(base);
                value = { root, dir: start > 1 ? name.slice(0, start - 1) : root, base, ext, name: base.slice(0, base.length - ext.length) };
              }
              else if (method === 'format') {
                const object = values[1];
                if (object === null || typeof object !== 'object' || Array.isArray(object)) throw new TypeError('Expected path object');
                const parts = object as Record<string, string>;
                const dir = parts.dir || parts.root, ext = parts.ext || '';
                const base = parts.base || (parts.name || '') + (ext && !ext.startsWith('.') ? '.' : '') + ext;
                value = !dir ? base : dir === parts.root ? dir + base : dir + '/' + base;
              }
              else if (method === 'extname') value = posixPath.extname(String(values[1]));
              else if (method === 'relative') {
                if (typeof values[1] !== 'string' || typeof values[2] !== 'string') throw new TypeError('Expected string paths');
                value = posixPath.relative(posixPath.resolve(cwd, values[1]), posixPath.resolve(cwd, values[2]));
              }
              else throw new Error('Unsupported path operation');
              break;
            }
            case 'childStart': {
              const request = values[0] as {command:string;args:string[];cwd:string;env:Record<string,string>;stdio:string[];timeout:number;killSignal:string};
              if (!context.invoke) throw new Error('safe-bash command dispatch unavailable');
              if (typeof request.command !== 'string' || !request.command || request.command.includes('\0') || !Array.isArray(request.args) || !request.args.every(arg => typeof arg === 'string' && !arg.includes('\0'))) throw new TypeError('Expected command and string argv');
              for (const [key, value] of Object.entries(request.env)) if (key.includes('\0') || key.includes('=') || typeof value !== 'string' || value.includes('\0')) throw new TypeError('Invalid child environment');
              const id = ++childId;
              const child: typeof children extends Map<number, infer T> ? T : never = {controller:new AbortController(),input:[],ended:request.stdio[0] !== 'pipe',signal:null};
              children.set(id, child);
              const childSignal = AbortSignal.any([signal, child.controller.signal]);
              const enqueue = (event: typeof childEvents[number]) => { childEvents.push(event); wakeChildren?.(); };
              const childTimeout = request.timeout ? setTimeout(() => { child.signal = request.killSignal; child.controller.abort(); child.wake?.(); }, request.timeout) : undefined;
              child.task = (async () => {
                try {
                  const cwd = await realpathFusePath(fs, path(request.cwd), { signal: childSignal });
                  const directory = await statFusePath(fs, cwd, { signal: childSignal });
                  if (directory.type !== 'directory') throw Object.assign(new Error('Child cwd is not a directory'), { code: 'ENOTDIR' });
                  childSignal.throwIfAborted();
                  let launched = false;
                  const onLaunch = () => {
                    if (!launched) { launched = true; enqueue({id,type:'spawn'}); }
                  };
                  const capture = async (bytes: Uint8Array, stream: number) => {
                    check(); childSignal.throwIfAborted();
                    bound(++operations, limits.operations, 'operations');
                    childOutputBytes += bytes.length;
                    bound(childOutputBytes, limits.outputBytes, 'child output');
                    if (request.stdio[stream] === 'inherit') await emit(bytes, stream === 2);
                    else if (request.stdio[stream] === 'pipe') enqueue({id,type:stream === 1 ? 'stdout' : 'stderr',bytes:Array.from(bytes)});
                  };
                  const result = await context.invoke!(request.command, request.args, {
                    signal: childSignal, cwd, env: request.env, replaceEnv: true, externalInvocation: true,
                    onLaunch,
                    onLaunchFailure() {},
                    stdin: request.stdio[0] === 'inherit' ? { async *[Symbol.asyncIterator]() { while (true) { const bytes = await readInputChunk(65536); if (!bytes.length) return; yield bytes; } } } : {
                      async *[Symbol.asyncIterator]() {
                        while (true) {
                          childSignal.throwIfAborted();
                          const bytes = child.input.shift();
                          if (bytes) { yield bytes; continue; }
                          if (child.ended) return;
                          await new Promise<void>(resolve => {
                            child.wake = resolve;
                            childSignal.addEventListener('abort', child.wake, {once:true});
                          });
                          if (child.wake) childSignal.removeEventListener('abort', child.wake);
                          delete child.wake;
                        }
                      },
                    },
                    stdout: { async write(bytes) { await capture(bytes, 1); } },
                    stderr: { async write(bytes) { await capture(bytes, 2); } },
                  });
                  if (result.launchFailure) {
                    enqueue({id,type:'close',code:-2,signal:null,error:{message:`spawn ${request.command} ENOENT`,code:'ENOENT'}});
                    return;
                  }
                  onLaunch();
                  enqueue({id,type:'close',code:child.signal ? null : result.exitCode,signal:child.signal});
                } catch (error) {
                  const failure = error as Error & {code?:string};
                  enqueue(child.signal ? {id,type:'close',code:null,signal:child.signal} : {id,type:'close',code:failure.code === 'ENOENT' ? -2 : null,signal:null,error:{message:failure.message,...(failure.code ? {code:failure.code} : {})}});
                } finally { if (childTimeout !== undefined) clearTimeout(childTimeout); children.delete(id); }
              })();
              value = id; break;
            }
            case 'childInput': {
              const child = children.get(Number(values[0]));
              if (child) {
                if (values[1] === null) child.ended = true;
                else {
                  if (child.ended) throw Object.assign(new Error('Child stdin is closed'), {code:'EPIPE'});
                  const bytes = new Uint8Array(values[1] as number[]);
                  childInputBytes += bytes.length;
                  bound(childInputBytes, limits.fileBytes, 'child input');
                  child.input.push(bytes);
                }
                child.wake?.();
              }
              break;
            }
            case 'childKill': {
              const child = children.get(Number(values[0]));
              value = !!child;
              if (child) { child.signal = String(values[1]); child.controller.abort(); child.wake?.(); }
              break;
            }
            case 'childPoll': value = childEvents.splice(0); break;
            case 'exec': {
              if (!context.invoke) throw new Error('safe-bash command dispatch unavailable');
              if (typeof values[0] !== 'string' || !values[0] || values[0].includes('\0') || !Array.isArray(values[1]) || !values[1].every(v => typeof v === 'string' && !v.includes('\0'))) throw new TypeError('Expected command and string argv');
              const input = new Uint8Array(values[2] as number[]);
              bound(input.length, limits.fileBytes, 'child input');
              const cwd = await realpathFusePath(fs, path(values[3]), { signal });
              const directory = await statFusePath(fs, cwd, { signal });
              if (directory.type !== 'directory') throw Object.assign(new Error('Child cwd is not a directory'), { code: 'ENOTDIR' });
              const env = values[4] as Record<string, string>;
              for (const [key, value] of Object.entries(env)) {
                if (key.includes('\0') || key.includes('=') || value.includes('\0')) throw new TypeError('Invalid child environment');
              }
              const chunks: Uint8Array[][] = [[], []];
              const totals = [0, 0];
              const capture = async (bytes: Uint8Array, stream: number) => {
                childOutputBytes += bytes.length;
                bound(childOutputBytes, limits.outputBytes, 'child output');
                totals[stream]! += bytes.length;
                chunks[stream]!.push(new Uint8Array(bytes));
                check();
              };
              const result = await context.invoke(values[0], values[1], {
                signal, cwd, env, replaceEnv: true, externalInvocation: true,
                onLaunchFailure() {},
                stdin: { async *[Symbol.asyncIterator]() { if (input.length) yield input; } },
                stdout: { async write(bytes) { await capture(bytes, 0); } },
                stderr: { async write(bytes) { await capture(bytes, 1); } },
              });
              const output = chunks.map((stream, index) => {
                const bytes = new Uint8Array(totals[index]!); let offset = 0;
                for (const chunk of stream) { bytes.set(chunk, offset); offset += chunk.length; }
                return Array.from(bytes);
              });
              value = { status: result.launchFailure ? null : result.exitCode, output, launchFailure: result.launchFailure }; break;
            }
            default: throw new Error('Unsupported host operation');
          }
          check();
          if (value instanceof Uint8Array) return contextVm.newArrayBuffer(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
          return contextVm.newString(JSON.stringify({ value }));
        } catch (error) {
          const failure = error as { message?: string; code?: string; name?: string; errno?: number };
          return contextVm.newString(JSON.stringify({ error: { message: failure?.message ?? String(error), code: failure?.code, name: failure?.name, errno: failure?.errno } }));
        } finally {
          if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
        }
      });
      vm.setProp(vm.global, '__host', host); host.dispose();
      const configuration = JSON.stringify({ cwd: context.cwd, env, argv, filename, moduleMode });
      const { default: platformSource } = await import('#node-platform');
      if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
      const setup = await vm.evalCodeAsync(`${bootstrap}(${configuration}, ${JSON.stringify(platformSource)});`, 'safe-bash-node');
      const setupValue = unwrapGuestResult(setup);
      const builtinExports = vm.dump(setupValue) as Record<string, string[]>;
      setupValue.dispose();
      for (const name of Object.keys(builtinExports)) builtinNames.add(name);
      setupComplete = true;
      formatError = unwrapGuestResult(await vm.evalCodeAsync(`(() => {
        const inspect = require('util').inspect;
        return (value, rejection) => {
          if (rejection && !(value instanceof Error)) {
            value = Object.assign(new Error('This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "' + String(value) + '".'), {name:'UnhandledPromiseRejection',code:'ERR_UNHANDLED_REJECTION'});
          }
          if (value instanceof Error) {
            // QuickJS stacks contain frames only; Node's inspector expects the
            // error heading in the stack. QuickJS exposes stack on the prototype.
            const stack = value.stack;
            if (typeof stack === 'string' && stack.startsWith('    at ')) {
              const descriptors = Object.getOwnPropertyDescriptors(value);
              descriptors.name = {value:value.name, configurable:true};
              descriptors.stack = {value:Error.prototype.toString.call(value) + '\\n' + stack, configurable:true};
              value = Object.defineProperties(Object.setPrototypeOf(new Error(), Object.getPrototypeOf(value)), descriptors);
            }
          }
          return inspect(value, {customInspect:false, colors:false});
        };
      })()`, '[diagnostic]'));

      vm.runtime.setModuleLoader(async name => {
        check(); bound(++operations, limits.operations, 'operations');
        if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
        try {
          if (name.startsWith('builtin:')) {
            const builtin = name.slice('builtin:'.length);
            return commonJsModuleSource(builtin, builtinExports[builtin]);
          }
          if (name.startsWith('/')) {
            const format = await modules.format(name);
            if (format === 'commonjs' || format === 'json') return commonJsModuleSource(name);
            const source = decoder.decode(await read(name, true));
            if (format === 'module') return source;
            // Preserve syntax-detected ESM when no package type selects a format.
            // Compile only: probing must not execute CommonJS side effects.
            if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
            const newline = source.indexOf('\n');
            const body = source.startsWith('#!') ? newline < 0 ? '' : source.slice(newline) : source;
            const parsed = contextVm.evalCode(`(function(exports, require, module, __filename, __dirname) {\n${body}\n})`, name, { type: 'global', compileOnly: true });
            const esm = !!parsed.error;
            parsed.dispose();
            if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
            if (esm) return source;
            commonJsSources.set(name, source);
            return commonJsModuleSource(name);
          }
          const libraryName = name.slice('bundled:'.length);
          const library = await loadLibrary(libraryName);
          const source = commonJsModuleSource(libraryName, library.names);
          sourceBytes += encoder.encode(source).length;
          bound(sourceBytes, limits.sourceBytes, 'source');
          return source;
        } finally {
          if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
        }
      }, async (base, name) => {
        check();
        if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
        try {
          const resolved = await modules.resolve(name, base.startsWith('/') ? base : resolvePath(context.cwd, '[eval]'), 'import');
          const builtin = resolved.startsWith('node:') ? resolved.slice(5) : resolved;
          return builtinNames.has(builtin) ? 'builtin:' + builtin : resolved;
        } catch (error) {
          const failure = error as Error & { code?: string };
          const handle = contextVm.newError(failure);
          if (failure.code) { const code = contextVm.newString(failure.code); contextVm.setProp(handle, 'code', code); code.dispose(); }
          return { error: handle };
        } finally {
          if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
        }
      });
      if (print && moduleMode) throw new Error('--print does not support module input');
      let turns = 0;
      // Drain one tick phase followed by microtasks. Ticks added by Promise
      // jobs wait for the next phase; ESM entry itself is a microtask.
      const drainTurn = async (jobsFirst: boolean) => {
        while (true) {
          check();
          if (!jobsFirst && nextTicks.length > 0) {
            const callback = nextTicks.shift()!;
            try { (await callGuestFunction(contextVm, callback)).dispose(); }
            finally { callback.dispose(); }
          } else {
            jobsFirst = true;
            if (!contextVm.runtime.hasPendingJob()) break;
            await executePendingJob(contextVm);
          }
          if (callbackError) throw new GuestError(callbackError.dup());
          // Keep host cancellation responsive to self-replenishing queues.
          if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
      };
      for (const name of selected.preloads ?? []) {
        const filename = name.startsWith('.') || name.startsWith('/') ? path(name) : name;
        unwrapGuestResult(await vm.evalCodeAsync(`require(${JSON.stringify(filename)})`, '[preload]')).dispose();
      }
      if (moduleMode) await drainTurn(false);
      const result = await vm.evalCodeAsync(print ? `console.log((${source}\n))` : source, filename,
        moduleMode ? { type: 'module' } : inputType === 'commonjs' ? { type: 'global' } : {});
      const entry = unwrapGuestResult(result);
      try {
        const checkRejections = () => {
          if (moduleMode) {
            const state = contextVm.getPromiseState(entry);
            if (state.type === 'rejected') throw new GuestError(state.error);
            if (state.type === 'fulfilled' && !state.notAPromise) state.value.dispose();
          }
          checkUnhandledRejections();
        };
        if (!moduleMode) unwrapGuestResult(await vm.evalCodeAsync('module.loaded = true;', '[module]')).dispose();
        let drainJobs = moduleMode;
        let beforeExit = false;
        while (true) {
          check();
          await drainTurn(drainJobs);
          drainJobs = false;
          if (nextTicks.length > 0) continue;
          checkRejections();
          if (childEvents.length) {
            (await callGuestFunction(vm, childEventsCallback!)).dispose();
            if (callbackError) throw new GuestError(callbackError.dup());
            beforeExit = false;
            continue;
          }
          if (children.size === 0 && ![...timers.values()].some(timer => timer.referenced)) {
            if (beforeExit) break;
            beforeExit = true;
            bound(++operations, limits.operations, 'operations');
            unwrapGuestResult(await vm.evalCodeAsync("process.emit('beforeExit', process.exitCode ?? 0)", '[beforeExit]')).dispose();
            continue;
          }
          beforeExit = false;
          const immediates = [...timers].filter(([, timer]) => timer.immediate);
          const due = [...timers].filter(([, timer]) => !timer.immediate && timer.at <= Date.now());
          const batch = [...due, ...immediates];
          if (!batch.length) {
            const at = Math.min(...[...timers.values()].map(timer => timer.at));
            if (cpuStarted !== undefined) { cpuTime += performance.now() - cpuStarted; cpuStarted = undefined; }
            await new Promise<void>((resolve, reject) => {
              const finish = () => { if (wait !== undefined) clearTimeout(wait); signal.removeEventListener('abort', abort); wakeChildren = undefined; resolve(); };
              const abort = () => { if (wait !== undefined) clearTimeout(wait); signal.removeEventListener('abort', abort); wakeChildren = undefined; reject(signal.reason); };
              const wait = Number.isFinite(at) ? setTimeout(finish, Math.max(0, at - Date.now())) : undefined;
              wakeChildren = finish;
              signal.addEventListener('abort', abort, { once: true });
              if (signal.aborted) abort();
            });
            if (limits.cpuTimeMs !== undefined) cpuStarted = performance.now();
            continue;
          }
          for (const [id, timer] of batch) {
            if (timers.get(id) !== timer) continue;
            check(); bound(++operations, limits.operations, 'operations');
            timers.delete(id);
            try { (await callGuestFunction(vm, timer.callback)).dispose(); }
            finally { timer.callback.dispose(); }
            if (callbackError) throw new GuestError(callbackError.dup());
            await drainTurn(false);
            while (nextTicks.length > 0) await drainTurn(false);
            checkRejections();
            if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          }
        }
        check();
        if (callbackError) throw new GuestError(callbackError.dup());
        checkRejections();
        const state = vm.getPromiseState(entry);
        if (moduleMode && state.type === 'pending') {
          unwrapGuestResult(await vm.evalCodeAsync('process.exitCode ??= 13;', '[await]')).dispose();
          await emit(`Warning: Detected unsettled top-level await at ${filename}\n`, true);
        }
        if (state.type === 'rejected') {
          try { throw new GuestError(state.error.dup()); } finally { state.error.dispose(); }
        }
        if (state.type === 'fulfilled' && !state.notAPromise) state.value.dispose();
      } finally { entry.dispose(); }
      await emitExit();
      const exit = unwrapGuestResult(await vm.evalCodeAsync('process.exitCode ?? 0', 'exitCode'));
      const exitCode = vm.getNumber(exit); exit.dispose();
      return { exitCode: exitCode & 255 };
    } catch (cause) {
      let error = cause;
      failed = true;
      try {
        checkBudget();
        context.signal.throwIfAborted();
        if (requestedExit !== undefined) { check(); failed = false; return { exitCode: requestedExit }; }
        if (!signal.aborted && !closeRequested && !limitFailure && (deadline === undefined || Date.now() <= deadline)) {
          try { await emitExit(true); } catch (exitError) { error = exitError; }
        }
        let diagnostic = error;
        try { check(); } catch (failure) { diagnostic = failure; }
        if (budgetFailure) throw budgetFailure.reason;
        let message: string;
        if (diagnostic instanceof GuestError && vm) {
          if (formatError) {
            try {
              const rendered = await callGuestFunction(vm, formatError, diagnostic.value, diagnostic.rejection ? vm.true : vm.false);
              try { message = vm.getString(rendered); }
              finally { rendered.dispose(); }
            } catch (renderingError) {
              if (!(renderingError instanceof GuestError)) throw renderingError;
              renderingError.value.dispose();
              message = 'Uncaught exception (diagnostic unavailable)';
            }
          } else {
            const value = vm.dump(diagnostic.value);
            message = value && typeof value === 'object' && 'message' in value
              ? `${value.name ?? 'Error'}: ${value.message}\n${value.stack ?? ''}` : String(value);
          }
          message += `\n\nNode.js ${DEFAULT_NODE_VERSION}\n`;
        } else {
          message = `node: ${diagnostic instanceof Error ? diagnostic.message : String(diagnostic)}\n`;
        }
        checkBudget();
        context.signal.throwIfAborted();
        await context.stderr.write(encoder.encode(message).slice(0, limits.outputBytes));
        return { exitCode: error instanceof UsageError ? 9 : 1 };
      } finally {
        if (cause instanceof GuestError) cause.value.dispose();
        if (error !== cause && error instanceof GuestError) error.value.dispose();
      }
    } finally { await dispose(); }
  } };
}

export function createNodeCommands(options: NodeCommandsOptions = {}): readonly CommandDefinition[] { return [createNodeCommand(options)]; }
export function nodeCommands(options: NodeCommandsOptions = {}): VirtualShellPlugin {
  const command = createNodeCommand(options);
  return { name: 'quickjs-node', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
