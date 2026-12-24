export interface ReadOptions {
  fd: number;
  raw: boolean;
  delimiter: number;
  count: number | null;
  exact: boolean;
  names: string[];
  reply: boolean;
}

export interface ReadProgress {
  bytes: number[];
  protected: number[];
  escaped: boolean;
  continuation: number;
  characters: number;
}

export function readOptions(args: string[]): ReadOptions | { error: string; status: number } {
  const result: ReadOptions = { fd: 0, raw: false, delimiter: 10, count: null, exact: false, names: [], reply: false };
  let index = 0;
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") { index++; break; }
    if (!arg.startsWith("-") || arg === "-") break;
    for (let offset = 1; offset < arg.length; offset++) {
      const option = arg[offset]!;
      if (option === "r") { result.raw = true; continue; }
      if ("aepsti".includes(option)) throw new SyntaxError(`Unsupported read option: -${option}`);
      if (!"undN".includes(option)) return { error: `read: -${option}: invalid option\n`, status: 2 };
      const value = offset + 1 < arg.length ? arg.slice(offset + 1) : args[++index];
      if (value === undefined) return { error: `read: -${option}: option requires an argument\n`, status: 2 };
      if (option === "d") result.delimiter = new TextEncoder().encode(value)[0] ?? 0;
      else {
        const digits = value.startsWith("+") ? value.slice(1) : value;
        const number = Number(digits);
        if (!digits.length || ![...digits].every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(number)) {
          return { error: `read: ${value}: invalid ${option === "u" ? "file descriptor" : "number"}\n`, status: 1 };
        }
        if (option === "u") result.fd = number;
        else { result.count = number; result.exact = option === "N"; }
      }
      break;
    }
  }
  result.names = args.slice(index);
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
      if (byte >= 194 && byte <= 223) state.continuation = 1;
      else if (byte >= 224 && byte <= 239) state.continuation = 2;
      else if (byte >= 240 && byte <= 244) state.continuation = 3;
      else if (byte >= 128) throw new TypeError("Invalid UTF-8 read input");
    } else {
      const previous = state.bytes.at(-1);
      if (byte < 128 || byte > 191 || previous === 224 && byte < 160 || previous === 237 && byte > 159 ||
        previous === 240 && byte < 144 || previous === 244 && byte > 143) throw new TypeError("Invalid UTF-8 read input");
      state.continuation--;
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

export function readValues(state: ReadOptions & ReadProgress, ifs: string): string[] {
  const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(state.bytes));
  if (state.reply || state.exact || !ifs.length) return [value, ...state.names.slice(1).map(() => "")];
  const chars = [...value];
  const protectedBytes = new Set(state.protected);
  const protectedChars = new Set<number>();
  let byte = 0;
  for (let index = 0; index < chars.length; index++) {
    if (protectedBytes.has(byte)) protectedChars.add(index);
    const point = chars[index]!.codePointAt(0)!;
    byte += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
  }
  const separator = (index: number): boolean => index < chars.length && !protectedChars.has(index) && ifs.includes(chars[index]!);
  const whitespace = (index: number): boolean => separator(index) && " \t\n".includes(chars[index]!);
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
  return state.names.map((_, index) => {
    const span = spans[index];
    if (!span) return "";
    let end = span.end;
    if (index === state.names.length - 1 && spans.length > state.names.length) {
      end = chars.length;
      // Bash trims IFS whitespace from a remainder even when its last space was escaped.
      while (end > span.start && ifs.includes(chars[end - 1]!) && " \t\n".includes(chars[end - 1]!)) end--;
    }
    return chars.slice(span.start, end).join("");
  });
}
