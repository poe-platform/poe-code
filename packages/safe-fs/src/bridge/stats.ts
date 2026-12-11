import type { FsBridgeDirent, FsBridgeStats } from "./types.js";
import type { FuseStat } from "../contracts/fuse.js";

function predicates(type: FuseStat["type"]) {
  return {
    isFile: () => type === "file",
    isDirectory: () => type === "directory",
    isSymbolicLink: () => type === "symlink",
    isBlockDevice: () => false,
    isCharacterDevice: () => type === "character",
    isFIFO: () => type === "fifo",
    isSocket: () => type === "socket",
  };
}

export function bridgeStats(stat: FuseStat): FsBridgeStats {
  const atimeNs = stat.atimeNs ?? 0n;
  const mtimeNs = stat.mtimeNs ?? 0n;
  const ctimeNs = stat.ctimeNs ?? 0n;
  const birthtimeNs = stat.birthtimeNs ?? ctimeNs;
  // Truncate exact nanoseconds before Number conversion can cross a millisecond boundary.
  const atimeMs = Number(atimeNs / 1_000_000n);
  const mtimeMs = Number(mtimeNs / 1_000_000n);
  const ctimeMs = Number(ctimeNs / 1_000_000n);
  const birthtimeMs = Number(birthtimeNs / 1_000_000n);
  return {
    dev: Number(stat.dev ?? 0n),
    ino: Number(stat.ino ?? 0n),
    mode: ((stat.mode ?? 0) & 0o7777) | (stat.type === "directory" ? 0o040000 : stat.type === "symlink" ? 0o120000 : stat.type === "character" ? 0o020000 : stat.type === 'fifo' ? 0o010000 : stat.type === 'socket' ? 0o140000 : 0o100000),
    nlink: Number(stat.nlink ?? 1n),
    uid: stat.uid ?? 0,
    gid: stat.gid ?? 0,
    rdev: 0,
    size: Number(stat.size),
    blksize: Number(stat.ioBlockSize ?? stat.preferredIoBlockSize ?? 4096n),
    blocks: Number(((stat.allocatedBytes ?? stat.size) + 511n) / 512n),
    atimeMs: atimeMs + Number(atimeNs % 1_000_000n) / 1e6,
    mtimeMs: mtimeMs + Number(mtimeNs % 1_000_000n) / 1e6,
    ctimeMs: ctimeMs + Number(ctimeNs % 1_000_000n) / 1e6,
    birthtimeMs: birthtimeMs + Number(birthtimeNs % 1_000_000n) / 1e6,
    atime: new Date(atimeMs),
    mtime: new Date(mtimeMs),
    ctime: new Date(ctimeMs),
    birthtime: new Date(birthtimeMs),
    ...predicates(stat.type),
  };
}

export function bridgeDirent<Name extends string | Uint8Array>(
  name: Name,
  parentPath: string,
  type: FuseStat["type"],
): FsBridgeDirent<Name> {
  return { name, parentPath, path: parentPath, ...predicates(type) };
}
