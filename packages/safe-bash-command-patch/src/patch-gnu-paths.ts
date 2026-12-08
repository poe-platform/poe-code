import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { PatchPublication } from "./patch-publication.js";
import { safeTarget } from "./patch-path.js";
import type { FilePatch, Hunk, PatchLine } from "./unified.js";
import { basename,dirname,isFsError,resolvePath,type FuseStat } from "safe-bash-contracts";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { Budget,ToolError,host,inspect } from "safe-bash-diff-engine/shared";
import { byteLength } from "safe-bash-io-engine/byte-encoding";

export interface PathOptions {
  readonly posix?: boolean | undefined;
  readonly strip: number | undefined;
  readonly explicit: string | undefined;
  readonly reject: string | undefined;
  readonly input: string | undefined;
}

export interface AuthorizedPatch<Lines = PatchLine[], Hunks = Hunk<Lines>[]> {
  readonly patch: FilePatch<Lines, Hunks>;
  readonly oldName: string | undefined;
  readonly newName: string | undefined;
  readonly indexName: string | undefined;
  readonly candidates: readonly string[];
  readonly selected?: string;
  readonly posix?: boolean;
}

interface SelectionState<Lines, Hunks> {
  readonly reverse: boolean;
  readonly exists: (path: string) => Promise<boolean>;
  readonly advance: (patch: AuthorizedPatch<Lines, Hunks>) => Promise<void>;
}

export function regular(stat: FuseStat | undefined, path: string): void {
  if (stat && stat.type !== "file") throw new ToolError(`patch target is not a regular file: ${path}`);
  if (stat && (stat.nlink ?? 1n) > 1n) throw new ToolError(`hard-linked patch targets are unsupported: ${path}`);
}

function headerName(path: string, options: PathOptions): string | undefined {
  const safe = safeTarget(path, 0, options.explicit !== undefined);
  if (safe === undefined) return undefined;
  if (options.explicit !== undefined) return safe;
  if (options.strip === undefined) return safe.split("/").at(-1)!;
  if (path.split(/\/+/u).filter(Boolean).length <= options.strip) return undefined;
  return safeTarget(path, options.strip);
}

export function rejectName(target: string, options: PathOptions): string | undefined {
  return options.reject === "-" ? undefined : options.reject ?? `${target}.rej`;
}

export function pruneParents(target: string, cwd: string): string[] {
  const stop = target.startsWith("/") ? "/" : resolvePath(cwd, ".");
  const parents: string[] = [];
  for (let path = dirname(resolvePath(cwd, target)); path !== stop && path !== "/"; path = dirname(path)) parents.push(path);
  return parents;
}

export async function authorizePaths<Lines, Hunks>(patches: readonly FilePatch<Lines, Hunks>[], options: PathOptions, budget: Budget, state?: SelectionState<Lines, Hunks>): Promise<AuthorizedPatch<Lines, Hunks>[]> {
  const result: AuthorizedPatch<Lines, Hunks>[] = [];
  for (const patch of patches) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    if (patch.unlocated) {
      result.push({ patch, oldName: undefined, newName: undefined, indexName: undefined, candidates: [] });
      continue;
    }
    if (patch.oldPath === "/dev/null" && patch.newPath === "/dev/null") throw new ToolError("both patch filenames are /dev/null");
    const oldName = headerName(patch.oldPath, options);
    const newName = headerName(patch.newPath, options);
    const indexHeader = patch.indexPath === undefined ? undefined : headerName(patch.indexPath, options);
    const indexName = options.posix || patch.format === "normal" || (oldName === undefined && newName === undefined) ? indexHeader : undefined;
    const candidates = options.explicit === undefined ? [...new Set([oldName, newName, indexName].filter((name): name is string => name !== undefined))] : [options.explicit];
    if (!candidates.length) throw new ToolError("strip count removes every patch filename");
    result.push({ patch, oldName, newName, indexName, candidates, ...(options.posix ? { posix: true } : {}) });
  }
  const order = result.map((_patch, index) => index);
  if (state?.reverse) order.reverse();
  budget.step(order.length);
  const lastChoice = order.findLastIndex(index => result[index]!.candidates.length > 1);
  for (const [position, index] of order.entries()) {
    const authorized = result[index]!;
    if (authorized.patch.unlocated) continue;
    const selected = await selectTarget(authorized, state?.exists ?? (async path => await candidateStat(path, budget) !== undefined), budget);
    const path = resolvePath(budget.context.cwd, selected);
    if (path === options.input) throw new ToolError(`patch target aliases patch input: ${path}`);
    regular(await inspect(budget, path), path);
    result[index] = { ...authorized, selected };
    if (position < lastChoice) await state?.advance(result[index]!);
  }
  return result;
}

export interface BackupOptions {
  suffix?: string;
  prefix?: string;
  basenamePrefix?: string;
  versionControl?: "existing" | "simple" | "numbered";
}

export async function backupName(path: string, budget: Budget, options: BackupOptions = {}): Promise<string> {
  const simple = safeTarget(`${path}${options.suffix ?? ".orig"}`, 0, true);
  if (simple === undefined) throw new ToolError("invalid backup path");
  if (options.prefix !== undefined || options.basenamePrefix !== undefined) {
    // GNU prefixes are applied to the operand, before resolving against cwd.
    const relative = path.startsWith(`${budget.context.cwd}/`) ? path.slice(budget.context.cwd.length + 1) : path;
    const prefixed = options.prefix !== undefined ? `${options.prefix}${relative}` : `${dirname(path)}/${options.basenamePrefix ?? ""}${basename(path)}`;
    const safe = safeTarget(`${prefixed}${options.suffix ?? ".orig"}`, 0, true);
    if (safe === undefined) throw new ToolError("invalid backup path");
    return resolvePath(budget.context.cwd, safe);
  }
  if (options.versionControl === "simple") return simple;
  const parent = dirname(path);
  if (!await inspect(budget, parent)) return options.versionControl === "numbered" ? `${path}.~1~` : simple;
  const prefix = `${basename(path)}.~`;
  const entries = await host(budget.context, () => readFuseDirectory(budget.context.fs, parent, { signal: budget.context.signal }));
  let maximum = "0";
  for (const rawEntry of entries) {
    const entry = { name: new TextDecoder("utf-8", { fatal: true }).decode(rawEntry.name) };
    budget.file();
    { const c = budget.checkpoint(); if (c) await c; }
    if (!entry.name || /[/\0]/u.test(entry.name) || entry.name === "." || entry.name === "..") throw new ToolError("unsafe directory entry in backup directory");
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith("~")) continue;
    const version = entry.name.slice(prefix.length, -1);
    budget.step(version.length);
    { const c = budget.checkpoint(); if (c) await c; }
    if (!/^[1-9]\d*$/u.test(version)) continue;
    if (version.length > maximum.length || version.length === maximum.length && version > maximum) maximum = version;
  }
  if (maximum === "0" && options.versionControl !== "numbered") return simple;
  // Decimal increment avoids converting arbitrarily long versions to BigInt.
  let position = maximum.length - 1;
  while (position >= 0 && maximum[position] === "9") position--;
  const next = position < 0 ? `1${"0".repeat(maximum.length)}`
    : `${maximum.slice(0, position)}${Number(maximum[position]) + 1}${"0".repeat(maximum.length - position - 1)}`;
  return `${path}.~${next}~`;
}

export async function authorizeOutputs(paths: readonly (string | undefined)[], targets: ReadonlySet<string>, input: string | undefined, budget: Budget): Promise<void> {
  const outputs = new Set<string>();
  for (const path of paths) {
    if (path === undefined) continue;
    budget.step();
    if (targets.has(path) || outputs.has(path) || path === input) throw new ToolError(`patch output aliases a target, input, or another output: ${path}`);
    outputs.add(path);
    regular(await inspect(budget, path), path);
  }
}

function rank(name: string): readonly number[] {
  return [name.split("/").length, byteLength(name.split("/").at(-1)!), byteLength(name)];
}

export async function candidateStat(path: string, budget: Budget): Promise<FuseStat | undefined> {
  budget.step();
  { const c = budget.checkpoint(); if (c) await c; }
  try { return await host(budget.context, () => statFusePath(budget.context.fs, path, { signal: budget.context.signal })); }
  catch (error) { if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || isFsError(error, "ELOOP")) return undefined; throw error; }
}

export async function selectTarget(authorized: AuthorizedPatch<unknown, unknown>, exists: (path: string) => Promise<boolean>, budget: Budget): Promise<string> {
  const present: string[] = [];
  for (const candidate of authorized.candidates) {
    budget.step();
    if (await exists(resolvePath(budget.context.cwd, candidate))) present.push(candidate);
  }
  if (authorized.posix) return present[0] ?? authorized.candidates[0]!;
  const candidates = present.length ? present : [...authorized.candidates];
  const missingParents = new Map<string, number>();
  if (!present.length) for (const candidate of candidates) {
    let missing = 0;
    for (let parent = dirname(resolvePath(budget.context.cwd, candidate)); parent !== "/"; parent = dirname(parent)) {
      if (await exists(parent)) break;
      missing++;
    }
    missingParents.set(candidate, missing);
  }
  candidates.sort((left, right) => {
    const missing = (missingParents.get(left) ?? 0) - (missingParents.get(right) ?? 0);
    if (missing) return missing;
    const leftRank = rank(left);
    const rightRank = rank(right);
    for (let index = 0; index < leftRank.length; index++) {
      const order = leftRank[index]! - rightRank[index]!;
      if (order) return order;
    }
    return 0;
  });
  return candidates[0]!;
}

export async function ensureParents(path: string, budget: Budget, publication: PatchPublication): Promise<void> {
  const missing: string[] = [];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const stat = await inspect(budget, parent);
    if (stat) {
      if (stat.type !== "directory") throw new ToolError(`not a directory: ${parent}`);
      break;
    }
    if (parent === "/") throw new ToolError("filesystem root does not exist");
    missing.push(parent);
  }
  for (const parent of missing.reverse()) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    await inspect(budget, parent);
    await host(budget.context, () => publication.mkdir(parent));
  }
}

export async function pruneDirectories(parents: ReadonlySet<string>, budget: Budget, publication: PatchPublication): Promise<void> {
  for (const parent of [...parents].sort((left, right) => right.split("/").length - left.split("/").length)) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    const stat = await inspect(budget, parent);
    budget.context.signal.throwIfAborted();
    if (!stat) continue;
    if (stat.type !== "directory") throw new ToolError(`pruning path changed type: ${parent}`);
    try {
      const entries = await host(budget.context, () => readFuseDirectory(budget.context.fs, parent, { signal: budget.context.signal }));
      budget.step(entries.length);
      if (entries.length) continue;
      try { await publication.prune(parent); }
      catch (error) {
        budget.context.signal.throwIfAborted();
        if (!isFsError(error, "ENOTEMPTY")) throw error;
      }
    } catch (error) {
      budget.context.signal.throwIfAborted();
      if (isFsError(error, "ENOENT")) continue;
      if (isFsError(error) || error instanceof ToolError) throw error;
      throw new ToolError(`cannot prune directory ${parent}: ${publicDiagnosticMessage(error, budget.context.onInternalError)}`);
    }
  }
}
