import { BytePath, type FusePath } from "@poe-code/safe-fs/contracts";
import { resolveFusePath, statFusePath, type ResolveFusePathOptions } from "@poe-code/safe-fs/runtime-core";
import { type CommandContext, type FuseFileSystem, type FuseStat } from "safe-bash-contracts";
import { pathOf as stringPathOf } from "safe-bash-contracts/path";
import { shellValueBytes, shellValueText, type ShellValue } from "safe-bash-contracts/value";
import { compareCopyIdentity } from "safe-bash-contracts/filesystem-identity";
import { codeOf, concatenate } from "safe-bash-io-engine/internal";

export function pathBytes(path: FusePath): Uint8Array {
  return typeof path === "string" ? new TextEncoder().encode(path) : path.bytes();
}

export function displayPath(path: FusePath): string {
  return typeof path === "string" ? path : new TextDecoder("utf-8", { ignoreBOM: true }).decode(path.bytes());
}

export function pathOf(context: Pick<CommandContext, "cwd">, operand: ShellValue): FusePath {
  if (typeof operand === "string") return stringPathOf(context, operand);
  stringPathOf(context, shellValueText(operand));
  const bytes = shellValueBytes(operand);
  return new BytePath(bytes[0] === 47 ? bytes : concatenate([new TextEncoder().encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`), bytes]));
}

export function basename(path: FusePath): Uint8Array {
  const bytes = pathBytes(path);
  let end = bytes.length;
  while (end > 1 && bytes[end - 1] === 47) end--;
  return bytes.slice(bytes.lastIndexOf(47, end - 1) + 1, end);
}

export function dirname(path: FusePath): FusePath {
  const bytes = pathBytes(path);
  let end = bytes.length;
  while (end > 1 && bytes[end - 1] === 47) end--;
  const slash = bytes.lastIndexOf(47, end - 1);
  if (slash < 0) return ".";
  end = slash;
  while (end > 1 && bytes[end - 1] === 47) end--;
  return new BytePath(bytes.slice(0, end || 1));
}

export function joinPath(parent: FusePath, name: Uint8Array): FusePath {
  const bytes = pathBytes(parent);
  return new BytePath(concatenate([bytes, ...(bytes.at(-1) === 47 ? [] : [Uint8Array.of(47)]), name]));
}

export function appendPath(path: FusePath, suffix: Uint8Array): FusePath {
  return new BytePath(concatenate([pathBytes(path), suffix]));
}

export function equalPaths(left: FusePath, right: FusePath): boolean {
  return equalBytes(pathBytes(left), pathBytes(right));
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export async function maybeStat(context: CommandContext, path: FusePath, follow = true): Promise<FuseStat | undefined> {
  try { return await statFusePath(context.fs, path, { signal: context.signal, followFinal: follow }); }
  catch (error) {
    context.signal.throwIfAborted();
    const code = codeOf(error);
    if (code === "ENOENT" || follow && (code === "ENOTDIR" || code === "ELOOP")
      && await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }).then(stat => stat.type === "symlink", () => false)) return undefined;
    throw error;
  }
}

export async function compareObservedEntries(fs: FuseFileSystem, path: FusePath, peer: FuseFileSystem, peerPath: FusePath, options: ResolveFusePathOptions = {}): Promise<"same" | "distinct" | "unknown"> {
  if (fs !== peer) return "unknown";
  const left = await resolveFusePath(fs, path, options);
  try {
    const right = await resolveFusePath(peer, peerPath, options);
    try { return await compareCopyIdentity(fs, left, right, options); }
    finally { await right.forget(); }
  } finally { await left.forget(); }
}
