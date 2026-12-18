import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ByteSource, CommandContext } from "safe-bash-contracts";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { codec, CodecReader, type CodecInput } from "./codec.js";
import { MultipleZipEntriesError } from "./errors.js";
import { uncompress } from "./uncompress.js";
import { unpack, unlzh } from "./legacy-gzip.js";

class Input {
  private pending: Uint8Array = new Uint8Array();
  private pulls = 0;
  private readonly reservations: (() => void)[] = [];
  constructor(private readonly upstream: CodecInput, private readonly signal: AbortSignal, readonly memoryBudget?: CommandContext["memoryBudget"]) {}
  allocate(length: number): Uint8Array {
    const release = this.memoryBudget?.reserve(length);
    if (release) this.reservations.push(release);
    return new Uint8Array(length);
  }
  clear(): void { for (const release of this.reservations.splice(0)) release(); }
  async chunk(): Promise<Uint8Array | undefined> {
    this.signal.throwIfAborted();
    if (this.pending.length) { const result = this.pending; this.pending = new Uint8Array(); return result; }
    if (++this.pulls % 64 === 0) await yieldTurn(this.signal);
    return this.upstream.chunk();
  }
  restore(bytes: Uint8Array): void { this.pending = bytes; }
  async byte(): Promise<number | undefined> {
    const chunk = await this.chunk();
    if (!chunk) return undefined;
    this.restore(chunk.subarray(1));
    return chunk[0]!;
  }
  async required(): Promise<number> {
    const value = await this.byte();
    if (value === undefined) throw new PublicDiagnostic("unexpected end of file");
    return value;
  }
  async exact(length: number): Promise<Uint8Array> {
    const result = this.allocate(length);
    for (let offset = 0; offset < length; offset++) result[offset] = await this.required();
    return result;
  }
  release(): void { this.upstream.restore(this.pending); }
}

export interface GzipHeader {
  readonly name?: string;
  readonly mtime: number;
}

async function header(input: Input, magic: Uint8Array, signal: AbortSignal, saveName = false): Promise<GzipHeader & { size: number }> {
  const fixed = await input.exact(8);
  if (fixed[0] !== 8) throw new PublicDiagnostic("unknown compression method");
  const flags = fixed[1]!;
  if (flags & 0xe0) throw new PublicDiagnostic("invalid gzip header flags");
  const bytes = flags & 2 ? input.allocate(16384) : undefined;
  let crc = bytes ? crc32(fixed, crc32(magic)) : 0;
  let used = 0;
  let size = 10;
  const next = async (): Promise<number> => {
    const value = await input.required();
    size++;
    if (bytes) bytes[used] = value;
    if (++used === 16384) {
      if (bytes) crc = crc32(bytes, crc);
      used = 0;
      await yieldTurn(signal);
    }
    return value;
  };
  if (flags & 4) {
    const length = (await next()) | ((await next()) << 8);
    for (let offset = 0; offset < length; offset++) await next();
  }
  const name = saveName ? input.allocate(255) : undefined;
  let length = 0;
  for (const flag of [8, 16]) if (flags & flag) {
    for (;;) {
      const byte = await next();
      if (byte === 0) break;
      if (name && flag === 8) {
        if (byte === 47) length = 0; // A stored path never escapes the archive's directory.
        else {
          if (length === name.length) throw new PublicDiagnostic("gzip filename is too long");
          name[length++] = byte;
        }
      }
    }
  }
  if (bytes) {
    crc = crc32(bytes.subarray(0, used), crc);
    const expected = (await input.required()) | ((await input.required()) << 8);
    size += 2;
    if ((crc & 0xffff) !== expected) throw new PublicDiagnostic("header crc mismatch");
  }
  const filename = name && length ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(name.subarray(0, length)) : undefined;
  if (filename === "." || filename === "..") throw new PublicDiagnostic("invalid gzip filename");
  return { size, mtime: new DataView(fixed.buffer).getUint32(2, true), ...(filename ? { name: filename } : {}) };
}

export async function readGzipHeader(source: ByteSource, signal: AbortSignal, memoryBudget?: CommandContext["memoryBudget"]): Promise<GzipHeader | undefined> {
  const reader = new CodecReader(source, signal);
  const input = new Input(reader, signal, memoryBudget);
  try {
    const first = await input.byte();
    const second = await input.byte();
    if (first !== 31 || (second !== 139 && second !== 158)) return undefined;
    const magic = input.allocate(2); magic[0] = first; magic[1] = second;
    return await header(input, magic, signal, true);
  } finally { input.clear(); await reader.close(); }
}

export async function* gunzipMembers(source: ByteSource, parentSignal: AbortSignal, force: boolean, warn: () => void, statistics?: { gzipOverhead?: number }, memoryBudget?: CommandContext["memoryBudget"]): ByteSource {
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  const reader = new CodecReader(source, signal);
  const input = new Input(reader, signal, memoryBudget);
  let members = 0;
  try {
    for (;;) {
      const first = await input.byte();
      if (first === undefined) {
        if (!members && !force) throw new PublicDiagnostic("unexpected end of file");
        return;
      }
      const second = await input.byte();
      const prefix = second === undefined ? [first] : [first, second];
      if (!members && first === 0x50 && second === 0x4b) {
        const third = await input.byte();
        const fourth = third === undefined ? undefined : await input.byte();
        if (third !== undefined) prefix.push(third);
        if (fourth !== undefined) prefix.push(fourth);
        if (third === 3 && fourth === 4) {
          yield* decodeZipMember(input, signal);
          return;
        }
      }
      if (!members && first === 31 && (second === 30 || second === 160)) {
        yield* second === 30 ? unpack(input, signal) : unlzh(input, signal);
        return;
      }
      if (!members && first === 31 && second === 157) {
        yield* uncompress(input, await input.required(), signal);
        return;
      }
      if (first !== 31 || (second !== 139 && second !== 158)) {
        // GNU forced stdout/test passes non-member bytes through after valid members too.
        if (force) {
          const bytes = input.allocate(prefix.length); bytes.set(prefix);
          yield bytes;
          input.clear();
          for (;;) { const chunk = await input.chunk(); if (!chunk) return; yield chunk; }
        }
        if (members && first === 0) {
          let garbage = second !== undefined && second !== 0;
          for (;;) {
            const chunk = await input.chunk();
            if (!chunk) break;
            if (chunk.some(value => value !== 0)) garbage = true;
          }
          if (garbage) warn();
          return;
        }
        if (second === undefined) throw new PublicDiagnostic("unexpected end of file");
        if (!members) throw new PublicDiagnostic("not in gzip format");
        warn();
        return;
      }
      const magic = input.allocate(2); magic[0] = first; magic[1] = second;
      yield* decodeMember(input, signal, magic, statistics);
      input.clear();
      members++;
    }
  } finally { controller.abort(); input.clear(); await reader.close(); }
}

async function* storedZipPayload(input: Input, remaining: number, signal: AbortSignal): ByteSource {
  let copied = 0;
  while (remaining > 0) {
    const chunk = await input.chunk();
    if (!chunk) throw new PublicDiagnostic("unexpected end of file");
    const length = Math.min(remaining, chunk.length, 64 * 1024);
    input.restore(chunk.subarray(length));
    remaining -= length;
    yield chunk.subarray(0, length);
    copied += length;
    if (copied >= 64 * 1024) { copied = 0; await yieldTurn(signal); }
  }
}

// gzip reads the first stored or deflated ZIP entry directly; it does not extract paths.
async function* decodeZipMember(input: Input, signal: AbortSignal): ByteSource {
  const fixed = await input.exact(26);
  const view = new DataView(fixed.buffer);
  const flags = view.getUint16(2, true);
  if (flags & 1) throw new PublicDiagnostic("encrypted ZIP entry is unsupported");
  const method = view.getUint16(4, true);
  if (method !== 0 && method !== 8) throw new PublicDiagnostic("unsupported ZIP compression method");
  const compressedSize = view.getUint32(14, true);
  if (method === 0 && compressedSize !== view.getUint32(18, true)) throw new PublicDiagnostic("incorrect length check");
  await input.exact(view.getUint16(22, true) + view.getUint16(24, true));
  let expectedCrc = view.getUint32(10, true);
  let expectedSize = view.getUint32(18, true);
  let crc = 0;
  let size = 0;
  const payload = method === 0 ? storedZipPayload(input, compressedSize, signal)
    : codec(input, { mode: "inflate-raw", ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) }, signal);
  for await (const chunk of payload) {
    crc = crc32(chunk, crc);
    size += chunk.length;
    yield chunk;
  }
  if (flags & 8) {
    const first = new DataView((await input.exact(4)).buffer).getUint32(0, true);
    expectedCrc = first === 0x08074b50
      ? new DataView((await input.exact(4)).buffer).getUint32(0, true) : first;
    const sizes = new DataView((await input.exact(8)).buffer);
    expectedSize = sizes.getUint32(4, true);
  }
  if (crc !== expectedCrc) throw new PublicDiagnostic("incorrect data check (CRC)");
  if (size !== expectedSize) throw new PublicDiagnostic("incorrect length check");
  // A central directory (or EOF) ends the only entry gzip can decode.
  for (const byte of [0x50, 0x4b, 3, 4]) if (await input.byte() !== byte) return;
  throw new MultipleZipEntriesError("has more than one entry");
}

async function* decodeMember(input: Input, signal: AbortSignal, magic: Uint8Array, statistics?: { gzipOverhead?: number }): ByteSource {
  const metadata = await header(input, magic, signal);
  input.clear();
  // GNU's ratio subtracts the final member's header and trailer.
  if (statistics) statistics.gzipOverhead = metadata.size + 8;
  let crc = 0;
  let size = 0;
  for await (const chunk of codec(input, { mode: "inflate-raw", ...(input.memoryBudget ? { memoryBudget: input.memoryBudget } : {}) }, signal)) {
    crc = crc32(chunk, crc);
    size = (size + chunk.length) >>> 0;
    yield chunk;
  }
  const footer = await input.exact(8);
  const view = new DataView(footer.buffer, footer.byteOffset, footer.byteLength);
  if (crc !== view.getUint32(0, true)) throw new PublicDiagnostic("incorrect data check (CRC)");
  if (size !== view.getUint32(4, true)) throw new PublicDiagnostic("incorrect length check");
}

export async function* gunzipMember(reader: CodecInput, signal: AbortSignal, memoryBudget?: CommandContext["memoryBudget"]): ByteSource {
  const input = new Input(reader, signal, memoryBudget);
  try {
    const magic = await input.exact(2);
    if (magic[0] !== 31 || magic[1] !== 139) throw new PublicDiagnostic("not in gzip format");
    yield* decodeMember(input, signal, magic);
  } finally { input.clear(); input.release(); }
}
