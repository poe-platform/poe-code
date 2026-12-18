import { shellValueByteLength } from "safe-bash-contracts";

// Every retained fragment is admitted before concatenation or UTF-8 encoding.
export class FormatOutput {
  text = "";
  bytes = 0;
  private lastCode = NaN;
  constructor(readonly maxBytes = Infinity, readonly signal?: AbortSignal) {}

  get remaining(): number { return this.maxBytes - this.bytes; }

  check(bytes: number): void {
    this.signal?.throwIfAborted();
    if (bytes > this.remaining) throw new Error("gh output byte limit exceeded");
  }

  append(text: string): void {
    this.signal?.throwIfAborted();
    // Adjacent fragments may complete a surrogate pair.
    const last = this.bytes ? this.lastCode : NaN;
    const first = text.charCodeAt(0);
    const paired = last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff ? 2 : 0;
    this.check(text.length - paired);
    const bytes = shellValueByteLength(text) - paired;
    this.check(bytes);
    this.bytes += bytes;
    this.text += text;
    if (text.length) this.lastCode = text.charCodeAt(text.length - 1);
  }
}

function* quoted(value: string, output: FormatOutput): Generator<void> {
  output.append('"');
  let units = 0;
  for (const char of value) {
    if (++units % 64 === 0) yield;
    // A single code point bounds escaping work, including lone surrogates.
    const code = char.charCodeAt(0);
    const escaped = code < 32 || char === '"' || char === "\\" ||
      (char.length === 1 && code >= 0xd800 && code <= 0xdfff);
    if (escaped) {
      const short = char === '"' || char === "\\" || "\b\t\n\f\r".includes(char);
      output.check(short ? 2 : 6);
      output.append(JSON.stringify(char).slice(1, -1));
    } else output.append(char);
  }
  output.append('"');
}

// Match JSON.stringify's omission, toJSON, array-hole and number semantics,
// while reading only the next admitted member instead of materializing a tree.
export function* formatJson(value: unknown, output: FormatOutput, pretty = false): Generator<void> {
  const ancestors = new Set<object>();
  function prepare(item: unknown, key: string): unknown {
    if (item !== null && (typeof item === "object" || typeof item === "function" || typeof item === "bigint")) {
      const toJSON = (item as { toJSON?: (key: string) => unknown }).toJSON;
      if (typeof toJSON === "function") item = toJSON.call(item, key);
    }
    if (item instanceof Number || item instanceof String || item instanceof Boolean) item = item.valueOf();
    return item;
  }
  function omitted(item: unknown): boolean {
    return item === undefined || typeof item === "function" || typeof item === "symbol";
  }
  function indent(depth: number): void {
    output.check(depth * 2);
    output.append("  ".repeat(depth));
  }
  function* visit(item: unknown, depth: number): Generator<void> {
    yield;
    if (typeof item === "string") { yield* quoted(item, output); return; }
    if (item === null || typeof item !== "object") {
      if (typeof item === "bigint") throw new TypeError("Do not know how to serialize a BigInt");
      output.append(typeof item === "number" && !Number.isFinite(item) ? "null" : String(item));
      return;
    }
    if (ancestors.has(item)) throw new TypeError("Converting circular structure to JSON");
    ancestors.add(item);
    const array = Array.isArray(item);
    output.append(array ? "[" : "{");
    let count = 0;
    function* member(key: string): Generator<void> {
      yield;
      const child = prepare((item as Record<string, unknown>)[key], key);
      if (!array && omitted(child)) return;
      if (count++) output.append(",");
      if (pretty) { output.append("\n"); indent(depth + 1); }
      if (!array) { yield* quoted(key, output); output.append(pretty ? ": " : ":"); }
      yield* visit(omitted(child) ? null : child, depth + 1);
    }
    if (array) {
      const length = item.length;
      for (let i = 0; i < length; i++) yield* member(String(i));
    } else {
      for (const key in item) if (Object.hasOwn(item, key)) yield* member(key);
    }
    if (pretty && count) { output.append("\n"); indent(depth); }
    output.append(array ? "]" : "}");
    ancestors.delete(item);
  }
  const root = prepare(value, "");
  // The command historically interpolates JSON.stringify's undefined result.
  yield* visit(omitted(root) ? undefined : root, 0);
}
