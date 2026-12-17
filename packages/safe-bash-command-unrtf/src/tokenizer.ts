import { yieldTurn } from 'safe-bash-contracts/yield';
import { Budget, UnrtfError, type RtfToken, type UnrtfOptions } from './contracts.js';
const letter = (byte: number) => byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122;
const digit = (byte: number) => byte >= 48 && byte <= 57;
const hex = (byte: number) => digit(byte) ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
// The intrinsic getter checks the internal typed-array kind across realms;
// instanceof rejects valid foreign views and ordinary tags can be forged.
const typedArrayKind = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;

export interface RtfTokenizer {
  next(): RtfToken | null | Promise<RtfToken | null>;
  close(failed: boolean): Promise<void>;
}

/** Flat tokens retain no tree. Only the extractor can request binary payloads,
 * borrowed until the next token. Source chunks are borrowed only
 * until exhausted; callers must not mutate them while an invocation is active. */
export function createRtfTokenizer(source: AsyncIterable<Uint8Array> | Uint8Array, options: UnrtfOptions, budget = new Budget(options), captureBinary = (_length:number, _offset:number):boolean => false): RtfTokenizer {
  options = budget.options;
  const isSyncBytes = source instanceof Uint8Array;
  const iterator = isSyncBytes ? undefined : source[Symbol.asyncIterator]();
  let chunk: Uint8Array = isSyncBytes ? source : new Uint8Array(), index = 0, offset = 0, pending: number | undefined;
  let depth = 0, roots = 0, header = false, tokenRetained = 0, closed = false, binaryRetained = 0;
  if (isSyncBytes) {
    budget.charge("inputBytes", source.length, 0);
    budget.charge("retainedBytes", source.length, 0);
  }
  const fail = (message: string, at = offset): never => { throw new UnrtfError('E_PARSE', message, at); };
  const read = async (raw = false): Promise<number> => {
    for (;;) {
      budget.check(offset);
      if (pending !== undefined) { const byte = pending; pending = undefined; return byte; }
      while (index === chunk.length) {
        budget.release('retainedBytes', chunk.length); chunk = new Uint8Array(); index = 0;
        if (!iterator) return -1;
        budget.charge('work', 1, offset);
        const signal = options.signal;
        let abort: (() => void) | undefined;
        try {
          const next = await Promise.race([iterator.next(), new Promise<never>((_, reject) => {
            abort = () => reject(new UnrtfError('E_CANCELLED', 'RTF invocation cancelled', offset));
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
          })]);
          budget.check(offset);
          if (next.done) return -1;
          if (!ArrayBuffer.isView(next.value) || typedArrayKind.call(next.value) !== 'Uint8Array') fail('RTF input must be byte chunks');
          budget.charge('inputBytes', next.value.length, offset);
          budget.charge('retainedBytes', next.value.length, offset);
          chunk = next.value; index = 0;
        } finally { if (abort) signal.removeEventListener('abort', abort); }
      }
      if (offset > 0 && offset % 4096 === 0) {
        await yieldTurn();
        budget.check(offset);
      }
      budget.charge('work', 1, offset);
      offset++;
      const byte = chunk[index++]!;
      if (raw || byte !== 13) return byte;
    }
  };
  const readFast = (raw = false): number | Promise<number> => {
    while (pending !== undefined || (index < chunk.length && (isSyncBytes || offset === 0 || (offset & 4095) !== 0))) {
      budget.check(offset);
      if (pending !== undefined) {
        const byte = pending;
        pending = undefined;
        return byte;
      }
      budget.charge('work', 1, offset);
      offset++;
      const byte = chunk[index++]!;
      if (raw || byte !== 13) return byte;
    }
    if (isSyncBytes) {
      budget.release("retainedBytes", chunk.length);
      chunk = new Uint8Array();
      index = 0;
      return -1;
    }
    return read(raw);
  };
  const emit = (token: RtfToken): RtfToken => { budget.charge('tokens', 1, token.offset); return token; };

  const finishSync = (): null => {
    if (depth || !header) fail('Unterminated or missing RTF root');
    return null;
  };

  const readControl = function* (at: number, initialControl: number): Generator<Promise<number>, RtfToken, number> {
    let control = initialControl;
    if (control < 0) fail('Truncated control', at);
    if (control === 39) {
      budget.bound('tokenBytes',4,at);
      const rh = readFast();
      const high = hex(typeof rh === 'number' ? rh : yield rh);
      const rl = readFast();
      const low = hex(typeof rl === 'number' ? rl : yield rl);
      if (high < 0 || low < 0) fail('Malformed hex escape', at);
      if (!header) fail('Missing RTF header', at);
      return emit({kind:'byte', byte:high * 16 + low, escaped:true, offset:at});
    }
    if (!letter(control)) {
      budget.bound('tokenBytes',2,at);
      if (!header) fail('Missing RTF header', at);
      return emit(control === 10 ? {kind:'control', name:'par', parameter:undefined, offset:at} : {kind:'symbol', name:String.fromCharCode(control), offset:at});
    }
    let name = '', size = 0;
    while (letter(control)) {
      budget.bound('tokenBytes', ++size, at); budget.charge('retainedBytes',2,at); tokenRetained += 2; name += String.fromCharCode(control);
      const rn = readFast();
      control = typeof rn === 'number' ? rn : yield rn;
    }
    let parameter: number | undefined;
    const negative = control === 45;
    if (negative) {
      budget.bound('tokenBytes', ++size, at);
      const rneg = readFast();
      control = typeof rneg === 'number' ? rneg : yield rneg;
    }
    if (digit(control)) {
      let value = 0;
      while (digit(control)) {
        budget.bound('tokenBytes', ++size, at);
        if (value > Math.floor((2147483648 - (control - 48)) / 10)) fail('Control parameter overflow', at);
        value = value * 10 + control - 48;
        const rd = readFast(name === 'bin');
        control = typeof rd === 'number' ? rd : yield rd;
      }
      if (!negative && value > 2147483647) fail('Control parameter overflow', at);
      parameter = negative ? -value : value;
    } else if (negative) fail('Missing signed parameter', at);
    if (control !== 32 && control >= 0) pending = control;
    if (!header) {
      if (depth !== 1 || name !== 'rtf' || parameter !== 1) fail('Expected RTF version 1 header', at);
      header = true;
    }
    budget.release('retainedBytes',tokenRetained); tokenRetained = 0;
    if (name === 'bin') {
      if (parameter === undefined || parameter < 0) throw new UnrtfError('E_PARSE', 'Invalid binary count', at);
      budget.charge('binaryBytes', parameter, at);
      let data:Uint8Array | undefined;
      if (captureBinary(parameter,at)) {
        budget.charge('retainedBytes',parameter,at); binaryRetained = parameter;
        data = new Uint8Array(parameter);
      }
      for (let i = 0; i < parameter; i++) {
        const rb = readFast(true), byte = typeof rb === 'number' ? rb : yield rb;
        if (byte < 0) fail('Truncated binary payload', at);
        if (data) data[i] = byte;
      }
      return emit({kind:'binary', length:parameter, offset:at,...(data ? {data} : {})});
    }
    return emit({kind:'control', name, parameter, offset:at});
  };

  const parseControl = (at: number, initialControl: number): RtfToken | Promise<RtfToken> => {
    // Keep ready control bytes synchronous. Only an input pull or cooperative
    // yield should make the renderer flush its pending text before waiting.
    const parser = readControl(at, initialControl);
    let next = parser.next();
    if (next.done) return next.value;
    const resume = async (): Promise<RtfToken> => {
      while (!next.done) next = parser.next(await next.value);
      return next.value;
    };
    return resume();
  };

  const handleByte = (byte: number, at: number): RtfToken | null | Promise<RtfToken | null> | 'continue' => {
    if (byte < 0) return finishSync();
    if (byte === 10) return 'continue';
    if (byte === 123) {
      if (depth === 0 && ++roots !== 1) fail('RTF requires one root', at);
      budget.bound('depth', depth + 1, at); budget.charge('retainedBytes', 128, at); depth++;
      return emit({kind:'open', offset:at});
    }
    if (byte === 125) {
      if (!depth || !header) fail('Unexpected RTF closing group', at);
      depth--; budget.release('retainedBytes', 128);
      return emit({kind:'close', offset:at});
    }
    if (!depth) fail('RTF requires a root group', at);
    if (byte !== 92) {
      if (!header) fail('Missing RTF header', at);
      budget.bound('tokenBytes', 1, at);
      return emit({kind:'byte', byte:byte === 9 ? 32 : byte, escaped:false, offset:at});
    }
    const rc0 = readFast();
    if (typeof rc0 === 'number') return parseControl(at, rc0);
    return rc0.then(c => parseControl(at, c));
  };

  const nextAsync = async (pendingPromise: Promise<number>): Promise<RtfToken | null> => {
    let byte = await pendingPromise;
    for (;;) {
      const at = offset - 1;
      const res = handleByte(byte, at);
      if (res !== 'continue') return res instanceof Promise ? await res : res;
      const r = readFast();
      byte = typeof r === 'number' ? r : await r;
    }
  };

  return {
    next(): RtfToken | null | Promise<RtfToken | null> {
      budget.release('retainedBytes',binaryRetained); binaryRetained = 0;
      for (;;) {
        const r0 = readFast();
        if (typeof r0 !== 'number') return nextAsync(r0);
        const at = offset - 1;
        const res = handleByte(r0, at);
        if (res !== 'continue') return res;
      }
    },
    async close(failed: boolean): Promise<void> {
      if (closed) return;
      closed = true;
      budget.release('retainedBytes', chunk.length + depth * 128 + tokenRetained + binaryRetained);
      chunk = new Uint8Array(); pending = undefined;
      if (iterator) {
        if (failed) {
          try { await iterator.return?.(); }
          catch { /* Preserve the primary parsing, budget or cancellation error. */ }
        } else await iterator.return?.();
      }
    }
  };
}

export async function* tokenizeRtf(source: AsyncIterable<Uint8Array>, options: UnrtfOptions, budget = new Budget(options)): AsyncGenerator<RtfToken> {
  const tokenizer = createRtfTokenizer(source, options, budget);
  let failed = false;
  try {
    for (;;) {
      const next = tokenizer.next();
      const token = next instanceof Promise ? await next : next;
      if (!token) break;
      yield token;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await tokenizer.close(failed);
  }
}
