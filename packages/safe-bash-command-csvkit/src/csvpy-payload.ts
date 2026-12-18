import {drainCooperativeSteps} from 'safe-bash-contracts/yield';
import type {CsvpyConvertedInput, InterpreterWorkBudget} from './contracts.js';

/** Encode the converted data without an unbounded native JSON.stringify call. */
export function csvpyPayload(value: unknown, input: CsvpyConvertedInput, signal: AbortSignal, work: InterpreterWorkBudget): Promise<string> {
  let payload = '';
  let pendingWork = 0;
  function* charge(units: number): Generator<void> {
    signal.throwIfAborted();
    work.consume(units);
    pendingWork += units;
    if (pendingWork >= 4096) {pendingWork = 0; yield; signal.throwIfAborted();}
  }
  function* append(text: string): Generator<void> {
    yield* charge(text.length);
    input.retainOutput(text.length * 4);
    payload += text;
  }
  function* string(text: string): Generator<void> {
    yield* append('"');
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 1024, text.length);
      // Keep surrogate pairs together so chunk boundaries do not change JSON.
      const last = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end++;
      yield* charge(end - start);
      let length = end - start;
      for (let index = start; index < end; index++) {
        const code = text.charCodeAt(index);
        if (code === 34 || code === 92 || code >= 8 && code <= 10 || code === 12 || code === 13) length++;
        else if (code < 32) length += 5;
        else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) index++;
        else if (code >= 0xd800 && code <= 0xdfff) length += 5;
      }
      yield* charge(length);
      input.retainOutput(length * 4);
      payload += JSON.stringify(text.slice(start, end)).slice(1, -1);
      start = end;
    }
    yield* append('"');
  }
  function* bigint(value: bigint): Generator<void> {
    yield* append(value < 0n ? '"-' : '"');
    let remaining = value < 0n ? -value : value;
    let digits = '';
    const base = 10n ** 1024n;
    while (remaining >= base) {
      yield* charge(1024);
      input.retainOutput(1024 * 4);
      digits = (remaining % base).toString().padStart(1024, '0') + digits;
      remaining /= base;
    }
    let length = 1;
    for (let count = remaining; count >= 10n; count /= 10n) {yield* charge(1); length++;}
    yield* charge(length);
    input.retainOutput(length * 4);
    payload += remaining.toString() + digits;
    yield* append('"');
  }
  const ancestors = new Set<object>();
  function* encode(value: unknown): Generator<void> {
    yield* charge(1);
    if (typeof value === 'string') {yield* string(value); return;}
    if (typeof value === 'bigint') {yield* bigint(value); return;}
    if (value === null || typeof value !== 'object') {
      // Scalar number conversion is bounded; strings and containers stay cooperative.
      yield* append(typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? String(value) : 'null');
      return;
    }
    if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON');
    ancestors.add(value);
    const array = Array.isArray(value);
    yield* append(array ? '[' : '{');
    let first = true;
    if (array) {
      for (let index = 0; index < value.length; index++) {
        if (!first) yield* append(',');
        first = false;
        yield* encode(value[index]);
      }
    } else {
      for (const key in value) {
        yield* charge(1);
        if (!Object.hasOwn(value, key)) continue;
        const child = (value as Record<string, unknown>)[key];
        if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue;
        if (!first) yield* append(',');
        first = false;
        yield* string(key);
        yield* append(':');
        yield* encode(child);
      }
    }
    yield* append(array ? ']' : '}');
    ancestors.delete(value);
  }
  return drainCooperativeSteps((function* () {yield* encode(value); return payload;})(), signal);
}
