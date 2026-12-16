import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { readBytes,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { posixPath as posix } from "safe-bash-contracts/path";
import { inheritYieldCheckpoint,yieldTurn } from "safe-bash-contracts/yield";
import { decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { pathOf } from "safe-bash-io-engine/internal";
import type { CurlArguments,DataArgument } from "./args.js";
import { createReplay } from "./replay.js";
import { formContentType } from "./form-content-type.js";
import { filePartHeaders,validatePartHeader } from "./form-headers.js";
import { randomBytes } from "./platform-portable.js";
import { collectNetworkBytes as collectBytes,encode } from "./shared.js";
import { CurlError,type NetworkLimits } from "./types.js";

interface Part {
  readonly children?: readonly Part[];
  readonly headers?: readonly { value: string; file: boolean }[];
  readonly encoder?: string | undefined;
  readonly bytes?: Uint8Array;
  readonly separator?: boolean;
  readonly file?: string;
  readonly strip?: boolean;
  readonly urlencode?: boolean;
  readonly prefix?: Uint8Array;
}

export interface RequestBody {
  readonly contentType?: string;
  open(signal: AbortSignal): ByteSource;
  close(): Promise<void>;
}

function multipartBoundary(): string {
  let boundary = "virtual-bash-";
  for (const byte of randomBytes(18)) boundary += byte.toString(16).padStart(2, "0");
  return boundary;
}

function percent(bytes: Uint8Array): Uint8Array {
  let output = "";
  for (const byte of bytes) output += (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) ||
    (byte >= 48 && byte <= 57) || [45, 46, 95, 126].includes(byte)
    ? String.fromCharCode(byte) : byte === 32 ? "+" : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  return encode(output);
}

function dataPart(argument: DataArgument): Part[] {
  const value = argument.value;
  if (argument.kind === "urlencode") {
    const equals = value.indexOf("=");
    if (equals >= 0) return [{ bytes: encode(equals ? `${value.slice(0, equals)}=` : "") }, { bytes: encode(value.slice(equals + 1)), urlencode: true }];
    const at = value.indexOf("@");
    // curl 8.5/8.10 omit the name as well as the value for empty file data.
    if (at >= 0) return [{ prefix: encode(at ? `${value.slice(0, at)}=` : ""), file: value.slice(at + 1), urlencode: true }];
    return [{ bytes: encode(value), urlencode: true }];
  }
  if (argument.kind !== "raw" && value.startsWith("@")) return [{ file: value.slice(1), strip: argument.kind === "data" }];
  return [{ bytes: encode(value) }];
}

function quoted(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new CurlError(2, "Invalid multipart field metadata");
  return value.replace(/["\\]/g, "\\$&");
}

// curl only unescapes quotes and backslashes inside a double-quoted operand.
function formWord(input: string, start: number, file: boolean): { value: string; end: number } {
  const delimiter = (character: string) => character === ";" || (file && character === ",");
  if (input[start] === '"') {
    let value = "";
    for (let index = start + 1; index < input.length; index++) {
      const character = input[index]!;
      if (character === '"') {
        let end = index + 1;
        while (end < input.length && !delimiter(input[end]!)) end++;
        return { value, end };
      }
      if (character === "\\" && (input[index + 1] === "\\" || input[index + 1] === '"')) {
        value += input[++index];
      } else value += character;
    }
    // An unmatched opening quote is literal in curl's form grammar.
  }
  let end = start;
  while (end < input.length && !delimiter(input[end]!)) end++;
  return { value: input.slice(start, end), end };
}

// curl's deliberately small extension table, rather than a general MIME database.
const multipartContentTypes = new Map([
  ["gif", "image/gif"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
  ["png", "image/png"], ["svg", "image/svg+xml"], ["txt", "text/plain"],
  ["html", "text/html"], ["htm", "text/html"], ["pdf", "application/pdf"],
  ["xml", "application/xml"],
]);

function filenameContentType(filename: string): string | undefined {
  const basename = posix.basename(filename);
  const dot = basename.lastIndexOf(".");
  return dot < 0 ? undefined : multipartContentTypes.get(basename.slice(dot + 1).toLowerCase());
}

function multipart(argument: DataArgument, boundary: string, nested: boolean, group?: { boundary: string; parts: Part[] }): Part[] {
  const equals = argument.value.indexOf("=");
  if (equals < 0) throw new CurlError(2, "Multipart form requires name=value");
  const name = quoted(argument.value.slice(0, equals));
  const input = argument.value.slice(equals + 1);
  const upload = argument.kind === "form" && input.startsWith("@");
  const isFile = argument.kind === "form" && (upload || input.startsWith("<"));
  const entries: { value: string; file?: string; filename?: string; type?: string; encoder?: string; headers?: { value: string; file: boolean }[] }[] = [];
  let start = isFile ? 1 : 0;
  do {
    const word = argument.kind === "form" ? formWord(input, start, isFile) : { value: input, end: input.length };
    const entry: { value: string; file?: string; filename?: string; type?: string; encoder?: string; headers?: { value: string; file: boolean }[] } = { value: word.value };
    if (isFile) {
      if (!word.value) throw new CurlError(2, "Empty multipart file operand");
      entry.file = word.value;
      if (upload) entry.filename = posix.basename(word.value);
    }
    let end = word.end;
    while (end < input.length && input[end] !== ",") {
      const attributeStart = end + 1;
      if (input.startsWith("type=", attributeStart)) {
        const attribute = formContentType(input, attributeStart + 5, upload);
        entry.type = attribute.value;
        end = attribute.end;
      } else if (input.startsWith("filename=", attributeStart)) {
        const attribute = formWord(input, attributeStart + 9, upload);
        entry.filename = attribute.value;
        end = attribute.end;
      } else if (input.startsWith("headers=", attributeStart)) {
        const file = input[attributeStart + 8] === "@";
        const attribute = formWord(input, attributeStart + 8 + (file ? 1 : 0), upload);
        if (!attribute.value) throw new CurlError(2, "Empty multipart header operand");
        (entry.headers ??= []).push({ value: file ? attribute.value : validatePartHeader(attribute.value), file });
        end = attribute.end;
      } else if (input.startsWith("encoder=", attributeStart)) {
        const attribute = formWord(input, attributeStart + 8, upload);
        entry.encoder = attribute.value.toLowerCase();
        end = attribute.end;
        if (!["binary", "8bit", "7bit", "base64", "quoted-printable"].includes(entry.encoder))
          throw new CurlError(2, "Unsupported multipart transfer encoder");
      } else throw new CurlError(2, "Unsupported multipart form attribute");
    }
    entries.push(entry);
    if (end === input.length) break;
    if (!upload) throw new CurlError(2, "Unsupported multipart file list");
    start = end + 1;
  } while (start <= input.length);
  const mixed = entries.length > 1;
  const childBoundary = mixed ? multipartBoundary() : boundary;
  const disposition = `${nested ? "attachment" : "form-data"}${name ? `; name="${name}"` : ""}`;
  const parts: Part[] = [];
  if (mixed) parts.push({ bytes: encode(`--${boundary}\r\nContent-Disposition: ${disposition}\r\nContent-Type: multipart/mixed; boundary=${childBoundary}\r\n\r\n`) });
  for (const entry of entries) {
    let preamble = `--${childBoundary}\r\n`;
    if (!nested || mixed || name || entry.filename !== undefined) {
      preamble += `Content-Disposition: ${mixed ? "attachment" : disposition}`;
      if (entry.filename !== undefined) preamble += `; filename="${quoted(entry.filename)}"`;
      preamble += "\r\n";
    }
    if (group) entry.type = `${entry.type ?? "multipart/mixed"}; boundary=${group.boundary}`;
    if (entry.type || entry.filename !== undefined) {
      const inferred = entry.filename === undefined ? undefined : filenameContentType(entry.filename) ??
        (entry.file === undefined ? undefined : filenameContentType(entry.file));
      preamble += `Content-Type: ${entry.type ?? inferred ?? "application/octet-stream"}\r\n`;
    }
    if (entry.encoder) preamble += `Content-Transfer-Encoding: ${entry.encoder}\r\n`;
    const encoding = entry.encoder === undefined ? {} : { encoder: entry.encoder };
    parts.push({ bytes: encode(preamble), headers: entry.headers ?? [] }, group ? { children: group.parts, ...encoding } : entry.file !== undefined ? { file: entry.file, ...encoding } : { bytes: encode(entry.value), ...encoding }, { bytes: encode("\r\n") });
  }
  if (mixed) parts.push({ bytes: encode(`--${childBoundary}--\r\n\r\n`) });
  return parts;
}

async function* transfer(source: ByteSource, encoder: string | undefined, signal: AbortSignal): ByteSource {
  if (!encoder || encoder === "binary" || encoder === "8bit") { yield* source; return; }
  let pending: number[] = [];
  let column = 0;
  let output = "";
  const quotedByte = (byte: number, next: number | undefined, after: number | undefined) => {
    if (byte === 13 && next === 10) { output += "\r\n"; column = 0; return 2; }
    const trailing = next === undefined || (next === 13 && after === 10);
    const literal = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !trailing);
    const token = literal ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    if (column + token.length > 75) { output += "=\r\n"; column = 0; }
    output += token; column += token.length;
    return 1;
  };
  for await (const raw of source) {
    for (let offset = 0; offset < raw.length; offset += 16 * 1024) {
      signal.throwIfAborted();
      const chunk = raw.subarray(offset, offset + 16 * 1024);
      if (encoder === "7bit") {
        if (chunk.some(byte => byte > 127)) throw new CurlError(26, "Non-ASCII byte in 7bit multipart data");
        yield chunk;
        continue;
      }
      pending.push(...chunk);
      let consumed = 0;
      if (encoder === "base64") {
        while (pending.length - consumed >= 57) {
          if (column) output += "\r\n";
          output += decodeBytes(encodeBytes(pending.slice(consumed, consumed + 57)), "base64");
          consumed += 57; column = 76;
        }
      } else {
        while (pending.length - consumed >= 3)
          consumed += quotedByte(pending[consumed]!, pending[consumed + 1], pending[consumed + 2]);
      }
      pending = pending.slice(consumed);
      if (output) { yield encode(output); output = ""; }
      await yieldTurn(signal);
    }
  }
  signal.throwIfAborted();
  if (encoder === "base64" && pending.length) {
    if (column) output += "\r\n";
    output += decodeBytes(encodeBytes(pending), "base64");
  } else if (encoder === "quoted-printable") {
    for (let i = 0; i < pending.length;)
      i += quotedByte(pending[i]!, pending[i + 1], pending[i + 2]);
  }
  if (output) yield encode(output);
}

export function createBody(context: CommandContext, args: CurlArguments, limits: NetworkLimits): RequestBody | undefined {
  if (!args.data.length && args.upload === undefined) return undefined;
  const parts: Part[] = [];
  let contentType: string | undefined;
  const form = args.data.some(part => part.kind.startsWith("form"));
  if (form) {
    const boundary = multipartBoundary();
    contentType = `multipart/form-data; boundary=${boundary}`;
    const groups = [{ boundary, parts }];
    for (const argument of args.data) {
      if (argument.kind === "form" && argument.value === "=)") {
        if (groups.length === 1) throw new CurlError(2, "Unmatched multipart group close");
        const group = groups.pop()!;
        group.parts.push({ bytes: encode(`--${group.boundary}--\r\n`) });
        continue;
      }
      const parent = groups[groups.length - 1]!;
      const equals = argument.value.indexOf("=");
      const group = argument.kind === "form" && equals >= 0 && argument.value[equals + 1] === "("
        ? { boundary: multipartBoundary(), parts: [] as Part[] } : undefined;
      parent.parts.push(...multipart(argument, parent.boundary, groups.length > 1, group));
      if (group) groups.push(group);
    }
    for (const group of groups) group.parts.push({ bytes: encode(`--${group.boundary}--\r\n`) });
  } else if (args.upload !== undefined) parts.push({ file: args.upload });
  else {
    const json = args.data.some(part => part.kind === "json");
    contentType = json ? "application/json" : "application/x-www-form-urlencoded";
    args.data.forEach((argument, index) => {
      if (index && argument.kind !== "json") parts.push({ bytes: encode("&"), separator: true });
      parts.push(...dataPart(argument));
    });
  }
  const pending = [...parts];
  let hasStdin = false;
  while (pending.length) {
    const part = pending.pop()!;
    if (part.file === "-") { hasStdin = true; break; }
    if (part.children) for (const child of part.children) pending.push(child);
  }
  let opened = false;
  let replayComplete = false;
  let replayable = true;
  let replay: Awaited<ReturnType<typeof createReplay>> | undefined;
  let active = false;
  let activeIterator: AsyncGenerator<Uint8Array> | undefined;
  const lifetime = new AbortController();
  let closing: Promise<void> | undefined;
  let closed = false;
  let stdinUsed = false;
  const source = async function* (part: Part, signal: AbortSignal): ByteSource {
    if (part.children) {
      for (const child of part.children) yield* transfer(source(child, signal), child.encoder, signal);
      return;
    }
    if (part.bytes !== undefined) {
      if (!part.headers) { yield part.bytes; return; }
      const headers: string[] = [];
      let headerBytes = 0;
      for (const header of part.headers) {
        signal.throwIfAborted();
        if (header.file) {
          const bytes = await collectBytes(source({ file: header.value }, signal), {
            signal, maxBytes: Math.min(limits.maxBufferBytes, limits.maxUploadBytes) - headerBytes,
          });
          headerBytes += bytes.length;
          headers.push(...filePartHeaders(bytes));
        } else {
          headerBytes += encode(header.value).length;
          if (headerBytes > Math.min(limits.maxBufferBytes, limits.maxUploadBytes))
            throw new CurlError(63, "Multipart headers exceed host byte limit");
          headers.push(header.value);
        }
      }
      const overridden = new Set(headers.map(header => header.slice(0, header.indexOf(":")).toLowerCase()));
      const defaults = decodeBytes(encodeBytes(part.bytes), "utf8").split("\r\n");
      const preamble = defaults.filter((line, index) => index === 0 ||
        (line && !overridden.has(line.slice(0, line.indexOf(":")).toLowerCase())));
      yield encode([...preamble, ...headers, "", ""].join("\r\n"));
      return;
    }
    if (part.file === "-") {
      if (!stdinUsed) { stdinUsed = true; yield* readBytes(context.stdin, signal); }
      return;
    }
    try {
      const path = pathOf(context, part.file!);
      signal.throwIfAborted();
      yield* readBytes(readFuseFileStream(context.fs, path, { signal, chunkSize: Math.max(1, Math.min(65536, limits.maxBufferBytes, limits.maxUploadBytes)) }), signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CurlError) throw error;
      throw new CurlError(26, "Failed to read virtual upload file");
    }
  };
  return {
    ...(contentType === undefined ? {} : { contentType }),
    close() {
      closed = true;
      lifetime.abort();
      closing ??= (async () => {
        try { await activeIterator?.return(undefined); }
        finally { await replay?.close(); }
      })();
      return closing;
    },
    open(signal) {
      const combined = AbortSignal.any([signal, lifetime.signal]);
      inheritYieldCheckpoint(signal, combined);
      signal = combined;
      async function* generate(): AsyncGenerator<Uint8Array> {
        signal.throwIfAborted();
        if (closed || active) throw new CurlError(65, "Upload body is closed or in use");
        active = true;
        activeIterator = iterator;
        try {
          if (hasStdin && opened) {
            if (!replayComplete || !replayable || !replay) throw new CurlError(65, "Cannot replay stdin upload from caller storage");
            try { yield* replay.read(signal); }
            catch { replayable = false; signal.throwIfAborted(); throw new CurlError(65, "Failed reading stdin replay storage"); }
            return;
          }
          opened = true;
          if (hasStdin) {
            try { replay = await createReplay(context.fs, context.cwd, signal); }
            catch { signal.throwIfAborted(); replayable = false; }
          }
          let count = 0;
          let chunks = 0;
          for (const part of parts) {
            if (part.separator && count === 0) continue;
            let prefix = part.prefix;
            for await (const raw of transfer(source(part, signal), part.encoder, signal)) {
              if (++chunks % 256 === 0) await yieldTurn(signal);
              for (let offset = 0; offset < raw.length; offset += 16 * 1024) {
                signal.throwIfAborted();
                let chunk = raw.subarray(offset, offset + 16 * 1024);
                if (part.strip) chunk = chunk.filter(byte => byte !== 0 && byte !== 10 && byte !== 13);
                if (part.urlencode) chunk = percent(chunk);
                count += chunk.length + (prefix?.length ?? 0);
                if (count > limits.maxUploadBytes) throw new CurlError(63, "Upload exceeds host byte limit");
                if (prefix?.length) {
                  const prefixed = new Uint8Array(prefix.length + chunk.length);
                  prefixed.set(prefix);
                  prefixed.set(chunk, prefix.length);
                  chunk = prefixed;
                  prefix = undefined;
                }
                if (hasStdin && replayable) {
                  try { await replay!.write(chunk); }
                  catch { signal.throwIfAborted(); replayable = false; await replay!.close(); }
                }
                if (chunk.length) yield chunk;
              }
            }
          }
          replayComplete = true;
        } finally { active = false; activeIterator = undefined; }
      }
      const iterator = generate();
      return iterator;
    },
  };
}

export async function queryData(body: RequestBody, signal: AbortSignal, limits: NetworkLimits): Promise<string> {
  try { return decodeBytes(encodeBytes(await collectBytes(body.open(signal), { signal, maxBytes: limits.maxBufferBytes })), "utf8"); }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof CurlError) throw error;
    throw new CurlError(63, "Query data exceeds host buffer limit");
  } finally { await body.close(); }
}
