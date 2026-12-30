import { byteLength,concatBytes,decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { checkPath,fail,text,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";

import type { SparseData } from "./sparse.js";

export interface Entry {
  name: string;
  type: string;
  linkname: string;
  size: number;
  mode: number;
  uname?: string;
  gname?: string;
  uid: number;
  gid: number;
  mtimeNs: bigint;
  atimeNs?: bigint;
  sparse?: SparseData;
}

export interface ReadEntry extends Omit<Entry, "uid" | "gid" | "mtimeNs" | "atimeNs"> {
  uid: number | undefined;
  gid: number | undefined;
  mtimeNs: bigint | undefined;
  atimeNs: bigint | undefined;
  atimeDeleted: boolean;
  pax?: boolean;
  subsecondMtime?: boolean;
  sparse?: SparseData;
  device?: { major: number; minor: number };
}

export interface Header {
  bytes: Uint8Array;
  posix: boolean;
  type: string;
  mode: number;
}

export function numberField(header: Uint8Array, offset: number, width: number, signed = false): number {
  const bytes = header.subarray(offset, offset + width);
  let value: bigint;
  if (bytes[0]! & 0x80) {
    value = BigInt(bytes[0]! & 0x7f);
    for (const byte of bytes.subarray(1)) value = value * 256n + BigInt(byte);
    if (bytes[0]! & 0x40) value -= 1n << BigInt(width * 8 - 1);
  } else {
    const digits = decodeBytes(encodeBytes(bytes), "latin1").replace(/^[ \0]+|[ \0]+$/gu, "");
    if (digits && !/^[0-7]+$/u.test(digits)) fail("invalid octal numeric field");
    value = digits ? BigInt(`0o${digits}`) : 0n;
  }
  const result = Number(value);
  if (!Number.isSafeInteger(result) || (!signed && result < 0)) fail("invalid or oversized numeric field");
  return result;
}

function stringField(header: Uint8Array, offset: number, width: number): string {
  const bytes = header.subarray(offset, offset + width);
  const end = bytes.indexOf(0);
  return text(end === -1 ? bytes : bytes.subarray(0, end));
}

export function parseHeader(header: Uint8Array): Header {
  if (header.length !== 512) fail("invalid header size");
  const expected = numberField(header, 148, 8);
  let actual = 0;
  for (let offset = 0; offset < 512; offset++) actual += offset >= 148 && offset < 156 ? 32 : header[offset]!;
  if (actual !== expected) fail("header checksum mismatch");
  const magic = decodeBytes(encodeBytes(header.subarray(257, 265)), "latin1");
  const posix = magic === "ustar\0" + "00";
  if (!posix && magic !== "ustar  \0" && magic !== "\0".repeat(8)) fail("unsupported archive format (expected V7, USTAR, PAX, or GNU basic headers)");
  const entry: Header = {
    bytes: header,
    posix,
    type: header[156] === 0 ? "0" : String.fromCharCode(header[156]!),
    mode: numberField(header, 100, 8),
  };
  numberField(header, 329, 8);
  numberField(header, 337, 8);
  if (entry.mode > 0o7777) fail("invalid archive permission bits");
  return entry;
}

function octal(header: Uint8Array, offset: number, width: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value.toString(8).length >= width) fail("number does not fit USTAR field");
  header.set(encodeBytes(value.toString(8).padStart(width - 1, "0")), offset);
}

function splitName(name: string): [string, string] | undefined {
  if (name.includes("\0")) return undefined;
  if (byteLength(name) <= 100) return [name, ""];
  for (let offset = name.length - 2; offset > 0; offset--) {
    if (name[offset] === "/" && byteLength(name.slice(0, offset)) <= 155 && byteLength(name.slice(offset + 1)) <= 100) {
      return [name.slice(offset + 1), name.slice(0, offset)];
    }
  }
  return undefined;
}

export function headerBytes(entry: Entry, format: "ustar" | "gnu" | "v7" = "ustar"): Uint8Array {
  const split: [string, string] | undefined = format === "ustar" ? splitName(entry.name) : byteLength(entry.name) <= 100 ? [entry.name, ""] : undefined;
  if (!split) fail(`name does not fit ${format.toUpperCase()} header`);
  if (byteLength(entry.linkname) > 100) fail(`link does not fit ${format.toUpperCase()} header`);
  const header = new Uint8Array(512);
  header.set(encodeBytes(split[0]), 0);
  header.set(encodeBytes(split[1]), 345);
  octal(header, 100, 8, entry.mode);
  for (const [offset, width, value] of [[108, 8, entry.uid], [116, 8, entry.gid], [124, 12, entry.size], [136, 12, Number(wholeSeconds(entry.mtimeNs))]] as const) {
    if (format === "gnu" && (value < 0 || value.toString(8).length >= width)) {
      if (!Number.isSafeInteger(value) || (offset !== 136 && value < 0)) fail("invalid GNU numeric field");
      let remaining = BigInt(value);
      for (let index = offset + width - 1; index >= offset; index--) { header[index] = Number(remaining & 255n); remaining >>= 8n; }
      header[offset] = header[offset]! | 0x80;
    } else octal(header, offset, width, value);
  }
  header.fill(32, 148, 156);
  header[156] = format === "v7" && entry.type === "0" ? 0 : entry.type.charCodeAt(0);
  header.set(encodeBytes(entry.linkname), 157);
  if (format !== "v7") {
    header.set(encodeBytes(format === "gnu" ? "ustar  \0" : "ustar\0" + "00"), 257);
    for (const [key, offset] of [["uname", 265], ["gname", 297]] as const) {
      const value = entry[key] ?? "";
      if (byteLength(value) > 32 || value.includes("\0")) fail(`name does not fit USTAR ${key} field`);
      header.set(encodeBytes(value), offset);
    }
    octal(header, 329, 8, 0);
    octal(header, 337, 8, 0);
  }
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.set(encodeBytes(`${checksum.toString(8).padStart(6, "0")}\0 `), 148);
  return header;
}

export function paxRecord(key: string, value: string): Uint8Array {
  const payload = ` ${key}=${value}\n`;
  const bytes = byteLength(payload);
  let size = bytes + 1;
  while (size !== bytes + String(size).length) size = bytes + String(size).length;
  return encodeBytes(`${size}${payload}`);
}

export function encodeEntry(entry: Entry, limits: ArchiveLimits, format: "pax" | "ustar" | "gnu" | "v7" = "pax"): Uint8Array[] {
  checkPath(entry.name, limits);
  if (entry.linkname) checkPath(entry.linkname, limits);
  const base = { ...entry };
  if (entry.mtimeNs < -8_640_000_000_000_000_000_000n || entry.mtimeNs > 8_640_000_000_000_000_000_000n) fail("invalid source mtime");
  if (format !== "pax") {
    const headers: Uint8Array[] = [];
    if (format === "gnu") {
      let metadataBytes = 0;
      for (const [key, type] of [["name", "L"], ["linkname", "K"]] as const) {
        if (byteLength(base[key]) <= 100) continue;
        const payload = encodeBytes(`${base[key]}\0`);
        metadataBytes += payload.length;
        if (metadataBytes > limits.maxPaxBytes) fail("GNU long-name byte limit exceeded");
        headers.push(headerBytes({ ...base, name: "././@LongLink", linkname: "", type, size: payload.length }, format), payload, new Uint8Array((512 - payload.length % 512) % 512));
        base[key] = "LongEntry";
      }
    }
    if (entry.sparse) {
      if (format !== "gnu") fail("sparse creation requires GNU or PAX format");
      const blocks = [...entry.sparse.blocks, { offset: entry.sparse.size, size: 0 }];
      const header = headerBytes({ ...base, type: "S" }, "gnu");
      octal(header, 483, 12, entry.sparse.size);
      const encodeBlocks = (bytes: Uint8Array, start: number, items: typeof blocks) => {
        items.forEach((block, index) => { octal(bytes, start + index * 24, 12, block.offset); octal(bytes, start + index * 24 + 12, 12, block.size); });
      };
      encodeBlocks(header, 386, blocks.slice(0, 4));
      header[482] = blocks.length > 4 ? 1 : 0;
      header.fill(32, 148, 156);
      header.set(encodeBytes(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `), 148);
      headers.push(header);
      for (let offset = 4; offset < blocks.length; offset += 21) {
        const extension = new Uint8Array(512);
        encodeBlocks(extension, 0, blocks.slice(offset, offset + 21));
        extension[504] = offset + 21 < blocks.length ? 1 : 0;
        headers.push(extension);
      }
    } else headers.push(headerBytes(base, format));
    return headers;
  }
  const records: Uint8Array[] = [];
  if (entry.sparse) {
    const blocks = [...entry.sparse.blocks, { offset: entry.sparse.size, size: 0 }];
    records.push(paxRecord("GNU.sparse.size", String(entry.sparse.size)), paxRecord("GNU.sparse.numblocks", String(blocks.length)),
      paxRecord("GNU.sparse.name", entry.name), paxRecord("GNU.sparse.map", blocks.flatMap(block => [block.offset, block.size]).join(",")));
  }
  if (!splitName(base.name) || /[^\x01-\x7f]/u.test(base.name)) { records.push(paxRecord("path", base.name)); base.name = "PaxEntry"; }
  if (byteLength(base.linkname) > 100 || /[^\x01-\x7f]/u.test(base.linkname)) {
    records.push(paxRecord("linkpath", base.linkname)); base.linkname = "PaxLink";
  }
  for (const key of ["uid", "gid", "size"] as const) {
    const value = base[key];
    const maximum = key === "uid" || key === "gid" ? 0o7777777 : 0o77777777777;
    if (!Number.isSafeInteger(value) || value < 0) fail(`invalid source ${key}`);
    if (value > maximum) {
      records.push(paxRecord(key, String(value))); base[key] = 0;
    }
  }
  if (entry.mtimeNs % 1_000_000_000n !== 0n || entry.mtimeNs < 0n || entry.mtimeNs / 1_000_000_000n > 0o77777777777n) {
    records.push(paxRecord("mtime", decimalTime(entry.mtimeNs))); base.mtimeNs = 0n;
  }
  for (const key of ["uname", "gname"] as const) {
    const value = base[key];
    if (value !== undefined && (byteLength(value) > 32 || [...value].some(character => character.charCodeAt(0) > 127))) {
      records.push(paxRecord(key, value)); base[key] = "";
    }
  }
  if (entry.atimeNs !== undefined) {
    if (entry.atimeNs < -8_640_000_000_000_000_000_000n || entry.atimeNs > 8_640_000_000_000_000_000_000n) fail("invalid source atime");
    records.push(paxRecord("atime", decimalTime(entry.atimeNs)));
  }
  if (!records.length) return [headerBytes(base)];
  const payload = concatBytes(records);
  if (payload.length > limits.maxPaxBytes) fail("PAX header byte limit exceeded");
  const extension = headerBytes({ ...base, name: "PaxHeader", linkname: "", type: "x", size: payload.length, mode: 0o644 });
  return [extension, payload, new Uint8Array((512 - payload.length % 512) % 512), headerBytes(base)];
}

export function wholeSeconds(nanoseconds: bigint): bigint {
  return nanoseconds / 1_000_000_000n - (nanoseconds % 1_000_000_000n < 0n ? 1n : 0n);
}

function decimalTime(value: bigint): string {
  const magnitude = value < 0n ? -value : value;
  const fraction = String(magnitude % 1_000_000_000n).padStart(9, "0").replace(/0+$/u, "");
  return `${value < 0n ? "-" : ""}${magnitude / 1_000_000_000n}${fraction ? `.${fraction}` : ""}`;
}

function nanoseconds(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return (BigInt(whole!) * 1_000_000_000n) + BigInt(fraction.slice(0, 9).padEnd(9, "0")) * (value.startsWith("-") ? -1n : 1n);
}

const supportedKeywords = new Set(["path", "linkpath", "size", "uid", "gid", "mtime", "atime", "ctime", "uname", "gname", "comment", "charset", "hdrcharset"]);
const unsupportedKeywords = new Set(["SCHILY.realsize", "SCHILY.filetype", "SCHILY.offset", "SCHILY.dev", "SCHILY.ino", "SCHILY.nlink", "SUN.holesdata", "LIBARCHIVE.symlinktype"]);
const sparseKeywords = new Set(["GNU.sparse.size", "GNU.sparse.realsize", "GNU.sparse.numblocks", "GNU.sparse.offset", "GNU.sparse.numbytes", "GNU.sparse.map", "GNU.sparse.name", "GNU.sparse.major", "GNU.sparse.minor"]);
const unsupportedKeywordPrefixes = ["GNU.sparse.", "GNU.volume.", "SCHILY.acl.", "SCHILY.xattr.", "LIBARCHIVE.xattr."];

export function parsePax(payload: Uint8Array): Map<string, string> {
  const result = new Map<string, string>();
  let offset = 0;
  const sparseMap: string[] = [];
  while (offset < payload.length) {
    let space = offset;
    while (space < payload.length && payload[space] !== 32 && space - offset < 16) space++;
    const digits = decodeBytes(encodeBytes(payload.subarray(offset, space)), "latin1");
    if (!/^[1-9][0-9]*$/u.test(digits) || payload[space] !== 32) fail("invalid PAX record length");
    const size = Number(digits);
    if (!Number.isSafeInteger(size) || size <= space - offset + 3 || size > payload.length - offset || payload[offset + size - 1] !== 10) fail("invalid PAX record framing");
    const record = payload.subarray(space + 1, offset + size - 1);
    const equals = record.indexOf(61);
    if (equals <= 0) fail("invalid PAX key/value");
    const key = text(record.subarray(0, equals));
    if (/[\0\n]/u.test(key)) fail("invalid PAX key/value");
    offset += size;
    if (unsupportedKeywords.has(key) || (!sparseKeywords.has(key) && unsupportedKeywordPrefixes.some(prefix => key.startsWith(prefix)))) fail(`unsupported PAX keyword: ${key}`);
    if (!supportedKeywords.has(key) && !sparseKeywords.has(key)) continue;
    const value = text(record.subarray(equals + 1));
    if (value.includes("\0")) fail("invalid PAX key/value");
    if (key === "hdrcharset" && value !== "" && value !== "ISO-IR 10646 2000 UTF-8") fail("unsupported PAX header charset");
    if (key === "GNU.sparse.offset" || key === "GNU.sparse.numbytes") {
      if (key !== (sparseMap.length % 2 === 0 ? "GNU.sparse.offset" : "GNU.sparse.numbytes")) fail("invalid GNU sparse map order");
      sparseMap.push(value);
    } else result.set(key, value);
  }
  if (sparseMap.length) {
    if (sparseMap.length % 2 !== 0 || result.has("GNU.sparse.map")) fail("invalid GNU sparse map");
    result.set("GNU.sparse.map", sparseMap.join(","));
  } else if (result.get("GNU.sparse.numblocks") === "0" && !result.has("GNU.sparse.map")) result.set("GNU.sparse.map", "");
  return result;
}

export function applyPax(header: Header, global: ReadonlyMap<string, string>, local: ReadonlyMap<string, string>, longName?: string, longLink?: string): ReadEntry {
  const merged = new Map(global);
  for (const [key, value] of local) merged.set(key, value);
  for (const [key, value] of merged) {
    if (value === "") continue;
    if (key === "uid" || key === "gid" || key === "size") {
      if (!/^[0-9]+$/u.test(value) || !Number.isSafeInteger(Number(value))) fail(`invalid PAX ${key}`);
    } else if (key === "mtime" || key === "atime" || key === "ctime") {
      if (!/^-?[0-9]+(?:\.[0-9]+)?$/u.test(value) || !Number.isFinite(Number(value)) || Math.abs(Number(value) * 1000) > 8.64e15) fail(`invalid PAX ${key}`);
    }
  }
  const numeric = (key: string, raw: () => number | undefined): number | undefined => {
    if (!merged.has(key)) return raw();
    const value = merged.get(key)!;
    return value === "" ? undefined : Number(value);
  };
  const name = merged.has("path") ? merged.get("path")! : longName ?? (() => {
    const prefix = header.posix ? stringField(header.bytes, 345, 155) : "";
    const raw = stringField(header.bytes, 0, 100);
    return prefix ? `${prefix}/${raw}` : raw;
  })();
  if (!name) fail("missing effective path");
  const linkname = merged.has("linkpath") ? merged.get("linkpath")! : longLink ?? stringField(header.bytes, 157, 100);
  if ((header.type === "1" || header.type === "2") && !linkname) fail("missing effective linkpath");
  const size = numeric("size", () => numberField(header.bytes, 124, 12));
  if (size === undefined) fail("missing effective size");
  return {
    name, linkname, size, type: header.type, mode: header.mode,
    uname: merged.get("uname") ?? (header.bytes[257] === 0 ? "" : stringField(header.bytes, 265, 32)),
    gname: merged.get("gname") ?? (header.bytes[257] === 0 ? "" : stringField(header.bytes, 297, 32)),
    uid: numeric("uid", () => numberField(header.bytes, 108, 8)),
    gid: numeric("gid", () => numberField(header.bytes, 116, 8)),
    mtimeNs: merged.has("mtime") ? (merged.get("mtime") === "" ? undefined : nanoseconds(merged.get("mtime")!)) : BigInt(numberField(header.bytes, 136, 12, true)) * 1_000_000_000n,
    atimeNs: merged.has("atime") && merged.get("atime") !== "" ? nanoseconds(merged.get("atime")!) : undefined,
    atimeDeleted: merged.get("atime") === "",
    ...(merged.has("mtime") ? { subsecondMtime: true } : {}),
    ...(["3", "4"].includes(header.type) ? { device: { major: numberField(header.bytes, 329, 8), minor: numberField(header.bytes, 337, 8) } } : {}),
  };
}
