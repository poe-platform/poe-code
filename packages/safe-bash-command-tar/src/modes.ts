import { prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import type { FuseEntry } from "@poe-code/safe-fs/runtime-core";
import { readVolumes } from "./volumes.js";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { dirname } from "@poe-code/safe-fs/core";
import { isFsError, resolveFusePath, resolveFuseParent, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { ArchiveMetadataMap } from "safe-bash-io-engine/commands/archive/metadata";
import { createArchiveScratchFactory } from "safe-bash-io-engine/commands/archive/scratch";
import type { SourceEntry } from "./manifest-storage.js";
import { createArchive,manifest } from "./create.js";
import { readArchive } from "./extract.js";
import { wholeSeconds } from "./format.js";
import { entryBody } from "./sparse.js";
import { quoteName } from "./listing.js";
import type { TarOptions } from "./options.js";
import { autodetected,compressed,Reader,recordPadding } from "./stream.js";
import { resolvePath,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { encodeBytes,equalBytes } from "safe-bash-io-engine/byte-encoding";
import { bounded,Budget,display,fail,fileSource,maybeStat,operation,vfsPath } from "safe-bash-io-engine/commands/archive/internal";

export async function compareArchive(context: CommandContext, options: TarOptions, budget: Budget, sources?: readonly SourceEntry[]): Promise<number> {
  let different = false;
  const paths = new Map(sources?.map(source => [source.entry.name, source.path]));
  const input = bounded(options.volumes ? readVolumes(context, options, budget) : options.archive === "-" ? context.stdin : fileSource(context, vfsPath(context.cwd, options.archive), budget.limits), budget.limits.maxArchiveBytes, context.signal, budget.limits.chunkSize);
  const source = options.compression ? compressed(input, true, context.signal, budget.limits, options.compression, options.compressionOptions) : autodetected(input, context.signal, budget.limits);
  await readArchive(context, source, options, budget, { async member(entry, reader, selected, root) {
    const difference = async (message: string) => {
      different = true;
      await budget.output(`${display(entry.name)}: ${message}\n`);
    };
    if (!selected) { await reader.discard(entry.size); return; }
    if (entry.name.split("/").includes("..")) fail(`unsafe parent component in member: ${display(entry.name)}`);
    const path = paths.get(entry.name) ?? resolvePath(root, entry.name);
    const stat = await maybeStat(context, path);
    if (!stat) { await difference("File is missing"); await reader.discard(entry.size); return; }
    if (["3", "4", "6"].includes(entry.type)) { await difference("File type differs"); await reader.discard(entry.size); return; }
    const wanted = entry.type === "5" || entry.type === "D" ? "directory" : entry.type === "2" ? "symlink" : "file";
    if (stat.type !== wanted) { await difference("File type differs"); await reader.discard(entry.size); return; }
    if (stat.mode === undefined || stat.mtimeNs === undefined) fail("filesystem lacks metadata required for archive comparison");
    if ((stat.mode & 0o7777) !== entry.mode) await difference("Mode differs");
    if (entry.uid !== undefined) {
      if (stat.uid === undefined) fail("filesystem lacks ownership required for archive comparison");
      if (stat.uid !== entry.uid) await difference("Uid differs");
    }
    if (entry.gid !== undefined) {
      if (stat.gid === undefined) fail("filesystem lacks ownership required for archive comparison");
      if (stat.gid !== entry.gid) await difference("Gid differs");
    }
    if (entry.type !== "2" && entry.mtimeNs !== undefined) {
      // PAX retains nanoseconds even when mtime comes from the integer header field.
      if (entry.pax ? stat.mtimeNs !== entry.mtimeNs : wholeSeconds(stat.mtimeNs) !== wholeSeconds(entry.mtimeNs)) await difference("Mod time differs");
    }
    if (entry.type === "2") {
      if (!context.fs.readlink) fail("filesystem lacks readlink required for archive comparison");
      if (await operation(context, () => readlinkFusePath(context.fs, path, { signal: context.signal })) !== entry.linkname) await difference("Symlink differs");
    } else if (entry.type === "1") {
      if (entry.linkname.split("/").includes("..")) fail("unsafe hardlink target in archive comparison");
      const source = await resolveFusePath(context.fs, path, { signal: context.signal });
      try {
        let target;
        try { target = await resolveFusePath(context.fs, paths.get(entry.linkname) ?? resolvePath(root, entry.linkname), { signal: context.signal }); }
        catch (error) { if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error; }
        try { if (!target || source.ino !== target.ino) await difference("Not linked to archive target"); }
        finally { await target?.forget(); }
      } finally { await source.forget(); }
    } else if (entry.type === "0") {
      if (stat.size !== BigInt(entry.sparse?.size ?? entry.size)) { await difference("Size differs"); await reader.discard(entry.size); return; }
      const actual = new Reader(fileSource(context, path, budget.limits), context.signal);
      let equal = true;
      try {
        for await (const chunk of entryBody(reader, entry, budget.limits.chunkSize)) {
          const bytes = await actual.exact(chunk.length);
          if (!equalBytes(encodeBytes(chunk), bytes)) equal = false;
        }
        if (await actual.take(1)) equal = false;
      } finally { await actual.close(); }
      if (!equal) await difference("Contents differ");
      if (options.verbose) await budget.output(`${quoteName(entry.name, options.quotingStyle, context.env)}\n`);
      return;
    }
    await reader.discard(entry.size);
  } });
  return different ? 1 : 0;
}

export async function mutateArchive(context: CommandContext, options: TarOptions, budget: Budget): Promise<void> {
  if (options.archive === "-") fail("archive mutation requires a named archive");
  if (options.compression) fail("cannot modify compressed archives");
  const { fs, signal } = context;
  const path = vfsPath(context.cwd, options.archive);
  const archive = await resolveFusePath(fs, path, { signal, followFinal: false }).catch(error => {
    if ((options.mode !== "r" && options.mode !== "u") || !isFsError(error) || error.code !== "ENOENT") throw error;
    return undefined;
  });
  const stat = archive?.attr;
  if (stat && (stat.type !== "file" || !stat.revision)) fail("archive mutation requires an existing regular file with revision");
  if (!fs.publish) fail("archive mutation requires atomic publication");
  const parent = await resolveFuseParent(fs, path, { signal });
  const scratch = createArchiveScratchFactory({ context, limits: budget.limits, operation: action => Promise.resolve(action()) }, dirname(path));
  try {
    await scratch.initialize();
    const writer = await scratch();
    const backing = { factory: scratch };
    let changed = !archive;
    let bytes = 0;
    const add = async (part: Uint8Array) => {
      if (part.length > budget.limits.maxArchiveBytes - bytes) fail("archive byte limit exceeded");
      for (let offset = 0; offset < part.length; offset += budget.limits.chunkSize) {
        signal.throwIfAborted();
        await writer.append(part.subarray(offset, offset + budget.limits.chunkSize));
      }
      bytes += part.length;
    };
    const backupSources: FuseEntry[] = [];
    // Seed only actual update candidates; null means absent from the archive.
    // The manifest and timestamp map both spill when their bounded windows fill.
    const update = options.mode === "u" ? await manifest(context, options, budget, backing) : undefined;
    const times = new ArchiveMetadataMap<{ mtimeNs: bigint | undefined; subsecond: boolean } | null>(scratch, signal);
    if (update) for await (const source of update.entries) {
      const name = source.entry.name.endsWith("/") ? source.entry.name.slice(0, -1) : source.entry.name;
      await times.set(name, null);
    }
    const scan = async (inputPath: string, deleting: boolean) => {
      const expected = await resolveFusePath(fs, inputPath, { signal });
      if (expected.attr.type !== "file" || !expected.attr.revision) fail("concatenation source must be a regular archive with retained revision");
      if (expected.attr.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("archive byte limit exceeded");
      if (inputPath !== path && archive?.ino === expected.ino) fail("cannot concatenate an archive to itself");
      backupSources.push(expected);
      const fh = await fs.open(expected.ino, { signal });
      try {
        const validate = async () => {
          await fs.getattr(expected.ino, fh, { expected: expected.attr.revision!, signal }).catch(error => {
            signal.throwIfAborted();
            if (isFsError(error) && error.code === "EAGAIN") fail("archive changed during preparation");
            throw error;
          });
        };
        await validate();
        const range = async function* (start: number, end: number): ByteSource {
          while (start < end) {
            const chunk = await fs.read(expected.ino, fh, BigInt(start), Math.min(budget.limits.chunkSize, end - start), { signal });
            if (!chunk.length || chunk.length > end - start) fail("archive changed during preparation");
            start += chunk.length;
            yield chunk;
          }
        };
        const prefix = new Uint8Array(Number(expected.attr.size < 6n ? expected.attr.size : 6n));
        let prefixOffset = 0;
        for await (const chunk of range(0, prefix.length)) {
          prefix.set(chunk, prefixOffset);
          prefixOffset += chunk.length;
        }
        if (prefix[0] === 31 && prefix[1] === 139
          || prefix[0] === 66 && prefix[1] === 90 && prefix[2] === 104
          || [253, 55, 122, 88, 90, 0].every((byte, index) => prefix[index] === byte)) fail("cannot modify compressed archives");
        // readArchive checks headers and all padding; copying from the same
        // retained handle preserves PAX/long-name records without retaining bodies.
        await readArchive(context, bounded(range(0, Number(expected.attr.size)), budget.limits.maxArchiveBytes, signal, budget.limits.chunkSize), deleting ? options : { ...options, mode: "t", operands: [], excludes: [] }, budget, {
          mutation: true,
          async trailing(start, end) {
            for await (const chunk of range(start, end)) await add(chunk);
          },
          async member(entry, reader, selected, _root, start) {
            const end = reader.position + entry.size + (512 - entry.size % 512) % 512;
            if (!deleting || !selected) for await (const chunk of range(start, end)) await add(chunk);
            else changed = true;
            if (options.mode === "u") {
              const name = entry.name.endsWith("/") ? entry.name.slice(0, -1) : entry.name;
              const prior = await times.get(name);
              if (prior !== undefined && (prior === null || entry.mtimeNs === undefined || (prior.mtimeNs !== undefined && entry.mtimeNs > prior.mtimeNs))) await times.set(name, { mtimeNs: entry.mtimeNs, subsecond: entry.subsecondMtime ?? false });
            }
            await reader.discard(entry.size);
          },
        });
        await validate();
      } finally { try { await fs.release(expected.ino, fh); } finally { await expected.forget(); } }
    };
    if (archive) await scan(path, options.mode === "delete");
    if (options.mode === "A") {
      for (const operand of options.operands) {
        const inputPath = vfsPath(operand.cwd, operand.name);
        if (inputPath === path) fail("cannot concatenate an archive to itself");
        await scan(inputPath, false);
        changed = true;
      }
    } else if (options.mode === "r" || options.mode === "u") {
      const prepared = update ?? await manifest(context, options, budget, backing);
      const entries = { async *[Symbol.asyncIterator]() {
        for await (const source of prepared.entries) {
          if (options.mode === "u") {
            const name = source.entry.name.endsWith("/") ? source.entry.name.slice(0, -1) : source.entry.name;
            const archived = await times.get(name);
            if (archived) {
              if (archived.mtimeNs === undefined) fail("archive lacks mtime required for update");
              const mtimeNs = source.stat.mtimeNs!;
              if ((archived.subsecond ? mtimeNs : wholeSeconds(mtimeNs) * 1_000_000_000n) <= archived.mtimeNs) continue;
            }
          }
          changed = true;
          if (options.backup) backupSources.push({ ino: source.ino, attr: source.stat });
          yield source;
        }
      } };
      // createArchive's final chunk is its terminator. Delay one chunk so it
      // can be replaced by the single terminator shared by all input archives.
      let pending: Uint8Array | undefined;
      for await (const chunk of createArchive(context, entries, options, budget, backing)) {
        if (pending) await add(pending);
        pending = new Uint8Array(chunk);
      }
      if (!pending || pending.length !== 1024 || pending.some(byte => byte !== 0)) fail("invalid archive terminator");
    }
    if (changed) {
      await add(new Uint8Array(1024));
      let padding = recordPadding(bytes, options.recordSize, budget.limits.maxArchiveBytes);
      while (padding > 0) {
        const length = Math.min(padding, budget.limits.chunkSize);
        await add(new Uint8Array(length));
        padding -= length;
      }
      const finished = await writer.finish();
      const source = async function* (): ByteSource {
        for (let offset = 0; offset < finished.size;) {
          const chunk = await finished.read(offset, Math.min(budget.limits.chunkSize, finished.size - offset));
          if (!chunk.length || chunk.length > finished.size - offset) fail("invalid staged archive read");
          offset += chunk.length;
          await writeFileOutput(context, chunk, async () => {});
          yield chunk;
        }
      };
      const backup = options.backup && archive ? await prepareCopyBackup(context, path, archive, options.backup,
        (ctx, directory) => readDirectory(ctx.fs, directory, { signal, ...(ctx.memoryBudget ? { memoryBudget: ctx.memoryBudget } : {}), ...(Number.isFinite(budget.limits.maxMembers) ? { maxEntries: budget.limits.maxMembers } : {}) }), backupSources) : undefined;
      const published = await fs.publish(parent.ino, parent.name, source(), { ...(backup?.options ?? {}), signal, expected: stat?.revision ?? null, maxBytes: budget.limits.maxArchiveBytes, ...(stat?.mode === undefined ? {} : { mode: stat.mode & 0o7777 }) });
      await fs.forget(published.ino, 1);
      if (options.totals) await budget.output(`Total bytes written: ${bytes}\n`, true);
    }
  } finally {
    try { await scratch.close(); }
    finally { try { await parent.forget(); } finally { await archive?.forget(); } }
  }
}
