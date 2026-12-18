import { isFsError, resolveFusePath, resolveFuseParent, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { Budget, checkPath, fail, smallFile, text, vfsPath } from "safe-bash-io-engine/commands/archive/internal";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { dirname, type CommandContext } from "safe-bash-contracts";
import type { SourceEntry } from "./manifest-storage.js";
import type { TarOptions } from "./options.js";

interface DirectorySnapshot { dev: bigint; ino: bigint; names: Set<string> }

export async function prepareIncremental(context: CommandContext, options: TarOptions, budget: Budget, sources: SourceEntry[]) {
  const { fs, signal } = context;
  const path = options.snapshot === undefined ? undefined : vfsPath(context.cwd, options.snapshot);
  let existing: ResolvedFusePath | undefined;
  let since: bigint | undefined;
  const previous = new Map<string, DirectorySnapshot>();
  if (path !== undefined) {
    try { existing = await resolveFusePath(fs, path, { signal, followFinal: false }); }
    catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
    for (const archive of options.volumes ?? [options.archive]) {
      if (archive === "-") continue;
      const archivePath = vfsPath(context.cwd, archive);
      if (path === archivePath) fail("incremental snapshot cannot be the output archive");
      try {
        const output = await resolveFusePath(fs, archivePath, { signal, followFinal: false });
        try { if (existing?.ino === output.ino) fail("incremental snapshot cannot alias the output archive"); }
        finally { await output.forget(); }
      } catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
    }
    if (existing && (existing.attr.type !== "file" || !existing.attr.revision)) fail("incremental snapshot requires a regular file with revision");
    if (existing && options.level !== 0) {
      const data = text(await smallFile(context, path, budget.limits));
      const newline = data.indexOf("\n");
      if (!data.startsWith("GNU tar-") || !data.slice(0, newline).endsWith("-2")) fail("unsupported incremental snapshot format; expected GNU version 2");
      const fields = data.slice(newline + 1).split("\0");
      let index = 0, members = 0;
      const number = () => {
        const value = fields[index++];
        if (!value || ![...value].every(char => "0123456789".includes(char))) fail("invalid incremental snapshot number");
        return BigInt(value);
      };
      const time = () => { const seconds = number(), nanoseconds = number(); if (nanoseconds >= 1_000_000_000n) fail("invalid incremental snapshot time"); return seconds * 1_000_000_000n + nanoseconds; };
      since = time();
      while (index < fields.length - 1) {
        if (++members > budget.limits.maxMembers) fail("incremental snapshot member limit exceeded");
        const nfs = number(); if (nfs > 1n) fail("invalid incremental snapshot filesystem flag");
        time();
        const dev = number(), ino = number(), name = fields[index++];
        if (!name) fail("invalid incremental snapshot directory");
        checkPath(name, budget.limits);
        const names = new Set<string>();
        while (fields[index] !== "") {
          const field = fields[index++];
          if (!field || !"YND".includes(field[0]!)) fail("invalid incremental snapshot directory listing");
          const child = field.slice(1);
          if (!child || child === "." || child === ".." || child.includes("/")) fail("unsafe incremental snapshot child");
          checkPath(child, budget.limits);
          names.add(child);
          if (++members > budget.limits.maxMembers) fail("incremental snapshot member limit exceeded");
        }
        index++;
        if (fields[index++] !== "") fail("invalid incremental snapshot directory terminator");
        previous.set(name, { dev, ino, names });
      }
    }
  }
  const started = BigInt(Date.now()) * 1_000_000n;
  const selected = new Set<SourceEntry>();
  const changedDirectories = new Set<string>();
  for (const source of sources) {
    if (source.stat.type !== "directory") continue;
    const prior = previous.get(source.entry.name.endsWith("/") ? source.entry.name.slice(0, -1) : source.entry.name);
    if (!prior || prior.dev !== (source.stat.dev ?? 0n) || prior.ino !== (source.stat.ino ?? 0n)) changedDirectories.add(source.path);
  }
  for (const source of sources) {
    if (source.stat.type === "directory") { selected.add(source); continue; }
    if (source.stat.mtimeNs === undefined || source.stat.ctimeNs === undefined) fail("filesystem lacks incremental source timestamps");
    const parent = dirname(source.entry.name);
    const prior = previous.get(parent);
    let directory = dirname(source.path), changedParent = changedDirectories.has(directory);
    while (!changedParent && directory !== "/") { directory = dirname(directory); changedParent = changedDirectories.has(directory); }
    if (since === undefined || changedParent || !prior?.names.has(source.entry.name.slice(source.entry.name.lastIndexOf("/") + 1)) || source.stat.mtimeNs >= since || source.stat.ctimeNs >= since) selected.add(source);
  }
  const entriesByPath = new Map(sources.map(source => [source.path, source]));
  const snapshot = [`GNU tar-1.35-2\n${started / 1_000_000_000n}\0${started % 1_000_000_000n}\0`];
  let snapshotBytes = encodeBytes(snapshot[0]!).length;
  if (snapshotBytes > budget.limits.maxFilesFromBytes) fail("incremental snapshot byte limit exceeded");
  const entries: SourceEntry[] = [];
  for (const source of sources) {
    if (!selected.has(source)) continue;
    if (source.stat.type !== "directory" || source.recursion === false) { entries.push(source); continue; }
    using children = await readDirectory(fs, source.path, { signal, ...(context.memoryBudget ? { memoryBudget: context.memoryBudget } : {}), ...(Number.isFinite(budget.limits.maxMembers) ? { maxEntries: budget.limits.maxMembers } : {}) }, true);
    const dump = children.map(child => {
      checkPath(child.name, budget.limits);
      if (!child.name || child.name === "." || child.name === ".." || child.name.includes("/")) fail("unsafe incremental directory child");
      const archived = entriesByPath.get(source.path + (source.path.endsWith("/") ? "" : "/") + child.name);
      return `${child.type === "directory" ? "D" : archived && selected.has(archived) ? "Y" : "N"}${child.name}\0`;
    }).join("") + "\0";
    const size = encodeBytes(dump).length;
    if (size > Math.min(budget.limits.maxPaxBytes, budget.limits.maxEntryBytes) || size > budget.limits.maxTotalBytes - budget.totalBytes) fail("incremental directory byte limit exceeded");
    budget.totalBytes += size;
    entries.push({ ...source, entry: { ...source.entry, type: "D", size }, dump });
    const mtime = source.stat.mtimeNs!;
    const name = source.entry.name.endsWith("/") ? source.entry.name.slice(0, -1) : source.entry.name;
    const record = `0\0${mtime / 1_000_000_000n}\0${mtime % 1_000_000_000n}\0${source.stat.dev ?? 0n}\0${source.stat.ino ?? 0n}\0${name}\0${dump}\0`;
    snapshotBytes += encodeBytes(record).length;
    if (snapshotBytes > budget.limits.maxFilesFromBytes) fail("incremental snapshot byte limit exceeded");
    snapshot.push(record);
  }
  return { entries, async commit() {
    if (path === undefined) return;
    if (!fs.publish) fail("incremental snapshot requires atomic publication");
    const parent = await resolveFuseParent(fs, path, { signal });
    try {
      const bytes = encodeBytes(snapshot.join(""));
      await writeFileOutput(context, bytes, async () => {});
      const published = await fs.publish(parent.ino, parent.name, (async function* () { yield bytes; })(), { signal, expected: existing?.attr.revision ?? null, maxBytes: budget.limits.maxFilesFromBytes, ancestors: parent.ancestors });
      await fs.forget(published.ino, 1);
    } finally { await parent.forget(); }
  } };
}
