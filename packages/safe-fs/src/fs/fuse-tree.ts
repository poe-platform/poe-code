import type { FuseFileSystem, FuseInode, FusePath, FuseStat } from "../contracts/fuse.js";
import type { FsOptions } from "../contracts/filesystem.js";
import { FsError } from "../contracts/errors.js";
import { copyFuseStat } from "./fuse-stat.js";

function key(bytes: Uint8Array): string { let value = ""; for (const byte of bytes) value += String.fromCharCode(byte); return value; }

export interface FuseTreeNode {
  name: Uint8Array;
  type: FuseStat["type"];
  fallback: boolean;
  attr?: FuseStat;
  children: FuseTreeNode[];
}

/** Validate the entire optional observation before using any of it for output. */
export async function readFuseTree(fs: FuseFileSystem, ino: FuseInode, base: FusePath,
  maxDepth: number, options: FsOptions & { readonly stat?: boolean; readonly maxDirectoryEntries?: number } = {}): Promise<FuseTreeNode | undefined> {
  const scan = fs.scanTree;
  const maxDirectoryEntries = options.maxDirectoryEntries ?? Infinity;
  if (typeof scan !== "function") return;
  let rows: unknown;
  try { rows = await scan.call(fs, ino, 4096, maxDepth, options); }
  catch (error) {
    options.signal?.throwIfAborted();
    if ((error instanceof FsError ? error.code : undefined) === "ENOTSUP" || (error instanceof FsError ? error.code : undefined) === "EFBIG") return;
    throw error;
  }
  options.signal?.throwIfAborted();
  if (!Array.isArray(rows) || rows.length > 4096) return;
  const root: FuseTreeNode = { name: new Uint8Array(), type: "directory", fallback: false, children: [] };
  const nodes = new Map<string, FuseTreeNode>([["", root]]);
  const parents: [string, FuseTreeNode][] = [];
  const baseBytes = typeof base === "string" ? new TextEncoder().encode(base) : base.bytes();
  let baseComponents = 0;
  for (let index = 0; index < baseBytes.length; index++) if (baseBytes[index] !== 47 && (index === 0 || baseBytes[index - 1] === 47)) baseComponents++;
  const prefixBytes = baseBytes.length + (baseBytes.at(-1) === 47 ? 0 : 1);
  let bytes = 0;
  for (const row of rows) {
    if (parents.length === 4096) return;
    if (!row || typeof row !== "object" || !(row.path instanceof Uint8Array)
      || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(row.type)
      || row.fallback !== undefined && typeof row.fallback !== "boolean"
      || row.fallback && row.type !== "directory") return;
    if (options.stat && !row.fallback && row.attr === undefined) return;
    if (row.attr !== undefined && (!row.attr || typeof row.attr !== "object"
      || row.attr.type !== row.type || typeof row.attr.size !== "bigint" || row.attr.size < 0n)) return;
    const path = row.path.slice();
    bytes += path.length;
    if (bytes > 512 * 1024 || !path.length || path.includes(0)) return;
    let depth = 0, start = 0;
    for (let end = 0; end <= path.length; end++) {
      if (end !== path.length && path[end] !== 47) continue;
      if (end === start || path[start] === 46 && (end - start === 1 || end - start === 2 && path[start + 1] === 46)) return;
      start = end + 1;
      depth++;
    }
    if (depth > maxDepth || prefixBytes + path.length > (fs.pathLimits?.maxPathBytes ?? Infinity)
      || baseComponents + depth > (fs.pathLimits?.maxPathComponents ?? Infinity)) return;
    const pathKey = key(path);
    if (nodes.has(pathKey)) return;
    const slash = path.lastIndexOf(47);
    const node: FuseTreeNode = { name: path.slice(slash + 1), type: row.type, fallback: row.fallback ?? false, ...(row.attr === undefined ? {} : { attr: copyFuseStat(row.attr) }), children: [] };
    nodes.set(pathKey, node);
    parents.push([slash < 0 ? "" : key(path.subarray(0, slash)), node]);
    if (parents.length % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  for (const [key, node] of parents) {
    const parent = nodes.get(key);
    if (!parent || parent.type !== "directory" || parent.fallback || parent.children.length === maxDirectoryEntries) return;
    parent.children.push(node);
  }
  for (const node of nodes.values()) node.children.sort((left, right) => {
    for (let index = 0; index < Math.min(left.name.length, right.name.length); index++) {
      const difference = left.name[index]! - right.name[index]!;
      if (difference) return difference;
    }
    return left.name.length - right.name.length;
  });
  options.signal?.throwIfAborted();
  return root;
}
