import type { ByteSource } from "safe-bash-contracts/io";
import type { HttpHeaders } from "safe-bash-contracts/http";

export interface LlmProviderLimits {
  /** Aggregate retained tool names, IDs and JSON arguments across response deltas. */
  readonly maxToolCallBytes: number;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  readonly maxEventBytes: number;
  readonly maxPolls: number;
  readonly pollIntervalMs: number;
}

export function providerLimits(input: Partial<LlmProviderLimits> = {}): LlmProviderLimits {
  const limits = { maxToolCallBytes: Infinity, maxRequestBytes: Infinity, maxResponseBytes: Infinity, maxEventBytes: Infinity, maxPolls: Infinity, pollIntervalMs: 1000, ...input };
  for (const name of Object.keys(limits) as (keyof LlmProviderLimits)[]) {
    if (limits[name] === undefined) limits[name] = name === "pollIntervalMs" ? 1000 : Infinity;
  }
  for (const [name, value] of Object.entries(limits)) {
    if (name !== "pollIntervalMs" && value === Infinity) continue;
    if (!Number.isSafeInteger(value) || value < (name === "maxPolls" || name === "pollIntervalMs" ? 0 : 1)) throw new RangeError(`Invalid provider limit: ${name}`);
  }
  return Object.freeze(limits);
}

export function credential(value: string): string {
  if (typeof value !== "string" || value.length === 0 || [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new TypeError("Invalid provider apiKey");
  return value;
}

export function jsonBody(value: unknown, limit: number): { body: ByteSource; headers: HttpHeaders } {
  let size = 0, root = true;
  const populated = new WeakSet<object>();
  const admit = (bytes: number): void => {
    size += bytes;
    if (size > limit) throw new RangeError("Provider request byte limit exceeded");
  };
  const string = (input: string): void => {
    admit(2); // Quotes, then escaped UTF-8 bytes without allocating either form.
    for (let index = 0; index < input.length; index++) {
      const code = input.charCodeAt(index);
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) admit(2);
      else if (code < 32) admit(6);
      else if (code < 128) admit(1);
      else if (code < 2048) admit(2);
      else if (code >= 0xd800 && code <= 0xdbff && input.charCodeAt(index + 1) >= 0xdc00 && input.charCodeAt(index + 1) <= 0xdfff) { admit(4); index++; }
      else admit(code >= 0xd800 && code <= 0xdfff ? 6 : 3);
    }
  };
  // Native traversal invokes getters/toJSON once. The replacer admits each value
  // before JSON.stringify allocates its escaped representation or visits children.
  const text = JSON.stringify(value, limit === Infinity ? undefined : function (this: object, key: string, input: unknown): unknown {
    const isRoot = root;
    root = false;
    if (input && typeof input === "object") {
      for (const unbox of [Number.prototype.valueOf, String.prototype.valueOf, Boolean.prototype.valueOf]) {
        let primitive: unknown;
        try { primitive = Reflect.apply(unbox, input, []); } catch { continue; }
        input = typeof primitive === "number" ? +(input as unknown as number) : typeof primitive === "string" ? String(input) : primitive;
        break;
      }
    }
    if (input === undefined || typeof input === "function" || typeof input === "symbol") {
      if (!Array.isArray(this)) return input;
      input = null;
    }
    if (!isRoot) {
      if (populated.has(this)) admit(1);
      else populated.add(this);
      if (!Array.isArray(this)) { string(key); admit(1); }
    }
    if (typeof input === "string") string(input);
    else if (typeof input === "number") admit(Number.isFinite(input) ? String(input).length : 4);
    else if (typeof input === "boolean") admit(input ? 4 : 5);
    else if (input === null) admit(4);
    else if (typeof input === "object") { admit(2); populated.delete(input); }
    return input;
  });
  if (text === undefined) throw new TypeError("Provider request must be JSON serializable");
  const bytes = new TextEncoder().encode(text);
  return { body: (async function* () { yield bytes; })(), headers: [["content-type", "application/json"]] };
}

export function multipart(options: Record<string, unknown>, files: readonly { field: string; mimeType: string; bytes: Uint8Array }[], limit: number): { body: ByteSource; headers: HttpHeaders } {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const entries = Object.entries(options).map(([name, value]) => {
    if (![...name].every(char => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-".includes(char))) throw new TypeError("Invalid multipart option name");
    return [name, String(value)] as const;
  });
  let size = files.reduce((sum, file) => sum + file.bytes.length, 0);
  for (const [, value] of entries) {
    if (value.length > limit) throw new RangeError("Provider request byte limit exceeded");
    size += encoder.encode(value).length;
  }
  if (size > limit) throw new RangeError("Provider request byte limit exceeded");
  let boundary = "safe-bash-llm-boundary";
  const contains = (bytes: Uint8Array, needle: Uint8Array): boolean => {
    outer: for (let start = 0; start <= bytes.length - needle.length; start++) {
      for (let index = 0; index < needle.length; index++) if (bytes[start + index] !== needle[index]) continue outer;
      return true;
    }
    return false;
  };
  while (entries.some(([, value]) => value.includes(boundary)) || files.some(file => contains(file.bytes, encoder.encode(boundary)))) {
    boundary += "x";
  }
  for (const [name, value] of entries) parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  for (const [index, file] of files.entries()) {
    if ([...file.mimeType].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) > 126)) throw new TypeError("Invalid attachment MIME type");
    parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="attachment-${index}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`), Uint8Array.from(file.bytes), encoder.encode("\r\n"));
  }
  parts.push(encoder.encode(`--${boundary}--\r\n`));
  if (parts.reduce((sum, part) => sum + part.length, 0) > limit) throw new RangeError("Provider request byte limit exceeded");
  return { body: (async function* () { yield* parts; })(), headers: [["content-type", `multipart/form-data; boundary=${boundary}`]] };
}
