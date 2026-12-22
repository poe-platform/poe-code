import { statFusePath } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { createBytePipe, readBytes, type BytePipe, type ByteSink } from 'safe-bash-contracts/io';
import { resolvePath } from 'safe-bash-contracts/path';
import { VirtualChild } from 'safe-bash-io-engine/virtual-child';
import type { PythonHostCapability, PythonHostValue } from './host-capabilities.js';
import { enterPythonShellDispatch, pythonShellInvocationReservation } from './shell-capability.js';

export interface PythonSubprocessOptions {
  readonly maxChildren?: number;
  readonly maxTransferBytes?: number;
  readonly maxInputBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxCaptureBytes?: number;
}
interface Output {
  pipe: BytePipe;
  iterator: AsyncIterator<Uint8Array>;
  pending?: Promise<void> | undefined;
  result?: IteratorResult<Uint8Array> | undefined;
  failure?: {reason:unknown};
  fragment?: Uint8Array | undefined;
  offset: number;
  done: boolean;
}
interface Process {
  child: VirtualChild;
  input?: BytePipe;
  stdout?: Output;
  stderr?: Output;
  writing?: Promise<void> | undefined;
  written: number;
  writeFailure?: {reason:unknown};
  inputClosed: boolean;
  inputBytes: number;
  captured: number;
  release: () => void;
}
const empty = {async *[Symbol.asyncIterator]() {}};
const discard: ByteSink = {async write() {}};

/** Grant as the `subprocess` host capability. Only configured virtual executables can launch. */
export function createPythonSubprocessCapability(context: CommandContext, options: PythonSubprocessOptions = {}): PythonHostCapability {
  if (!context.invoke || !context.executionScope || !context.commandDiscovery) throw new TypeError('Python subprocess requires a parent command invoker and command discovery');
  const maxChildren = options.maxChildren ?? Infinity;
  const chunkSize = options.maxTransferBytes ?? 16384;
  const maxInput = options.maxInputBytes ?? Infinity;
  const maxOutput = options.maxOutputBytes ?? Infinity;
  const maxCapture = options.maxCaptureBytes ?? Infinity;
  for (const limit of [maxChildren, chunkSize, maxInput, maxOutput, maxCapture]) if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError('Invalid Python subprocess limit');
  if (!Number.isSafeInteger(chunkSize)) throw new RangeError('Subprocess transfer size must be finite');
  const reserve = pythonShellInvocationReservation(context);
  const processes = new Map<number, Process>();
  let nextPid = 1;
  let closed = false;
  let closing: Promise<void> | undefined;
  let captured = 0;
  const outcome = (process: Process): number | null => {
    const value = process.child.outcome;
    if (value?.kind === 'failure') throw value.reason;
    return value?.status ?? null;
  };
  const output = (): Output => {
    const pipe = createBytePipe({highWaterMark:chunkSize, signal:context.signal});
    return {pipe, iterator:readBytes(pipe.readable, context.signal)[Symbol.asyncIterator](), offset:0, done:false};
  };
  const pull = (stream: Output): Promise<void> => {
    if (stream.done || stream.result) return Promise.resolve();
    return stream.pending ??= (async () => {
      if (!stream.fragment || stream.offset === stream.fragment.length) {
        const next = await stream.iterator.next();
        if (next.done) { stream.done = true; return; }
        stream.fragment = next.value;
        stream.offset = 0;
      }
      const end = Math.min(stream.fragment.length, stream.offset + chunkSize);
      stream.result = {done:false, value:stream.fragment.subarray(stream.offset,end)};
      stream.offset = end;
    })().catch(reason => { stream.failure = {reason}; }).finally(() => { stream.pending = undefined; });
  };
  const take = (stream: Output | undefined): number[] => {
    if (stream?.failure) throw stream.failure.reason;
    const result = stream?.result;
    if (!result || result.done) return [];
    stream!.result = undefined;
    return Array.from(result.value);
  };
  const wait = async (work: Promise<unknown>, timeout: PythonHostValue | undefined, signal: AbortSignal): Promise<boolean> => {
    if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0 || timeout > 2147483647)) throw new TypeError('Invalid subprocess timeout');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort!: () => void;
    try {
      return await Promise.race([work.then(() => true), new Promise<boolean>((resolve,reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
        if (signal.aborted) abort();
        if (typeof timeout === 'number') timer = setTimeout(() => resolve(false),timeout);
      })]);
    } finally { clearTimeout(timer); signal.removeEventListener('abort',abort); }
  };
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    context.signal.removeEventListener('abort', aborted);
    const entries = [...processes.values()];
    const reason = new Error('Python subprocess owner closed');
    for (const process of entries) process.child.cancel(reason);
    closing = (async () => {
      await Promise.all(entries.map(async process => {
        await Promise.allSettled([process.input?.abort(reason), process.stdout?.pipe.abort(reason), process.stderr?.pipe.abort(reason)]);
        await process.child.clean();
        await process.child.completion;
        await Promise.allSettled([process.writing,process.stdout?.pending,process.stderr?.pending]);
        process.release();
      }));
      processes.clear();
      const errors = entries.flatMap(process => process.child.cleanupFailures);
      if (!context.signal.aborted) for (const process of entries) {
        const outcome = process.child.outcome;
        if (outcome?.kind === 'failure' && outcome.reason !== reason) errors.push(outcome.reason);
      }
      if (errors.length) throw new AggregateError(errors,'Python subprocess cleanup failed');
    })();
    return closing;
  };
  const aborted = () => { void close().catch(() => {}); };
  context.signal.addEventListener('abort',aborted,{once:true});
  context.registerCleanup?.(close);
  if (context.signal.aborted) aborted();
  return {close, async call(value, {signal}) {
    signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (closed) throw new Error('Python subprocess capability closed');
    context.checkBudget?.();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid subprocess request');
    const request = value as Record<string,PythonHostValue>;
    if (request.op === 'available') return true;
    if (request.op === 'spawn') {
      const argv = request.argv;
      if (!Array.isArray(argv) || !argv.length || argv.some(arg => typeof arg !== 'string' || arg.includes('\0')) || !argv[0]) throw new TypeError('Invalid subprocess argv');
      const args = argv as string[];
      const env = request.env === undefined ? {...context.env} : request.env;
      if (!env || typeof env !== 'object' || Array.isArray(env) || Object.entries(env).some(([key,value]) => key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0'))) throw new TypeError('Invalid subprocess environment');
      if (request.cwd !== undefined && (typeof request.cwd !== 'string' || request.cwd.includes('\0'))) throw new TypeError('Invalid subprocess cwd');
      const cwd = resolvePath(context.cwd, request.cwd as string | undefined ?? '.');
      const paths = args[0]!.includes('/') ? [resolvePath(cwd,args[0]!)] : String((env as Record<string,string>).PATH ?? context.commandDiscovery!.defaultPath ?? '').split(':').map(path => resolvePath(cwd,path || '.',args[0]!));
      const executable = paths.find(path => context.commandDiscovery!.isExecutable(path));
      if (!executable) return {error:{code:'ENOENT',message:'No configured executable',filename:args[0]!}};
      try {
        const stat = await statFusePath(context.fs,cwd,{signal});
        if (stat.type !== 'directory') return {error:{code:'ENOTDIR',message:'Not a directory',filename:cwd}};
      } catch (error) {
        signal.throwIfAborted();
        if (typeof error !== 'object' || !error || !('code' in error) || !['ENOENT','ENOTDIR','EACCES'].includes(String(error.code))) throw error;
        return {error:{code:String(error.code),message:'Cannot access directory',filename:cwd}};
      }
      for (const name of ['stdin','stdout','stderr']) {
        const mode = request[name] ?? 'inherit';
        if (!['inherit','pipe','null',...(name !== 'stdin' ? ['unwritable'] : []),...(name === 'stderr' ? ['stdout'] : [])].includes(mode as string)) throw new TypeError('Invalid subprocess stream');
      }
      if (closed) throw new Error('Python subprocess capability closed');
      context.signal.throwIfAborted();
      signal.throwIfAborted();
      if (processes.size >= maxChildren) return {error:{code:'EAGAIN',message:'Python subprocess child limit exceeded'}};
      const releaseInvocation = reserve();
      if (!releaseInvocation) return {error:{code:'EAGAIN',message:'Python nested shell concurrency limit exceeded'}};
      let free: (() => void) | undefined;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const process = processes.get(pid);
        if (process) { captured -= process.captured; process.captured = 0; }
        try { free?.(); } finally { releaseInvocation(); }
      };
      const pid = nextPid++;
      try {
        free = context.memoryBudget?.reserve(chunkSize * 8);
        const child = new VirtualChild({signal:context.signal});
        const process: Process = {child, inputClosed:false, inputBytes:0, written:0, captured:0, release,
          ...(request.stdin === 'pipe' ? {input:createBytePipe({highWaterMark:chunkSize,signal:context.signal})} : {}),
          ...(request.stdout === 'pipe' ? {stdout:output()} : {}),
          ...(request.stderr === 'pipe' ? {stderr:output()} : {}),
        };
        processes.set(pid,process);
        let outputBytes = 0;
        let outputFailure: RangeError | undefined;
        const badOutput = Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
        const unwritable: ByteSink = { async write() { throw badOutput; } };
        const sink = (target: ByteSink): ByteSink => ({async write(bytes) {
          outputBytes += bytes.length;
          if (outputBytes > maxOutput) throw outputFailure ??= new RangeError('Python subprocess output limit exceeded');
          // A command may emit one large chunk. Retain only bounded pipe fragments.
          for (let offset=0;offset<bytes.length;offset+=chunkSize) {
            child.controller.signal.throwIfAborted();
            await target.write(bytes.subarray(offset,offset+chunkSize));
          }
        }});
        const stdout = sink(process.stdout?.pipe.writable ?? (request.stdout === 'unwritable' ? unwritable : request.stdout === 'null' ? discard : context.stdout));
        const stderr = request.stderr === 'stdout' ? stdout : sink(process.stderr?.pipe.writable ?? (request.stderr === 'unwritable' ? unwritable : request.stderr === 'null' ? discard : context.stderr));
        await child.prepare(task => {
          task.registerCleanup(async () => {
            process.inputClosed = true;
            await Promise.allSettled([process.input?.abort(),process.stdout?.pipe.close(),process.stderr?.pipe.close()]);
          });
          return {async run() {
            const leave = enterPythonShellDispatch(context.executionScope!);
            try {
              const result = await context.invoke!(executable,args.slice(1),{
                signal:task.signal,cwd,env:env as Record<string,string>,replaceEnv:true,externalInvocation:true,
                stdin:process.input?.readable ?? (request.stdin === 'null' ? empty : context.stdin),stdout,stderr,
                onLaunchFailure:reason => { throw new Error(reason); },
              });
              if (outputFailure) throw outputFailure;
              return result.exitCode;
            } catch (error) {
              if (error === badOutput) return 1;
              throw error;
            } finally { leave(); }
          }};
        });
        child.start();
        return {pid,chunkSize,captureLimited:maxCapture !== Infinity};
      } catch (reason) { processes.delete(pid); release(); throw reason; }

    }
    const process = typeof request.pid === 'number' ? processes.get(request.pid) : undefined;
    if (!process) throw new Error('Unknown Python subprocess');
    if (request.op === 'signal') {
      if (!Number.isInteger(request.signal) || ![0,9,15].includes(request.signal as number)) throw new TypeError('Unsupported subprocess signal');
      if (request.signal !== 0) {
        process.child.cancel(new Error('Python subprocess terminated'),-(request.signal as number));
        process.inputClosed = true;
        await process.input?.abort();
        // Closing waits for pending writers. Let the caller drain the pipes first.
        void Promise.allSettled([process.stdout?.pipe.close(),process.stderr?.pipe.close()]);
      }
      return null;
    }
    if (request.op === 'poll') return {returncode:outcome(process)};
    if (request.op === 'wait') return await wait(process.child.completion,request.timeoutMs,signal) ? {returncode:outcome(process)} : {timeout:true};
    if (request.op === 'capture') {
      if (typeof request.bytes !== 'number' || !Number.isSafeInteger(request.bytes) || request.bytes < 0) throw new TypeError('Invalid subprocess capture reservation');
      if (request.bytes <= maxCapture - captured) {
        captured += request.bytes;
        process.captured += request.bytes;
        return null;
      }
    }
    if (request.op === 'release' || request.op === 'capture') {
      const reason = new Error(request.op === 'capture' ? `Python subprocess capture limit exceeded (${maxCapture} bytes). Read output in chunks or have the command write to files.` : 'Python subprocess released');
      process.child.cancel(reason);
      await Promise.allSettled([process.input?.abort(reason),process.stdout?.pipe.abort(reason),process.stderr?.pipe.abort(reason)]);
      await process.child.completion;
      await Promise.allSettled([process.writing,process.stdout?.pending,process.stderr?.pending]);
      process.release(); processes.delete(request.pid as number);
      return request.op === 'capture' ? {error:{code:'CAPTURE_LIMIT',message:reason.message}} : null;
    }
    if (request.op === 'close') {
      if (request.stream === 'stdin') { if (!process.inputClosed) {process.inputClosed = true; await process.input?.close();} }
      else {
        const stream = request.stream === 'stdout' ? process.stdout : request.stream === 'stderr' ? process.stderr : undefined;
        if (!stream) throw new TypeError('Unknown subprocess stream');
        await stream.iterator.return?.(); stream.done = true;
      }
      return null;
    }
    if (request.op === 'read') {
      const stream = request.stream === 'stdout' ? process.stdout : request.stream === 'stderr' ? process.stderr : undefined;
      if (!stream) throw new TypeError('Unknown subprocess stream');
      await wait(pull(stream),undefined,signal); return take(stream);
    }
    if (request.op !== 'write' && request.op !== 'exchange') throw new TypeError('Unknown subprocess operation');
    const bytes = request.input ?? [];
    if (!Array.isArray(bytes) || bytes.length > chunkSize || bytes.some(byte => typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new TypeError('Invalid subprocess input');
    if (bytes.length && !process.writing && !process.written) {
      if (!process.input) throw new Error('Subprocess stdin is unavailable');
      if (process.inputClosed) {
        if (request.op === 'write') return {error:{code:'EPIPE',message:'Subprocess stdin is closed'}};
        process.written=bytes.length;
      } else {
      process.inputBytes += bytes.length;
      if (process.inputBytes > maxInput) throw new RangeError('Python subprocess input limit exceeded');
      context.inputBudget?.check(process.inputBytes);
      process.writing = process.input.writable.write(Uint8Array.from(bytes as number[])).catch(error => {
        if (!(typeof error === 'object' && error && 'code' in error && error.code === 'EPIPE')) process.writeFailure={reason:error};
      }).then(() => {process.written = bytes.length;}).finally(() => {process.writing=undefined;});
      void process.writing.catch(() => {});
      }
    }
    if (request.op === 'write') { if(process.writing)await wait(process.writing,undefined,signal); if(process.writeFailure)throw process.writeFailure.reason; const written=process.written;process.written=0;return written; }
    if (request.eof && !process.writing && !process.inputClosed) {process.inputClosed=true;await process.input?.close();}
    const pending: Promise<unknown>[] = [];
    for (const stream of [process.stdout,process.stderr]) if (stream && !stream.done) pending.push(pull(stream));
    if (process.writing) pending.push(process.writing);
    if (!process.child.outcome) pending.push(process.child.completion);
    const ready = process.written || process.stdout?.result || process.stderr?.result;
    const timedOut = !ready && pending.length && !await wait(Promise.race(pending),request.timeoutMs,signal);
    if(process.writeFailure)throw process.writeFailure.reason;
    const written = process.written; process.written=0;
    return {written,stdout:take(process.stdout),stderr:take(process.stderr),returncode:outcome(process),
      done:!!process.child.outcome && (!process.stdout || process.stdout.done) && (!process.stderr || process.stderr.done),timeout:!!timedOut};
  }};
}
