import { FsError, basename, dirname, type CommandContext } from "safe-bash-contracts";
import { compareCopyIdentity } from "safe-bash-contracts/filesystem-identity";
import type { FuseEntry, ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import type { DirectoryReader } from "./directory-admission.js";
import { codeOf, UsageError } from "../internal.js";

export interface CopyBackup {
  readonly mode: "simple" | "numbered" | "existing";
  readonly suffix: string;
}

export function matchBackupMode(control: string): CopyBackup["mode"] | "none" {
  const aliases: Readonly<Record<string, CopyBackup["mode"] | "none">> = {
    none: "none", off: "none", numbered: "numbered", t: "numbered",
    existing: "existing", nil: "existing", simple: "simple", never: "simple",
  };
  if (Object.hasOwn(aliases, control)) return aliases[control]!;
  const matches = Object.keys(aliases).filter(alias => alias.startsWith(control));
  if (matches.length && new Set(matches.map(alias => aliases[alias])).size === 1) return aliases[matches[0]!]!;
  throw new UsageError(`${matches.length ? "ambiguous" : "invalid"} argument '${control}' for 'backup type'`);
}

export function normalizeBackupSuffix(suffix: string | undefined): string {
  return !suffix || suffix.includes("/") ? "~" : suffix;
}

/** The caller retains the destination walk through publication. Its final
 * binding supplies the parent and name without resolving the destination again. */
export async function prepareCopyBackup(context: CommandContext, target: string, current: ResolvedFusePath,
  backup: CopyBackup, readDirectory: DirectoryReader, sources: readonly FuseEntry[], sameFile = false) {
  const binding = current.ancestors.at(-1);
  if (!binding || !current.attr.revision) throw new FsError("ENOTSUP", { path: target });
  let highest = 0n;
  if (backup.mode !== "simple") {
    const prefix = basename(target) + ".~";
    using entries = await readDirectory(context, dirname(target));
    for (const entry of entries) {
      if (!entry.name.startsWith(prefix) || !entry.name.endsWith("~")) continue;
      const digits = entry.name.slice(prefix.length, -1);
      if (!/^[1-9][0-9]*$/.test(digits)) continue;
      const number = BigInt(digits);
      if (number > highest) highest = number;
    }
  }
  const numbered = backup.mode === "numbered" || highest > 0n;
  const suffix = numbered ? `.~${highest + 1n}~` : backup.suffix;
  const name = new TextEncoder().encode(basename(target) + suffix);
  const parent = binding.parent, signal = context.signal;
  let prior: FuseEntry | undefined;
  try { prior = await context.fs.lookup(parent, name, { signal }); }
  catch (error) { signal.throwIfAborted(); if (codeOf(error) !== "ENOENT") throw error; }
  try {
    if (prior) {
      if (numbered) throw new FsError("EEXIST", { path: target + suffix });
      if (prior.attr.type === "directory") throw new FsError("EISDIR", { path: target + suffix });
      if (!prior.attr.revision) throw new FsError("ENOTSUP", { path: target + suffix });
      for (const candidate of [current, ...sources]) {
        const identity = await compareCopyIdentity(context.fs, candidate, prior, { signal });
        if (identity !== "distinct") throw new FsError(identity === "same" ? "EINVAL" : "ENOTSUP", { path: target + suffix, message: "backup would overwrite source or destination" });
      }
    }
    if (sameFile) return { parent, name, path: target + suffix, options: {
      expected: prior?.attr.revision ?? null, ancestors: current.ancestors.slice(0, -1), signal,
    } };
    return { parent, name: binding.name, path: target + suffix, options: {
      expected: current.attr.revision, ancestors: current.ancestors.slice(0, -1), signal,
      backup: { parent, name, expected: prior?.attr.revision ?? null, rename: true },
    } };
  } finally { if (prior) await context.fs.forget(prior.ino, 1); }
}
