import { zipLegacyName, zipUnicodeEscape } from "./zip/names.js";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { encodeZipSpan, readZipSpan, validateZipSpans, type ZipSpanRecord } from "./zip/metadata-index.js";
import type { ZipMetadataFactory } from "./zip/metadata-types.js";
export type { ZipMetadataFactory, ZipMetadataSpool } from "./zip/metadata-types.js";
import { ZipRanges, type ZipReadSource } from "./zip/ranges.js";
export type { ZipReadSource } from "./zip/ranges.js";
import { boundedCodec } from "safe-bash-compression-engine/bounded-codec";
import { codec,CodecReader } from "safe-bash-compression-engine/codec";
import { collectBytes,readBytes,type ByteSource } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { byteLength,concatBytes } from "safe-bash-io-engine/byte-encoding";
import { fail,text,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";
import { aesExtra,aesParameters,decryptAesPayload,decryptAesToStaging,encryptAesStream,type ZipAes } from "./zip/aes.js";
import { crc32 } from "safe-bash-checksum-engine/crc32";
export { crc32 } from "safe-bash-checksum-engine/crc32";
import { decryptZipPayload,encryptZipPayload,type ZipEncryption } from "./zip/crypto.js";
import { zipGrowRecords } from "./zip/grow.js";
import { zipLegacy } from "./zip/legacy.js";
import { zipLzma } from "./zip/lzma.js";
import { stripZip64,zip64RangeDirectory,zip64Extra,zip64Fields,zip64Member,zipDescriptor,zipDiskOffset,zipDiskRecord,zipEnd,type ZipDisks } from "./zip/zip64.js";

export interface ZipEntry {
  aes?: ZipAes & { readonly method: number };
  /** Encrypt new plaintext/compressed data; retained encrypted entries omit this. */
  encryption?: ZipEncryption;
  name: string;
  data: Uint8Array;
  /** Replay compressed bytes from caller-owned retained storage. */
  compressedSource?: () => ByteSource;
  size: number;
  method: number;
  crc32: number;
  modified: Date;
  /** Command timezone for newly created DOS timestamps; retained entries keep their fields. */
  timeZone?: string;
  accessed?: Date;
  uid?: number;
  gid?: number;
  /** Parsed modification time came from an absolute timestamp extra field. */
  extendedTimestamp?: boolean;
  mode: number;
  directory: boolean;
  symlink: boolean;
  zip64?: boolean;
  descriptors?: boolean;
  rawName?: Uint8Array;
  localName?: Uint8Array;
  comment?: Uint8Array;
  localExtra?: Uint8Array;
  centralExtra?: Uint8Array;
  flags?: number;
  versionMadeBy?: number;
  /** Original extraction version for members retained without decoding. */
  versionNeeded?: number;
  internalAttributes?: number;
  externalAttributes?: number;
  dosTime?: number;
  dosDate?: number;
  /** Live, uncompressed input. Consumed once; data is empty for this profile. */
  source?: ByteSource;
  level?: number;
  expectedSize?: number;
  maxSourceSize?: number;
  compressedSize?: number;
  /** Serializable retained-source coordinates; hydrate against the caller-owned input. */
  compressedOffset?: number;
  growStart?: number;
  growLength?: number;
  growVersion?: number;
}

/** Validated directory layout from the input archive; offsets retain SFX displacement. */
export interface ZipEndRecord {
  offset: number;
  expectedOffset: number;
  disk: number;
  diskEntries: number;
  centralDisk: number;
  centralSize: number;
  centralOffset: number;
}

export interface ZipArchive {
  endRecord?: ZipEndRecord;
  entries: readonly ZipEntry[];
  comment: Uint8Array;
  /** Inert SFX bytes, never interpreted or executed. */
  prefix?: Uint8Array;
  prefixSource?: () => ByteSource;
  prefixSize?: number;
  /** Serialized metadata retained and conservative input-slab admission bytes;
   * excludes codec workspace, provider storage and caller-owned input. */
  onRetention?: (counters: Readonly<{ metadataBytes: number; payloadBytes: number }>) => void;
}

const encoder = new TextEncoder();

function number(value: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) fail(`ZIP ${label} limit exceeded or invalid value`);
}

function admit(limits: ArchiveLimits, signal: AbortSignal): number {
  signal.throwIfAborted();
  for (const key of ["maxArchiveBytes", "maxEntryBytes", "maxTotalBytes", "maxMembers", "maxPathBytes", "maxDepth", "maxPaxBytes", "maxTextBytes", "maxPatternSteps", "chunkSize"] as const) {
    if (limits[key] !== Infinity || key === "chunkSize") number(limits[key], Number.MAX_SAFE_INTEGER, key);
  }
  if (limits.chunkSize < 512 || limits.chunkSize > 1024 * 1024) fail("ZIP chunk size must be between 512 and 1048576");
  return Math.min(limits.chunkSize, 64 * 1024);
}

function pathBytes(name: string, limits: ArchiveLimits): Uint8Array {
  if (name.length > Math.min(limits.maxPathBytes, 65535)) fail("ZIP path byte limit exceeded");
  number(byteLength(name), Math.min(limits.maxPathBytes, limits.maxArchiveBytes, 65535), "path byte");
  const bytes = encoder.encode(name);
  if (!name || text(bytes) !== name || name.includes("\0")) fail("ZIP invalid or unsafe path");
  number(bytes.length, Math.min(limits.maxPathBytes, 65535), "path byte");
  const parts = name.split("/");
  if (parts.at(-1) === "") parts.pop();
  if (parts.some(part => !part || part === "." || part === "..")) fail("ZIP unsafe traversal or absolute path");
  number(parts.length, limits.maxDepth, "path depth");
  return bytes;
}

function equal(first: Uint8Array, second: Uint8Array): boolean {
  return first.length === second.length && first.every((byte, index) => byte === second[index]);
}

interface ExtraMetadata { uid?: number; gid?: number; name?: string; modified?: number; accessed?: number; timestampResolution?: number; zip64?: Uint8Array; aes?: ZipAes & { readonly method: number } }

function extras(bytes: Uint8Array, rawName: Uint8Array, comment: Uint8Array, central: boolean, limits: ArchiveLimits, ignoreUnicode = false, onUnicodeMismatch?: (name: string) => void, retain = false): ExtraMetadata {
  number(bytes.length, Math.min(limits.maxPaxBytes, 65535), "extra field");
  const result: ExtraMetadata = {};
  const ntfs: ExtraMetadata = {};
  const unix: ExtraMetadata = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seen = new Set<number>();
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) fail("ZIP truncated extra field");
    const identifier = view.getUint16(offset, true);
    const length = view.getUint16(offset + 2, true);
    offset += 4;
    if (offset + length > bytes.length) fail("ZIP truncated extra field payload");
    if (seen.has(identifier)) {
      // Optional metadata uses the first field. Sizes and encryption must remain unambiguous.
      if (identifier === 1 || identifier === 0x9901) fail("ZIP duplicate extra field");
      offset += length;
      continue;
    }
    seen.add(identifier);
    if (identifier === 1) {
      if (!length || length > 28 || length % 4) fail("ZIP64 invalid extra field length");
      result.zip64 = bytes.subarray(offset, offset + length);
    }
    if (identifier === 0x9901) {
      if (length !== 7 || bytes[offset + 2] !== 65 || bytes[offset + 3] !== 69) fail("ZIP invalid AES extra field");
      const aes = { version: view.getUint16(offset, true), strength: (bytes[offset + 4]! + 1) * 64, method: view.getUint16(offset + 5, true) } as ZipAes & { method: number };
      aesParameters(aes);
      result.aes = aes;
    }
    if (!retain && (identifier === 0x0017 || identifier === 0x0018 || identifier === 0x0019)) fail("ZIP encryption is unsupported");
    if (!ignoreUnicode && (identifier === 0x7075 || identifier === 0x6375)) {
      if (length < 5 || bytes[offset] !== 1) fail("ZIP unsupported or truncated Unicode extra field");
      const original = identifier === 0x7075 ? rawName : comment;
      if (view.getUint32(offset + 1, true) !== crc32(original)) {
        if (identifier === 0x7075) onUnicodeMismatch?.(zipLegacyName(rawName));
        offset += length;
        continue;
      }
      const decoded = text(bytes.subarray(offset + 5, offset + length));
      if (identifier === 0x7075) { pathBytes(decoded, limits); result.name = decoded; }
      else number(length - 5, limits.maxTextBytes, "Unicode comment");
    }
    if (identifier === 0x7875 && bytes[offset] === 1) {
      let cursor = offset + 1;
      const id = () => {
        if (cursor >= offset + length) fail("ZIP truncated Unix ownership");
        const size = bytes[cursor++]!;
        if (!size || size > 4 || cursor + size > offset + length) fail("ZIP invalid Unix ownership size");
        let value = 0;
        for (let index = 0; index < size; index++) value += bytes[cursor++]! * 2 ** (8 * index);
        return value;
      };
      result.uid = id(); result.gid = id();
      if (cursor !== offset + length) fail("ZIP invalid Unix ownership length");
    }
    if (!central && (identifier === 0x7855 || identifier === 0x5855)) {
      const start = identifier === 0x5855 ? 8 : 0;
      if (length >= start + 4 && !seen.has(0x7875)) {
        result.uid = view.getUint16(offset + start, true);
        result.gid = view.getUint16(offset + start + 2, true);
      }
    }
    if (identifier === 0x000a) {
      if (length < 4) fail("ZIP truncated NTFS reserved field");
      for (let cursor = offset + 4; cursor < offset + length;) {
        if (cursor + 4 > offset + length) fail("ZIP truncated NTFS attribute");
        const tag = view.getUint16(cursor, true);
        const size = view.getUint16(cursor + 2, true);
        cursor += 4;
        if (cursor + size > offset + length) fail("ZIP truncated NTFS attribute payload");
        if (tag === 1) {
          if (size !== 24) fail("ZIP invalid NTFS timestamp length");
          // FILETIME is in 100ns ticks since 1601; zero slots are absent.
          const modified = view.getBigUint64(cursor, true);
          const accessed = view.getBigUint64(cursor + 8, true);
          if (modified !== 0n) {
            ntfs.modified ??= Number(modified / 10000n - 11644473600000n);
            ntfs.timestampResolution = 1;
          }
          if (accessed !== 0n) ntfs.accessed ??= Number(accessed / 10000n - 11644473600000n);
        }
        cursor += size;
      }
    }
    if (identifier === 0x5855 || identifier === 0x000d) {
      if (length < 8) fail("ZIP truncated Unix timestamp extra field");
      unix.accessed ??= view.getInt32(offset, true) * 1000;
      unix.modified ??= view.getInt32(offset + 4, true) * 1000;
      unix.timestampResolution = 1000;
      // Explicit Info-ZIP ownership takes precedence over PKWARE's legacy IDs.
      if (!central && identifier === 0x000d && length >= 12) {
        unix.uid = view.getUint16(offset + 8, true);
        unix.gid = view.getUint16(offset + 10, true);
      }
    }
    if (identifier === 0x5455) {
      if (!length) fail("ZIP truncated timestamp extra field");
      const flags = bytes[offset]!;
      if (flags & ~7) fail("ZIP unsupported timestamp flags");
      const count = (flags & 1) + (central ? 0 : ((flags >>> 1) & 1) + ((flags >>> 2) & 1));
      if (length !== 1 + count * 4) fail("ZIP truncated or inconsistent timestamp extra field");
      if (flags & 1) {
        result.modified = view.getInt32(offset + 1, true) * 1000;
        result.timestampResolution = 1000;
      }
      if (!central && flags & 2) result.accessed = view.getInt32(offset + 1 + (flags & 1) * 4, true) * 1000;
    }
    offset += length;
  }
  // Prefer explicit UT fields, then NTFS, then legacy Unix timestamps.
  return { ...unix, ...ntfs, ...result };
}

/** Fields were structurally validated by extras before reaching this filter. */
function withoutUnicodeExtras(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fields: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const identifier = view.getUint16(offset, true);
    const next = offset + 4 + view.getUint16(offset + 2, true);
    if (identifier !== 0x7075 && identifier !== 0x6375) fields.push(bytes.subarray(offset, next));
    offset = next;
  }
  return concatBytes(fields);
}

function nameFrom(rawName: Uint8Array, flags: number, metadata: ExtraMetadata, limits: ArchiveLimits, versionMadeBy: number, unicode?: ZipReadProfile["unicode"]): string {
  number(rawName.length, Math.min(limits.maxPathBytes, 65535), "raw path byte");
  let raw: string;
  let utf8 = true;
  if (flags & 0x800 && unicode !== "ignore") raw = text(rawName);
  else if ([0, 6, 11].includes(versionMadeBy >>> 8)) {
    // FAT, HPFS and NTFS use the DOS code page unless Unicode is explicit.
    raw = zipLegacyName(rawName); utf8 = false;
  } else {
    // macOS zip writes UTF-8 names without bit 11; retain CP437 for invalid UTF-8.
    try { raw = text(rawName); }
    catch { raw = zipLegacyName(rawName); utf8 = false; }
  }
  pathBytes(raw, limits);
  if (flags & 0x800 && metadata.name !== undefined && metadata.name !== raw) fail("ZIP conflicting UTF-8 and Unicode extra names");
  const name = unicode === "ignore" ? raw : metadata.name ?? raw;
  if (unicode !== "escape" || !utf8 && metadata.name === undefined) return name;
  const escaped = zipUnicodeEscape(name);
  pathBytes(escaped, limits);
  return escaped;
}

function format(method: number, flags: number, version: number): void {
  number(flags, 65535, "general purpose flags");
  if (flags & (64 | 0x2000)) fail("ZIP encryption is unsupported");
  if (method === 99) {
    if (!(flags & 1) || flags & ~0x80f || version !== 51 && version !== 63) fail("ZIP invalid AES flags or extraction version");
    return;
  }
  if (method === 14 ? flags & ~0x80b : flags & ~0x80f || method !== 6 && method !== 8 && method !== 9 && flags & 6) fail("ZIP unsupported general purpose flags");
  if (method === 14) {
    if (version !== 63) fail("ZIP unsupported LZMA extraction version");
    return;
  }
  if (method !== 0 && method !== 1 && method !== 6 && method !== 8 && method !== 9 && method !== 12) fail("ZIP unsupported compression method");
  // Info-ZIP uses 1.0 for STORE with descriptors; Android writers also label
  // DEFLATE as 1.0. Admit the known codec while still checking its flags and data.
  if (version < (method === 12 ? 46 : method === 9 ? 21 : 10) || version > 20 && version !== 21 && version !== 45 && version !== 46) fail("ZIP unsupported extraction version (including ZIP64)");
}

function dosModified(date: number, time: number): Date {
  if (!date && !time) return new Date(1980, 0, 1);
  const year = 1980 + (date >>> 9);
  const month = ((date >>> 5) & 15) - 1;
  const day = date & 31;
  const hours = time >>> 11;
  const minutes = (time >>> 5) & 63;
  const seconds = (time & 31) * 2;
  const result = new Date(Date.UTC(year, month, day, hours, minutes, seconds));
  if (result.getUTCFullYear() !== year || result.getUTCMonth() !== month || result.getUTCDate() !== day || hours > 23 || minutes > 59 || seconds > 59) fail("ZIP invalid DOS timestamp");
  return new Date(year, month, day, hours, minutes, seconds);
}

function attributeMode(versionMadeBy: number, externalAttributes: number, directory: boolean): number {
  const host = versionMadeBy >>> 8;
  const unixMode = host === 3 || host === 19 ? externalAttributes >>> 16 : 0;
  if (unixMode) return unixMode;
  const mode = directory ? 0o040755 : 0o100644;
  return externalAttributes & 1 ? mode & ~0o222 : mode;
}

function entryBounds(entry: ZipEntry, limits: ArchiveLimits, retain = false): void {
  pathBytes(entry.name, limits);
  number(entry.size, Math.min(limits.maxEntryBytes, limits.maxTotalBytes), "entry byte");
  number(entry.data.length, limits.maxArchiveBytes, "compressed byte");
  number(entry.crc32, 0xffffffff, "CRC32");
  number(entry.mode, 0xffff, "mode");
  number(entry.method, 65535, "compression method");
  number(entry.flags ?? 0x800, 65535, "general purpose flags");
  if (entry.versionNeeded !== undefined) number(entry.versionNeeded, 65535, "extraction version");
  if (entry.flags! & 0x2000) fail("ZIP masked local headers are unsupported");
  if (!retain) format(entry.method, entry.flags ?? 0x800, entry.versionNeeded === undefined ? entry.method === 14 ? 63 : entry.method === 99 ? 51 : entry.method === 12 ? 46 : entry.method === 9 ? 21 : entry.method === 8 || (entry.flags ?? 0) & 9 ? 20 : 10 : entry.versionNeeded & 0xff);
  if (entry.method === 99 && !entry.aes || entry.method !== 99 && entry.aes) fail("ZIP inconsistent AES metadata");
  if (entry.aes) {
    aesParameters(entry.aes);
    if (!retain) format(entry.aes.method, entry.flags ?? 0x801, entry.aes.method === 14 ? 63 : entry.aes.method === 12 ? 46 : entry.aes.method === 9 ? 21 : 20);
    if (entry.aes.version === 2 && entry.crc32 !== 0) fail("ZIP AE-2 CRC must be zero");
  }
  if (entry.directory !== entry.name.endsWith("/") || entry.directory && (entry.symlink || entry.size !== 0)) fail("ZIP inconsistent directory metadata");
  const type = entry.mode & 0o170000;
  const pipePayload = !entry.directory && !entry.symlink && type === 0o010000;
  if (!retain && type !== 0 && !pipePayload && type !== (entry.directory ? 0o040000 : entry.symlink ? 0o120000 : 0o100000)) fail("ZIP unsupported or conflicting file type");
  if (!Number.isFinite(entry.modified.getTime())) fail("ZIP invalid modification time");
}

async function copyBytes(source: Uint8Array, destination: Uint8Array, start: number, chunkSize: number, signal: AbortSignal): Promise<void> {
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    signal.throwIfAborted();
    destination.set(source.subarray(offset, offset + chunkSize), start + offset);
    if (offset + chunkSize < source.length) await yieldTurn(signal);
  }
}

async function openZipDirectory(input: Uint8Array | ZipReadSource, limits: ArchiveLimits, signal: AbortSignal, profile: ZipReadProfile = {}) {
  const chunkSize = admit(limits, signal);
  const buffered = input instanceof Uint8Array;
  const bytes = new ZipRanges(buffered ? { size: input.length, read: async (offset, length) => input.slice(offset, offset + length) } : input, signal, chunkSize);
  number(bytes.length, limits.maxArchiveBytes, "archive byte");
  const view = bytes;
  let end = -1;
  let displacement = 0;
  const lower = Math.max(0, bytes.length - 22 - 65535);
  let window: DataView | undefined;
  let startOffset = 0;
  await yieldTurn(signal);
  for (let offset = bytes.length - 22; offset >= lower; offset--) {
    if ((bytes.length - offset) % 4096 === 0) signal.throwIfAborted();
    if (!window || offset < startOffset) {
      const field = await view.view(offset, 4);
      // ZipRanges owns an exact-size buffer for each metadata window.
      startOffset = offset - field.byteOffset;
      window = new DataView(field.buffer);
    }
    else signal.throwIfAborted();
    if (window.getUint32(offset - startOffset, true) !== 0x06054b50) continue;
    // Candidate checks can displace the cached window.
    window = undefined;
    if (offset + 22 + (await view.getUint16(offset + 20, true)) === bytes.length) {
      const size = (await view.getUint32(offset + 12, true));
      const start = (await view.getUint32(offset + 16, true));
      const zip64 = size === 0xffffffff || start === 0xffffffff || offset >= 20 && (await view.getUint32(offset - 20, true)) === 0x07064b50;
      let candidateDisplacement = 0;
      if (!zip64 && !profile.disks && start + size !== offset) {
        if (!profile.prefix || start + size > offset || offset - size < 0 || size && (await view.getUint32(offset - size, true)) !== 0x02014b50) continue;
        candidateDisplacement = offset - size - start;
      }
      if (zip64 && profile.prefix && !profile.disks && offset >= 76 && (await view.getUint32(offset - 20, true)) === 0x07064b50) {
        const declared = (await view.getBigUint64(offset - 12, true));
        if (declared > BigInt(Number.MAX_SAFE_INTEGER)) fail("ZIP64 unsafe numeric field");
        if (Number(declared) + 12 > offset - 20 || (await view.getUint32(Number(declared), true)) !== 0x06064b50) {
          let found = -1;
          const low = Math.max(0, offset - 76 - limits.maxPaxBytes);
          for (let wide = offset - 76; wide >= low; wide--) {
            if (offset - 76 - wide > limits.maxPatternSteps) fail("ZIP SFX scan work limit exceeded");
            if ((offset - wide) % 4096 === 0) await yieldTurn(signal);
            if ((await view.getUint32(wide, true)) !== 0x06064b50 || (await view.getBigUint64(wide + 4, true)) !== BigInt(offset - 32 - wide)) continue;
            if (found !== -1) fail("ZIP64 ambiguous SFX end records");
            found = wide;
          }
          if (found < Number(declared)) continue;
          candidateDisplacement = found - Number(declared);
        }
      }
      if (end !== -1) fail("ZIP ambiguous end records");
      end = offset;
      displacement = candidateDisplacement;
    }
  }
  if (end === -1) fail("ZIP truncated or missing end of central directory");
  const { members, centralStart, centralEnd, centralDisk, diskMembers, disk: finalDisk, zip64Disk, zip64DiskMembers } = await zip64RangeDirectory({ byteLength: bytes.length, getUint16: view.getUint16.bind(view), getUint32: view.getUint32.bind(view), getBigUint64: view.getBigUint64.bind(view) }, end, limits, profile.disks, displacement);
  number(bytes.length - end - 22, limits.maxTextBytes, "archive comment");
  const readEntry = async (offset: number, validated = false) => {
    if (offset + 46 > centralEnd || (view.cachedUint32(offset) ?? await view.getUint32(offset, true)) !== 0x02014b50) fail("ZIP truncated or invalid central header");
    const versionMadeBy = (view.cachedUint16(offset + 4) ?? await view.getUint16(offset + 4, true));
    // Some Unix writers also put the host identifier in the extraction-version
    // field. The ZIP specification version is its low byte, as in version-made-by.
    const versionNeeded = view.cachedUint16(offset + 6) ?? await view.getUint16(offset + 6, true);
    const version = versionNeeded & 0xff;
    const flags = (view.cachedUint16(offset + 8) ?? await view.getUint16(offset + 8, true));
    const method = (view.cachedUint16(offset + 10) ?? await view.getUint16(offset + 10, true));
    if (!profile.retain) format(method, flags, version);
    const dosTime = (view.cachedUint16(offset + 12) ?? await view.getUint16(offset + 12, true));
    const dosDate = (view.cachedUint16(offset + 14) ?? await view.getUint16(offset + 14, true));
    const checksum = (view.cachedUint32(offset + 16) ?? await view.getUint32(offset + 16, true));
    let compressedSize = (view.cachedUint32(offset + 20) ?? await view.getUint32(offset + 20, true));
    let size = (view.cachedUint32(offset + 24) ?? await view.getUint32(offset + 24, true));
    const nameLength = (view.cachedUint16(offset + 28) ?? await view.getUint16(offset + 28, true));
    const extraLength = (view.cachedUint16(offset + 30) ?? await view.getUint16(offset + 30, true));
    const commentLength = (view.cachedUint16(offset + 32) ?? await view.getUint16(offset + 32, true));
    const internalAttributes = (view.cachedUint16(offset + 36) ?? await view.getUint16(offset + 36, true));
    if (!profile.retain && internalAttributes & ~1) fail("ZIP unsupported internal attributes");
    const externalAttributes = (view.cachedUint32(offset + 38) ?? await view.getUint32(offset + 38, true));
    let local = (view.cachedUint32(offset + 42) ?? await view.getUint32(offset + 42, true));
    const disk = (view.cachedUint16(offset + 34) ?? await view.getUint16(offset + 34, true));
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > centralEnd) fail("ZIP truncated central metadata");
    zipDiskRecord(profile.disks, offset, next);
    number(commentLength, limits.maxTextBytes, "entry comment");
    const centralBytes = await bytes.metadata(offset + 46, next);
    const rawName = centralBytes.subarray(0, nameLength);
    const centralExtra = centralBytes.subarray(nameLength, nameLength + extraLength);
    const comment = centralBytes.subarray(nameLength + extraLength);
    if (flags & 0x800) text(comment);
    const centralMetadata = extras(centralExtra, rawName, comment, true, limits, profile.unicode === "ignore" || profile.unicode === "local", profile.onUnicodeMismatch, profile.retain);
    if (Boolean(centralMetadata.aes) !== (method === 99)) fail("ZIP inconsistent AES method and extra field");
    const aes = centralMetadata.aes;
    if (aes?.version === 2 && checksum !== 0) fail("ZIP AE-2 CRC must be zero");
    if (version < 45 && (size === 0xffffffff || compressedSize === 0xffffffff || local === 0xffffffff || disk === 65535)) fail("ZIP64 unsupported member extraction version");
    const resolved = zip64Fields(centralMetadata.zip64, [size, compressedSize, local, disk === 65535 ? 0xffffffff : disk]);
    [size, compressedSize, local] = resolved as [number, number, number, number];
    local = zipDiskOffset(profile.disks, resolved[3]!, local);
    local += displacement;
    number(size, limits.maxEntryBytes, "entry byte");
    number(compressedSize, limits.maxArchiveBytes, "compressed entry byte");
    if (!(flags & 64) && flags & 1 && compressedSize < (aes ? aesParameters(aes).saltBytes + 12 : 12)) fail("ZIP truncated encryption header");
    if (aes?.method === 0 && compressedSize !== size + aesParameters(aes).saltBytes + 12) fail("ZIP AES stored size mismatch");
    if (!(flags & 64) && method === 0 && compressedSize !== size + (flags & 1 ? 12 : 0)) fail("ZIP stored size mismatch");
    const name = nameFrom(rawName, flags, centralMetadata, limits, versionMadeBy, profile.unicode);
    if (local + 30 > centralStart || (view.cachedUint32(local) ?? await view.getUint32(local, true)) !== 0x04034b50) fail("ZIP invalid local header span");
    if (((view.cachedUint16(local + 4) ?? await view.getUint16(local + 4, true)) & 0xff) !== version || (view.cachedUint16(local + 6) ?? await view.getUint16(local + 6, true)) !== flags || (view.cachedUint16(local + 8) ?? await view.getUint16(local + 8, true)) !== method || (view.cachedUint16(local + 10) ?? await view.getUint16(local + 10, true)) !== dosTime || (view.cachedUint16(local + 12) ?? await view.getUint16(local + 12, true)) !== dosDate) fail("ZIP central/local metadata mismatch");
    const localNameLength = (view.cachedUint16(local + 26) ?? await view.getUint16(local + 26, true));
    const localExtraLength = (view.cachedUint16(local + 28) ?? await view.getUint16(local + 28, true));
    const payloadStart = local + 30 + localNameLength + localExtraLength;
    zipDiskRecord(profile.disks, local, payloadStart);
    let payloadEnd = payloadStart + compressedSize;
    if (payloadEnd > centralStart) fail("ZIP truncated or overlapping local payload");
    // Keep a retained read per entry so cached metadata cannot hide archive changes.
    const localBytes = await bytes.subarray(local + 30, payloadStart);
    const localName = localBytes.subarray(0, localNameLength);
    if (!equal(rawName, localName)) fail("ZIP central/local filename mismatch");
    const localExtra = localBytes.subarray(localNameLength);
    const localMetadata = extras(localExtra, localName, comment, false, limits, profile.unicode === "ignore" || profile.unicode === "local", undefined, profile.retain);
    if (aes ? !localMetadata.aes || aes.version !== localMetadata.aes.version || aes.strength !== localMetadata.aes.strength || aes.method !== localMetadata.aes.method : localMetadata.aes !== undefined) fail("ZIP central/local AES metadata mismatch");
    const localEffective = nameFrom(localName, flags, localMetadata, limits, versionMadeBy, profile.unicode);
    if (localMetadata.name !== undefined && localEffective !== name) fail("ZIP central/local Unicode name mismatch");
    const timestampResolution = Math.max(centralMetadata.timestampResolution ?? 1, localMetadata.timestampResolution ?? 1);
    if (centralMetadata.modified !== undefined && localMetadata.modified !== undefined
      && Math.floor(centralMetadata.modified / timestampResolution) !== Math.floor(localMetadata.modified / timestampResolution)) fail("ZIP central/local timestamp mismatch");
    const rawLocalSize = (view.cachedUint32(local + 22) ?? await view.getUint32(local + 22, true));
    const rawLocalCompressed = (view.cachedUint32(local + 18) ?? await view.getUint32(local + 18, true));
    if (version < 45 && (rawLocalSize === 0xffffffff || rawLocalCompressed === 0xffffffff)) fail("ZIP64 unsupported member extraction version");
    const [localSize, localCompressed] = zip64Fields(localMetadata.zip64, [rawLocalSize, rawLocalCompressed]);
    for (const [actual, expected] of [[(view.cachedUint32(local + 14) ?? await view.getUint32(local + 14, true)), checksum], [localCompressed, compressedSize], [localSize, size]]) {
      if (actual !== expected && (!(flags & 8) || actual !== 0)) fail("ZIP central/local size or CRC mismatch");
    }
    if (flags & 8) {
      const matches: number[] = [];
      for (const signed of [false, true]) {
        const descriptor = payloadEnd + (signed ? 4 : 0);
        // Streaming writers may leave both local sizes zero and declare ZIP64
        // only in the central extra field (APPNOTE 4.3.9.2).
        const wide = localMetadata.zip64 !== undefined || centralMetadata.zip64 !== undefined;
        const length = wide ? 20 : 12;
        if (descriptor + length > centralStart || signed && (view.cachedUint32(payloadEnd) ?? await view.getUint32(payloadEnd, true)) !== 0x08074b50 || (view.cachedUint32(descriptor) ?? await view.getUint32(descriptor, true)) !== checksum) continue;
        const compressed = wide ? (await view.getBigUint64(descriptor + 4, true)) : BigInt((view.cachedUint32(descriptor + 4) ?? await view.getUint32(descriptor + 4, true)));
        const expanded = wide ? (await view.getBigUint64(descriptor + 12, true)) : BigInt((view.cachedUint32(descriptor + 8) ?? await view.getUint32(descriptor + 8, true)));
        if (compressed === BigInt(compressedSize) && expanded === BigInt(size)) matches.push(descriptor + length);
      }
      if (matches.length !== 1) fail("ZIP truncated, ambiguous or mismatched data descriptor");
      zipDiskRecord(profile.disks, payloadEnd, matches[0]!);
      payloadEnd = matches[0]!;
    }
    const directory = name.endsWith("/");
    if (Boolean(externalAttributes & 16) && !directory) fail("ZIP conflicting directory attributes");
    const mode = attributeMode(versionMadeBy, externalAttributes, directory);
    const symlink = (mode & 0o170000) === 0o120000;
    const modified = dosModified(dosDate, dosTime);
    const timestamp = centralMetadata.modified ?? localMetadata.modified;
    if (timestamp !== undefined) modified.setTime(timestamp);
    const entry: ZipEntry = { name, data: buffered ? (await bytes.subarray(payloadStart, payloadStart + compressedSize)) : new Uint8Array(), ...(buffered ? {} : { compressedSize, compressedOffset: payloadStart, compressedSource: () => bytes.stream(payloadStart, compressedSize) }), size, method, crc32: checksum, modified, mode, directory, symlink, rawName, localName, comment, localExtra: profile.unicode === "local" ? withoutUnicodeExtras(localExtra) : localExtra, centralExtra: profile.unicode === "local" ? withoutUnicodeExtras(centralExtra) : centralExtra, flags, versionMadeBy, internalAttributes, externalAttributes, dosTime, dosDate };
    if (localMetadata.uid !== undefined) entry.uid = localMetadata.uid;
    if (localMetadata.gid !== undefined) entry.gid = localMetadata.gid;
    if (aes) entry.aes = aes;
    entry.extendedTimestamp = timestamp !== undefined;
    const accessed = localMetadata.accessed ?? centralMetadata.accessed;
    if (accessed !== undefined) entry.accessed = new Date(accessed);
    if (profile.retain) entry.versionNeeded = versionNeeded;
    entryBounds(entry, limits, profile.retain);
    if ((profile.grow || !buffered) && (centralMetadata.zip64 || localMetadata.zip64)) entry.zip64 = true;
    if (profile.grow && profile.unicode !== "local") {
      entry.growStart = local; entry.growLength = payloadEnd - local;
      entry.growVersion = version;
      if (validated && !buffered) zipGrowRecords.set(entry, { length: payloadEnd - local, version, source: () => bytes.stream(local, payloadEnd - local) });
    }
    return { entry, next, central: offset, start: local, end: payloadEnd };
  };
  const endRecord: ZipEndRecord = {
    offset: centralEnd,
    expectedOffset: centralEnd - displacement,
    disk: finalDisk,
    diskEntries: diskMembers,
    centralDisk,
    centralSize: centralEnd - centralStart,
    centralOffset: centralStart - displacement - (profile.disks?.starts[centralDisk] ?? 0),
  };
  return { bytes, chunkSize, members, centralStart, centralEnd, end, diskMembers, finalDisk, zip64Disk, zip64DiskMembers, endRecord, readEntry };
}

export type ZipReadProfile = Readonly<{
  /** Validate member structure for metadata inspection or byte-preserving updates without requiring a decoder. */
  retain?: boolean;
  unicode?: "escape" | "ignore" | "local";
  /** Notify once per central entry whose Unicode path checksum is stale. */
  onUnicodeMismatch?: (name: string) => void;
  grow?: boolean;
  prefix?: boolean;
  disks?: ZipDisks;
  /** Accept unused local records and gaps, as Python wheel readers do; referenced spans still cannot overlap. */
  allowUnreferencedData?: boolean;
}>;
type ZipDirectory = Awaited<ReturnType<typeof openZipDirectory>>;

async function* scanZipDirectory(reader: ZipDirectory, limits: ArchiveLimits, signal: AbortSignal, profile: ZipReadProfile) {
  let offset = reader.centralStart, total = 0, finalMembers = 0, wideDiskMembers = 0;
  for (let index = 0; index < reader.members; index++) {
    if (index > 0 && (index & 63) === 0) await yieldTurn(signal);
    else signal.throwIfAborted();
    if (!profile.disks || offset >= profile.disks.starts[reader.finalDisk]!) finalMembers++;
    if (reader.zip64Disk >= 0 && (!profile.disks || offset >= profile.disks.starts[reader.zip64Disk]! && offset < profile.disks.starts[reader.zip64Disk]! + profile.disks.lengths[reader.zip64Disk]!)) wideDiskMembers++;
    const record = await reader.readEntry(offset);
    total += record.entry.size;
    number(total, limits.maxTotalBytes, "total byte");
    yield record;
    offset = record.next;
  }
  if (offset !== reader.centralEnd) fail("ZIP central directory size or member count mismatch");
  if (reader.diskMembers !== 65535 && reader.diskMembers !== finalMembers) fail("ZIP inconsistent per-disk member count");
  if (reader.zip64DiskMembers >= 0 && reader.zip64DiskMembers !== wideDiskMembers) fail("ZIP64 inconsistent per-disk member count");
  if (profile.disks && await reader.bytes.getUint32(0, true) !== 0x08074b50) fail("ZIP missing split signature");
}

/** Explicit buffered compatibility API. Commands use readZipIndexedArchive instead. */
export async function readZipArchive(input: Uint8Array | ZipReadSource, limits: ArchiveLimits, signal: AbortSignal, profile: ZipReadProfile = {}): Promise<ZipArchive> {
  const reader = await openZipDirectory(input, limits, signal, profile);
  const entries: ZipEntry[] = [], spans: ZipSpanRecord[] = [];
  for await (const record of scanZipDirectory(reader, limits, signal, profile)) {
    entries.push(record.entry); spans.push({ central: record.central, start: record.start, end: record.end });
  }
  spans.sort((a, b) => a.start - b.start);
  const prefix = profile.disks ? 4 : profile.prefix ? spans[0]?.start ?? reader.centralStart : 0;
  let covered = prefix;
  for (const span of spans) {
    if (span.start < covered || !profile.allowUnreferencedData && span.start !== covered) fail("ZIP overlapping spans, gaps or self-extracting prefix are unsupported");
    covered = span.end;
  }
  if (!profile.allowUnreferencedData && covered !== reader.centralStart) fail("ZIP unreferenced local data is unsupported");
  if (profile.grow) for (const entry of entries) {
    const start = entry.growStart!, length = entry.growLength!;
    zipGrowRecords.set(entry, input instanceof Uint8Array
      ? await reader.bytes.subarray(start, start + length)
      : { length, version: entry.growVersion!, source: () => reader.bytes.stream(start, length) });
  }
  return { entries, endRecord: reader.endRecord, comment: await reader.bytes.subarray(reader.end + 22), ...(profile.prefix ? input instanceof Uint8Array
    ? { prefix: await reader.bytes.subarray(0, prefix) }
    : { prefixSize: prefix, prefixSource: () => reader.bytes.stream(0, prefix) } : {}) };
}

export interface ZipEntryCollection extends AsyncIterable<ZipEntry> {
  readonly length: number;
  get(index: number): Promise<ZipEntry>;
}
export interface ZipIndexedArchive {
  readonly endRecord?: ZipEndRecord;
  onEntry?: (index: number, entry: ZipEntry) => Promise<void> | void;
  onRetention?: ZipArchive["onRetention"];
  readonly entries: ZipEntryCollection;
  readonly comment: Uint8Array;
  readonly prefixSize?: number;
  readonly prefixSource?: () => ByteSource;
  close(): Promise<void>;
}

/** Validate every member with fixed working memory, retaining only an on-storage offset index. */
export async function readZipIndexedArchive(input: ZipReadSource, limits: ArchiveLimits, signal: AbortSignal, createSpool: ZipMetadataFactory, profile: ZipReadProfile = {}): Promise<ZipIndexedArchive> {
  const reader = await openZipDirectory(input, limits, signal, profile);
  const spool = await createSpool();
  let closed: Promise<void> | undefined;
  const close = () => closed ??= Promise.resolve().then(() => spool.close());
  try {
    for await (const record of scanZipDirectory(reader, limits, signal, profile)) await spool.append(encodeZipSpan(record));
    const index = await spool.finish();
    const prefix = await validateZipSpans(index, reader.members, createSpool, signal, reader.chunkSize, profile.disks ? 4 : profile.prefix ? undefined : 0, reader.centralStart, profile.allowUnreferencedData);
    const entries: ZipEntryCollection = {
      length: reader.members,
      async get(position) {
        if (closed) fail("ZIP metadata index is closed");
        number(position, reader.members - 1, "metadata index");
        const record = await readZipSpan(index, position, signal);
        return (await reader.readEntry(record.central, true)).entry;
      },
      async *[Symbol.asyncIterator]() {
        for (let position = 0; position < reader.members; position++) yield await this.get(position);
      },
    };
    return { entries, endRecord: reader.endRecord, comment: await reader.bytes.subarray(reader.end + 22), ...(profile.prefix ? { prefixSize: prefix, prefixSource: () => reader.bytes.stream(0, prefix) } : {}), close };
  } catch (error) {
    await close(); throw error;
  }
}

export async function* decodeZipEntry(entry: ZipEntry, limits: ArchiveLimits, signal: AbortSignal, password?: Uint8Array, stage?: (source: ByteSource) => ByteSource): ByteSource {
  if (!entry.aes) {
    const decoded = decodeZipContent(entry, limits, signal, password);
    yield* stage && entry.flags! & 1 ? stage(decoded) : decoded;
    return;
  }
  admit(limits, signal);
  entryBounds(entry, limits);
  if (password === undefined) fail("ZIP password required");
  if (stage) {
    const wire = entry.compressedSource ? entry.compressedSource() : (async function* () { yield entry.data; })();
    yield* stage(decodeZipContent(entry, limits, signal, password, decryptAesToStaging(wire, entry.compressedSize ?? entry.data.length, password, entry.aes, signal)));
    return;
  }
  // Budget ciphertext's authentication copy, compressed plaintext and verified
  // decompressed output together. The archive input is separately bounded.
  const wireSize = entry.compressedSource ? entry.compressedSize! : entry.data.length;
  number(wireSize, limits.maxArchiveBytes, "compressed byte");
  const available = limits.maxBufferedFileBytes - wireSize * 2;
  if (available < entry.size * 2) fail("ZIP AES authenticated staging limit exceeded");
  const wire = entry.compressedSource ? await collectBytes(entry.compressedSource(), { maxBytes: wireSize, signal }) : entry.data;
  if (wire.length !== wireSize) fail("ZIP truncated AES payload");
  const plaintext = await decryptAesPayload(wire, password, entry.aes, available, signal);
  let verified: Uint8Array | undefined;
  try {
    verified = await collectBytes(decodeZipContent(entry, limits, signal, password, plaintext), { ...(Number.isFinite(Math.floor((available - plaintext.length) / 2)) ? { maxBytes: Math.floor((available - plaintext.length) / 2) } : {}), signal });
    yield* wireChunks(verified, Math.min(limits.chunkSize, 65536), signal);
  } finally { plaintext.fill(0); verified?.fill(0); }
}

async function* decodeZipContent(entry: ZipEntry, limits: ArchiveLimits, signal: AbortSignal, password?: Uint8Array, authenticated?: Uint8Array | ByteSource): ByteSource {
  const chunkSize = admit(limits, signal);
  entryBounds(entry, limits);
  if (entry.flags! & 1 && password === undefined) fail("ZIP password required");
  const input = (async function* () { if (authenticated instanceof Uint8Array) yield authenticated; else if (authenticated) yield* authenticated; else if (entry.compressedSource) yield* entry.compressedSource(); else yield entry.data; })();
  const decrypted = authenticated === undefined && entry.flags! & 1 ? decryptZipPayload(input, password!, entry.flags! & 8 ? (entry.dosTime ?? 0) >>> 8 : entry.crc32 >>> 24, signal) : input;
  const reader = new CodecReader(decrypted, signal);
  let length = 0;
  let checksum = 0;
  const method = entry.aes?.method ?? entry.method;
  const source = method === 1 || method === 6 || method === 9 ? zipLegacy(reader, method, entry.flags ?? 0, entry.size, limits, signal) : method === 14 ? zipLzma(reader, signal, { decode: true, level: 1, eos: Boolean(entry.flags! & 2), size: entry.size }) : method === 12 ? boundedCodec(reader, { format: "bzip2", decompress: true, level: 9, singleMember: true }, signal) : method === 8 ? codec(reader, { mode: "inflate-raw", chunkSize }, signal) : (async function* () {
    for (;;) {
      const chunk = await reader.chunk();
      if (chunk === undefined) break;
      yield new Uint8Array(chunk);
      await yieldTurn(signal);
    }
  })();
  try {
    for await (const chunk of source) {
      signal.throwIfAborted();
      length += chunk.length;
      number(length, Math.min(limits.maxEntryBytes, limits.maxTotalBytes, method === 14 ? entry.size : Number.MAX_SAFE_INTEGER), "decoded byte");
      checksum = crc32(chunk, checksum);
      yield chunk;
    }
    if (method !== 0 && await reader.chunk() !== undefined) fail("ZIP trailing compressed data");
    if (length !== entry.size) fail("ZIP uncompressed size mismatch");
    if (entry.aes?.version !== 2 && checksum !== entry.crc32) fail("ZIP CRC32 mismatch");
  } finally { await reader.close(); }
}

export async function makeZipEntry(name: string, bytes: Uint8Array, attributes: Pick<ZipEntry, "modified" | "accessed" | "uid" | "gid" | "mode" | "directory" | "symlink">, limits: ArchiveLimits, signal: AbortSignal, level = 6, forceCompression = false, method: "deflate" | "bzip2" | "lzma" = "deflate"): Promise<ZipEntry> {
  const chunkSize = admit(limits, signal);
  const entry: ZipEntry = { name, data: bytes, size: bytes.length, method: 0, crc32: 0, ...attributes, modified: new Date(attributes.modified.getTime()) };
  entryBounds(entry, limits);
  let textual = false;
  let binary = false;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    if (!binary && level !== 0 && !entry.directory && !entry.symlink) {
      for (let index = offset; index < Math.min(bytes.length, offset + chunkSize); index++) {
        const byte = bytes[index]!;
        if (byte <= 6 || byte >= 14 && byte <= 25 || byte >= 28 && byte <= 31) { binary = true; break; }
        else if (byte === 9 || byte === 10 || byte === 13 || byte >= 32) textual = true;
      }
    }
    entry.crc32 = crc32(bytes.subarray(offset, offset + chunkSize), entry.crc32);
    if (offset + chunkSize < bytes.length) await yieldTurn(signal);
    else signal.throwIfAborted();
  }
  if (level !== 0 && !entry.directory && !entry.symlink) entry.internalAttributes = !binary && textual ? 1 : 0;
  const reader = new CodecReader((async function* () { yield bytes; })(), signal);
  try {
    if (level !== 0 && (bytes.length || forceCompression) && !entry.directory && !entry.symlink) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      const source = method === "lzma" ? zipLzma(reader, signal, { decode: false, level, eos: true, size: bytes.length }) : method === "bzip2" ? boundedCodec(reader, { format: "bzip2", decompress: false, level }, signal) : codec(reader, { mode: "deflate-raw", chunkSize, level }, signal);
      for await (const chunk of source) {
        length += chunk.length;
        if (length > limits.maxArchiveBytes) fail("ZIP compressed byte limit exceeded");
        if (!forceCompression && length >= bytes.length) break;
        chunks.push(new Uint8Array(chunk));
      }
      if (forceCompression || length < bytes.length) {
        entry.data = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          entry.data.set(chunk, offset);
          offset += chunk.length;
          if (offset < length) await yieldTurn(signal);
          else signal.throwIfAborted();
        }
        entry.method = method === "lzma" ? 14 : method === "bzip2" ? 12 : 8;
        if (entry.method === 14) entry.flags = 0x802;
        return entry;
      }
    }
    entry.data = new Uint8Array(bytes.length);
    await copyBytes(bytes, entry.data, 0, chunkSize, signal);
    return entry;
  } finally { await reader.close(); }
}

function timestampExtra(modified: Date, accessed?: Date): Uint8Array {
  const seconds = Math.floor(modified.getTime() / 1000);
  if (seconds < -0x80000000 || seconds > 0x7fffffff) return new Uint8Array();
  const accessSeconds = accessed === undefined ? NaN : Math.floor(accessed.getTime() / 1000);
  const hasAccess = accessSeconds >= -0x80000000 && accessSeconds <= 0x7fffffff;
  const bytes = new Uint8Array(hasAccess ? 13 : 9);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x5455, true);
  view.setUint16(2, bytes.length - 4, true);
  bytes[4] = hasAccess ? 3 : 1;
  view.setInt32(5, seconds, true);
  if (hasAccess) view.setInt32(9, accessSeconds, true);
  return bytes;
}

function defaultExtras(entry: ZipEntry, central = false): Uint8Array {
  const timestamp = timestampExtra(entry.modified, central ? undefined : entry.accessed);
  const { uid, gid } = entry;
  if (uid === undefined || gid === undefined || !Number.isInteger(uid) || !Number.isInteger(gid)
    || uid < 0 || gid < 0 || uid > 0xffffffff || gid > 0xffffffff) return timestamp;
  const owner = new Uint8Array(15);
  const view = new DataView(owner.buffer);
  view.setUint16(0, 0x7875, true);
  view.setUint16(2, 11, true);
  owner[4] = 1;
  owner[5] = 4;
  view.setUint32(6, uid, true);
  owner[10] = 4;
  view.setUint32(11, gid, true);
  return concatBytes([timestamp, owner]);
}

export function updateZipExtras(entry: ZipEntry, previous: ZipEntry | undefined, mode: "strip" | "all", limits: ArchiveLimits): ZipEntry {
  const retained: Uint8Array[] = [];
  for (const [original, central] of [[previous?.localExtra, false], [previous?.centralExtra, true]] as const) {
    let metadataEntry = entry;
    const fields: Uint8Array[] = [];
    let length = 0;
    if (mode === "all" && original) {
      const metadata = extras(original, previous!.rawName ?? pathBytes(previous!.name, limits), previous!.comment ?? new Uint8Array(), central, limits);
      const view = new DataView(original.buffer, original.byteOffset, original.byteLength);
      for (let offset = 0; offset < original.length;) {
        const identifier = view.getUint16(offset, true);
        const next = offset + 4 + view.getUint16(offset + 2, true);
        // Sizes, timestamps, ownership and Unicode names/comments are rebuilt for the new entry.
        if (identifier !== 1 && identifier !== 0x9901 && identifier !== 0x5455 && identifier !== 0x7875 && identifier !== 0x7075 && identifier !== 0x6375) {
          let field = original.subarray(offset, next);
          if (identifier === 0x000d || identifier === 0x5855) {
            const modified = Math.floor(entry.modified.getTime() / 1000);
            const accessed = entry.accessed === undefined ? NaN : Math.floor(entry.accessed.getTime() / 1000);
            if (modified >= -0x80000000 && modified <= 0x7fffffff && accessed >= -0x80000000 && accessed <= 0x7fffffff) {
              field = new Uint8Array(field);
              const unix = new DataView(field.buffer);
              unix.setInt32(4, accessed, true);
              unix.setInt32(8, modified, true);
            } else {
              // Legacy fields require both times. Preserve their resolved owners
              // in the rebuilt ownership field when the replacement has none.
              if ((entry.uid === undefined || entry.gid === undefined) && metadata.uid !== undefined && metadata.gid !== undefined) {
                metadataEntry = { ...entry, uid: metadata.uid, gid: metadata.gid };
              }
              offset = next;
              continue;
            }
          }
          if (identifier === 0x000a) {
            field = new Uint8Array(field);
            const ntfs = new DataView(field.buffer);
            for (let cursor = 8; cursor < field.length; cursor += 4 + ntfs.getUint16(cursor + 2, true)) {
              if (ntfs.getUint16(cursor, true) !== 1) continue;
              // Refresh mtime/atime, retaining creation time and unrelated attributes.
              // A zero FILETIME marks an unspecified access time.
              for (const [index, date] of [entry.modified, entry.accessed].entries()) {
                const value = date === undefined ? 0n : (BigInt(date.getTime()) + 11644473600000n) * 10000n;
                if (value < 0n || value > 0xffffffffffffffffn) fail("ZIP unrepresentable NTFS timestamp");
                ntfs.setBigUint64(cursor + 4 + index * 8, value, true);
              }
            }
          }
          fields.push(field);
          length += next - offset;
        }
        offset = next;
      }
    }
    const fresh = mode === "strip" ? new Uint8Array() : defaultExtras(metadataEntry, central);
    length += fresh.length;
    number(length, Math.min(limits.maxPaxBytes, 65535), "extra field");
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const field of fields) { bytes.set(field, offset); offset += field.length; }
    bytes.set(fresh, offset);
    retained.push(bytes);
  }
  return { ...entry, localExtra: retained[0]!, centralExtra: retained[1]! };
}

export function setZipEntryComment(entry: ZipEntry, comment: Uint8Array, limits: ArchiveLimits): ZipEntry {
  number(comment.length, Math.min(limits.maxTextBytes, 65535), "entry comment");
  let flags = entry.flags ?? 0x800;
  if (flags & 0x800) {
    try { new TextDecoder("utf-8", { fatal: true }).decode(comment); }
    catch { flags &= ~0x800; }
  }
  const rawName = entry.rawName ?? pathBytes(entry.name, limits);
  const needUnicodePath = !(flags & 0x800) && zipLegacyName(rawName) !== entry.name;
  const metadata: Uint8Array[] = [];
  for (const [original, central] of [[entry.localExtra ?? defaultExtras(entry), false], [entry.centralExtra ?? defaultExtras(entry, true), true]] as const) {
    extras(original, rawName, entry.comment ?? new Uint8Array(), central, limits, false, undefined, entry.versionNeeded !== undefined);
    const fields: Uint8Array[] = [];
    const view = new DataView(original.buffer, original.byteOffset, original.byteLength);
    for (let offset = 0; offset < original.length;) {
      const identifier = view.getUint16(offset, true);
      const next = offset + 4 + view.getUint16(offset + 2, true);
      // A changed comment invalidates the old Unicode-comment CRC. Rebuild the
      // Unicode path when it is required after clearing the UTF-8 flag.
      if (identifier !== 0x6375 && !(needUnicodePath && identifier === 0x7075)) fields.push(original.subarray(offset, next));
      offset = next;
    }
    if (needUnicodePath) {
      const name = pathBytes(entry.name, limits);
      const field = new Uint8Array(9 + name.length);
      const header = new DataView(field.buffer);
      header.setUint16(0, 0x7075, true);
      header.setUint16(2, 5 + name.length, true);
      field[4] = 1;
      header.setUint32(5, crc32(rawName), true);
      field.set(name, 9);
      fields.push(field);
    }
    const rebuilt = concatBytes(fields);
    number(rebuilt.length, Math.min(limits.maxPaxBytes, 65535), "extra field");
    metadata.push(rebuilt);
  }
  return { ...entry, comment: new Uint8Array(comment), flags, localExtra: metadata[0]!, centralExtra: metadata[1]! };
}

interface EncodedEntry {
  entry: Pick<ZipEntry, "size" | "crc32" | "method" | "mode" | "directory" | "symlink" | "zip64" | "versionMadeBy" | "versionNeeded" | "internalAttributes" | "externalAttributes">; rawName: Uint8Array; localExtra: Uint8Array; centralExtra: Uint8Array;
  comment: Uint8Array; wide: boolean; flags: number; date: number; time: number; offset: number; compressedSize: number; growVersion?: number;
}


function writerMetadataSize(item: EncodedEntry): number {
  return 76 + 2 * item.rawName.length + item.localExtra.length + item.centralExtra.length + item.comment.length;
}

/** Sequential metadata logs keep only the current member in codec memory. */
async function writerMetadata(factory?: ZipMetadataFactory): Promise<{
  append(item: EncodedEntry): Promise<void>;
  read(): AsyncIterable<EncodedEntry>;
  close(): Promise<void>;
}> {
  if (!factory) {
    const entries: EncodedEntry[] = [];
    return { async append(item) { entries.push(item); }, async *read() { yield* entries; }, async close() {} };
  }
  const spool = await factory();
  return {
    async append(item) {
      const bytes = encoder.encode(JSON.stringify(item, (_key, value: unknown) => value instanceof Uint8Array ? { zipBytes: Array.from(value) } : value));
      const header = new Uint8Array(4);
      new DataView(header.buffer).setUint32(0, bytes.length, true);
      await spool.append(header);
      for (let offset = 0; offset < bytes.length; offset += 65536) await spool.append(bytes.subarray(offset, Math.min(bytes.length, offset + 65536)));
    },
    async *read() {
      const source = await spool.finish();
      let offset = 0;
      while (offset < source.size) {
        const header = new Uint8Array(4);
        for (let copied = 0; copied < header.length;) {
          const chunk = await source.read(offset + copied, header.length - copied);
          if (!chunk.length || chunk.length > header.length - copied) fail("ZIP truncated staged metadata");
          header.set(chunk, copied); copied += chunk.length;
        }
        const size = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(0, true);
        if (size > source.size - offset - 4) fail("ZIP truncated staged metadata");
        const bytes = new Uint8Array(size);
        for (let copied = 0; copied < size;) {
          const count = Math.min(65536, size - copied);
          const chunk = await source.read(offset + 4 + copied, count);
          if (!chunk.length || chunk.length > count) fail("ZIP truncated staged metadata");
          bytes.set(chunk, copied);
          copied += chunk.length;
        }
        const item = JSON.parse(new TextDecoder().decode(bytes), (_key, value: unknown) => value && typeof value === "object" && "zipBytes" in value ? Uint8Array.from((value as { zipBytes: number[] }).zipBytes) : value) as EncodedEntry;
        yield item;
        offset += 4 + size;
      }
    },
    async close() { await spool.close(); }
  };
}
// STORE has no end marker. Forward readers need the payload length before its descriptor.
function storedPayloadSize(entry: ZipEntry): number | undefined {
  if (entry.method === 0 && !(entry.flags! & 1)) return entry.source ? entry.expectedSize : entry.size;
}

function zipCalendar(entry: ZipEntry) {
  const milliseconds = Math.ceil(Math.floor(entry.modified.getTime() / 1000) / 2) * 2000;
  if (entry.timeZone !== undefined) return new TimeZone(entry.timeZone).fields(BigInt(milliseconds) * 1000000n);
  const rounded = new Date(milliseconds);
  return { year: rounded.getFullYear(), month: rounded.getMonth() + 1, day: rounded.getDate(),
    hour: rounded.getHours(), minute: rounded.getMinutes(), second: rounded.getSeconds() };
}

export async function* streamZipArchive(archive: ZipArchive | Omit<ZipIndexedArchive, "close">, limits: ArchiveLimits, signal: AbortSignal, descriptors = false, forceZip64 = false, allowZip64 = true, metadataFactory?: ZipMetadataFactory): ByteSource {
  const chunkSize = admit(limits, signal);
  const originals = archive.entries;
  const originalAt = async (index: number): Promise<ZipEntry> => Array.isArray(originals) ? originals[index]! : await (originals as ZipIndexedArchive["entries"]).get(index);
  const normalize = (original: ZipEntry): ZipEntry => {
    if (!original.encryption || original.directory) return original;
    const encryption = original.encryption;
    const aes = encryption.aes;
    const descriptor = original.source !== undefined || descriptors || original.descriptors === true;
    const rounded = zipCalendar(original);
    const time = original.dosTime ?? ((rounded.hour << 11) | (rounded.minute << 5) | (rounded.second >>> 1));
    const entry: ZipEntry = { ...original, flags: (original.flags ?? 0x800) | 1 | (descriptor ? 8 : 0), dosTime: time };
    if (aes) {
      const extra = aesExtra(aes, original.method);
      entry.aes = { ...aes, method: original.method };
      entry.method = 99;
      if (original.method === 14) {
        entry.versionNeeded = 63;
        if (original.source) entry.flags! |= 2;
      }
      if (aes.version === 2) entry.crc32 = 0;
      entry.localExtra = concatBytes([original.localExtra ?? defaultExtras(original), extra]);
      entry.centralExtra = concatBytes([original.centralExtra ?? defaultExtras(original, true), extra]);
    }
    if (!original.source) {
      entry.data = new Uint8Array();
      entry.compressedSize = (original.compressedSize ?? original.data.length) + (aes ? aesParameters(aes).saltBytes + 12 : 12);
      entry.compressedSource = () => {
        const payload = original.compressedSource ? original.compressedSource() : wireChunks(original.data, chunkSize, signal);
        return aes ? encryptAesStream(payload, { ...encryption, aes }, limits.maxArchiveBytes, signal)
          : encryptZipPayload(payload, encryption, descriptor ? time >>> 8 : original.crc32 >>> 24, signal);
      };
      delete entry.encryption;
    }
    return entry;
  };
  const entryAt = async (index: number) => normalize(await originalAt(index));
  const count = originals.length;
  if (!Array.isArray(originals) && !metadataFactory) fail("ZIP indexed writer requires metadata backing storage");
  const compressedLength = (entry: ZipEntry) => entry.compressedSource ? entry.compressedSize! : entry.data.length;
  number(archive.entries.length, limits.maxMembers, "member");
  number(archive.comment.length, Math.min(limits.maxTextBytes, 65535), "archive comment");
  const wideProfile = (entry: ZipEntry): boolean => {
    const required = Math.max(entry.size, compressedLength(entry), entry.expectedSize ?? 0) >= 0xffffffff;
    const upper = entry.expectedSize ?? entry.maxSourceSize;
    const unknown = entry.source !== undefined && entry.zip64 !== false && allowZip64 &&
      (upper === undefined && limits.maxEntryBytes >= 0xffffffff || upper !== undefined && ((entry.aes?.method ?? entry.method) === 0 ? upper + (entry.encryption ? entry.aes ? aesParameters(entry.aes).saltBytes + 12 : 12 : 0) : upper * 2 + 65536) >= 0xffffffff && limits.maxArchiveBytes >= 0xffffffff);
    return forceZip64 || entry.zip64 === true || required || unknown;
  };
  let wideArchive = archive.entries.length >= 65535 || forceZip64;
  if (wideArchive && !allowZip64) fail("ZIP64 required but disabled");
  let length = 22 + archive.comment.length + (wideArchive ? 76 : 0);
  number(length, limits.maxArchiveBytes, "archive byte");
  let localLength = 0;
  let total = 0;
  let metadataBytes = 0;
  let work = 0;
  const encoded = await writerMetadata(metadataFactory);
  let finalized: Awaited<ReturnType<typeof writerMetadata>> | undefined;
  try {
  await yieldTurn(signal);
  for (let index = 0; index < count; index++) {
    const entry = await entryAt(index);
    if (++work > limits.maxPatternSteps) fail("ZIP archive work limit exceeded");
    if ((work & 63) === 0) await yieldTurn(signal);
    else signal.throwIfAborted();
    const retain = entry.versionNeeded !== undefined && !entry.source && !entry.encryption;
    entryBounds(entry, limits, retain);
    if (!(entry.flags! & 64) && !entry.source && entry.method === 0 && compressedLength(entry) !== entry.size + (entry.flags! & 1 ? 12 : 0)) fail("ZIP stored size mismatch");
    if (entry.source && [1, 6, 9].includes(entry.aes?.method ?? entry.method)) fail("ZIP legacy compression requires retained payloads");
    if (entry.source && (entry.data.length || entry.compressedSource || entry.directory || entry.symlink)) fail("ZIP invalid live source profile");
    if (entry.expectedSize !== undefined) number(entry.expectedSize, Math.min(limits.maxEntryBytes, limits.maxTotalBytes), "expected input byte");
    if (entry.source) number(entry.level ?? 6, 9, "compression level");
    total += entry.source ? 0 : entry.size;
    number(total, limits.maxTotalBytes, "total byte");
    const rawName = entry.rawName ?? pathBytes(entry.name, limits);
    // Retained ciphertext binds its verifier to the original descriptor flag.
    const descriptor = entry.flags! & 1 || zipGrowRecords.has(entry) ? Boolean(entry.flags! & 8) : (entry.source !== undefined || descriptors || entry.descriptors === true) && !entry.directory;
    const flags = ((entry.flags ?? (entry.method === 14 ? 0x802 : 0x800)) & ~8) | (descriptor ? 8 : 0) | (entry.encryption && !entry.directory ? 1 : 0) | (entry.source && entry.method === 14 ? 2 : 0);
    const comment = entry.comment ?? new Uint8Array();
    number(comment.length, Math.min(limits.maxTextBytes, 65535), "entry comment");
    if (flags & 0x800) text(comment);
    const originalLocalExtra = entry.localExtra ?? defaultExtras(entry);
    const originalLocalMetadata = extras(originalLocalExtra, rawName, comment, false, limits, false, undefined, retain);
    const wide = wideProfile(entry);
    if (wide && !wideArchive) { wideArchive = true; length += 76; }
    if (wide && (!allowZip64 || !forceZip64 && entry.zip64 === false)) fail("ZIP64 required but disabled");
    const member = zip64Member(entry.size, compressedLength(entry), localLength, forceZip64 || entry.zip64 === true, allowZip64 && (forceZip64 || entry.zip64 !== false), wide && descriptor);
    const originalCentralExtra = entry.centralExtra ?? defaultExtras(entry, true);
    const originalCentralMetadata = extras(originalCentralExtra, rawName, comment, true, limits, false, undefined, retain);
    const record = forceZip64 ? undefined : zipGrowRecords.get(entry);
    const storedSize = storedPayloadSize(entry);
    const localValues = descriptor && wide
      ? (entry.method === 12 || entry.method === 14) && !entry.source ? [entry.size, compressedLength(entry)] : [storedSize ?? 0, storedSize ?? 0]
      : [entry.size, compressedLength(entry)].filter(value => forceZip64 || entry.zip64 === true || value >= 0xffffffff);
    const localExtraSize = record ? originalLocalExtra.length : originalLocalExtra.length - (originalLocalMetadata.zip64 ? originalLocalMetadata.zip64.length + 4 : 0) + (localValues.length ? 4 + localValues.length * 8 : 0);
    const centralExtraSize = originalCentralExtra.length - (originalCentralMetadata.zip64 ? originalCentralMetadata.zip64.length + 4 : 0) + (member.values.length ? 4 + member.values.length * 8 : 0);
    number(localExtraSize, Math.min(limits.maxPaxBytes, 65535), "extra field");
    number(centralExtraSize, Math.min(limits.maxPaxBytes, 65535), "extra field");
    const retainedSize = record
      ? record.length + 46 + rawName.length + centralExtraSize + comment.length
      : 76 + 2 * rawName.length + localExtraSize + centralExtraSize + comment.length + compressedLength(entry) + (descriptor ? wide ? 24 : 16 : 0);
    number(length + retainedSize, limits.maxArchiveBytes, "archive byte");
    const localExtra = record ? originalLocalExtra : localValues.length ? zip64Extra(localValues, stripZip64(originalLocalExtra)) : stripZip64(originalLocalExtra);
    const centralExtra = member.values.length ? zip64Extra(member.values, stripZip64(originalCentralExtra)) : stripZip64(originalCentralExtra);
    const localMetadata = extras(localExtra, rawName, comment, false, limits, false, undefined, retain);
    const centralMetadata = extras(centralExtra, rawName, comment, true, limits, false, undefined, retain);
    if (entry.aes ? !localMetadata.aes || !centralMetadata.aes || [localMetadata.aes, centralMetadata.aes].some(aes => aes.version !== entry.aes!.version || aes.strength !== entry.aes!.strength || aes.method !== entry.aes!.method) : localMetadata.aes || centralMetadata.aes) fail("ZIP retained AES metadata mismatch");
    if (nameFrom(rawName, flags, centralMetadata, limits, entry.versionMadeBy ?? 0x314) !== entry.name || localMetadata.name !== undefined && nameFrom(rawName, flags, localMetadata, limits, entry.versionMadeBy ?? 0x314) !== entry.name || entry.localName && !equal(rawName, entry.localName)) fail("ZIP retained filename metadata mismatch");
    const timestampResolution = Math.max(centralMetadata.timestampResolution ?? 1, localMetadata.timestampResolution ?? 1);
    if (localMetadata.modified !== undefined && centralMetadata.modified !== undefined
      && Math.floor(localMetadata.modified / timestampResolution) !== Math.floor(centralMetadata.modified / timestampResolution)) fail("ZIP retained timestamp metadata mismatch");
    const rounded = zipCalendar(entry);
    const year = Math.max(1980, Math.min(2107, rounded.year));
    const date = entry.dosDate ?? (((year - 1980) << 9) | (rounded.month << 5) | rounded.day);
    const time = entry.dosTime ?? ((rounded.hour << 11) | (rounded.minute << 5) | (rounded.second >>> 1));
    number(date, 65535, "DOS date");
    number(time, 65535, "DOS time");
    const timestampMetadata = centralMetadata.modified !== undefined ? centralMetadata : localMetadata;
    const extendedTimestamp = timestampMetadata.modified;
    const resolution = timestampMetadata.timestampResolution ?? 1000;
    // DOS stores local calendar fields, so it cannot distinguish the two
    // occurrences of a repeated DST hour. UT still binds the absolute instant.
    const timestampMatches = extendedTimestamp === undefined
      ? (date >>> 9) + 1980 === rounded.year && ((date >>> 5) & 15) === rounded.month && (date & 31) === rounded.day
        && (time >>> 11) === rounded.hour && ((time >>> 5) & 63) === rounded.minute && (time & 31) * 2 === rounded.second
      : Math.floor(extendedTimestamp / resolution) === Math.floor(entry.modified.getTime() / resolution);
    if (!timestampMatches) fail("ZIP retained or unrepresentable timestamp metadata mismatch");
    for (const [value, maximum, label] of [[entry.versionMadeBy ?? 0x31e, 65535, "creator version"], [entry.internalAttributes ?? 0, 65535, "internal attributes"], [entry.externalAttributes ?? 0, 0xffffffff, "external attributes"]] as const) number(value, maximum, label);
    if (!retain && (entry.internalAttributes ?? 0) & ~1) fail("ZIP unsupported internal attributes");
    if (entry.externalAttributes !== undefined) {
      const mode = attributeMode(entry.versionMadeBy ?? 0x31e, entry.externalAttributes, entry.directory);
      if (mode !== entry.mode || Boolean(entry.externalAttributes & 16) && !entry.directory) fail("ZIP retained file attributes mismatch");
    }
    metadataBytes += 76 + 2 * rawName.length + localExtra.length + centralExtra.length + comment.length;
    number(metadataBytes, limits.maxArchiveBytes, "metadata byte");
    const localSize = record?.length ?? 30 + rawName.length + localExtra.length + compressedLength(entry) + (descriptor ? wide ? 24 : 16 : 0);
    length += localSize + 46 + rawName.length + centralExtra.length + comment.length;
    number(length, limits.maxArchiveBytes, "archive byte");
    const metadata: EncodedEntry["entry"] = {
      size: entry.size, crc32: entry.crc32, method: entry.method, mode: entry.mode,
      directory: entry.directory, symlink: entry.symlink,
      ...(entry.zip64 === undefined ? {} : { zip64: entry.zip64 }),
      ...(entry.versionNeeded === undefined ? {} : { versionNeeded: entry.versionNeeded }),
      ...(entry.versionMadeBy === undefined ? {} : { versionMadeBy: entry.versionMadeBy }),
      ...(entry.internalAttributes === undefined ? {} : { internalAttributes: entry.internalAttributes }),
      ...(entry.externalAttributes === undefined ? {} : { externalAttributes: entry.externalAttributes }),
    };
    const item: EncodedEntry = { entry: metadata, rawName, wide, flags, localExtra, centralExtra, comment, date, time, offset: localLength, compressedSize: compressedLength(entry) };
    if (record) item.growVersion = record instanceof Uint8Array ? new DataView(record.buffer, record.byteOffset, record.byteLength).getUint16(4, true) : record.version;
    await encoded.append(item);
    archive.onRetention?.({ metadataBytes: metadataFactory ? writerMetadataSize(item) : metadataBytes, payloadBytes: 0 });
    localLength += localSize;
  }
  const plannedCentralSize = length - (22 + archive.comment.length + (wideArchive ? 76 : 0)) - localLength;
  if (!wideArchive && (localLength >= 0xffffffff || plannedCentralSize >= 0xffffffff)) {
    if (!allowZip64) fail("ZIP64 required but disabled");
    number(length + 76, limits.maxArchiveBytes, "archive byte");
    length += 76;
    wideArchive = true;
  }
  const refreshCentral = (item: EncodedEntry, size: number, compressed: number, offset: number): void => {
    const member = zip64Member(size, compressed, offset, forceZip64 || item.entry.zip64 === true, allowZip64 && (forceZip64 || item.entry.zip64 !== false), item.wide && Boolean(item.flags & 8));
    const retained = stripZip64(item.centralExtra);
    const extraSize = retained.length + (member.values.length ? 4 + member.values.length * 8 : 0);
    number(extraSize, Math.min(limits.maxPaxBytes, 65535), "extra field");
    const delta = extraSize - item.centralExtra.length;
    const overhead = !wideArchive && member.wide ? 76 : 0;
    number(length + delta + overhead, limits.maxArchiveBytes, "archive byte");
    length += delta + overhead;
    metadataBytes += delta;
    wideArchive ||= member.wide;
    item.centralExtra = member.values.length ? zip64Extra(member.values, retained) : retained;
  };
  localLength = 0;
  finalized = await writerMetadata(metadataFactory);
  let index = 0;
  for await (const item of encoded.read()) {
    const entry = await entryAt(index);
    const { rawName, wide, flags, localExtra, date, time } = item;
    const descriptor = Boolean(flags & 8);
    item.offset = localLength;
    refreshCentral(item, entry.size, compressedLength(entry), localLength);
    if (index > 0 && (index & 63) === 0) await yieldTurn(signal);
    else signal.throwIfAborted();
    const record = forceZip64 ? undefined : zipGrowRecords.get(entry);
    if (record) {
      yield* record instanceof Uint8Array ? wireChunks(record, chunkSize, signal) : record.source();
      localLength += record.length;
      await finalized.append(item);
      index++;
      continue;
    }
    const offset = 0;
    const bytes = new Uint8Array(30 + rawName.length + localExtra.length);
    const view = new DataView(bytes.buffer);
    const version = entry.versionNeeded !== undefined ? (entry.versionNeeded & 0xff00) | Math.max(entry.versionNeeded & 0xff, wide || item.offset >= 0xffffffff ? 45 : 0) : entry.method === 14 ? 63 : entry.method === 99 ? 51 : entry.method === 12 ? 46 : wide || item.offset >= 0xffffffff ? 45 : entry.method === 9 ? 21 : entry.method === 8 || flags & 1 ? 20 : 10;
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, version, true);
    view.setUint16(offset + 6, flags, true);
    view.setUint16(offset + 8, entry.method, true);
    view.setUint16(offset + 10, time, true);
    view.setUint16(offset + 12, date, true);
    // Buffered BZIP2/LZMA have known compressed spans. Retain them with a
    // descriptor so streaming native readers can locate the member boundary.
    const knownCompressedSpan = (entry.method === 12 || entry.method === 14) && !entry.source;
    const storedSize = storedPayloadSize(entry);
    view.setUint32(offset + 14, flags & 8 && !knownCompressedSpan ? 0 : entry.crc32, true);
    view.setUint32(offset + 18, wide && (descriptor || forceZip64 || entry.zip64 === true || compressedLength(entry) >= 0xffffffff) ? 0xffffffff : flags & 8 && !knownCompressedSpan ? storedSize ?? 0 : compressedLength(entry), true);
    view.setUint32(offset + 22, wide && (descriptor || forceZip64 || entry.zip64 === true || entry.size >= 0xffffffff) ? 0xffffffff : flags & 8 && !knownCompressedSpan ? storedSize ?? 0 : entry.size, true);
    view.setUint16(offset + 26, rawName.length, true);
    view.setUint16(offset + 28, localExtra.length, true);
    bytes.set(rawName, offset + 30);
    bytes.set(localExtra, offset + 30 + rawName.length);
    yield* wireChunks(bytes, chunkSize, signal);
    if (entry.source) {
      const method = entry.aes?.method ?? entry.method;
      let size = 0;
      let checksum = 0;
      let textual = false;
      let binary = false;
      let previousSlab = 0;
      const measured = (async function* (): ByteSource {
        for await (const chunk of readBytes(entry.source!, signal)) {
          if (chunk.length === 0) {
            if (++work > limits.maxPatternSteps) fail("ZIP archive work limit exceeded");
            await yieldTurn(signal);
            continue;
          }
          number(size + chunk.length, Math.min(limits.maxEntryBytes, limits.maxTotalBytes - total, entry.expectedSize ?? Number.MAX_SAFE_INTEGER), "input byte");
          if (!wide) number(size + chunk.length, 0xfffffffe, "classic input byte");
          // STORE output has the same size as its input. Admit it before
          // copying any producer bytes into an owned slab.
          if (method === 0) {
            const overhead = !wideArchive && localLength + bytes.length + item.compressedSize + chunk.length + (descriptor ? wide ? 24 : 16 : 0) >= 0xffffffff ? 76 : 0;
            number(length + chunk.length + overhead, limits.maxArchiveBytes, "archive byte");
          }
          for (let offset = 0; offset < chunk.length; offset += chunkSize) {
            if (++work > limits.maxPatternSteps) fail("ZIP archive work limit exceeded");
            const view = chunk.subarray(offset, Math.min(chunk.length, offset + chunkSize));
            size += view.length;
            checksum = crc32(view, checksum);
            if (!binary && method !== 0) for (const byte of view) {
              if (byte <= 6 || byte >= 14 && byte <= 25 || byte >= 28 && byte <= 31) { binary = true; break; }
              else if (byte === 9 || byte === 10 || byte === 13 || byte >= 32) textual = true;
            }
            // A consumer can still reference the consumed slab while next()
            // admits its replacement. Account for both before allocating.
            archive.onRetention?.({ metadataBytes: metadataFactory ? writerMetadataSize(item) : metadataBytes, payloadBytes: previousSlab + view.length });
            previousSlab = view.length;
            yield new Uint8Array(view);
            await yieldTurn(signal);
          }
        }
        if (entry.expectedSize !== undefined && size !== entry.expectedSize) fail("ZIP source changed while reading");
      })();
      const reader = new CodecReader(measured, signal);
      const payload = method === 14 ? zipLzma(reader, signal, { decode: false, level: entry.level ?? 6, eos: true, size: entry.expectedSize ?? 0 }) : method === 12 ? boundedCodec(reader, { format: "bzip2", decompress: false, level: entry.level ?? 6 }, signal)
        : method === 8 ? codec(reader, { mode: "deflate-raw", level: entry.level ?? 6, chunkSize }, signal) : measured;
      item.compressedSize = 0;
      try {
        const wire = entry.encryption?.aes ? encryptAesStream(payload, { ...entry.encryption, aes: entry.encryption.aes }, limits.maxArchiveBytes, signal) : entry.encryption ? encryptZipPayload(payload, entry.encryption, time >>> 8, signal) : payload;
        for await (const chunk of wire) {
          if (++work > limits.maxPatternSteps) fail("ZIP archive work limit exceeded");
          if (!wideArchive && localLength + bytes.length + item.compressedSize + chunk.length + (descriptor ? wide ? 24 : 16 : 0) >= 0xffffffff) {
            if (!allowZip64) fail("ZIP64 required but disabled");
            number(length + chunk.length + 76, limits.maxArchiveBytes, "archive byte");
            length += 76;
            wideArchive = true;
          }
          number(length + chunk.length, limits.maxArchiveBytes, "archive byte");
          if (!wide) number(item.compressedSize + chunk.length, 0xfffffffe, "classic compressed byte");
          length += chunk.length;
          item.compressedSize += chunk.length;
          yield chunk;
          signal.throwIfAborted();
        }
      } finally { await reader.close(); }
      total += size;
      item.entry.size = size;
      item.entry.crc32 = entry.aes?.version === 2 ? 0 : checksum;
      if (method !== 0) item.entry.internalAttributes = !binary && textual ? 1 : 0;
      refreshCentral(item, size, item.compressedSize, item.offset);
      archive.onRetention?.({ metadataBytes: metadataFactory ? writerMetadataSize(item) : metadataBytes, payloadBytes: 0 });
      entry.size = size;
      entry.crc32 = item.entry.crc32;
      entry.compressedSize = item.compressedSize;
      if (item.entry.internalAttributes !== undefined) entry.internalAttributes = item.entry.internalAttributes;
      if (Array.isArray(originals)) {
        const original = originals[index]!;
        original.size = entry.size;
        original.crc32 = entry.crc32;
        original.compressedSize = entry.compressedSize!;
        if (entry.internalAttributes !== undefined) original.internalAttributes = entry.internalAttributes;
      }
    } else if (entry.compressedSource) {
      let copied = 0;
      for await (const chunk of entry.compressedSource()) {
        copied += chunk.length;
        if (copied > item.compressedSize) fail("ZIP retained payload grew");
        yield* wireChunks(chunk, chunkSize, signal);
      }
      if (copied !== item.compressedSize) fail("ZIP retained payload shrank");
    } else yield* wireChunks(entry.data, chunkSize, signal);
    if ("onEntry" in archive) await archive.onEntry?.(index, entry);
    localLength += bytes.length + item.compressedSize + (descriptor ? wide ? 24 : 16 : 0);
    if (flags & 8) {
      const bytes = zipDescriptor(item.entry.crc32, item.compressedSize, item.entry.size, wide);
      yield* wireChunks(bytes, chunkSize, signal);
    }
    await finalized.append(item);
    index++;
  }
  let centralSize = 0;
  index = 0;
  for await (const item of finalized.read()) {
    if (index > 0 && (index & 63) === 0) await yieldTurn(signal);
    else signal.throwIfAborted();
    const { entry, rawName, wide, flags, centralExtra, comment, date, time, offset } = item;
    const member = zip64Member(entry.size, item.compressedSize, offset, forceZip64 || entry.zip64 === true, allowZip64 && (forceZip64 || entry.zip64 !== false), wide && Boolean(flags & 8));
    const version = item.growVersion ?? (entry.versionNeeded !== undefined ? (entry.versionNeeded & 0xff00) | Math.max(entry.versionNeeded & 0xff, wide || member.wide ? 45 : 0) : entry.method === 14 ? 63 : entry.method === 99 ? 51 : entry.method === 12 ? 46 : wide || member.wide ? 45 : entry.method === 9 ? 21 : entry.method === 8 || flags & 1 ? 20 : 10);
    const central = 0;
    const bytes = new Uint8Array(46 + rawName.length + centralExtra.length + comment.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(central, 0x02014b50, true);
    view.setUint16(central + 4, entry.versionMadeBy ?? 0x31e, true);
    view.setUint16(central + 6, version, true);
    view.setUint16(central + 8, flags, true);
    view.setUint16(central + 10, entry.method, true);
    view.setUint16(central + 12, time, true);
    view.setUint16(central + 14, date, true);
    view.setUint32(central + 16, entry.crc32, true);
    view.setUint32(central + 20, member.compressed, true);
    view.setUint32(central + 24, member.size, true);
    view.setUint16(central + 28, rawName.length, true);
    view.setUint16(central + 30, centralExtra.length, true);
    view.setUint16(central + 32, comment.length, true);
    view.setUint16(central + 36, entry.internalAttributes ?? 0, true);
    const mode = entry.mode & 0o170000 ? entry.mode : entry.mode | (entry.directory ? 0o040000 : entry.symlink ? 0o120000 : 0o100000);
    view.setUint32(central + 38, entry.externalAttributes ?? (mode * 65536 + (entry.directory ? 16 : 0)), true);
    view.setUint32(central + 42, member.offset, true);
    bytes.set(rawName, central + 46);
    bytes.set(centralExtra, central + 46 + rawName.length);
    bytes.set(comment, central + 46 + rawName.length + centralExtra.length);
    index++;
    centralSize += bytes.length;
    yield* wireChunks(bytes, chunkSize, signal);
  }
  number(localLength + centralSize + 22 + archive.comment.length + (wideArchive || centralSize >= 0xffffffff || localLength >= 0xffffffff ? 76 : 0), limits.maxArchiveBytes, "archive byte");
  const bytes = zipEnd(count, centralSize, localLength, archive.comment, wideArchive, allowZip64);
  yield* wireChunks(bytes, chunkSize, signal);
  } finally {
    try { await finalized?.close(); } finally { await encoded.close(); }
  }
}

async function* wireChunks(bytes: Uint8Array, chunkSize: number, signal: AbortSignal): ByteSource {
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    if (offset > 0) await yieldTurn(signal);
    else signal.throwIfAborted();
    yield new Uint8Array(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
    signal.throwIfAborted();
  }
}

export async function writeZipArchive(archive: ZipArchive, limits: ArchiveLimits, signal: AbortSignal, descriptors = false, forceZip64 = false, allowZip64 = true): Promise<Uint8Array> {
  return collectBytes(streamZipArchive(archive, limits, signal, descriptors, forceZip64, allowZip64), { ...(Number.isFinite(limits.maxArchiveBytes) ? { maxBytes: limits.maxArchiveBytes } : {}), signal });
}

/** Prepare a seekable member using caller-owned backing storage. The pure codec
 * only sees ranges; the caller owns staging authorization and lifetime. */
export async function makeZipEntryFromSource(name: string, source: ByteSource, attributes: Pick<ZipEntry, "modified" | "accessed" | "uid" | "gid" | "mode" | "directory" | "symlink">, limits: ArchiveLimits, signal: AbortSignal, stage: (source: ByteSource, maximum: number) => Promise<ZipReadSource>, level = 6, forceCompression = false, method: "deflate" | "bzip2" | "lzma" = "deflate"): Promise<ZipEntry> {
  const chunkSize = admit(limits, signal);
  const entry = await makeZipEntry(name, new Uint8Array(), attributes, limits, signal, level);
  let textual = false, binary = false, size = 0, checksum = 0;
  const measured = (async function* (): ByteSource {
    for await (const chunk of readBytes(source, signal)) {
      number(size + chunk.length, Math.min(limits.maxEntryBytes, limits.maxTotalBytes), "input byte");
      size += chunk.length;
      checksum = crc32(chunk, checksum);
      if (!binary && level !== 0) for (const byte of chunk) {
        if (byte <= 6 || byte >= 14 && byte <= 25 || byte >= 28 && byte <= 31) { binary = true; break; }
        else if (byte === 9 || byte === 10 || byte === 13 || byte >= 32) textual = true;
      }
      yield chunk;
    }
  })();
  const raw = await stage(measured, Math.min(limits.maxEntryBytes, limits.maxTotalBytes));
  if (raw.size !== size) fail("ZIP staging size mismatch");
  entry.size = size;
  entry.crc32 = checksum;
  if (level !== 0) entry.internalAttributes = !binary && textual ? 1 : 0;
  let retained = raw;
  if (level !== 0 && (size || forceCompression)) {
    const reader = new CodecReader(new ZipRanges(raw, signal, chunkSize).stream(0, size), signal);
    let encoded = 0;
    try {
      const compressed = method === "lzma" ? zipLzma(reader, signal, { decode: false, level, eos: true, size }) : method === "bzip2" ? boundedCodec(reader, { format: "bzip2", decompress: false, level }, signal) : codec(reader, { mode: "deflate-raw", chunkSize, level }, signal);
      const input = (async function* (): ByteSource {
        for await (const chunk of compressed) {
          encoded += chunk.length;
          yield chunk;
          if (!forceCompression && encoded >= size) break;
        }
      })();
      const packed = await stage(input, limits.maxArchiveBytes);
      if (forceCompression || encoded < size) {
        retained = packed;
        entry.method = method === "lzma" ? 14 : method === "bzip2" ? 12 : 8;
        if (entry.method === 14) entry.flags = 0x802;
      }
    } finally { await reader.close(); }
  }
  const ranges = new ZipRanges(retained, signal, chunkSize);
  entry.compressedSize = retained.size;
  entry.compressedSource = () => ranges.stream(0, retained.size);
  return entry;
}
