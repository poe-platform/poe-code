import { yieldTurn } from "safe-bash-contracts/yield";
import { FsError, type ByteSource, type CommandContext, type FuseFileSystem, type FuseStat } from "safe-bash-contracts";
import { resolveFusePath, resolveFuseParent, readFuseDirectory, readFuseFileStream, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { ResolvedFusePath } from "@poe-code/safe-fs";
import { dirname, joinPath } from "@poe-code/safe-fs/core";
import { codeOf, diagnostic, pathOf } from "./internal.js";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { formats, type CompressionOptions } from "./options.js";
import { chunkBytes, stagingLimit, transform } from "./stream.js";
import { FileOperation } from "./file-operation.js";
import { readGzipHeader, type GzipHeader } from "./gunzip.js";

class XzFileWarning extends PublicDiagnostic {}

const gzipSuffixes = [".gz", ".z", "-gz", "-z", "_z"];
type Parent = Awaited<ReturnType<typeof resolveFuseParent>>;
export interface Operand {
  readonly source: string;
  readonly gzipHeader?: GzipHeader;
  readonly name?: string;
  readonly realSource?: string;
  readonly followSourceSymlink?: boolean;
  readonly sourceStat?: FuseStat;
  readonly sourceEntry?: ResolvedFusePath;
  readonly sourceLink?: ResolvedFusePath;
  readonly sourceParent?: Parent;
  readonly destination?: string;
  readonly destinationEntry?: ResolvedFusePath;
  readonly destinationParent?: Parent;
  readonly fs: FuseFileSystem;
  release(): Promise<void>;
}
function sameSnapshot(first: FuseStat, second: FuseStat): boolean {
  return first.type === second.type && first.size === second.size && first.mode === second.mode
    && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs
    && first.nlink === second.nlink && first.uid === second.uid && first.gid === second.gid;
}
function spelling(entry: ResolvedFusePath): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.canonicalPath.bytes());
}
async function existing(context: CommandContext, path: string): Promise<ResolvedFusePath | undefined> {
  try { return await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: false }); }
  catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "ENOENT") return undefined; throw error; }
}
function outputPath(source: string, options: CompressionOptions): string {
  if (options.format === "xz") {
    const name = source.slice(source.lastIndexOf("/") + 1);
    const suffixes = options.xzFormat === "raw" ? [] : options.decompress
      ? [".xz", ".txz", ".lzma", ".tlz", ".lz"]
      : options.xzFormat === "lzma" ? [".lzma", ".tlz"] : [".xz", ".txz"];
    if (options.suffix) suffixes.push(options.suffix);
    const matched = suffixes.find(suffix => name.length > suffix.length && name.endsWith(suffix));
    if (options.decompress) {
      if (!matched) throw new XzFileWarning(`${source}: Filename has an unknown suffix, skipping`);
      return source.slice(0, -matched.length) + (options.xzFormat !== "raw" && (matched === ".txz" || matched === ".tlz") ? ".tar" : "");
    }
    if (matched) throw new XzFileWarning(`${source}: File already has '${matched}' suffix, skipping`);
    if (options.xzFormat === "raw" && !options.suffix) throw new FsError("EINVAL", { path: source, message: "raw format requires a suffix (use -S or -c)" });
    return source + (options.suffix ?? (options.xzFormat === "lzma" ? ".lzma" : ".xz"));
  }
  if (options.format !== "gzip") {
    if (options.format === "bzip2" && options.decompress) {
      if (source.endsWith(".tbz2")) return source.slice(0, -5) + ".tar";
      if (source.endsWith(".tbz")) return source.slice(0, -4) + ".tar";
    }
    if (options.format === "zstd" && options.decompress && options.suffix === undefined) {
      const tarSuffix = [".tzst", ".tgz", ".txz"].find(suffix => source.endsWith(suffix));
      if (tarSuffix) return source.slice(0, -tarSuffix.length) + ".tar";
    }
    const suffix = options.suffix ?? (options.format === "bzip2" && options.decompress && source.endsWith(".bz") ? ".bz"
      : options.format === "zstd" && options.decompress
        ? [".zst", ".zstd", ".gz", ".xz", ".lzma"].find(suffix => source.endsWith(suffix)) ?? formats.zstd.suffix
      : formats[options.format].suffix);
    if (options.decompress) {
      if (options.format === "bzip2" && !source.endsWith(suffix)) return source + ".out";
      if (!source.endsWith(suffix)) throw new FsError("EINVAL", { path: source, message: `unknown ${options.format} suffix (use -c for stdout)` });
      const destination = source.slice(0, -suffix.length);
      if (destination.endsWith("/")) throw new FsError("EINVAL", { path: source, message: "empty output filename" });
      return destination;
    }
    if (!options.force && source.endsWith(suffix)) throw new FsError("EINVAL", { path: source, message: `already has a ${options.format} suffix (use -f to compress again)` });
    return source + suffix;
  }
  const suffix = options.suffix ?? ".gz";
  const name = source.toLowerCase();
  if (options.decompress) {
    const custom = suffix.length > 0 && name.endsWith(suffix.toLowerCase());
    if (!custom && (name.endsWith(".tgz") || name.endsWith(".taz"))) return source.slice(0, -4) + ".tar";
    const matched = custom ? suffix : gzipSuffixes.find(value => name.endsWith(value));
    if (!matched) throw new FsError("EINVAL", { path: source, message: "unknown gzip suffix (use -c for stdout)" });
    const destination = source.slice(0, -matched.length);
    if (destination === dirname(source) || destination.endsWith("/")) throw new FsError("EINVAL", { path: source, message: "empty output filename" });
    return destination;
  }
  return source + suffix;
}

export async function planOperands(context: CommandContext, options: CompressionOptions, onError?: (error: unknown) => Promise<void>): Promise<Operand[]> {
  const operation = new FileOperation(context);
  try {
    const plans = await operation.run(() => collectOperands({ ...context, fs: operation.fs, signal: operation.signal }, options, onError));
    if (plans instanceof PublicDiagnostic) { await operation.close(); throw plans; }
    let remaining = plans.length;
    if (!remaining) await operation.close();
    return plans.map(plan => {
      let released = false;
      return { ...plan, release: async () => {
        if (released) return;
        released = true;
        if (!--remaining) await operation.close();
      } };
    });
  } catch (error) { await operation.close().catch(() => {}); throw error; }
}

export async function verifyOperandDestinations(context: CommandContext, plans: readonly Operand[]): Promise<void> {
  const check = () => {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    context.signal.throwIfAborted();
  };
  check();
  let bytes = 0;
  for (let index = 0; index < plans.length; index++) {
    if (index % 256 === 0) { if (index) await yieldTurn(context.signal); check(); }
    const parent = plans[index]!.destinationParent;
    // Allow for a parent Map entry, a singleton Set, its entry and string header,
    // including old/new hash tables during growth. UTF-16 uses at most 2 bytes
    // per UTF-8 input byte; source strings and inode tokens remain borrowed.
    if (parent) bytes += 512 + 2 * parent.name.byteLength;
  }
  check();
  if (!bytes) return;
  // Two source Sets, including simultaneous old/new backing tables on rehash.
  const release = context.memoryBudget?.reserve(bytes + plans.length * 256);
  try {
    const sources = new Set<ResolvedFusePath["ino"]>();
    const paths = new Set<string>();
    const destinations = new Map<Parent["ino"], Set<string>>();
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (let index = 0; index < plans.length; index++) {
      if (index % 256 === 0) { if (index) await yieldTurn(context.signal); check(); }
      const plan = plans[index]!;
      if (plan.sourceEntry) sources.add(plan.sourceEntry.ino);
      if (plan.realSource !== undefined) paths.add(plan.realSource);
    }
    for (let index = 0; index < plans.length; index++) {
      if (index % 256 === 0) { if (index) await yieldTurn(context.signal); check(); }
      const plan = plans[index]!;
      const parent = plan.destinationParent;
      if (!parent) continue;
      // Preserve the first source's inode short circuit even for malformed paths.
      if (plan.destinationEntry && plan.destinationEntry.ino === plans[0]?.sourceEntry?.ino) {
        throw new FsError("EINVAL", { path: plan.destination!, message: "overlapping input/output operands" });
      }
      const directory = spelling(parent);
      const name = decoder.decode(parent.name);
      // Path comparison historically consumed a leading BOM; leaf identity did not.
      const leaf = name.charCodeAt(0) === 0xfeff ? name.slice(1) : name;
      if ((plan.destinationEntry && sources.has(plan.destinationEntry.ino)) || paths.has(joinPath(directory, leaf))) {
        throw new FsError("EINVAL", { path: plan.destination!, message: "overlapping input/output operands" });
      }
      let names = destinations.get(parent.ino);
      if (!names) destinations.set(parent.ino, names = new Set());
      if (names.has(name)) {
        throw new FsError("EINVAL", { path: plan.destination!, message: "multiple operands share a destination path" });
      }
      names.add(name);
    }
    check();
  } finally { release?.(); }
}

async function collectOperands(context: CommandContext, options: CompressionOptions, onError?: (error: unknown) => Promise<void>): Promise<Operand[] | PublicDiagnostic> {
  const plans: Operand[] = [];
  const names = [...options.operands];
  for (const list of options.zstdFileLists ?? []) {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let line = "";
    const append = () => {
      const name = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (name.includes("\0")) throw new FsError("EINVAL", { path: list, message: "null byte in file list" });
      if (name) names.push(name);
      line = "";
    };
    for await (const chunk of readFuseFileStream(context.fs, pathOf(context, list), { signal: context.signal })) {
      const text = decoder.decode(chunk, { stream: true });
      let start = 0;
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
        line += text.slice(start, end);
        append();
        start = end + 1;
      }
      line += text.slice(start);
    }
    line += decoder.decode();
    if (line) append();
  }
  // Continue validating operands so a later path error retains precedence.
  const oversized = !onError && options.format === "zstd" && options.zstdTrain && options.stdout && !options.recursive && !options.excludeCompressed && names.length > 65536;
  const pending = names.reverse();
  const directories = new Set<unknown>();
  while (pending.length) {
    const name = pending.pop()!;
    context.signal.throwIfAborted();
    try {
      const base = { fs: context.fs, async release() {} };
      if (options.zstdOutputDirectory?.mirror && !options.stdout && !options.test && options.output === undefined && name.split("/").includes("..")) {
        throw new FsError("EINVAL", { path: name, message: "parent directory (..) is not allowed in mirrored output" });
      }
      if (name === "-" && (options.output === undefined || options.stdout || options.test)) { if (!oversized) plans.push({ ...base, source: "-" }); continue; }
      let source = name === "-" ? "-" : pathOf(context, name);
      let sourceEntry: ResolvedFusePath | undefined;
      let followSourceSymlink = false;
      let sourceLink: ResolvedFusePath | undefined;
      let sourceStat: FuseStat | undefined;
      let realSource: string | undefined;
      let gzipHeader: GzipHeader | undefined;
      if (name !== "-") {
        if (!name) throw new FsError("ENOENT", { path: name });
        if (options.format === "bzip2" && !options.decompress && !options.test
          && [".bz2", ".bz", ".tbz2", ".tbz"].some(suffix => name.endsWith(suffix))) {
          throw new FsError("EINVAL", { path: name, message: "already has a bzip2 suffix" });
        }
        if (options.excludeCompressed && !options.decompress && [".zst", ".tzst", ".gz", ".tgz", ".xz", ".txz", ".lzma", ".tlz", ".bz2", ".tbz2", ".lz4", ".zip", ".7z", ".rar", ".lz", ".br", ".cab"].some(suffix => source.endsWith(suffix))) continue;
        sourceEntry = await existing(context, source);
        if (!sourceEntry && options.decompress && options.format === "gzip") {
          const suffix = options.suffix ?? ".gz";
          if (!source.toLowerCase().endsWith(suffix.toLowerCase())) {
            sourceEntry = await existing(context, source + suffix);
            if (sourceEntry) source += suffix;
          }
        }
        if (!sourceEntry) throw new FsError("ENOENT", { path: source });
        if (sourceEntry.attr.type === "symlink" && options.format === "xz" && !options.stdout && !options.test && !options.keep && !options.force) {
          throw new XzFileWarning(`${name}: Is a symbolic link, skipping`);
        }
        if (sourceEntry.attr.type === "symlink" && ((options.format === "gzip" || options.format === "bzip2") && (options.stdout || options.test)
          || options.format === "xz" && (options.stdout || options.test || options.keep || options.force))) {
          if (options.format === "xz") sourceLink = sourceEntry;
          else await sourceEntry.forget();
          sourceEntry = await resolveFusePath(context.fs, source, { signal: context.signal });
          followSourceSymlink = true;
        }
        sourceStat = sourceEntry.attr;
        if (options.recursive && sourceStat.type === "directory") {
          if (directories.has(sourceEntry.ino)) continue;
          directories.add(sourceEntry.ino);
          const entries = await readFuseDirectory(context.fs, source, { signal: context.signal });
          for (const entry of entries.reverse()) pending.push(joinPath(name, new TextDecoder("utf-8", { fatal: true }).decode(entry.name)));
          continue;
        }
        if (options.recursive && sourceStat.type === "symlink") continue;
        if (sourceStat.type !== "file") throw new FsError("EINVAL", { path: source, message: "input must be a regular, non-symlink file" });
        if (options.format === "xz" && !options.stdout && !options.test && !options.keep && !options.force && ((sourceStat.mode ?? 0) & 0o7000)) {
          throw new XzFileWarning(`${name}: File has ${((sourceStat.mode ?? 0) & 0o6000) ? "setuid or setgid" : "sticky"} bit set, skipping`);
        }
        realSource = spelling(sourceLink ?? sourceEntry);
        if (oversized) continue;
        if (options.format === "gzip" && !options.decompress && options.gzipName !== false) {
          const seconds = (sourceStat.mtimeNs ?? 0n) / 1000000000n;
          gzipHeader = { name: realSource.slice(realSource.lastIndexOf("/") + 1), mtime: seconds > 0n && seconds <= 0xffffffffn ? Number(seconds) : 0 };
        } else if (options.format === "gzip" && options.decompress && options.gzipName && !options.stdout && !options.test) {
          gzipHeader = await readGzipHeader(sourceBytes(context, { ...base, source, sourceEntry }, context.signal), context.signal, context.memoryBudget);
        }
        if (options.stdout || options.test) { plans.push({ ...base, source, sourceStat, sourceEntry, realSource, followSourceSymlink, ...(sourceLink ? { sourceLink } : {}), ...(gzipHeader ? { gzipHeader } : {}), name: source === pathOf(context, name) ? name : name + (options.suffix ?? ".gz") }); continue; }
      }
      if (options.format === "gzip" && !options.decompress && !options.force && options.output === undefined) {
        const suffix = [(options.suffix ?? ".gz").toLowerCase(), ...gzipSuffixes, ".tgz", ".taz"].find(value => realSource!.toLowerCase().endsWith(value));
        if (suffix) { if (options.gzipVerbose || (!options.recursive && !options.quiet)) await diagnostic(context, new PublicDiagnostic(`${name} already has ${realSource!.slice(-suffix.length)} suffix -- unchanged`)); continue; }
      }
      let destination = options.output !== undefined ? pathOf(context, options.output)
        : options.decompress && gzipHeader?.name ? joinPath(dirname(realSource!), gzipHeader.name) : outputPath(realSource!, options);
      if (options.zstdOutputDirectory && options.output === undefined) {
        const directory = options.zstdOutputDirectory;
        const relative = directory.mirror ? name.split("/").filter(part => part && part !== ".").join("/") : name.slice(name.lastIndexOf("/") + 1);
        destination = outputPath(joinPath(pathOf(context, directory.path), relative), options);
        if (directory.mirror) await mkdirFusePath(context.fs, dirname(destination), { recursive: true, signal: context.signal });
      }
      if (options.format === "bzip2" && options.decompress && destination === realSource + ".out" && !options.quiet) await diagnostic(context, new PublicDiagnostic(`Can't guess original name for ${name} -- using ${name}.out`));
      if (!options.force && (!options.keep || options.format === "bzip2") && (sourceStat?.nlink ?? 1n) > 1n) {
        throw new FsError("EINVAL", { path: source, message: options.format === "bzip2" ? "input has multiple links (use -f)" : "input has multiple links (use -k or -f)" });
      }
      const sourceParent = !options.keep && realSource ? await resolveFuseParent(context.fs, realSource, { signal: context.signal }) : undefined;
      if (sourceParent && (sourceParent.attr.permissions !== false || sourceParent.attr.conditionalRemoval !== true)) {
        try { await context.fs.access(sourceParent.ino, 3, { signal: context.signal }); }
        catch (error) {
          context.signal.throwIfAborted();
          if (codeOf(error) !== "ENOTSUP" || sourceParent.attr.permissions !== false) throw error;
        }
      }
      if (sourceParent && (!context.fs.unlink || (sourceLink ?? sourceEntry)?.attr.revision === undefined || sourceParent.attr.conditionalRemoval !== true)) throw new FsError("ENOTSUP", { path: source, message: "conditional source removal unavailable (use -k or -c)" });
      if (!context.fs.publish) throw new FsError("ENOTSUP", { path: destination, message: "atomic publication unavailable (use -c)" });
      const destinationParent = await resolveFuseParent(context.fs, destination, { signal: context.signal });
      if (destinationParent.attr.permissions !== false || destinationParent.attr.atomicPublication !== true) {
        await context.fs.access(destinationParent.ino, 3, { signal: context.signal });
      }
      if (destinationParent.attr.atomicPublication !== true) throw new FsError("ENOTSUP", { path: destination, message: "atomic publication unavailable (use -c)" });
      const destinationEntry = await existing(context, destination);
      if (destinationEntry) {
        if (destinationEntry.attr.type !== "file" || destinationEntry.ino === sourceEntry?.ino) throw new FsError("EINVAL", { path: destination, message: "destination is not a distinct regular file" });
        if (!options.force) throw new FsError("EEXIST", { path: destination });
        if (destinationEntry.attr.revision === undefined) throw new FsError("ENOTSUP", { path: destination, message: "conditional publication unavailable" });
      }
      plans.push({ ...base, source, destination, destinationParent, followSourceSymlink, ...(sourceLink ? { sourceLink } : {}), ...(gzipHeader ? { gzipHeader } : {}), ...(sourceEntry ? { sourceEntry, sourceStat: sourceEntry.attr } : {}), ...(sourceParent ? { sourceParent } : {}), ...(realSource ? { realSource } : {}), ...(destinationEntry ? { destinationEntry } : {}) });
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof XzFileWarning) {
        (options.xzWarnings ??= []).push(error.message);
        if (!options.quiet) await diagnostic(context, error);
        continue;
      }
      if (!onError || codeOf(error) === "EROFS") throw error;
      await onError(error);
    }
  }
  if (oversized) return new PublicDiagnostic("dictionary training exceeds 65536 samples");
  await verifyOperandDestinations(context, plans);
  return plans;
}

export async function unchangedSource(context: CommandContext, plan: Operand): Promise<void> {
  if (!plan.sourceEntry) return;
  if (plan.sourceLink) {
    const link = await resolveFusePath(plan.fs, plan.source, { signal: context.signal, followFinal: false });
    try {
      if (link.ino !== plan.sourceLink.ino || !sameSnapshot(plan.sourceLink.attr, link.attr)) throw new FsError("EBUSY", { path: plan.source, message: "input link changed; input retained" });
    } finally { await link.forget(); }
  }
  const current = await resolveFusePath(plan.fs, plan.source, { signal: context.signal, followFinal: plan.followSourceSymlink ?? false });
  try {
    if (current.ino !== plan.sourceEntry.ino || !sameSnapshot(plan.sourceEntry.attr, current.attr)) throw new FsError("EBUSY", { path: plan.source, message: "input identity or metadata changed; input retained" });
  } finally { await current.forget(); }
}

export async function* sourceBytes(context: CommandContext, plan: Operand, signal: AbortSignal): ByteSource {
  const operation = new FileOperation({ ...context, fs: plan.fs, signal });
  try {
    const source = await operation.run(() => resolveFusePath(operation.fs, plan.source, { signal: operation.signal, followFinal: plan.followSourceSymlink ?? false }));
    if (source.ino !== plan.sourceEntry?.ino || !sameSnapshot(source.attr, plan.sourceEntry.attr)) throw new FsError("EBUSY", { path: plan.source });
    const handle = await operation.run(() => operation.fs.open(source.ino, { signal: operation.signal }));
    let offset = 0n;
    while (true) {
      const chunk = await operation.run(() => operation.fs.read(source.ino, handle, offset, chunkBytes, { signal: operation.signal }));
      if (!chunk.length) break;
      if (BigInt(chunk.length) > source.attr.size - offset) throw new FsError("EBUSY", { path: plan.source, message: "input size changed; input retained" });
      offset += BigInt(chunk.length);
      const release = context.memoryBudget?.reserve(chunk.length);
      try { yield new Uint8Array(chunk); } finally { release?.(); }
    }
    const current = await operation.run(() => operation.fs.getattr(source.ino, handle, { signal: operation.signal }));
    if (offset !== source.attr.size || !sameSnapshot(source.attr, current)) throw new FsError("EBUSY", { path: plan.source, message: "input size changed; input retained" });
  } finally { await operation.close(); signal.throwIfAborted(); }
}

export async function writeFileOperand(context: CommandContext, plan: Operand, options: CompressionOptions, decodedBudget?: import("./stream.js").DecodedBudget): Promise<boolean> {
  const operation = new FileOperation(context);
  try {
    await operation.run(() => unchangedSource({ ...context, signal: operation.signal }, plan));
    const parent = plan.destinationParent!;
    const warned = await operation.run(() => transform(plan.source === "-" ? context.stdin : signal => operation.ownSource(sourceBytes(context, plan, signal)), async (output, signal) => {
      const checked = async function* (): ByteSource {
        yield* output;
        await unchangedSource({ ...context, signal }, plan);
      };
      const source = plan.sourceStat;
      const mode = parent.attr.permissions !== true || source?.mode === undefined ? {} : { mode: source.mode & (options.format === "xz" ? 0o777 : 0o7777) };
      const entry = await plan.fs.publish!(parent.ino, parent.name, checked(), {
        expected: plan.destinationEntry?.attr.revision ?? null, ancestors: parent.ancestors, maxBytes: stagingLimit,
        ...mode,
        ...(source?.atimeNs === undefined ? {} : { atimeNs: source.atimeNs }),
        ...(options.decompress && plan.gzipHeader?.mtime ? { mtimeNs: BigInt(plan.gzipHeader.mtime) * 1000000000n }
          : source?.mtimeNs === undefined ? {} : { mtimeNs: source.mtimeNs }), signal,
      });
      try {
        if (plan.fs.setattr && entry.attr.revision !== undefined && source?.uid !== undefined && source.gid !== undefined
          && (entry.attr.uid !== source.uid || entry.attr.gid !== source.gid)) {
          try {
            await plan.fs.setattr(entry.ino, { uid: source.uid, gid: source.gid, ...mode }, undefined, {
              expected: entry.attr.revision, ancestors: parent.ancestors, signal,
            });
          } catch (error) {
            signal.throwIfAborted();
            if (!["EPERM", "EACCES", "ENOTSUP"].includes(codeOf(error) ?? "")) throw error;
          }
        }
      } finally { await plan.fs.forget(entry.ino, 1); }
    }, { ...options, ...(plan.gzipHeader ? { gzipHeader: plan.gzipHeader } : {}), force: options.format === "bzip2" && options.force }, operation.signal, stagingLimit, decodedBudget, context.memoryBudget));
    if (!options.keep && plan.sourceParent) {
      await operation.run(() => plan.fs.unlink!(plan.sourceParent!.ino, plan.sourceParent!.name, { expected: (plan.sourceLink ?? plan.sourceEntry)!.attr.revision!, ancestors: plan.sourceParent!.ancestors, signal: operation.signal }));
    }
    return warned;
  } finally { await operation.close(); context.signal.throwIfAborted(); }
}
