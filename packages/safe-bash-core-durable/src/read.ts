import { valueFromBytes, valueCharacters, joinValues, valueBytes, equalValues, sliceValue, indexValue, type Value } from './value.js';
export interface ReadOptions {
  fd: number;
  raw: boolean;
  delimiter: number;
  count: number | null;
  exact: boolean;
  names: Value[];
  reply: boolean;
  array?: Value;
  timeout?: number;
}

export interface ReadProgress {
  unicode: boolean;
  bytes: number[];
  protected: number[];
  escaped: boolean;
  continuation: number;
  characters: number;
}

// Bash parses signed machine-width seconds and rounds the unsigned fractional part.
export function readTimeout(value: Value): number | undefined {
  if (typeof value !== 'string') return;
  let digits = value;
  const negative = digits[0] === '-';
  if (negative || digits[0] === '+') digits = digits.slice(1);
  const parts = digits.split('.');
  if (parts.length > 2 || !parts.every(part => [...part].every(char => char >= '0' && char <= '9'))) return;
  let seconds = 0n;
  for (const digit of parts[0]!) seconds = BigInt.asIntN(64, seconds * 10n + BigInt(digit));
  if (negative) seconds = BigInt.asIntN(64, -seconds);
  if (seconds < 0n) return;
  const fraction = parts[1] ?? '';
  const microseconds = Number(fraction.slice(0, 6).padEnd(6, '0')) + Number((fraction[6] ?? '0') >= '5');
  const milliseconds = Number(seconds) * 1000 + microseconds / 1000;
  return Math.min(Number.MAX_SAFE_INTEGER, milliseconds);
}

export function readOptions(args: Value[], fds: Readonly<Record<string, string>>): ReadOptions | { error: Value; status: number } {
  const result: ReadOptions = { fd: 0, raw: false, delimiter: 10, count: null, exact: false, names: [], reply: false };
  let index = 0;
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") { index++; break; }
    if (indexValue(arg, '-') !== 0 || arg === "-") break;
    for (let offset = 1; offset < arg.length; offset++) {
      const option = sliceValue(arg, offset, offset + 1);
      if (typeof option !== 'string') return { error: joinValues(['read: -', option, ': invalid option\n']), status: 2 };
      if (option === "r") { result.raw = true; continue; }
      if (option === "e" || option === "s") continue;
      if (!"aundNpit".includes(option)) return { error: `read: -${option}: invalid option\n`, status: 2 };
      const value = offset + 1 < arg.length ? sliceValue(arg, offset + 1) : args[++index];
      if (value === undefined) return { error: `read: -${option}: option requires an argument\n`, status: 2 };
      // No descriptor is a terminal: consume prompt/initial text without using it.
      if (option === "p" || option === "i") break;
      if (option === 't') {
        const timeout = readTimeout(value);
        if (timeout === undefined) return { error: joinValues(['read: ', value, ': invalid timeout specification\n']), status: 1 };
        result.timeout = timeout;
      } else if (option === 'a') result.array = value;
      else if (option === "d") result.delimiter = valueBytes(value)[0] ?? 0;
      else {
        const text = typeof value === 'string' ? value : '';
        let start = 0, end = text.length;
        while (start < end && ' \t\r\n\v\f'.includes(text[start]!)) start++;
        while (end > start && ' \t\r\n\v\f'.includes(text[end - 1]!)) end--;
        const token = text.slice(start, end), digits = token.startsWith('+') || token.startsWith('-') ? token.slice(1) : token;
        const number = Number(token);
        if (!digits.length || ![...digits].every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(number) || number < 0 || number > 2147483647) {
          return { error: joinValues(['read: ', value, `: invalid ${option === "u" ? "file descriptor" : "number"}\n`]), status: 1 };
        }
        if (option === "u") {
          if (!Object.hasOwn(fds, String(number))) return { error: joinValues(['read: ', value, ': invalid file descriptor\n']), status: 1 };
          result.fd = number;
        } else { result.count = number; if (option === "N") result.exact = true; }
      }
      break;
    }
  }
  result.names = result.array === undefined ? args.slice(index) : [result.array];
  result.reply = result.names.length === 0;
  if (result.reply) result.names = ["REPLY"];
  return result;
}

// Returns the consumed prefix; the caller retains the rest on the shared descriptor.
export function consumeRead(state: ReadOptions & ReadProgress, input: readonly number[], start: number, end: number, capacity: number): { consumed: number; done: boolean } {
  if (state.count === state.characters && state.continuation === 0) return { consumed: 0, done: true };
  for (let index = start; index < end; index++) {
    const byte = input[index]!;
    if (!state.continuation) {
      if (!state.raw && !state.escaped && byte === 92) { state.escaped = true; continue; }
      if (state.escaped && byte === 10) { state.escaped = false; continue; }
      if (!state.escaped && !state.exact && byte === state.delimiter) return { consumed: index - start + 1, done: true };
      if (byte === 0) continue;
      if (state.escaped) state.protected.push(state.bytes.length);
      state.escaped = false;
      if (state.unicode && byte >= 194 && byte <= 223) state.continuation = 1;
      else if (state.unicode && byte >= 224 && byte <= 239) state.continuation = 2;
      else if (state.unicode && byte >= 240 && byte <= 247) state.continuation = 3;
      else if (state.unicode && byte >= 248 && byte <= 251) state.continuation = 4;
      else if (state.unicode && byte >= 252 && byte <= 253) state.continuation = 5;
    } else {
      state.continuation = byte === 0 ? 0 : state.continuation - 1;
    }
    if (capacity-- <= 0) throw new Error("Read byte limit exceeded");
    state.bytes.push(byte);
    if (!state.continuation) {
      state.characters++;
      if (state.count === state.characters) return { consumed: index - start + 1, done: true };
    }
  }
  return { consumed: end - start, done: false };
}

export function readValues(state: ReadOptions & ReadProgress, ifs: Value): Value[] {
  const bytes: number[] = [], protectedBytes = new Set<number>();
  const protectedInput = new Set(state.protected);
  for (let index = 0; index < state.bytes.length; index++) {
    if (state.bytes[index] === 0) continue;
    if (protectedInput.has(index)) protectedBytes.add(bytes.length);
    bytes.push(state.bytes[index]!);
  }
  const value = valueFromBytes(Uint8Array.from(bytes));
  if (state.array !== undefined && !value.length) return [];
  if (state.reply || state.exact || !ifs.length) return [value, ...state.names.slice(1).map(() => "")];
  const chars = valueCharacters(value, state.unicode), separators = valueCharacters(ifs, state.unicode);
  const protectedChars = new Set<number>();
  let byte = 0;
  for (let index = 0; index < chars.length; index++) {
    if (protectedBytes.has(byte)) protectedChars.add(index);
    byte += valueBytes(chars[index]!).length;
  }
  const separator = (index: number): boolean => index < chars.length && !protectedChars.has(index) && separators.some(separator => equalValues(separator, chars[index]!));
  const whitespace = (index: number): boolean => separator(index) && (chars[index] === " " || chars[index] === "\t" || chars[index] === "\n");
  const spans: { start: number; end: number }[] = [];
  let index = 0;
  while (whitespace(index)) index++;
  while (index < chars.length) {
    const start = index;
    while (index < chars.length && !separator(index)) index++;
    spans.push({ start, end: index });
    if (whitespace(index)) {
      while (whitespace(index)) index++;
      if (separator(index)) index++;
    } else if (separator(index)) index++;
    while (whitespace(index)) index++;
  }
  if (state.array !== undefined) return spans.map(span => joinValues(chars.slice(span.start, span.end)));
  return state.names.map((_, index) => {
    const span = spans[index];
    if (!span) return "";
    let end = span.end;
    if (index === state.names.length - 1 && spans.length > state.names.length) {
      end = chars.length;
      // Bash trims IFS whitespace from a remainder even when its last space was escaped.
      while (end > span.start && separators.some(separator => equalValues(separator, chars[end - 1]!)) && (chars[end - 1] === " " || chars[end - 1] === "\t" || chars[end - 1] === "\n")) end--;
    }
    return joinValues(chars.slice(span.start, end));
  });
}
