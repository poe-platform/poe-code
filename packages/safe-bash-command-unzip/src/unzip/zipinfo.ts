import type { ZipEndRecord, ZipEntry } from "safe-bash-zip-engine/zip-format";
import type { ZipInfoFormat } from "./arguments.js";

const hosts = [
  ["fat", "MS-DOS, OS/2 or NT FAT"], ["ami", "Amiga"], ["vms", "VMS"], ["unx", "Unix"],
  ["cms", "VM/CMS"], ["atr", "Atari ST"], ["hpf", "OS/2 HPFS"], ["mac", "Macintosh"],
  ["zvm", "Z-System"], ["cpm", "CP/M"], ["t20", "TOPS-20"], ["ntf", "Windows NTFS"],
  ["qds", "SMS/QDOS"], ["aco", "Acorn RISC OS"], ["vft", "VFAT"], ["mvs", "MVS"],
  ["be ", "BeOS"], ["nsk", "Tandem NSK"], ["the", "Theos"], ["osx", "OS X"],
];
const methods: Record<number, readonly [string, string]> = {
  0: ["stor", "none (stored)"], 1: ["shrk", "shrunk"], 6: ["impl", "imploded"],
  8: ["def", "deflated"], 9: ["d64", "deflated (enhanced-64k)"],
  12: ["bzp2", "bzipped"], 14: ["lzma", "LZMA"], 99: ["AES", "AES encryption"],
};
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function attributes(entry: ZipEntry): string {
  const host = (entry.versionMadeBy ?? 0) >>> 8;
  if (host === 0 || host === 6 || host === 10 || host === 14) {
    const dos = entry.externalAttributes ?? 0;
    return `${entry.directory ? "d" : "-"}r${dos & 1 ? "-" : "w"}${dos & 2 ? "h" : "-"}${dos & 4 ? "s" : "-"}${dos & 32 ? "a" : "-"}     `;
  }
  let value = entry.symlink ? "l" : entry.directory ? "d" : (entry.mode & 0o170000) === 0o010000 ? "p" : "-";
  for (let shift = 6; shift >= 0; shift -= 3) {
    const bits = entry.mode >>> shift;
    const special = entry.mode & (shift === 6 ? 0o4000 : shift === 3 ? 0o2000 : 0o1000);
    value += (bits & 4 ? "r" : "-") + (bits & 2 ? "w" : "-");
    value += special ? shift === 0 ? bits & 1 ? "t" : "T" : bits & 1 ? "s" : "S" : bits & 1 ? "x" : "-";
  }
  return value;
}

export function zipinfoDirectory(end: ZipEndRecord, size: number, entries: number): string {
  const hex = (value: number) => `(${value.toString(16).toUpperCase().padStart(16, "0")}h)`;
  const coordinate = (value: number) => `${String(value).padStart(12)} ${hex(value)}`;
  return "\nEnd-of-central-directory record:\n-------------------------------\n\n"
    + `  Zip archive file size:              ${coordinate(size)}\n`
    + `  Actual end-cent-dir record offset:  ${coordinate(end.offset)}\n`
    + `  Expected end-cent-dir record offset:${coordinate(end.expectedOffset)}\n`
    + "  (based on the length of the central directory and its expected offset)\n\n"
    + (end.disk === 0
      ? "  This zipfile constitutes the sole disk of a single-part archive; its\n"
        + `  central directory contains ${entries} entries.\n`
        + `  The central directory is ${end.centralSize} ${hex(end.centralSize)} bytes long,\n`
        + "  and its (expected) offset in bytes from the beginning of the zipfile\n"
        + `  is ${end.centralOffset} ${hex(end.centralOffset)}.\n\n`
      : `  This zipfile constitutes disk ${end.disk + 1} of a multi-part archive.  The central\n`
        + `  directory starts on disk ${end.centralDisk + 1} at an offset within that archive part\n`
        + `  of ${end.centralOffset} ${hex(end.centralOffset)} bytes.  The entire\n`
        + `  central directory is ${end.centralSize} ${hex(end.centralSize)} bytes long.\n`
        + `  ${end.diskEntries} of the archive entries are contained within this zipfile volume,\n`
        + `  out of a total of ${entries} entries.\n\n`);
}

export function zipinfoEntry(entry: ZipEntry, name: string, format: ZipInfoFormat, decimalTime: boolean, index: number): string {
  if (format === "none") return "";
  if (format === "1" || format === "2") return `${name}\n`;
  const flags = entry.flags ?? 0;
  const compressed = entry.compressedSize ?? entry.data.length;
  const madeBy = entry.versionMadeBy ?? 0;
  const version = `${Math.floor((madeBy & 255) / 10)}.${(madeBy & 255) % 10}`;
  const host = hosts[madeBy >>> 8];
  const method = methods[entry.method];
  const mode = attributes(entry);
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = entry.modified;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const stamp = decimalTime
    ? `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}.${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    : `${pad(date.getFullYear() % 100)}-${months[date.getMonth()]}-${pad(date.getDate())} ${time}`;
  if (format !== "v") {
    const kind = (entry.internalAttributes ?? 0) & 1 ? "t" : "b";
    const extra = (entry.centralExtra?.length ?? 0) > 0;
    const indicator = flags & 8 ? extra ? "X" : "l" : extra ? "x" : "-";
    const saved = entry.size - compressed + (flags & 1 ? 12 : 0);
    const denominator = entry.size > 2000000 ? Math.trunc(entry.size / 1000) : entry.size;
    // Info-ZIP rounds to tenths first, then truncates (tenths + 5) / 10.
    const tenths = denominator ? Math.sign(saved) * Math.trunc(((entry.size > 2000000 ? 1 : 1000) * Math.abs(saved) + Math.floor(denominator / 2)) / denominator) : 0;
    const size = format === "m" ? `${String(Math.trunc((tenths + 5) / 10)).padStart(3)}%` : format === "l" ? ` ${String(compressed).padStart(8)}` : "";
    const compression = entry.method === 8 || entry.method === 9 ? `${method![0]}${"NXFS"[(flags >>> 1) & 3]}` : method?.[0] ?? `u${String(entry.method).padStart(3, "0")}`;
    return `${mode} ${version.padStart(4)} ${host?.[0] ?? "???"} ${String(entry.size).padStart(8)} ${flags & 1 ? kind.toUpperCase() : kind}${indicator}${size} ${compression} ${stamp} ${name}\n`;
  }
  const dosDate = entry.dosDate ?? 0, dosTime = entry.dosTime ?? 0;
  const needed = entry.growVersion;
  return `\nCentral directory entry #${index}:\n---------------------------\n\n  ${name}\n\n`
    + (entry.growStart === undefined ? "" : `  offset of local header from start of archive:   ${entry.growStart}\n`)
    + `  file system or operating system of origin:      ${host?.[1] ?? `unknown (${madeBy >>> 8})`}\n`
    + `  version of encoding software:                   ${version}\n`
    + (needed === undefined ? "" : `  minimum software version required to extract:   ${Math.floor(needed / 10)}.${needed % 10}\n`)
    + `  compression method:                             ${method?.[1] ?? `unknown (${entry.method})`}\n`
    + `  file security status:                           ${flags & 1 ? "encrypted" : "not encrypted"}\n`
    + `  extended local header:                          ${flags & 8 ? "yes" : "no"}\n`
    + `  file last modified on (DOS date/time):          ${1980 + (dosDate >>> 9)} ${months[((dosDate >>> 5) & 15) - 1]} ${dosDate & 31} ${pad(dosTime >>> 11)}:${pad((dosTime >>> 5) & 63)}:${pad((dosTime & 31) * 2)}\n`
    + `  32-bit CRC value (hex):                         ${entry.crc32.toString(16).padStart(8, "0")}\n`
    + `  compressed size:                                ${compressed} bytes\n`
    + `  uncompressed size:                              ${entry.size} bytes\n`
    + `  length of filename:                             ${entry.rawName?.length ?? name.length} characters\n`
    + `  length of extra field:                          ${entry.centralExtra?.length ?? 0} bytes\n`
    + `  length of file comment:                         ${entry.comment?.length ?? 0} characters\n`
    + `  apparent file type:                             ${(entry.internalAttributes ?? 0) & 1 ? "text" : "binary"}\n`
    + `  file attributes (${entry.mode.toString(8).padStart(6, "0")} octal):                 ${mode}\n\n`;
}
