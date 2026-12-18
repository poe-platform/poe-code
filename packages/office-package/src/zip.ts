import { ZipWriteChain } from "./zip-write-storage.js";
import {ZipDirectoryIndex, type ZipMetadataStorage} from "./zip-index.js";
export {ZipDirectoryIndex, type ZipMetadataStorage} from "./zip-index.js";
import { ZipWindow, type ZipSource } from "./zip-source.js";
export type { ZipSource } from "./zip-source.js";
import { createCompressionCodec } from "./compression.js";
import { CodecError, defaultRuntime, type ByteSource } from "./runtime.js";
import { crc32 } from "safe-bash-checksum-engine/crc32";
export { crc32 } from "safe-bash-checksum-engine/crc32";

export interface ZipLimits {
  readonly maxArchiveBytes: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
  readonly maxMembers: number;
  readonly maxPathBytes: number;
  readonly maxDepth: number;
  readonly maxPaxBytes: number;
  readonly maxTextBytes: number;
  readonly chunkSize: number;
}
export interface ZipRuntime {
  yieldTurn(signal: AbortSignal): Promise<void>;
  fail(message: string): never;
  compression: ReturnType<typeof createCompressionCodec>;
}
export interface ZipProfile {
  readonly zip64?: boolean;
  readonly rejectDuplicateNames?: boolean;
  readonly utcDates?: boolean;
  readonly validatePayloads?: boolean;
  /** Accept compression-level hints on stored entries from producers such as Pandoc. */
  readonly allowStoredCompressionFlags?: boolean;
}
const defaults: ZipRuntime = {
  yieldTurn: defaultRuntime.yieldTurn,
  fail(message) {
    throw new CodecError(message);
  },
  compression: createCompressionCodec()
};
export interface ZipEntry {
  name: string;
  data: Uint8Array;
  size: number;
  method: number;
  crc32: number;
  modified: Date;
  mode: number;
  directory: boolean;
  symlink: boolean;
  rawName?: Uint8Array;
  localName?: Uint8Array;
  comment?: Uint8Array;
  localExtra?: Uint8Array;
  centralExtra?: Uint8Array;
  /** Original complete central header size, before ZIP64 extra-field normalization. */
  readonly centralHeaderBytes?: number;
  flags?: number;
  versionMadeBy?: number;
  internalAttributes?: number;
  externalAttributes?: number;
  dosTime?: number;
  dosDate?: number;
}

export interface ZipEntryOptions {
  readonly modified: Date;
  readonly mode: number;
  readonly directory: boolean;
  readonly symlink: boolean;
  readonly compression?: "auto" | "store" | "deflate";
}

/** A compressed member supplied by a caller-owned stream (for example a retained VFS range).
 * Metadata and compressedSize describe that exact range. No filesystem is acquired here.
 */
export interface ZipStreamEntry extends Omit<ZipEntry, "data"> {
  readonly data: ByteSource | ((signal: AbortSignal) => ByteSource);
  readonly compressedSize: number;
  /** Present on retained reader entries: compressed bytes start in the supplied
   * stable source. Together with compressedSize this permits external indexes. */
  readonly dataOffset?: number;
}

/** Replayable archive bytes whose backing storage remains owned by the caller. */
export interface ZipSealedArchive {
  readonly size: number;
  read(): AsyncGenerator<Uint8Array>;
}

export interface ZipStreamArchive {
  entries: readonly ZipStreamEntry[];
  comment: Uint8Array;
}

/** Entries are provisional until the scan resolves: callers stage side effects
 * until all directory spans have been validated. Backpressure awaits onEntry. */
export interface ZipScanOptions {
  readonly storage: ZipMetadataStorage;
  onEntry(entry: ZipStreamEntry): Promise<void>;
}
export interface ZipScanSummary {
  readonly members: number;
  readonly comment: Uint8Array;
}

export interface ZipArchive {
  entries: readonly ZipEntry[];
  comment: Uint8Array;
}

const encoder = new TextEncoder();
const cp437 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
export function createZipCodec(runtime: ZipRuntime = defaults, profile: ZipProfile = {}) {
  const { yieldTurn, fail } = runtime;
  const maximumBytes = profile.zip64 ? Number.MAX_SAFE_INTEGER : 0xfffffffe;
  const maximumMembers = profile.zip64 ? Number.MAX_SAFE_INTEGER : 65534;
  const { codec, CodecReader } = runtime.compression;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function text(bytes: Uint8Array): string {
    try {
      return decoder.decode(bytes);
    } catch {
      return fail("invalid UTF-8 archive name or metadata");
    }
  }
  function number(value: number, maximum: number, label: string): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum)
      fail(`ZIP ${label} limit exceeded or invalid value`);
  }

  function admit(limits: ZipLimits, signal: AbortSignal): number {
    signal.throwIfAborted();
    for (const key of [
      "maxArchiveBytes",
      "maxEntryBytes",
      "maxTotalBytes",
      "maxMembers",
      "maxPathBytes",
      "maxDepth",
      "maxPaxBytes",
      "maxTextBytes",
      "chunkSize"
    ] as const) {
      if (key === "chunkSize" || limits[key] !== Infinity)
        number(limits[key], Number.MAX_SAFE_INTEGER, key);
    }
    if (limits.chunkSize < 512 || limits.chunkSize > 1024 * 1024)
      fail("ZIP chunk size must be between 512 and 1048576");
    return Math.min(limits.chunkSize, 64 * 1024);
  }

  function pathBytes(name: string, limits: ZipLimits): Uint8Array {
    if (name.length > Math.min(limits.maxPathBytes, 65535)) fail("ZIP path byte limit exceeded");
    const bytes = encoder.encode(name);
    if (!name || text(bytes) !== name || name.includes("\0")) fail("ZIP invalid or unsafe path");
    number(bytes.length, Math.min(limits.maxPathBytes, 65535), "path byte");
    const parts = name.split("/");
    if (parts.at(-1) === "") parts.pop();
    if (parts.some((part) => !part || part === "." || part === ".."))
      fail("ZIP unsafe traversal or absolute path");
    number(parts.length, limits.maxDepth, "path depth");
    return bytes;
  }

  function equal(first: Uint8Array, second: Uint8Array): boolean {
    return first.length === second.length && first.every((byte, index) => byte === second[index]);
  }

  function legacyName(bytes: Uint8Array): string {
    let name = "";
    for (const byte of bytes) name += byte < 128 ? String.fromCharCode(byte) : cp437[byte - 128];
    return name;
  }

  interface ExtraMetadata {
    name?: string;
    modified?: number;
  }

  function extras(
    bytes: Uint8Array,
    rawName: Uint8Array,
    comment: Uint8Array,
    central: boolean,
    limits: ZipLimits,
    writing = false
  ): ExtraMetadata {
    number(bytes.length, Math.min(limits.maxPaxBytes, 65535), "extra field");
    const result: ExtraMetadata = {};
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const seen = new Set<number>();
    let offset = 0;
    while (offset < bytes.length) {
      if (offset + 4 > bytes.length) fail("ZIP truncated extra field");
      const identifier = view.getUint16(offset, true);
      const length = view.getUint16(offset + 2, true);
      offset += 4;
      if (offset + length > bytes.length) fail("ZIP truncated extra field payload");
      if (seen.has(identifier)) fail("ZIP duplicate extra field");
      seen.add(identifier);
      if (identifier === 1 && (!profile.zip64 || writing)) fail("ZIP64 is unsupported");
      if (
        identifier === 0x9901 ||
        identifier === 0x0017 ||
        identifier === 0x0018 ||
        identifier === 0x0019
      )
        fail("ZIP encryption is unsupported");
      if (identifier === 0x7075 || identifier === 0x6375) {
        if (length < 5 || bytes[offset] !== 1)
          fail("ZIP unsupported or truncated Unicode extra field");
        const original = identifier === 0x7075 ? rawName : comment;
        if (view.getUint32(offset + 1, true) !== crc32(original))
          fail("ZIP Unicode extra field CRC mismatch");
        const decoded = text(bytes.subarray(offset + 5, offset + length));
        if (identifier === 0x7075) {
          pathBytes(decoded, limits);
          result.name = decoded;
        } else number(length - 5, limits.maxTextBytes, "Unicode comment");
      }
      if (identifier === 0x5455) {
        if (!length) fail("ZIP truncated timestamp extra field");
        const flags = bytes[offset]!;
        if (flags & ~7) fail("ZIP unsupported timestamp flags");
        const count = (flags & 1) + (central ? 0 : ((flags >>> 1) & 1) + ((flags >>> 2) & 1));
        if (length !== 1 + count * 4) fail("ZIP truncated or inconsistent timestamp extra field");
        if (flags & 1) result.modified = view.getInt32(offset + 1, true) * 1000;
      }
      offset += length;
    }
    return result;
  }

  function nameFrom(
    rawName: Uint8Array,
    flags: number,
    metadata: ExtraMetadata,
    limits: ZipLimits
  ): string {
    number(rawName.length, Math.min(limits.maxPathBytes, 65535), "raw path byte");
    const raw = flags & 0x800 ? text(rawName) : legacyName(rawName);
    pathBytes(raw, limits);
    if (flags & 0x800 && metadata.name !== undefined && metadata.name !== raw)
      fail("ZIP conflicting UTF-8 and Unicode extra names");
    return metadata.name ?? raw;
  }

  function format(method: number, flags: number, version: number): void {
    number(flags, 65535, "general purpose flags");
    if (flags & (1 | 64 | 0x2000)) fail("ZIP encryption is unsupported");
    if (flags & ~0x80e || (method === 0 && flags & 6 && !profile.allowStoredCompressionFlags))
      fail("ZIP unsupported general purpose flags");
    if (method !== 0 && method !== 8) fail("ZIP unsupported compression method");
    if (version < (method === 8 || flags & 8 ? 20 : 10) || version > (profile.zip64 ? 45 : 20))
      fail("ZIP unsupported extraction version (including ZIP64)");
  }

  function dosModified(date: number, time: number): Date {
    if (!date && !time)
      return new Date(
        profile.utcDates === false ? new Date(1980, 0, 1).getTime() : Date.UTC(1980, 0, 1)
      );
    const year = 1980 + (date >>> 9);
    const month = ((date >>> 5) & 15) - 1;
    const day = date & 31;
    const hours = time >>> 11;
    const minutes = (time >>> 5) & 63;
    const seconds = (time & 31) * 2;
    const result = new Date(Date.UTC(year, month, day, hours, minutes, seconds));
    if (
      result.getUTCFullYear() !== year ||
      result.getUTCMonth() !== month ||
      result.getUTCDate() !== day ||
      hours > 23 ||
      minutes > 59 ||
      seconds > 59
    )
      fail("ZIP invalid DOS timestamp");
    return profile.utcDates === false
      ? new Date(year, month, day, hours, minutes, seconds)
      : result;
  }

  function wide(
    view: Pick<DataView, "byteLength" | "getBigUint64">,
    offset: number,
    maximum: number,
    label: string,
    structural = false
  ): number {
    if (offset < 0 || offset + 8 > view.byteLength) fail("ZIP truncated 64-bit field");
    const value = view.getBigUint64(offset, true);
    if (value > BigInt(Math.min(maximum, Number.MAX_SAFE_INTEGER))) {
      if (structural) fail(`ZIP invalid ${label}`);
      fail(`ZIP ${label} limit exceeded`);
    }
    return Number(value);
  }

  function extendedFields(
    bytes: Uint8Array,
    fields: ReadonlyArray<{
      value: number;
      sentinel: number;
      maximum: number;
      label: string;
      structural?: boolean;
    }>
  ): { values: number[]; retained: Uint8Array } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const required = fields.filter((field) => field.value === field.sentinel);
    let found = false;
    let retained = bytes;
    const values = fields.map((field) => field.value);
    for (let offset = 0; offset < bytes.length; ) {
      if (offset + 4 > bytes.length) fail("ZIP truncated extra field");
      const length = view.getUint16(offset + 2, true);
      const next = offset + 4 + length;
      if (next > bytes.length) fail("ZIP truncated extra field payload");
      if (view.getUint16(offset, true) === 1) {
        if (!profile.zip64) fail("ZIP64 is unsupported");
        if (found || !required.length) fail("ZIP unexpected or duplicate ZIP64 extra field");
        found = true;
        const expected = required.reduce(
          (sum, field) => sum + (field.sentinel === 65535 ? 4 : 8),
          0
        );
        if (length !== expected) fail("ZIP inconsistent ZIP64 extra field length");
        let position = offset + 4;
        for (const [index, field] of fields.entries()) {
          if (field.value !== field.sentinel) continue;
          values[index] =
            field.sentinel === 65535
              ? view.getUint32(position, true)
              : wide(view, position, field.maximum, field.label, field.structural);
          number(values[index]!, field.maximum, field.label);
          position += field.sentinel === 65535 ? 4 : 8;
        }
        retained = new Uint8Array(bytes.length - length - 4);
        retained.set(bytes.subarray(0, offset));
        retained.set(bytes.subarray(next), offset);
      }
      offset = next;
    }
    if (required.length && !found) fail("ZIP missing ZIP64 extra field");
    return { values, retained };
  }

  function entryBounds(
    entry: ZipEntry | ZipStreamEntry,
    limits: ZipLimits,
    dataLimit = limits.maxArchiveBytes
  ): void {
    pathBytes(entry.name, limits);
    number(entry.size, Math.min(limits.maxEntryBytes, limits.maxTotalBytes, maximumBytes), "entry byte");
    number("compressedSize" in entry ? entry.compressedSize : entry.data.length, Math.min(dataLimit, maximumBytes), "compressed byte");
    number(entry.crc32, 0xffffffff, "CRC32");
    number(entry.mode, 0xffff, "mode");
    format(
      entry.method,
      entry.flags ?? 0x800,
      entry.method === 8 || (entry.flags ?? 0) & 8 ? 20 : 10
    );
    if (
      entry.directory !== entry.name.endsWith("/") ||
      (entry.directory && (entry.symlink || entry.size !== 0))
    )
      fail("ZIP inconsistent directory metadata");
    const type = entry.mode & 0o170000;
    if (type !== 0 && type !== (entry.directory ? 0o040000 : entry.symlink ? 0o120000 : 0o100000))
      fail("ZIP unsupported or conflicting file type");
    if (!Number.isFinite(entry.modified.getTime())) fail("ZIP invalid modification time");
  }

  async function copyBytes(
    source: Uint8Array,
    destination: Uint8Array,
    start: number,
    chunkSize: number,
    signal: AbortSignal
  ): Promise<void> {
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      signal.throwIfAborted();
      destination.set(source.subarray(offset, offset + chunkSize), start + offset);
      if (offset + chunkSize < source.length) await yieldTurn(signal);
    }
  }

  function readZipArchive(input: Uint8Array, limits: ZipLimits, signal: AbortSignal): Promise<ZipArchive>;
  function readZipArchive(input: ZipSource, limits: ZipLimits, signal: AbortSignal): Promise<ZipStreamArchive>;
  function readZipArchive(input: ZipSource, limits: ZipLimits, signal: AbortSignal, scan: ZipScanOptions): Promise<ZipScanSummary>;
  async function readZipArchive(
    input: Uint8Array | ZipSource,
    limits: ZipLimits,
    signal: AbortSignal,
    scan?: ZipScanOptions
  ): Promise<ZipArchive | ZipStreamArchive | ZipScanSummary> {
    const chunkSize = admit(limits, signal);
    const length = input instanceof Uint8Array ? input.length : input.size;
    number(length, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
    // The convenience path keeps its existing snapshot-before-first-await contract.
    const snapshot = input instanceof Uint8Array ? new Uint8Array(input) : undefined;
    const source: ZipSource = snapshot ? {
      size: snapshot.length,
      async read(position, maximum) {return snapshot.subarray(position, position + maximum);}
    } : input as ZipSource;
    const view = new ZipWindow(source, chunkSize, signal, yieldTurn, fail);
    try {
      let end = -1;
      const lower = Math.max(0, length - 22 - 65535);
      let windowStart = length;
      for (let offset = length - 22; offset >= lower; offset--) {
        if (offset < windowStart) {
          windowStart = Math.max(lower, offset - chunkSize + 1);
          // Include the preceding ZIP64 locator and the full candidate end record.
          await view.load(Math.max(0, windowStart - 20), offset + 22);
        }
        if ((length - offset) % 4096 === 0) await yieldTurn(signal);
        if (
          view.getUint32(offset, true) === 0x06054b50 &&
          offset + 22 + view.getUint16(offset + 20, true) === length
        ) {
          const size = view.getUint32(offset + 12, true);
          const start = view.getUint32(offset + 16, true);
          const zip64 =
            size === 0xffffffff ||
            start === 0xffffffff ||
            view.getUint16(offset + 10, true) === 65535 ||
            (offset >= 20 && view.getUint32(offset - 20, true) === 0x07064b50);
          if (!zip64 && start + size !== offset) continue;
          if (end !== -1) fail("ZIP ambiguous end records");
          end = offset;
        }
      }
      if (end === -1) fail("ZIP truncated or missing end of central directory");
      await view.load(Math.max(0, end - 20), end + 22);
      let members = view.getUint16(end + 10, true);
      let centralSize = view.getUint32(end + 12, true);
      let centralStart = view.getUint32(end + 16, true);
      let centralEnd = end;
      const locator = end - 20;
      const hasLocator = locator >= 0 && view.getUint32(locator, true) === 0x07064b50;
      const diskMembers = view.getUint16(end + 8, true);
      if (
        view.getUint16(end + 4, true) ||
        view.getUint16(end + 6, true) ||
        (!hasLocator && diskMembers !== members)
      )
        fail("ZIP multi-disk or inconsistent member count is unsupported");
      if (
        members === 65535 ||
        centralSize === 0xffffffff ||
        centralStart === 0xffffffff ||
        hasLocator
      ) {
        if (!profile.zip64) fail("ZIP64 is unsupported");
        if (
          !hasLocator ||
          view.getUint32(locator + 4, true) ||
          view.getUint32(locator + 16, true) !== 1
        )
          fail("ZIP invalid or multi-disk ZIP64 locator");
        const record = wide(view, locator + 8, length, "ZIP64 offset", true);
        if (record + 56 > locator) fail("ZIP truncated ZIP64 end record");
        await view.load(record, record + 56);
        if (view.getUint32(record, true) !== 0x06064b50) fail("ZIP truncated ZIP64 end record");
        const recordSize = wide(view, record + 4, length, "ZIP64 record", true);
        if (recordSize < 44 || record + 12 + recordSize !== locator)
          fail("ZIP inconsistent ZIP64 end span");
        if (
          view.getUint16(record + 14, true) !== 45 ||
          view.getUint32(record + 16, true) ||
          view.getUint32(record + 20, true)
        )
          fail("ZIP unsupported ZIP64 version or multi-disk record");
        const count = wide(view, record + 32, limits.maxMembers, "member");
        if (wide(view, record + 24, limits.maxMembers, "member") !== count)
          fail("ZIP inconsistent ZIP64 member counts");
        const size = wide(view, record + 40, length, "central byte", true);
        const start = wide(view, record + 48, length, "central offset", true);
        if (
          (diskMembers !== 65535 && diskMembers !== count) ||
          (members !== 65535 && members !== count) ||
          (centralSize !== 0xffffffff && centralSize !== size) ||
          (centralStart !== 0xffffffff && centralStart !== start)
        )
          fail("ZIP classic/ZIP64 end disagreement");
        members = count;
        centralSize = size;
        centralStart = start;
        centralEnd = record;
      }
      if (centralStart + centralSize !== centralEnd)
        fail("ZIP invalid central directory span or unsupported ZIP64/trailing records");
      number(members, limits.maxMembers, "member");
      number(length - end - 22, limits.maxTextBytes, "archive comment");
      const comment = await view.read(end + 22, length - end - 22);
      const entries: ZipStreamEntry[] = [];
      const spans: Array<{ start: number; end: number }> = [];
      const names = new Set<string>();
      const diskNames = scan && profile.rejectDuplicateNames ? new ZipDirectoryIndex(scan.storage) : undefined;
      const diskSpans = scan ? new ZipDirectoryIndex(scan.storage) : undefined;
      let offset = centralStart;
      let total = 0;
      for (let index = 0; index < members; index++) {
        await yieldTurn(signal);
        if (offset + 46 > centralEnd) fail("ZIP truncated or invalid central header");
        await view.load(offset, offset + 46);
        if (view.getUint32(offset, true) !== 0x02014b50) fail("ZIP truncated or invalid central header");
        const versionMadeBy = view.getUint16(offset + 4, true);
        const version = view.getUint16(offset + 6, true);
        const flags = view.getUint16(offset + 8, true);
        const method = view.getUint16(offset + 10, true);
        format(method, flags, version);
        const dosTime = view.getUint16(offset + 12, true);
        const dosDate = view.getUint16(offset + 14, true);
        const checksum = view.getUint32(offset + 16, true);
        let compressedSize = view.getUint32(offset + 20, true);
        let size = view.getUint32(offset + 24, true);
        const extendedSize = compressedSize === 0xffffffff || size === 0xffffffff;
        const nameLength = view.getUint16(offset + 28, true);
        const extraLength = view.getUint16(offset + 30, true);
        const commentLength = view.getUint16(offset + 32, true);
        const internalAttributes = view.getUint16(offset + 36, true);
        if (internalAttributes & ~1) fail("ZIP unsupported internal attributes");
        const externalAttributes = view.getUint32(offset + 38, true);
        let local = view.getUint32(offset + 42, true);
        const next = offset + 46 + nameLength + extraLength + commentLength;
        if (next > centralEnd) fail("ZIP truncated central metadata");
        number(commentLength, limits.maxTextBytes, "entry comment");
        await view.load(offset, next);
        const rawName = view.subarray(offset + 46, offset + 46 + nameLength);
        let centralExtra = view.subarray(offset + 46 + nameLength, next - commentLength);
        const comment = view.subarray(next - commentLength, next);
        if (flags & 0x800) text(comment);
        const centralMetadata = extras(centralExtra, rawName, comment, true, limits);
        const centralWide = extendedFields(centralExtra, [
          { value: size, sentinel: 0xffffffff, maximum: limits.maxEntryBytes, label: "entry byte" },
          {
            value: compressedSize,
            sentinel: 0xffffffff,
            maximum: limits.maxArchiveBytes,
            label: "compressed byte"
          },
          {
            value: local,
            sentinel: 0xffffffff,
            maximum: centralStart,
            label: "local offset",
            structural: true
          },
          {
            value: view.getUint16(offset + 34, true),
            sentinel: 65535,
            maximum: 0xffffffff,
            label: "disk"
          }
        ]);
        if (centralWide.retained.length !== centralExtra.length && version < 45)
          fail("ZIP64 requires extraction version 45");
        [size, compressedSize, local] = centralWide.values as [number, number, number, number];
        if (centralWide.values[3]) fail("ZIP multi-disk member is unsupported");
        centralExtra = centralWide.retained;
        number(size, limits.maxEntryBytes, "entry byte");
        if (method === 0 && compressedSize !== size) fail("ZIP stored size mismatch");
        total += size;
        number(total, limits.maxTotalBytes, "total byte");
        const name = nameFrom(rawName, flags, centralMetadata, limits);
        if (diskNames) {
          if (await diskNames.get(name) !== undefined) fail("ZIP duplicate member name");
          await diskNames.set(name, 0);
        } else if (!scan && profile.rejectDuplicateNames) {
          if (names.has(name)) fail("ZIP duplicate member name");
          names.add(name);
        }
        if (local + 30 > centralStart) fail("ZIP invalid local header span");
        await view.load(local, local + 30);
        if (view.getUint32(local, true) !== 0x04034b50) fail("ZIP invalid local header span");
        if (
          view.getUint16(local + 4, true) !== version ||
          view.getUint16(local + 6, true) !== flags ||
          view.getUint16(local + 8, true) !== method ||
          view.getUint16(local + 10, true) !== dosTime ||
          view.getUint16(local + 12, true) !== dosDate
        )
          fail("ZIP central/local metadata mismatch");
        const localNameLength = view.getUint16(local + 26, true);
        const localExtraLength = view.getUint16(local + 28, true);
        const payloadStart = local + 30 + localNameLength + localExtraLength;
        let payloadEnd = payloadStart + compressedSize;
        if (payloadEnd > centralStart) fail("ZIP truncated or overlapping local payload");
        await view.load(local, payloadStart);
        const localName = view.subarray(local + 30, local + 30 + localNameLength);
        if (!equal(rawName, localName)) fail("ZIP central/local filename mismatch");
        let localExtra = view.subarray(local + 30 + localNameLength, payloadStart);
        const localMetadata = extras(localExtra, localName, comment, false, limits);
        const localWide = extendedFields(localExtra, [
          {
            value: view.getUint32(local + 22, true),
            sentinel: 0xffffffff,
            maximum: limits.maxEntryBytes,
            label: "entry byte"
          },
          {
            value: view.getUint32(local + 18, true),
            sentinel: 0xffffffff,
            maximum: limits.maxArchiveBytes,
            label: "compressed byte"
          }
        ]);
        if (localWide.retained.length !== localExtra.length && version < 45)
          fail("ZIP64 requires extraction version 45");
        localExtra = localWide.retained;
        const localEffective = nameFrom(localName, flags, localMetadata, limits);
        if (localMetadata.name !== undefined && localEffective !== name)
          fail("ZIP central/local Unicode name mismatch");
        if (
          centralMetadata.modified !== undefined &&
          localMetadata.modified !== undefined &&
          centralMetadata.modified !== localMetadata.modified
        )
          fail("ZIP central/local timestamp mismatch");
        for (const [position, expected] of [
          [14, checksum],
          [18, compressedSize],
          [22, size]
        ] as const) {
          const actual =
            position === 22
              ? localWide.values[0]!
              : position === 18
                ? localWide.values[1]!
                : view.getUint32(local + position, true);
          if (actual !== expected && (!(flags & 8) || actual !== 0))
            fail("ZIP central/local size or CRC mismatch");
        }
        if (flags & 8) {
          const matches: number[] = [];
          const descriptor64 =
            extendedSize ||
            view.getUint32(local + 18, true) === 0xffffffff ||
            view.getUint32(local + 22, true) === 0xffffffff;
          await view.load(payloadEnd, Math.min(centralStart, payloadEnd + 24));
          for (const signed of [false, true]) {
            const descriptor = payloadEnd + (signed ? 4 : 0);
            const width = descriptor64 ? 20 : 12;
            if (
              descriptor + width <= centralStart &&
              (!signed || view.getUint32(payloadEnd, true) === 0x08074b50) &&
              view.getUint32(descriptor, true) === checksum
            ) {
              const actualCompressed = descriptor64
                ? view.getBigUint64(descriptor + 4, true)
                : BigInt(view.getUint32(descriptor + 4, true));
              const actualSize = descriptor64
                ? view.getBigUint64(descriptor + 12, true)
                : BigInt(view.getUint32(descriptor + 8, true));
              if (actualCompressed === BigInt(compressedSize) && actualSize === BigInt(size))
                matches.push(descriptor + width);
            }
          }
          if (matches.length !== 1) fail("ZIP truncated, ambiguous or mismatched data descriptor");
          payloadEnd = matches[0]!;
        }
        const host = versionMadeBy >>> 8;
        const unixMode = host === 3 || host === 19 ? externalAttributes >>> 16 : 0;
        const directory = name.endsWith("/");
        if (Boolean(externalAttributes & 16) && !directory)
          fail("ZIP conflicting directory attributes");
        const mode = unixMode || (directory ? 0o040755 : 0o100644);
        const symlink = (mode & 0o170000) === 0o120000;
        const modified = dosModified(dosDate, dosTime);
        const timestamp = centralMetadata.modified ?? localMetadata.modified;
        if (timestamp !== undefined) modified.setTime(timestamp);
        const entry: ZipStreamEntry = {
          name,
          compressedSize,
          dataOffset: payloadStart,
          data: async function* (decodeSignal) {
            const readSignal = decodeSignal === signal ? signal : AbortSignal.any([signal, decodeSignal]);
            for (let offset = 0; offset < compressedSize; offset += chunkSize) {
              yield await view.read(payloadStart + offset, Math.min(chunkSize, compressedSize - offset), readSignal);
            }
          },
          size,
          method,
          crc32: checksum,
          modified,
          mode,
          directory,
          symlink,
          rawName,
          localName,
          comment,
          localExtra,
          centralExtra,
          centralHeaderBytes: next - offset,
          flags,
          versionMadeBy,
          internalAttributes,
          externalAttributes,
          dosTime,
          dosDate
        };
        entryBounds(entry, limits);
        if (scan) {
          if (await diskSpans!.get(String(local)) !== undefined) fail("ZIP overlapping spans, gaps or self-extracting prefix are unsupported");
          await diskSpans!.set(String(local), payloadEnd);
          await scan.onEntry(entry);
          signal.throwIfAborted();
        } else {
          entries.push(entry);
          spans.push({ start: local, end: payloadEnd });
        }
        offset = next;
      }
      if (offset !== centralEnd) fail("ZIP central directory size or member count mismatch");
      spans.sort((first, second) => first.start - second.start);
      let covered = 0;
      for (const span of spans) {
        if (span.start !== covered)
          fail("ZIP overlapping spans, gaps or self-extracting prefix are unsupported");
        covered = span.end;
      }
      if (diskSpans) {
        for (let index = 0; index < members; index++) {
          await yieldTurn(signal);
          const end = await diskSpans.get(String(covered));
          if (end === undefined || end <= covered) fail("ZIP overlapping spans, gaps or self-extracting prefix are unsupported");
          covered = end!;
        }
      }
      if (covered !== centralStart) fail("ZIP unreferenced local data is unsupported");
      if (scan) return {members, comment};
      if (!snapshot) return {entries, comment};
      const buffered: ZipEntry[] = [];
      for (const entry of entries) {
        const data = new Uint8Array(entry.compressedSize);
        let offset = 0;
        for await (const chunk of typeof entry.data === "function" ? entry.data(signal) : entry.data) {data.set(chunk, offset); offset += chunk.length;}
        const {compressedSize: ignoredCompressedSize, dataOffset: ignoredDataOffset, ...metadata} = entry;
        buffered.push({...metadata, data});
        await yieldTurn(signal);
      }
      return { entries: buffered, comment };
    } finally {
      view.clear();
    }
  }

  async function* decodeZipEntry(
    entry: ZipEntry | ZipStreamEntry,
    limits: ZipLimits,
    signal: AbortSignal
  ): ByteSource {
    const chunkSize = admit(limits, signal);
    entryBounds(entry, limits);
    const data = typeof entry.data === "function" ? entry.data(signal) : entry.data;
    const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
    let compressedLength = 0;
    const reader = new CodecReader(
      (async function* () {
        const input = data instanceof Uint8Array ? (async function* () {yield data;})() : data;
        for await (const bytes of input) {
          signal.throwIfAborted();
          if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected byte chunks");
          compressedLength += bytes.length;
          if (compressedLength > compressedSize) fail("ZIP compressed size mismatch");
          if (!bytes.length) yield bytes;
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            yield bytes.subarray(offset, offset + chunkSize);
          }
        }
        if (compressedLength !== compressedSize) fail("ZIP compressed size mismatch");
      })(),
      signal
    );
    let length = 0;
    let checksum = 0;
    const source =
      entry.method === 8
        ? codec(reader, { mode: "inflate-raw", chunkSize }, signal)
        : (async function* () {
            for (;;) {
              const bytes = await reader.chunk();
              if (bytes === undefined) return;
              yield new Uint8Array(bytes);
              await yieldTurn(signal);
            }
          })();
    try {
      for await (const chunk of source) {
        signal.throwIfAborted();
        length += chunk.length;
        number(length, Math.min(limits.maxEntryBytes, limits.maxTotalBytes), "decoded byte");
        checksum = crc32(chunk, checksum);
        yield chunk;
      }
      if (entry.method === 8 && (await reader.chunk()) !== undefined)
        fail("ZIP trailing compressed data");
      if (length !== entry.size) fail("ZIP uncompressed size mismatch");
      if (checksum !== entry.crc32) fail("ZIP CRC32 mismatch");
    } finally {
      await reader.close();
    }
  }

  async function makeZipEntry(
    name: string,
    bytes: Uint8Array,
    attributes: ZipEntryOptions,
    limits: ZipLimits,
    signal: AbortSignal
  ): Promise<ZipEntry> {
    const chunkSize = admit(limits, signal);
    const { compression = "auto", ...metadata } = attributes;
    if (!["auto", "store", "deflate"].includes(compression))
      fail("ZIP unsupported compression choice");
    const entry: ZipEntry = {
      name,
      data: bytes,
      size: bytes.length,
      method: 0,
      crc32: 0,
      ...metadata,
      modified: new Date(attributes.modified.getTime())
    };
    entryBounds(
      entry,
      limits,
      compression === "deflate" ? limits.maxEntryBytes : limits.maxArchiveBytes
    );
    bytes = new Uint8Array(bytes);
    entry.data = bytes;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      entry.crc32 = crc32(bytes.subarray(offset, offset + chunkSize), entry.crc32);
      await yieldTurn(signal);
    }
    const reader = new CodecReader(
      (async function* () {
        yield bytes;
      })(),
      signal
    );
    try {
      if (
        compression === "deflate" ||
        (compression === "auto" && bytes.length && !entry.directory && !entry.symlink)
      ) {
        const chunks: Uint8Array[] = [];
        let length = 0;
        for await (const chunk of codec(reader, { mode: "deflate-raw", chunkSize }, signal)) {
          length += chunk.length;
          if (compression === "auto" && length >= bytes.length) break;
          number(length, Math.min(limits.maxArchiveBytes, maximumBytes), "compressed byte");
          chunks.push(new Uint8Array(chunk));
        }
        if (compression === "deflate" || length < bytes.length) {
          entry.data = new Uint8Array(length);
          let offset = 0;
          for (const chunk of chunks) {
            entry.data.set(chunk, offset);
            offset += chunk.length;
            await yieldTurn(signal);
          }
          entry.method = 8;
          signal.throwIfAborted();
          return entry;
        }
      }
      signal.throwIfAborted();
      return entry;
    } finally {
      await reader.close();
      signal.throwIfAborted();
    }
  }

  function timestampExtra(modified: Date): Uint8Array {
    const seconds = Math.floor(modified.getTime() / 1000);
    if (seconds < -0x80000000 || seconds > 0x7fffffff) return new Uint8Array();
    const bytes = new Uint8Array(9);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, 0x5455, true);
    view.setUint16(2, 5, true);
    bytes[4] = 1;
    view.setInt32(5, seconds, true);
    return bytes;
  }

  interface EncodedEntry<T extends ZipEntry | ZipStreamEntry = ZipEntry> {
    entry: T;
    rawName: Uint8Array;
    localExtra: Uint8Array;
    centralExtra: Uint8Array;
    comment: Uint8Array;
    flags: number;
    date: number;
    time: number;
    offset: number;
  }

  function encodeEntry<T extends ZipEntry | ZipStreamEntry>(entry: T, limits: ZipLimits, offset: number): EncodedEntry<T> {
    entryBounds(entry, limits);
    const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
    if (entry.method === 0 && compressedSize !== entry.size) fail("ZIP stored size mismatch");
    const rawName = entry.rawName ?? pathBytes(entry.name, limits);
    const flags = (entry.flags ?? 0x800) & ~8;
    const comment = entry.comment ?? new Uint8Array();
    number(comment.length, Math.min(limits.maxTextBytes, 65535), "entry comment");
    if (flags & 0x800) text(comment);
    let localExtra = entry.localExtra ?? timestampExtra(entry.modified);
    let centralExtra = entry.centralExtra ?? timestampExtra(entry.modified);
    const localMetadata = extras(
      localExtra,
      rawName,
      comment,
      false,
      limits,
      profile.validatePayloads
    );
    const centralMetadata = extras(
      centralExtra,
      rawName,
      comment,
      true,
      limits,
      profile.validatePayloads
    );
    if (
      nameFrom(rawName, flags, centralMetadata, limits) !== entry.name ||
      (localMetadata.name !== undefined &&
        nameFrom(rawName, flags, localMetadata, limits) !== entry.name) ||
      (entry.localName && !equal(rawName, entry.localName))
    )
      fail("ZIP retained filename metadata mismatch");
    if (
      localMetadata.modified !== undefined &&
      centralMetadata.modified !== undefined &&
      localMetadata.modified !== centralMetadata.modified
    )
      fail("ZIP retained timestamp metadata mismatch");
    const rounded = new Date(Math.ceil(Math.floor(entry.modified.getTime() / 1000) / 2) * 2000);
    const utc = profile.utcDates !== false;
    const year = Math.max(
      1980,
      Math.min(2107, utc ? rounded.getUTCFullYear() : rounded.getFullYear())
    );
    const date =
      entry.dosDate ??
      ((year - 1980) << 9) |
        (((utc ? rounded.getUTCMonth() : rounded.getMonth()) + 1) << 5) |
        (utc ? rounded.getUTCDate() : rounded.getDate());
    const time =
      entry.dosTime ??
      ((utc ? rounded.getUTCHours() : rounded.getHours()) << 11) |
        ((utc ? rounded.getUTCMinutes() : rounded.getMinutes()) << 5) |
        ((utc ? rounded.getUTCSeconds() : rounded.getSeconds()) >>> 1);
    number(date, 65535, "DOS date");
    number(time, 65535, "DOS time");
    const dosTimestamp = dosModified(date, time).getTime();
    const extendedTimestamp = centralMetadata.modified ?? localMetadata.modified;
    if (
      extendedTimestamp === undefined
        ? dosTimestamp !== rounded.getTime()
        : Math.floor(extendedTimestamp / 1000) !== Math.floor(entry.modified.getTime() / 1000)
    )
      fail("ZIP retained or unrepresentable timestamp metadata mismatch");
    for (const [value, maximum, label] of [
      [entry.versionMadeBy ?? 0x31e, 65535, "creator version"],
      [entry.internalAttributes ?? 0, 65535, "internal attributes"],
      [entry.externalAttributes ?? 0, 0xffffffff, "external attributes"]
    ] as const)
      number(value, maximum, label);
    if ((entry.internalAttributes ?? 0) & ~1) fail("ZIP unsupported internal attributes");
    if (entry.externalAttributes !== undefined) {
      const host = (entry.versionMadeBy ?? 0x31e) >>> 8;
      const unixMode = host === 3 || host === 19 ? entry.externalAttributes >>> 16 : 0;
      const mode = unixMode || (entry.directory ? 0o040755 : 0o100644);
      if (mode !== entry.mode || (Boolean(entry.externalAttributes & 16) && !entry.directory))
        fail("ZIP retained file attributes mismatch");
    }
    // Regenerate ZIP64 fields from the admitted sizes and archive-relative offset.
    // Local ZIP64 size records always carry both sizes (APPNOTE 4.5.3).
    const wideSize = entry.size >= 0xffffffff || compressedSize >= 0xffffffff;
    if (wideSize) localExtra = extendedExtra(localExtra, [entry.size, compressedSize], limits);
    const extended = [];
    if (entry.size >= 0xffffffff) extended.push(entry.size);
    if (compressedSize >= 0xffffffff) extended.push(compressedSize);
    if (offset >= 0xffffffff) extended.push(offset);
    if (extended.length) centralExtra = extendedExtra(centralExtra, extended, limits);
    return { entry, rawName, flags, localExtra, centralExtra, comment, date, time, offset };
  }

  function extendedExtra(retained: Uint8Array, values: readonly number[], limits: ZipLimits) {
    number(retained.length + 4 + values.length * 8, Math.min(limits.maxPaxBytes, 65535), "extra field");
    const bytes = new Uint8Array(retained.length + 4 + values.length * 8);
    bytes.set(retained);
    const view = new DataView(bytes.buffer, retained.length);
    view.setUint16(0, 1, true);
    view.setUint16(2, values.length * 8, true);
    for (let index = 0; index < values.length; index++) view.setBigUint64(4 + index * 8, BigInt(values[index]!), true);
    return bytes;
  }

  function endRecord(members: number, centralSize: number, centralStart: number, comment: Uint8Array) {
    const extended = members >= 65535 || centralSize >= 0xffffffff || centralStart >= 0xffffffff;
    const offset = extended ? 76 : 0;
    const bytes = new Uint8Array(offset + 22 + comment.length), view = new DataView(bytes.buffer);
    if (extended) {
      view.setUint32(0, 0x06064b50, true);
      view.setBigUint64(4, 44n, true);
      view.setUint16(12, 45, true); view.setUint16(14, 45, true);
      view.setBigUint64(24, BigInt(members), true); view.setBigUint64(32, BigInt(members), true);
      view.setBigUint64(40, BigInt(centralSize), true); view.setBigUint64(48, BigInt(centralStart), true);
      view.setUint32(56, 0x07064b50, true);
      view.setBigUint64(64, BigInt(centralStart + centralSize), true);
      view.setUint32(72, 1, true);
    }
    view.setUint32(offset, 0x06054b50, true);
    view.setUint16(offset + 8, Math.min(members, 65535), true);
    view.setUint16(offset + 10, Math.min(members, 65535), true);
    view.setUint32(offset + 12, Math.min(centralSize, 0xffffffff), true);
    view.setUint32(offset + 16, Math.min(centralStart, 0xffffffff), true);
    view.setUint16(offset + 20, comment.length, true); bytes.set(comment, offset + 22);
    return bytes;
  }

  function entryHeaders(item: EncodedEntry<ZipEntry | ZipStreamEntry>) {
    const { entry, rawName, flags, localExtra, centralExtra, comment, date, time, offset } = item;
    const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
    const wideSize = entry.size >= 0xffffffff || compressedSize >= 0xffffffff;
    const version = wideSize || offset >= 0xffffffff ? 45 : entry.method === 8 ? 20 : 10;
    const local = new Uint8Array(30 + rawName.length + localExtra.length);
    const central = new Uint8Array(46 + rawName.length + centralExtra.length + comment.length);
    {
      const bytes = local, view = new DataView(bytes.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, version, true);
      view.setUint16(6, flags, true);
      view.setUint16(8, entry.method, true);
      view.setUint16(10, time, true);
      view.setUint16(12, date, true);
      view.setUint32(14, entry.crc32, true);
      view.setUint32(18, wideSize ? 0xffffffff : compressedSize, true);
      view.setUint32(22, wideSize ? 0xffffffff : entry.size, true);
      view.setUint16(26, rawName.length, true);
      view.setUint16(28, localExtra.length, true);
      bytes.set(rawName, 30);
      bytes.set(localExtra, 30 + rawName.length);
    }
    {
      const bytes = central, view = new DataView(bytes.buffer);
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, entry.versionMadeBy ?? 0x31e, true);
      view.setUint16(6, version, true);
      view.setUint16(8, flags, true);
      view.setUint16(10, entry.method, true);
      view.setUint16(12, time, true);
      view.setUint16(14, date, true);
      view.setUint32(16, entry.crc32, true);
      view.setUint32(20, Math.min(compressedSize, 0xffffffff), true);
      view.setUint32(24, Math.min(entry.size, 0xffffffff), true);
      view.setUint16(28, rawName.length, true);
      view.setUint16(30, centralExtra.length, true);
      view.setUint16(32, comment.length, true);
      view.setUint16(36, entry.internalAttributes ?? 0, true);
      view.setUint32(
        38,
        entry.externalAttributes ??
          (entry.mode | (entry.directory ? 0o040000 : entry.symlink ? 0o120000 : 0o100000)) *
            65536 +
            (entry.directory ? 16 : 0),
        true
      );
      view.setUint32(42, Math.min(offset, 0xffffffff), true);
      bytes.set(rawName, 46);
      bytes.set(centralExtra, 46 + rawName.length);
      bytes.set(comment, 46 + rawName.length + centralExtra.length);
    }
    return { local, central };
  }

  /** Stage complete archive bytes in caller-owned storage; no archive-sized
   * payload or member collection is retained. add borrows its source until settlement. The caller
   * owns storage cleanup, including cancellation and abandoned output. */
  function createStagedWriter(storage: ZipMetadataStorage, limits: ZipLimits, signal: AbortSignal) {
    const chunkSize = Math.min(admit(limits, signal), 16384);
    const local = new ZipWriteChain(storage, chunkSize, signal, yieldTurn);
    const central = new ZipWriteChain(storage, chunkSize, signal, yieldTurn);
    const names = profile.rejectDuplicateNames ? new ZipDirectoryIndex(storage) : undefined;
    let state: "open" | "adding" | "finished" | "failed" = "open", members = 0, total = 0;
    async function prepare(entry: ZipEntry | ZipStreamEntry) {
      const item = encodeEntry(entry, limits, local.length), headers = entryHeaders(item);
      const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
      number(total + entry.size, limits.maxTotalBytes, "total byte");
      number(local.length + central.length + headers.local.length + headers.central.length + compressedSize + 22,
        Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
      if (names) {
        if (await names.get(entry.name) !== undefined) fail("ZIP duplicate member name");
        await names.set(entry.name, members + 1);
      }
      signal.throwIfAborted();
      return headers;
    }
    async function commit(entry: ZipEntry | ZipStreamEntry, payload: ZipWriteChain, headers: ReturnType<typeof entryHeaders>) {
      if (profile.validatePayloads) {
        const owned = { ...entry, data: payload.read(), compressedSize: payload.length };
        for await (const chunk of decodeZipEntry(owned, limits, signal)) { signal.throwIfAborted(); void chunk; }
      }
      await local.append([headers.local], headers.local.length);
      await local.join(payload);
      await central.append([headers.central], headers.central.length);
      signal.throwIfAborted();
      members++; total += entry.size; state = "open";
    }
    function seal(comment = new Uint8Array()): ZipSealedArchive {
      signal.throwIfAborted();
      if (state !== "open") fail("ZIP writer is not open");
      state = "finished";
      number(comment.length, Math.min(limits.maxTextBytes, 65535), "archive comment");
      const end = endRecord(members, central.length, local.length, comment);
      number(local.length + central.length + end.length, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
      return { size: local.length + central.length + end.length, async *read() {
        yield* local.read(); yield* central.read();
        for (let offset = 0; offset < end.length; offset += chunkSize) {
          signal.throwIfAborted(); yield new Uint8Array(end.subarray(offset, offset + chunkSize)); await yieldTurn(signal);
        }
      } };
    }
    return {
      async add(entry: ZipEntry | ZipStreamEntry): Promise<void> {
        signal.throwIfAborted();
        if (state !== "open") fail("ZIP writer is not open");
        state = "adding";
        try {
          number(members + 1, Math.min(limits.maxMembers, maximumMembers), "member");
          entry = { ...entry, modified: new Date(entry.modified.getTime()) };
          const headers = await prepare(entry);
          const compressedSize = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
          const payload = new ZipWriteChain(storage, chunkSize, signal, yieldTurn);
          const source = entry.data instanceof Uint8Array ? [entry.data] : typeof entry.data === "function" ? entry.data(signal) : entry.data;
          await payload.append(source, compressedSize);
          await commit(entry, payload, headers);
        } catch (error) { state = "failed"; throw error; }
      },
      /** Consume raw bytes once, computing sizes and CRC while compression writes
       * into caller storage. Auto compression retains its raw alternative there. */
      async addSource(name: string, source: ByteSource, attributes: ZipEntryOptions): Promise<void> {
        signal.throwIfAborted();
        if (state !== "open") fail("ZIP writer is not open");
        state = "adding";
        try {
          number(members + 1, Math.min(limits.maxMembers, maximumMembers), "member");
          const { compression = "auto", ...supplied } = attributes;
          if (!["auto", "store", "deflate"].includes(compression)) fail("ZIP unsupported compression choice");
          const entry: ZipStreamEntry = { ...supplied, modified: new Date(supplied.modified.getTime()), name,
            size: 0, compressedSize: 0, crc32: 0, method: 0, data: source };
          entryBounds(entry, limits);
          const raw = new ZipWriteChain(storage, chunkSize, signal, yieldTurn);
          const compressed = new ZipWriteChain(storage, chunkSize, signal, yieldTurn);
          let size = 0, checksum = 0;
          const deflate = compression === "deflate" || compression === "auto" && !entry.directory && !entry.symlink;
          async function* input() {
            for await (const chunk of source) {
              signal.throwIfAborted();
              if (!(chunk instanceof Uint8Array)) fail("ZIP invalid source bytes");
              for (let offset = 0; offset < chunk.length; offset += chunkSize) {
                signal.throwIfAborted();
                const bytes = new Uint8Array(chunk.subarray(offset, offset + chunkSize));
                size += bytes.length;
                number(size, Math.min(limits.maxEntryBytes, limits.maxTotalBytes - total, maximumBytes), "entry byte");
                checksum = crc32(bytes, checksum);
                if (compression !== "deflate") await raw.append([bytes], bytes.length);
                yield bytes;
                await yieldTurn(signal);
              }
              if (!chunk.length) await yieldTurn(signal);
            }
          }
          let compressedTooLarge = false;
          if (deflate) {
            const reader = new CodecReader(input(), signal);
            try {
              for await (const bytes of codec(reader, { mode: "deflate-raw", chunkSize }, signal)) {
                signal.throwIfAborted();
                if (compression === "auto" && (compressedTooLarge || compressed.length + bytes.length > Math.min(limits.maxArchiveBytes, maximumBytes))) {
                  compressedTooLarge = true;
                  continue;
                }
                number(compressed.length + bytes.length, Math.min(limits.maxArchiveBytes, maximumBytes), "compressed byte");
                await compressed.append([bytes], bytes.length);
              }
            } finally { await reader.close(); signal.throwIfAborted(); }
          } else { for await (const bytes of input()) void bytes; }
          const useCompressed = deflate && !compressedTooLarge && (compression === "deflate" || size > 0 && compressed.length < size);
          const payload = useCompressed ? compressed : raw;
          const finished: ZipStreamEntry = { ...entry, size, compressedSize: payload.length, crc32: checksum, method: useCompressed ? 8 : 0 };
          const headers = await prepare(finished);
          await commit(finished, payload, headers);
        } catch (error) { state = "failed"; throw error; }
      },
      seal,
      // Keep the existing finish iterator lazy: sealing begins on its first pull.
      async *finish(comment = new Uint8Array()): AsyncGenerator<Uint8Array> {
        yield* seal(comment).read();
      }
    };
  }

  async function writeZipArchive(
    archive: ZipArchive,
    limits: ZipLimits,
    signal: AbortSignal
  ): Promise<Uint8Array> {
    const chunkSize = admit(limits, signal);
    number(archive.entries.length, Math.min(limits.maxMembers, maximumMembers), "member");
    number(archive.comment.length, Math.min(limits.maxTextBytes, 65535), "archive comment");
    if (profile.validatePayloads) {
      let serialized = 22 + archive.comment.length;
      let decoded = 0;
      const prepared = archive.entries.map((entry) => {
        entryBounds(entry, limits);
        decoded += entry.size;
        number(decoded, limits.maxTotalBytes, "total byte");
        const rawName = entry.rawName ?? pathBytes(entry.name, limits);
        number(rawName.length, Math.min(limits.maxPathBytes, 65535), "raw path byte");
        if (entry.localName && !equal(rawName, entry.localName))
          fail("ZIP retained filename metadata mismatch");
        const localExtra = entry.localExtra ?? timestampExtra(entry.modified);
        const centralExtra = entry.centralExtra ?? timestampExtra(entry.modified);
        const comment = entry.comment ?? new Uint8Array();
        number(localExtra.length, Math.min(limits.maxPaxBytes, 65535), "extra field");
        number(centralExtra.length, Math.min(limits.maxPaxBytes, 65535), "extra field");
        number(comment.length, Math.min(limits.maxTextBytes, 65535), "entry comment");
        serialized +=
          76 +
          2 * rawName.length +
          localExtra.length +
          centralExtra.length +
          comment.length +
          entry.data.length;
        number(serialized, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
        return { ...entry, rawName, localExtra, centralExtra, comment };
      });
      number(serialized, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
      archive = {
        comment: new Uint8Array(archive.comment),
        entries: prepared.map((entry) => ({
          ...entry,
          modified: new Date(entry.modified.getTime()),
          data: new Uint8Array(entry.data),
          rawName: new Uint8Array(entry.rawName),
          localName: new Uint8Array(entry.localName ?? entry.rawName),
          localExtra: new Uint8Array(entry.localExtra),
          centralExtra: new Uint8Array(entry.centralExtra),
          comment: new Uint8Array(entry.comment)
        }))
      };
    }
    let length = 22 + archive.comment.length;
    let localLength = 0;
    let total = 0;
    const encoded: EncodedEntry[] = [];
    const names = new Set<string>();
    for (const entry of archive.entries) {
      await yieldTurn(signal);
      entryBounds(entry, limits);
      if (profile.rejectDuplicateNames && names.has(entry.name)) fail("ZIP duplicate member name");
      names.add(entry.name);
      if (entry.method === 0 && entry.data.length !== entry.size) fail("ZIP stored size mismatch");
      total += entry.size;
      number(total, limits.maxTotalBytes, "total byte");
      const item = encodeEntry(entry, limits, localLength);
      const { rawName, localExtra, centralExtra, comment } = item;
      encoded.push(item);
      localLength += 30 + rawName.length + localExtra.length + entry.data.length;
      length +=
        76 +
        2 * rawName.length +
        localExtra.length +
        centralExtra.length +
        comment.length +
        entry.data.length;
      number(length, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
    }
    const end = endRecord(encoded.length, length - localLength - 22 - archive.comment.length, localLength, archive.comment);
    length += end.length - 22 - archive.comment.length;
    number(length, Math.min(limits.maxArchiveBytes, maximumBytes), "archive byte");
    const bytes = new Uint8Array(length);
    let central = localLength;
    for (const item of encoded) {
      await yieldTurn(signal);
      const { entry, rawName, localExtra, offset } = item;
      const headers = entryHeaders(item);
      bytes.set(headers.local, offset);
      await copyBytes(
        entry.data,
        bytes,
        offset + 30 + rawName.length + localExtra.length,
        chunkSize,
        signal
      );
      if (profile.validatePayloads) {
        const stored = {
          ...entry,
          data: bytes.subarray(
            offset + 30 + rawName.length + localExtra.length,
            offset + 30 + rawName.length + localExtra.length + entry.data.length
          )
        };
        for await (const chunk of decodeZipEntry(stored, limits, signal)) {
          // Consume bounded decoded chunks to verify the bytes that will be published.
          signal.throwIfAborted();
          void chunk;
        }
      }
      bytes.set(headers.central, central);
      central += headers.central.length;
    }
    bytes.set(end, central);
    signal.throwIfAborted();
    return bytes;
  }

  return { readZipArchive, decodeZipEntry, makeZipEntry, writeZipArchive, createStagedWriter };
}
