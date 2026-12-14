import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfNameIndex, decodePdfString, type PdfCosNode, type PdfCosName, type PdfCosString, type PdfIndexStorage } from "@poe-code/pdf-ast";

type Sequence<T> = Iterable<T> | AsyncIterable<T>;
export type JsonValue = { kind: "formatted"; chunks: AsyncIterable<Uint8Array> } | null | boolean | number | string | { kind: "object"; entries: Sequence<readonly [string, JsonValue]> } | { kind: "array"; values: Sequence<JsonValue> } | { kind: "text"; parts: Sequence<string> };
export function jsonRecord(record: Readonly<Record<string, JsonValue>>): JsonValue { return { kind: "object", entries: Object.entries(record) }; }

const nameDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** JSON v2 uses UTF-8 names when valid, otherwise lossless n:/ PDF syntax. */
export function jsonName(node: PdfCosName, version = 2): string {
  if (version !== 1) {
    try { return `/${nameDecoder.decode(node.rawBytes)}`; }
    catch { /* Binary names require PDF byte escapes. */ }
  }
  let name = version === 1 ? "/" : "n:/";
  for (const code of node.rawBytes) {
    const char = String.fromCharCode(code);
    name += code < 33 || code > 126 || "#%()/<>[]{}".includes(char)
      ? `#${code.toString(16).padStart(2, "0")}` : char;
  }
  return name;
}

/** Match qpdf's lossless Unicode / binary string selection for JSON v2. */
export function jsonString(node: PdfCosString, version = 2): string {
  if (version === 1) return decodePdfString(node);
  const bytes = node.bytes;
  const unicode = (bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf);
  if (!unicode) {
    let nonAscii = 0, binary = false;
    for (const byte of bytes) {
      if (byte >= 127 || (byte >= 24 && byte < 32)) nonAscii++;
      else if (byte < 24 && ![8, 9, 10, 12, 13].includes(byte)) binary = true;
      // These PDFDocEncoding bytes cannot round-trip through Unicode.
      if (byte === 127 || byte === 173) binary = true;
    }
    if (binary || 5 * nonAscii > bytes.length) {
      return `b:${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return `u:${decodePdfString(node)}`;
}

export function cosJson(node: PdfCosNode | undefined, storage: PdfIndexStorage, signal: AbortSignal, version = 2): JsonValue {
  if (!node) return null;
  switch (node.kind) {
    case "null": return null;
    case "boolean": case "number": return node.value;
    case "name": return jsonName(node, version);
    case "string": return jsonString(node, version);
    case "ref": return `${node.objectNumber} ${node.generationNumber} R`;
    case "array": return { kind: "array", values: (function* () { for (const item of node.items) yield cosJson(item, storage, signal, version); })() };
    case "dict": return { kind: "object", entries: (async function* () {
      if (node.entries.length > 64) {
        const names = new PdfNameIndex(storage, Infinity, signal), backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal }), latest = new IntegerTable(backing);
        let failed = false;
        try {
          for (let index = 0; index < node.entries.length; index++) {
            signal.throwIfAborted(); const name = await names.intern(jsonName(node.entries[index]!.key, version));
            await latest.set(BigInt(name.index), BigInt(index));
          }
          for await (const [, index] of latest.entries()) { const entry = node.entries[Number(index)]!; yield [jsonName(entry.key, version), cosJson(entry.value, storage, signal, version)] as const; }
        } catch (error) { failed = true; throw error; }
        finally { const results = await Promise.allSettled([names.close(), backing.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
        return;
      }
      // Repeated keys overwrite their values without changing first position.
      // The already admitted COS dictionary is the index; no second tree/map.
      for (let i = 0; i < node.entries.length; i++) {
        const entry = node.entries[i]!, bytes = entry.key.rawBytes;
        const sameKey = (pair: typeof entry) => pair.key.rawBytes.length === bytes.length && bytes.every((byte, index) => pair.key.rawBytes[index] === byte);
        if (node.entries.findIndex(sameKey) !== i) continue;
        let value = entry.value;
        for (let j = node.entries.length - 1; j > i; j--) if (sameKey(node.entries[j]!)) { value = node.entries[j]!.value; break; }
        yield [jsonName(entry.key, version), cosJson(value, storage, signal, version)] as const;
      }
    })() };
    case "stream": return jsonRecord({ dict: cosJson(node.dict, storage, signal, version), length: node.rawBytes.length });
  }
}

/** JSON.stringify(..., null, 2) formatting without collecting aggregate values. */
export async function* jsonChunks(value: JsonValue, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  async function* string(parts: Sequence<string>): AsyncGenerator<string> {
    yield '"';
    for await (const part of parts) for (let at = 0; at < part.length;) {
      signal.throwIfAborted(); let end = Math.min(part.length, at + 4096);
      const last = part.charCodeAt(end - 1), next = part.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
      yield JSON.stringify(part.slice(at, end)).slice(1, -1); at = end;
    }
    yield '"';
  }
  async function* parts(node: JsonValue, depth = 0): AsyncGenerator<string> {
    signal.throwIfAborted();
    if (typeof node === "string") { yield* string([node]); return; }
    if (node === null || typeof node !== "object") { yield JSON.stringify(node); return; }
    if (node.kind === "text") { yield* string(node.parts); return; }
    if (node.kind === "formatted") {
      const decoder = new TextDecoder(), chunks = node.chunks; let newline = false;
      async function* text(): AsyncGenerator<string> { for await (const bytes of chunks) yield decoder.decode(bytes, { stream: true }); yield decoder.decode(); }
      for await (const part of text()) {
        signal.throwIfAborted(); let at = 0;
        while (at < part.length) {
          if (newline) { yield "\n"; yield "  ".repeat(depth); newline = false; }
          const end = part.indexOf("\n", at);
          if (end < 0) { yield part.slice(at); break; }
          yield part.slice(at, end); newline = true; at = end + 1;
        }
      }
      return;
    }
    const object = node.kind === "object"; yield object ? "{" : "[";
    let first = true;
    if (node.kind === "object") for await (const [key, child] of node.entries) {
      yield first ? "\n" : ",\n"; first = false; yield "  ".repeat(depth + 1); yield* string([key]); yield ": "; yield* parts(child, depth + 1);
    }
    else for await (const child of node.values) { yield first ? "\n" : ",\n"; first = false; yield "  ".repeat(depth + 1); yield* parts(child, depth + 1); }
    if (!first) { yield "\n"; yield "  ".repeat(depth); }
    yield object ? "}" : "]";
  }
  const encoder = new TextEncoder(); let buffer = new Uint8Array(16384), used = 0, work = 0;
  for await (const part of parts(value)) {
    if (++work % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted();
    for (let at = 0; at < part.length;) {
      const result = encoder.encodeInto(part.slice(at), buffer.subarray(used)); used += result.written; at += result.read;
      if (buffer.length - used < 4) { yield buffer.subarray(0, used); buffer = new Uint8Array(16384); used = 0; }
    }
  }
  if (used === buffer.length) { yield buffer; buffer = new Uint8Array(16384); used = 0; }
  buffer[used++] = 10; yield buffer.subarray(0, used);
}

export { encodeBase64Chunks as base64Parts } from "safe-bash-byte-codec-engine";
