import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { isFsError, resolveFusePath, statFusePath, realpathFusePath, readlinkFusePath, iterateFuseDirectory, type FuseEntry, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { encodeEntry,type Entry } from "./format.js";
import { scanSparse } from "./sparse.js";
import { quoteName } from "./listing.js";
import { Exclusions,type Operand,type TarOptions } from "./options.js";
import { VcsIgnores, type IgnoreFile } from "./vcs-ignores.js";
import { recordPadding } from "./stream.js";
import { TransformedNames } from "./transform.js";
import { dirname,readBytes,resolvePath,type ByteSource,type CommandContext,type DirectoryEntry } from "safe-bash-contracts";
import { escapeText } from "safe-bash-contracts/escaping";
import { compareByteArrays,encodeBytes,equalBytes } from "safe-bash-io-engine/byte-encoding";
import { Budget,checkPath,display,fail,fileSource,maybeStat,operation,vfsPath } from "safe-bash-io-engine/commands/archive/internal";

import { ArchiveMetadataMap } from "safe-bash-io-engine/commands/archive/metadata";
import { ManifestStorage, type ManifestBacking, type SourceEntry } from "./manifest-storage.js";

async function failedRead(context: CommandContext, options: TarOptions, budget: Budget, name: string, error: unknown): Promise<void> {
  context.signal.throwIfAborted();
  if (!options.ignoreFailedRead || !isFsError(error) || !["ENOENT", "EACCES", "EPERM", "ENOTDIR", "EIO", "ESTALE"].includes(error.code)) throw error;
  await budget.output(`tar: ${escapeText(display(name), "diagnostic")}: Warning: ${escapeText(display(publicDiagnosticMessage(error, context.onInternalError)), "diagnostic")}\n`, true);
}

function safeName(name: string): string {
  const relative = name.replace(/^\/+/u, "");
  const components = relative.split("/");
  return components.slice(components.lastIndexOf("..") + 1).join("/") || ".";
}

interface ManifestResult<Entries> { entries: Entries; missingMembers: boolean; output?: string; outputStat?: FuseEntry }
export function manifest(context: CommandContext, options: TarOptions, budget: Budget): Promise<ManifestResult<SourceEntry[]>>;
export function manifest(context: CommandContext, options: TarOptions, budget: Budget, backing: ManifestBacking): Promise<ManifestResult<ManifestStorage>>;
export async function manifest(context: CommandContext, options: TarOptions, budget: Budget, backing?: ManifestBacking): Promise<ManifestResult<SourceEntry[] | ManifestStorage>> {
  const exclusions = new Exclusions(options.excludes, budget.limits.maxPatternSteps);
  const vcsIgnores = options.excludeVcsIgnores ? new VcsIgnores(context, budget.limits) : undefined;
  const transformedNames = new TransformedNames(context, options.transforms, budget.limits);
  const storage = new ManifestStorage(context, backing);
  let archiveBytes = 1024;
  let missingMembers = false;
  let output: string | undefined;
  let outputStat: FuseEntry | undefined;
  if (options.archive !== "-") {
    const path = vfsPath(context.cwd, options.archive);
    try { outputStat = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: false }); }
    catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
    if (outputStat && outputStat.attr.type !== "file") fail("output archive must be a regular file, not a symlink or directory");
    const parent = await operation(context, () => realpathFusePath(context.fs, dirname(path), { signal: context.signal }));
    output = resolvePath(parent, path.slice(path.lastIndexOf("/") + 1));
  }
  const visit = async (path: string, name: string, depth: number, explicit: boolean, ancestors: readonly string[], operand: Operand, ignores: readonly IgnoreFile[], origin?: FuseStat): Promise<void> => {
    checkPath(name, budget.limits);
    if (depth > budget.limits.maxDepth) fail("source traversal depth limit exceeded");
    await budget.member();
    if (exclusions.matches(name, operand.excludeCount) || await vcsIgnores?.matches(name, ignores)) return;
    let node;
    try { node = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: options.dereference }); }
    catch (error) {
      if (options.mode === "c" && isFsError(error) && error.code === "ENOENT") {
        await budget.output(`tar: ${escapeText(display(name), "diagnostic")}: ${options.ignoreFailedRead ? "Warning: " : ""}Cannot stat: No such file or directory\n`, true);
      } else await failedRead(context, options, budget, name, error);
      missingMembers = true;
      return;
    }
    const stat = node.attr;
    if (options.oneFileSystem && (stat.identityDomain === undefined || stat.dev === undefined)) fail("filesystem lacks device identity for --one-file-system");
    const crossDevice = origin !== undefined && (stat.identityDomain !== origin.identityDomain || stat.dev !== origin.dev);
    if (options.oneFileSystem && crossDevice && stat.type !== "directory") return;
    if (options.newer && stat.type !== "directory") {
      if (stat.mtimeNs === undefined || (options.newer.ctime && stat.ctimeNs === undefined)) fail("filesystem lacks timestamps for date selection");
      const threshold = options.newer.seconds * 1e9;
      if (Number(stat.mtimeNs) <= threshold && (!options.newer.ctime || Number(stat.ctimeNs) <= threshold)) return;
    }
    let canonical: string;
    try { canonical = stat.type === "symlink" ? path : await operation(context, () => realpathFusePath(context.fs, path, { signal: context.signal })); }
    catch (error) { await failedRead(context, options, budget, name, error); missingMembers = true; return; }
    if (stat.type === "directory" && ancestors.includes(canonical)) fail(`source directory cycle: ${display(name)}`);
    if (output && (canonical === output || (outputStat && node.ino === outputStat.ino))) {
      if (explicit) fail(`input is the output archive: ${display(name)}`);
      await budget.output(`tar: ${escapeText(display(name), "diagnostic")}: file is the archive; not included\n`, true);
      return;
    }
    if (options.snapshot && canonical === vfsPath(context.cwd, options.snapshot)) return;
    if (stat.type !== "file" && stat.type !== "directory" && stat.type !== "symlink") fail(`unsupported source type: ${display(name)}`);
    const rawName = stat.type === "directory" && !name.endsWith("/") ? `${name}/` : name;
    const transformedName = options.transforms.length ? await transformedNames.apply(rawName) : rawName;
    if (!transformedName || transformedName.split("/").includes("..")) fail(`unsafe transformed member name: ${display(transformedName)}`);
    if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("entry byte limit exceeded");
    if (stat.mtimeNs === undefined && options.metadata.mtime === undefined) fail("filesystem lacks archive source modification time");
    const entry: Entry = {
      name: stat.type === "directory" && !transformedName.endsWith("/") ? `${transformedName}/` : transformedName,
      type: stat.type === "directory" ? "5" : stat.type === "symlink" ? "2" : "0",
      linkname: "", size: stat.type === "file" ? Number(stat.size) : 0,
      mode: options.metadata.mode?.({ type: stat.type, mode: stat.mode ?? (stat.type === "directory" ? 0o755 : 0o644) }) ?? ((stat.mode ?? (stat.type === "directory" ? 0o755 : 0o644)) & 0o7777), uid: options.metadata.uid ?? stat.uid ?? 0, gid: options.metadata.gid ?? stat.gid ?? 0,
      mtime: options.format !== "pax" ? Math.floor(options.metadata.mtime ?? (Number(stat.mtimeNs! / 1_000_000_000n) + Number(stat.mtimeNs! % 1_000_000_000n) / 1e9)) : options.metadata.mtime ?? (Number(stat.mtimeNs! / 1_000_000_000n) + Number(stat.mtimeNs! % 1_000_000_000n) / 1e9),
    };
    if (options.metadata.uname !== undefined) entry.uname = options.metadata.uname;
    if (options.metadata.gname !== undefined) entry.gname = options.metadata.gname;
    if (options.format === "pax" && stat.atimeNs !== undefined) entry.atime = (Number(stat.atimeNs / 1_000_000_000n) + Number(stat.atimeNs % 1_000_000_000n) / 1e9);
    let sourceLink: string | undefined;
    if (stat.type === "symlink") {
      try { entry.linkname = await operation(context, () => readlinkFusePath(context.fs, path, { signal: context.signal })); }
      catch (error) { await failedRead(context, options, budget, name, error); missingMembers = true; return; }
      sourceLink = entry.linkname;
      if (options.transforms.length) entry.linkname = await transformedNames.apply(entry.linkname, "s");
      checkPath(entry.linkname, budget.limits);
    }
    const archivePath = resolvePath("/", entry.name);
    await storage.bind(archivePath, node, entry, rawName);
    if (entry.type === "1" && options.transforms.length) entry.linkname = await transformedNames.apply(entry.linkname, "h");
    if (stat.type === "file") {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > budget.limits.maxEntryBytes) fail("entry byte limit exceeded");
      if (entry.size > budget.limits.maxTotalBytes - budget.totalBytes) fail("total payload byte limit exceeded");
      budget.totalBytes += entry.size;
    }
    if (options.metadata.preserveAtime && (entry.type === "0" || entry.type === "5")) {
      if (stat.atimeNs === undefined || stat.mtimeNs === undefined || !context.fs.setattr) fail("filesystem does not support preserving source access times");
    }
    const headers = encodeEntry(entry, budget.limits, options.format);
    archiveBytes += headers.reduce((size, header) => size + header.length, 0) + Math.ceil(entry.size / 512) * 512;
    const recursion = stat.type === "directory" && !(options.oneFileSystem && crossDevice) && (operand.recursion ?? options.recursion);
    await storage.append({ path, canonical, stat, ino: node.ino, entry, recursion, ...(sourceLink === undefined ? {} : { sourceLink }) });
    if (recursion) {
      const childIgnores = vcsIgnores ? [...ignores.filter(file => file.recursive), ...await vcsIgnores.read(canonical)] : [];
      const maxEntries = budget.limits.maxMembers - budget.members;
      const children = async function* (): AsyncIterable<DirectoryEntry> {
        if (!backing) {
          let items: Awaited<ReturnType<typeof readDirectory>>;
          const pending = readDirectory(context.fs, path, { signal: context.signal, ...(context.memoryBudget ? { memoryBudget: context.memoryBudget } : {}),
            ...(Number.isFinite(maxEntries) ? { maxEntries } : {}) });
          try { items = await operation(context, () => pending); }
          catch (error) {
            void pending.then(entries => entries[Symbol.dispose](), () => {});
            await failedRead(context, options, budget, name, error); missingMembers = true; return;
          }
          using listing = items;
          if (listing.length > maxEntries) fail("member/header limit exceeded");
          if (options.sort === "name") {
            const release = context.memoryBudget?.reserve(16 * listing.length);
            try { listing.sort((a, b) => compareByteArrays(encodeBytes(a.name), encodeBytes(b.name))); }
            finally { release?.(); }
          }
          yield* listing;
          return;
        }
        const ordered = options.sort === "name" ? new ArchiveMetadataMap<DirectoryEntry>(backing.factory, context.signal) : undefined;
        let count = 0;
        try {
          const iterator = iterateFuseDirectory(context.fs, path, { signal: context.signal })[Symbol.asyncIterator]();
          try {
            while (true) {
              let next;
              try { next = await iterator.next(); }
              catch (error) { await failedRead(context, options, budget, name, error); missingMembers = true; break; }
              if (next.done) break;
              const item = next.value;
              const child = { name: new TextDecoder("utf-8", { fatal: true }).decode(item.name), type: item.type };
              if (++count > maxEntries) fail("member/header limit exceeded");
              if (ordered) await ordered.set(Array.from(encodeBytes(child.name), byte => byte.toString(16).padStart(2, "0")).join(""), child);
              else yield child;
            }
          } finally { await iterator.return?.(undefined); }
          if (ordered) for await (const [, child] of ordered.sortedEntries()) yield child;
        } finally { await ordered?.close(); }
      };
      let cache = false;
      if (options.excludeCaches) {
        const tag = resolvePath(canonical, "CACHEDIR.TAG");
        const tagExists = await maybeStat(context, tag);
        const tagStat = tagExists ? await operation(context, () => statFusePath(context.fs, tag, { signal: context.signal })) : undefined;
        if (tagStat?.type === "file") {
          const signature = encodeBytes("Signature: 8a477f597d28d172789f06886806bc55");
          let offset = 0;
          for await (const chunk of readBytes(fileSource(context, tag, budget.limits), context.signal)) {
            const length = Math.min(chunk.length, signature.length - offset);
            if (!equalBytes(encodeBytes(chunk.subarray(0, length)), signature.subarray(offset, offset + length))) break;
            offset += length;
            if (offset === signature.length) { cache = true; break; }
          }
        }
      }
      for await (const child of children()) {
        if (!child.name || child.name === "." || child.name === ".." || /[/\0]/u.test(child.name)) fail("invalid filesystem directory entry");
        if (cache && child.name !== "CACHEDIR.TAG") continue;
        await visit(resolvePath(canonical, child.name), `${rawName}${child.name}`, depth + 1, false, [...ancestors, canonical], operand, childIgnores, origin ?? stat);
      }
    }
  };
  for (const operand of options.operands) {
    const base = await operation(context, () => statFusePath(context.fs, operand.cwd, { signal: context.signal }));
    if (base.type !== "directory") fail(`not a directory: ${display(operand.cwd)}`);
    if (operand.name.startsWith("/")) await budget.output("tar: removing leading '/' from member names\n", true);
    if (operand.name.split("/").includes("..")) await budget.output("tar: removing member-name prefix through '..'\n", true);
    await visit(vfsPath(operand.cwd, operand.name), safeName(operand.name), 0, true, [], operand, vcsIgnores ? await vcsIgnores.read(operand.cwd) : []);
  }
  if (options.mode === "c" && !options.sparse) recordPadding(archiveBytes, options.recordSize, budget.limits.maxArchiveBytes);
  return { entries: backing ? storage : storage.entries, missingMembers, ...(output === undefined ? {} : { output }), ...(outputStat === undefined ? {} : { outputStat }) };
}

function checkSource(source: SourceEntry, current: FuseEntry): void {
  if (current.ino !== source.ino || current.attr.type !== source.stat.type ||
    (source.stat.type !== "directory" && (current.attr.size !== source.stat.size || current.attr.mtimeNs !== source.stat.mtimeNs || current.attr.ctimeNs !== source.stat.ctimeNs || current.attr.mode !== source.stat.mode))) fail(`source changed while archiving: ${display(source.entry.name)}`);
}

async function unchanged(context: CommandContext, source: SourceEntry): Promise<void> {
  const current = await resolveFusePath(context.fs, source.path, { signal: context.signal, followFinal: source.stat.type !== "symlink" });
  try {
    const attr = source.stat.type === "directory" ? current.attr
      : await context.fs.getattr(current.ino, undefined, { ...(source.stat.revision ? { expected: source.stat.revision } : {}), signal: context.signal }).catch(error => {
        context.signal.throwIfAborted();
        if (isFsError(error) && error.code === "EAGAIN") fail(`source changed while archiving: ${display(source.entry.name)}`);
        throw error;
      });
    checkSource(source, { ino: current.ino, attr });
    if (source.stat.type !== "symlink" && source.canonical !== new TextDecoder("utf-8", { fatal: true }).decode(current.canonicalPath.bytes())) fail(`source changed while archiving: ${display(source.entry.name)}`);
    if (source.stat.type === "symlink" && await readlinkFusePath(context.fs, source.path, { signal: context.signal }) !== source.sourceLink) fail("source symlink changed while archiving");
  } finally { await current.forget(); }
}

export async function* createArchive(context: CommandContext, entries: Iterable<SourceEntry> | AsyncIterable<SourceEntry>, options: TarOptions, budget: Budget, backing?: ManifestBacking, onFailedRead?: () => void): ByteSource {
  let headers = 0;
  const skipped = new Set<string>();
  for await (const source of entries) {
    if (source.entry.type === "1" && skipped.has(source.entry.linkname)) {
      skipped.add(source.entry.name);
      await budget.output(`tar: ${escapeText(display(source.entry.name), "diagnostic")}: Warning: hardlink target was not archived\n`, true);
      onFailedRead?.();
      continue;
    }
    let sparse: Awaited<ReturnType<typeof scanSparse>> | undefined;
    let fh: Awaited<ReturnType<typeof context.fs.open>> | undefined;
    try {
      await unchanged(context, source);
      sparse = options.sparse && source.entry.type === "0" ? await scanSparse(context, source, budget.limits) : undefined;
      if (options.sparse) await unchanged(context, source);
      if (source.entry.type === "0") {
        fh = await context.fs.open(source.ino, { signal: context.signal });
        checkSource(source, { ino: source.ino, attr: await context.fs.getattr(source.ino, fh, { ...(source.stat.revision ? { expected: source.stat.revision } : {}), signal: context.signal }) });
      }
    } catch (error) {
      if (fh !== undefined) await context.fs.release(source.ino, fh);
      context.signal.throwIfAborted();
      if (isFsError(error) && error.code === "EAGAIN") fail(`source changed while archiving: ${display(source.entry.name)}`);
      await failedRead(context, options, budget, source.entry.name, error);
      onFailedRead?.(); skipped.add(source.entry.name);
      continue;
    }
    skipped.delete(source.entry.name);
    try {
      const storedSize = sparse ? sparse.blocks.reduce((sum, block) => sum + block.size, 0) : source.entry.size;
      const encoded = encodeEntry(sparse ? { ...source.entry, size: storedSize, sparse } : source.entry, budget.limits, options.format);
      headers += Math.floor(encoded.length / 3) + 1;
      if (headers > budget.limits.maxMembers) fail("member/header limit exceeded");
      for (const chunk of encoded) if (chunk.length) yield chunk;
      if (options.verbose) await budget.output(`${quoteName(source.entry.name, options.quotingStyle, context.env)}\n`, options.archive === "-");
      if (source.dump !== undefined) {
        const bytes = encodeBytes(source.dump);
        yield bytes;
        const padding = (512 - bytes.length % 512) % 512;
        if (padding) yield new Uint8Array(padding);
      }
      if (source.entry.type === "0") {
        let bytes = 0, sparseBlock = 0, written = 0;
        let readFailed = false;
        const { fs, signal } = context;
        while (true) {
          let chunk: Uint8Array;
          try { chunk = await fs.read(source.ino, fh!, BigInt(bytes), budget.limits.chunkSize, { signal }); }
          catch (error) {
            await failedRead(context, options, budget, source.entry.name, error);
            onFailedRead?.(); readFailed = true;
            // The header is already streamed. Pad its remaining payload so the
            // next member is still readable, as GNU tar does after read errors.
            while (written < storedSize) {
              const padding = new Uint8Array(Math.min(budget.limits.chunkSize, storedSize - written));
              yield padding;
              written += padding.length;
            }
            break;
          }
          if (!chunk.length) break;
          if (chunk.length > budget.limits.chunkSize || chunk.length > source.entry.size - bytes) fail(`source grew while archiving: ${display(source.entry.name)}`);
          if (sparse) {
            while (sparseBlock < sparse.blocks.length) {
              const block = sparse.blocks[sparseBlock]!;
              if (block.offset >= bytes + chunk.length) break;
              const start = Math.max(bytes, block.offset), end = Math.min(bytes + chunk.length, block.offset + block.size);
              if (start < end) { yield chunk.subarray(start - bytes, end - bytes); written += end - start; }
              if (block.offset + block.size > bytes + chunk.length) break;
              sparseBlock++;
            }
          } else { yield chunk; written += chunk.length; }
          bytes += chunk.length;
        }
        if (!readFailed && bytes !== source.entry.size) fail(`source shrank while archiving: ${display(source.entry.name)}`);
        try { await unchanged(context, source); }
        catch (error) { await failedRead(context, options, budget, source.entry.name, error); onFailedRead?.(); }
        const padding = (512 - storedSize % 512) % 512;
        if (padding) yield new Uint8Array(padding);
      }
    } finally { if (fh !== undefined) await context.fs.release(source.ino, fh); }
  }
  if (options.metadata.preserveAtime) {
    const restored = backing ? new ArchiveMetadataMap<boolean>(backing.factory, context.signal) : new Map<string, boolean>();
    for await (const source of entries) {
      if (skipped.has(source.entry.name)) continue;
      if ((source.entry.type !== "0" && source.entry.type !== "5" && source.entry.type !== "D") || await restored.has(source.path)) continue;
      await unchanged(context, source);
      await operation(context, () => context.fs.setattr!(source.ino, { atimeNs: source.stat.atimeNs!, mtimeNs: source.stat.mtimeNs! }, undefined, { signal: context.signal }));
      await restored.set(source.path, true);
    }
  }
  yield new Uint8Array(1024);
}
