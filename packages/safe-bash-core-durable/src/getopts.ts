import { valueBytes, valueFromBytes, joinValues, type Value } from './value.js';

export interface GetoptsState { index: number; active: { argument: number; offset: number } | null }
export interface GetoptsResult {
  cursor: GetoptsState;
  kind: 'option' | 'unknown' | 'missing' | 'end';
  option: Value;
  argument: Value | null;
  diagnostic: Value | null;
}

export function getoptsIndex(value: Value | undefined, work: (amount: number) => void): number {
  if (value === undefined) return 0;
  work(value.length + 1);
  const bytes = valueBytes(value);
  let index = 0, sign = 1n, number = 0n;
  while ([9, 10, 11, 12, 13, 32].includes(bytes[index]!)) index++;
  if (bytes[index] === 45 || bytes[index] === 43) { if (bytes[index] === 45) sign = -1n; index++; }
  while (bytes[index] !== undefined && bytes[index]! >= 48 && bytes[index]! <= 57) {
    number = BigInt.asIntN(32, number * 10n + BigInt(bytes[index++]! - 48));
  }
  return Number(BigInt.asIntN(32, number * sign));
}

export function scanGetopts(original: GetoptsState, spec: Value, args: readonly Value[], report: boolean, argv0: string,
  work: (amount: number) => void): GetoptsResult {
  work(spec.length + 1);
  const specification = valueBytes(spec), silent = specification[0] === 58;
  const options = new Int8Array(256).fill(-1);
  for (let offset = Number(silent); offset < specification.length; offset++) {
    const code = specification[offset]!;
    if (code !== 58 && code !== 63 && options[code] === -1) options[code] = Number(specification[offset + 1] === 58);
  }
  let index = original.index || 1, active = original.index ? original.active : null;
  const finish = (kind: GetoptsResult['kind'], option: Value = '?', argument: Value | null = null, diagnostic: Value | null = null): GetoptsResult =>
    ({ cursor: { index, active }, kind, option, argument, diagnostic });
  if (index > args.length) { index = args.length + 1; return finish('end'); }
  const tokenAt = (index: number): Uint8Array => { const value = args[index]!; work(value.length + 1); return valueBytes(value); };
  if (active && (args[active.argument] === undefined || active.offset >= tokenAt(active.argument).length)) active = null;
  if (!active) {
    const token = tokenAt(index - 1);
    if (token.length < 2 || token[0] !== 45) return finish('end');
    if (token.length === 2 && token[1] === 45) { index++; active = original.index ? original.active : null; return finish('end'); }
    active = { argument: index - 1, offset: 1 };
  }
  const token = tokenAt(active.argument), code = token[active.offset]!, offset = active.offset + 1, argumentIndex = active.argument;
  const option = valueFromBytes(Uint8Array.of(code));
  active = offset < token.length ? { argument: argumentIndex, offset } : null;
  if (!active) index++;
  if (options[code] === -1) return finish('unknown', '?', silent ? option : null,
    !silent && report ? joinValues([argv0, ': illegal option -- ', option, '\n']) : null);
  let argument: Value | null = null;
  if (options[code] === 1) {
    if (active) { active = null; index++; argument = valueFromBytes(token.subarray(offset)); }
    else if (index <= args.length) argument = args[index++ - 1]!;
    else return finish('missing', silent ? ':' : '?', silent ? option : null,
      !silent && report ? joinValues([argv0, ': option requires an argument -- ', option, '\n']) : null);
  }
  // Bash's signed-char option value collides with EOF for a recognized 0xff.
  return code === 255 ? finish('end') : finish('option', option, argument);
}
