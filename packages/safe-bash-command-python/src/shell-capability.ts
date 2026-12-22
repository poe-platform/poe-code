import type { CommandContext } from "safe-bash-contracts";
import type { PythonHostCapability, PythonHostValue } from './host-capabilities.js';

const dispatching = new WeakMap<object, number>();
const invocationCapacity = new WeakMap<CommandContext, { maximum: number; active: number }>();

/** Factories receive the same context for one Python invocation. */
export function pythonShellInvocationReservation(context: CommandContext, maximum = Infinity): () => (() => void) | undefined {
  const capacity = invocationCapacity.get(context) ?? {maximum:Infinity, active:0};
  capacity.maximum = Math.min(capacity.maximum, maximum);
  invocationCapacity.set(context, capacity);
  return () => {
    if (capacity.active >= capacity.maximum) return undefined;
    capacity.active++;
    let released = false;
    return () => { if (!released) { released = true; capacity.active--; } };
  };
}

export function pythonShellDispatchActive(scope: object | undefined): boolean {
  return scope !== undefined && (dispatching.get(scope) ?? 0) > 0;
}

export function enterPythonShellDispatch(scope: object): () => void {
  dispatching.set(scope, (dispatching.get(scope) ?? 0) + 1);
  return () => {
    const count = dispatching.get(scope)! - 1;
    if (count) dispatching.set(scope, count); else dispatching.delete(scope);
  };
}

/** Uses the parent's invoker, filesystem and execution budget, never an OS process.
 * maxConcurrentCalls also bounds subprocess capabilities created from this same invocation context. */
export function createPythonShellCapability(context: CommandContext, options: { readonly maxInputBytes?: number; readonly maxOutputBytes?: number; readonly maxBufferedOutputBytes?: number; readonly maxConcurrentCalls?: number; readonly maxStreamChunkBytes?: number } = {}): PythonHostCapability {
  if (!context.invoke || !context.executionScope) throw new TypeError('Python shell capability requires a parent shell invocation');
  const maxInputBytes = options.maxInputBytes ?? Infinity;
  const maxOutputBytes = options.maxOutputBytes ?? Infinity;
  const maxBufferedOutputBytes = options.maxBufferedOutputBytes ?? Infinity;
  const maxConcurrentCalls = options.maxConcurrentCalls ?? Infinity;
  for (const limit of [maxInputBytes, maxOutputBytes, maxBufferedOutputBytes, maxConcurrentCalls]) if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError('Invalid Python shell limit');
  const chunkBytes = options.maxStreamChunkBytes ?? 16384;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError('Invalid Python shell stream chunk limit');
  const scope = context.executionScope;
  const invoke = context.invoke;
  const reserve = pythonShellInvocationReservation(context, maxConcurrentCalls);
  const execute = async (value: PythonHostValue, { signal }: { signal: AbortSignal }, publish?: (event: PythonHostValue) => Promise<void>): Promise<PythonHostValue> => {
    signal.throwIfAborted();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a Python shell request');
    const request = value as Record<string, PythonHostValue>;
    const requestedOutput = request.maxOutputBytes;
    if (requestedOutput !== undefined && (typeof requestedOutput !== 'number' || requestedOutput !== Infinity && (!Number.isSafeInteger(requestedOutput) || requestedOutput < 0))) throw new RangeError('Invalid Python shell output limit');
    const outputLimit = Math.min(maxOutputBytes, publish ? Infinity : maxBufferedOutputBytes, typeof requestedOutput === 'number' ? requestedOutput : Infinity);
    const timeoutMs = request.timeoutMs;
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) throw new RangeError('Invalid Python shell timeout');
    const childSignal = typeof timeoutMs === 'number' ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal;
    const script = request.script;
    const argv = request.argv;
    if ((typeof script === 'string') === Array.isArray(argv)) throw new TypeError('Provide either literal argv or a script');
    if (argv !== undefined && (!Array.isArray(argv) || !argv.length || argv.some(item => typeof item !== 'string' || item.includes('\0')))) throw new TypeError('Invalid Python shell argv');
    if (request.cwd !== undefined && (typeof request.cwd !== 'string' || request.cwd.includes('\0'))) throw new TypeError('Invalid Python shell cwd');
    const env = request.env === undefined ? { ...context.env } : {};
    if (request.env !== undefined) {
      if (!request.env || typeof request.env !== 'object' || Array.isArray(request.env)) throw new TypeError('Invalid Python shell environment');
      for (const [key, item] of Object.entries(request.env)) {
        if (typeof item !== 'string' || key.includes('=') || key.includes('\0') || item.includes('\0')) throw new TypeError('Invalid Python shell environment');
        Object.defineProperty(env, key, { value: item, enumerable: true, configurable: true, writable: true });
      }
    }
    const input = request.stdin ?? [];
    if (typeof input !== 'string' && (!Array.isArray(input) || input.some(byte => typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255))) throw new TypeError('Invalid Python shell stdin');
    if (input.length > maxInputBytes) throw new RangeError('Python shell input limit exceeded');
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : Uint8Array.from(input as number[]);
    if (bytes.length > maxInputBytes) throw new RangeError('Python shell input limit exceeded');
    const source = request.stdinMode === 'inherit' && request.stdin === undefined ? context.stdin : { async *[Symbol.asyncIterator]() { yield bytes; } };
    const childInput = { async *[Symbol.asyncIterator]() {
      let received = 0;
      for await (const fragment of source) {
        childSignal.throwIfAborted();
        received += fragment.length;
        if (received > maxInputBytes) throw new RangeError('Python shell input limit exceeded');
        yield fragment;
      }
    } };
    const stdout: number[] = [];
    const stderr: number[] = [];
    let captured = 0;
    let buffered = 0;
    let outputFailure: RangeError | undefined;
    const badOutput = Object.assign(new Error('Bad file descriptor'), { code: 'EBADF' });
    const sink = (target: number[], type: 'stdout' | 'stderr') => ({ async write(chunk: Uint8Array) {
      childSignal.throwIfAborted();
      if (outputFailure) throw outputFailure;
      if (request[type + 'Mode'] === 'unwritable') throw badOutput;
      if (chunk.length > outputLimit - captured) {
        outputFailure = new RangeError('Python shell output limit exceeded');
        throw outputFailure;
      }
      captured += chunk.length;
      if (publish && request[type + 'Mode'] === 'capture') {
        buffered += chunk.length;
        if (buffered > maxBufferedOutputBytes) {
          outputFailure = new RangeError('Python shell buffered output limit exceeded');
          throw outputFailure;
        }
      }
      if (publish) {
        for (let offset = 0; offset < chunk.length; offset += chunkBytes) {
          childSignal.throwIfAborted();
          await publish({type, data:Array.from(chunk.subarray(offset, offset + chunkBytes))});
        }
      }
      else for (const byte of chunk) target.push(byte);
    } });
    const release = reserve();
    if (!release) throw new Error('Python nested shell concurrency limit exceeded');
    const leave = enterPythonShellDispatch(scope);
    try {
      const args = argv as string[] | undefined;
      const result = await invoke(args ? args[0]! : 'sh', args ? args.slice(1) : ['-c', script as string], {
        signal: childSignal, cwd: request.cwd as string | undefined ?? context.cwd, env, replaceEnv: true,
        stdin: childInput, stdout: sink(stdout, 'stdout'), stderr: sink(stderr, 'stderr'), externalInvocation: true,
      });
      childSignal.throwIfAborted();
      // A command may catch sink rejection and return a status; the host limit still failed.
      if (outputFailure) throw outputFailure;
      return { stdout, stderr, exitCode: result.exitCode };
    } catch (error) {
      if (error === badOutput) return { stdout, stderr, exitCode: 1 };
      if (!publish && !signal.aborted && childSignal.aborted && childSignal.reason?.name === 'TimeoutError') {
        return {error:{code:'timeout', message:'Python shell deadline exceeded', stdout, stderr}};
      }
      throw error;
    } finally {
      release();
      leave();
    }
  };
  return { call: execute, async *stream(value, context) {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    let queued: {event:PythonHostValue; accept:() => void} | undefined;
    let wake: (() => void) | undefined;
    let ended = false;
    let failure: unknown;
    let failed = false;
    let publishing = Promise.resolve();
    const publish = async (event: PythonHostValue): Promise<void> => {
      const next = publishing.then(async () => {
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const abort = (): void => { signal.removeEventListener('abort', abort); reject(signal.reason); wake?.(); };
          signal.addEventListener('abort', abort, {once:true});
          queued = {event, accept() { signal.removeEventListener('abort', abort); resolve(); }};
          wake?.();
          if (signal.aborted) abort();
        });
      });
      publishing = next.catch(() => undefined);
      await next;
    };
    const child = execute(value, {signal}, publish).then(async result => {
      await publish({type:'exit', returncode:(result as {exitCode:number}).exitCode});
    }).catch(error => { failure = error; failed = true; }).finally(() => { ended = true; wake?.(); });
    try {
      while (true) {
        signal.throwIfAborted();
        if (queued) {
          const item = queued;
          queued = undefined;
          yield item.event;
          item.accept();
        } else if (ended) {
          if (failed) throw failure;
          break;
        } else await new Promise<void>(resolve => { wake = resolve; });
      }
    } finally {
      controller.abort(new Error('Python shell stream closed'));
      await child;
    }
  } };
}
