import { BytePath } from "@poe-code/safe-fs";
import type { FusePath } from "@poe-code/safe-fs/runtime-core";
import { zipSourceName } from "./names.js";
import { dirname,type FuseEntry,type FuseStat } from "safe-bash-contracts";
import { fail,type Budget } from "safe-bash-io-engine/commands/archive/internal";
import type { ZipScope } from "./safety.js";

export interface ZipMoveSource {
  readonly path: string;
  readonly rawPath?: Uint8Array;
  readonly source: string;
  readonly parent: FuseEntry;
  expected: FuseEntry;
}

export async function inspectZipMoveSource(scope: ZipScope, path: FusePath, source: string): Promise<ZipMoveSource> {
  const { fs } = scope.context;
  const expected = await scope.stat(path);
  if (!expected?.attr.revision) fail("ZIP move requires retained source identity and revision");
  const rawPath = expected.canonicalPath.bytes();
  const parent = await scope.stat(new BytePath(rawPath.slice(0, Math.max(1, rawPath.lastIndexOf(47)))));
  if (!parent || parent.attr.type !== "directory") fail("ZIP move requires retained source identity and revision");
  if (expected.attr.type === "directory" ? !fs.rmdir : !fs.unlink) fail("ZIP conditional source removal unavailable");
  return { path: zipSourceName(rawPath), rawPath, source, parent, expected };
}

export interface ZipMoveBacking {
  createMap<T>(): {
    get(key: string): Promise<T | undefined>;
    set(key: string, value: T): Promise<void>;
    sortedEntries(): AsyncIterable<[string, T]>;
  };
  identityKey(stat: FuseEntry): string;
}

export async function removeZipSources(scope: ZipScope, sources: Iterable<ZipMoveSource> | AsyncIterable<ZipMoveSource>, budget: Budget, quiet: boolean, backing?: ZipMoveBacking): Promise<void> {
  const { fs, signal } = scope.context;
  const buffered: [string, ZipMoveSource][] = [];
  const pending = backing?.createMap<ZipMoveSource>();
  const revisions = backing?.createMap<FuseStat>();
  const memoryRevisions = new Map<FuseEntry["ino"], FuseStat>();
  let sequence = 0;
  for await (const entry of sources) {
    signal.throwIfAborted();
    const depth = entry.path.split("/").length;
    const key = `${entry.expected.attr.type === "directory" ? 1 : 0}:${String(Number.MAX_SAFE_INTEGER - depth).padStart(16, "0")}:${String(sequence++).padStart(16, "0")}`;
    if (pending) await pending.set(key, entry); else buffered.push([key, entry]);
  }
  const ordered = pending ? pending.sortedEntries() : buffered.sort((a, b) => a[0].localeCompare(b[0]));
  for await (const [, entry] of ordered) {
    try {
      const attr = revisions ? await revisions.get(backing!.identityKey(entry.expected)) : memoryRevisions.get(entry.expected.ino);
      const expected = attr ?? entry.expected.attr;
      const parent = await scope.stat(entry.rawPath ? new BytePath(entry.rawPath.slice(0, Math.max(1, entry.rawPath.lastIndexOf(47)))) : dirname(entry.path));
      try {
      if (!parent || parent.ino !== entry.parent.ino || !expected.revision) fail("ZIP source parent changed before removal");
      const operation = expected.type === "directory" ? fs.rmdir : fs.unlink;
      if (!operation) fail("ZIP conditional source removal unavailable");
      const receipt = await scope.operation(() => operation.call(fs, entry.parent.ino,
        entry.rawPath ? entry.rawPath.slice(entry.rawPath.lastIndexOf(47) + 1) : new TextEncoder().encode(entry.path.slice(entry.path.lastIndexOf("/") + 1)), { signal, ancestors: parent.ancestors, expected: expected.revision!, returnReceipt: true }));
      if (!receipt) fail("ZIP source removal receipt unavailable");
      for (const [changed, stat] of [[entry.expected, receipt.entry], [entry.parent, receipt.parent]] as const) {
        if (revisions) await revisions.set(backing!.identityKey(changed), stat);
        else memoryRevisions.set(changed.ino, stat);
      }
      } finally { if (parent) await scope.forget(parent); }
    } catch {
      signal.throwIfAborted();
      if (entry.expected.attr.type !== "directory" && !quiet) await budget.output(`\tzip warning: error deleting ${entry.source}\n`);
    }
  }
}
