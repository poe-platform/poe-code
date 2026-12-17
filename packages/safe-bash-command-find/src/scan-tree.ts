import type { FuseInode, FusePath } from "@poe-code/safe-fs";
import type { CommandContext, FuseStat } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { decodeBytes } from "safe-bash-io-engine/byte-encoding";
import { codeOf } from "safe-bash-io-engine/internal";

export interface FindTree {
  name: Uint8Array;
  type: FuseStat["type"];
  fallback: boolean;
  children: FindTree[];
}

/** Validate the entire optional observation before using any of it for output. */
export async function readFindTree(context: Pick<CommandContext, "fs" | "signal">, ino: FuseInode, base: FusePath,
  maxDepth: number, maxDirectoryEntries = Infinity): Promise<FindTree | undefined> {
  const scan = Reflect.get(context.fs, "scanTree");
  if (typeof scan !== "function") return;
  let rows: unknown;
  try { rows = await scan.call(context.fs, ino, 4096, maxDepth, { signal: context.signal }); }
  catch (error) {
    context.signal.throwIfAborted();
    if (codeOf(error) === "ENOTSUP" || codeOf(error) === "EFBIG") return;
    throw error;
  }
  context.signal.throwIfAborted();
  if (!Array.isArray(rows) || rows.length > 4096) return;
  const root: FindTree = { name: new Uint8Array(), type: "directory", fallback: false, children: [] };
  const nodes = new Map<string, FindTree>([["", root]]);
  const parents: [string, FindTree][] = [];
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
    if (depth > maxDepth || prefixBytes + path.length > (context.fs.pathLimits?.maxPathBytes ?? Infinity)
      || baseComponents + depth > (context.fs.pathLimits?.maxPathComponents ?? Infinity)) return;
    const key = decodeBytes(path, "hex");
    if (nodes.has(key)) return;
    const slash = path.lastIndexOf(47);
    const node: FindTree = { name: path.slice(slash + 1), type: row.type, fallback: row.fallback ?? false, children: [] };
    nodes.set(key, node);
    parents.push([slash < 0 ? "" : decodeBytes(path.subarray(0, slash), "hex"), node]);
    if (parents.length % 256 === 0) await yieldTurn(context.signal);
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
  context.signal.throwIfAborted();
  return root;
}
