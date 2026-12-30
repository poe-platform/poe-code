import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { ownEnvironment } from "safe-bash-calendar-engine/time-env/shared";
import { prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { isFsError, iterateFuseDirectory, resolveFusePath, realpathFusePath, readlinkFusePath, type FuseEntry, type FuseInode, type ResolvedFusePath, type FuseStat, type FuseAncestorBinding, type FuseAttributes } from "@poe-code/safe-fs/runtime-core";
import { dirname,isPathWithin,resolvePath } from "@poe-code/safe-fs/core";
import { applyPax,numberField,parseHeader,parsePax,type ReadEntry } from "./format.js";
import { quoteName } from "./listing.js";
import { Exclusions,type TarOptions } from "./options.js";
import { entryBody, readSparse } from "./sparse.js";
import { Reader } from "./stream.js";
import { TransformedNames } from "./transform.js";
import { writeBytes,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { Budget,checkPath,display,fail,maybeStat,operation,text,vfsPath } from "safe-bash-io-engine/commands/archive/internal";

function relativeName(name: string, strip: number): string | undefined {
  if (name.includes("\0")) fail("NUL in member name");
  const components = name.replace(/^\/+/u, "").split("/").filter(component => component !== "");
  if (components.includes("..")) fail(`unsafe parent component in member: ${display(name)}`);
  const stripped = components.slice(strip).filter(component => component !== ".");
  if (components.length <= strip) return undefined;
  return stripped.join("/");
}

function extractionPath(directory: string, root: string, name: string): string {
  const path = resolvePath(directory, name);
  return isPathWithin(root, path) ? path : resolvePath(root, name);
}

async function parents(context: CommandContext, root: string, path: string, retained: Map<string, FuseInode>, create: boolean, allowMissing = false): Promise<FuseAncestorBinding[]> {
  if (!isPathWithin(root, path)) fail("extraction path escapes root");
  const { fs, signal } = context;
  const ancestors: FuseAncestorBinding[] = [];
  let parent = fs.root;
  let prefix = "";
  const parts = path.split("/");
  if (path !== root) parts.pop();
  for (const component of parts.filter(Boolean)) {
    prefix += `/${component}`;
    const name = new TextEncoder().encode(component);
    let ino = retained.get(prefix);
    if (!ino) {
      let node;
      try { node = await fs.lookup(parent, name, { signal }); }
      catch (error) {
        if (!isFsError(error) || error.code !== "ENOENT") throw error;
        if (create) {
          if (!fs.mkdir) fail("extraction requires conditional directory creation");
          node = await fs.mkdir(parent, name, 0o700, { signal, expected: null, ancestors });
        } else if (allowMissing) break;
        else throw error;
      }
      if (node.attr.type !== "directory") fail(`unsafe non-directory or symlink ancestor: ${display(prefix)}`);
      ino = node.ino;
      retained.set(prefix, ino);
    }
    ancestors.push({ parent, name, ino });
    parent = ino;
  }
  return ancestors;
}

async function removeExisting(context: CommandContext, path: string, stat: FuseStat | undefined, parent: FuseInode, ancestors: FuseAncestorBinding[]): Promise<void> {
  if (!stat) return;
  const { fs, signal } = context;
  if (!stat.revision) fail("extraction requires conditional entry removal");
  const name = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1));
  const remove = stat.type === "directory" ? fs.rmdir : fs.unlink;
  if (!remove) fail("extraction requires conditional entry removal");
  await remove.call(fs, parent, name, { signal, expected: stat.revision, ancestors });
}

async function checkSymlinkTarget(context: CommandContext, root: string, path: string, target: string, budget: Budget): Promise<void> {
  if (target.startsWith("/")) fail(`symlink target escapes extraction root: ${display(path)}`);
  let current = dirname(path);
  let pending = target.split("/");
  let links = 0;
  let steps = 0;
  const safeComponents = (value: string): string[] => {
    const components = value.split("/");
    let descended = false;
    for (const component of components) {
      if (component === ".." && descended) fail("symlink targets with non-leading '..' components are unsafe under later link replacement");
      if (component !== ".." && component !== "." && component !== "") descended = true;
    }
    return components;
  };
  pending = safeComponents(target);
  while (pending.length) {
    if (++steps > budget.limits.maxDepth * 41) fail("symlink target resolution limit exceeded");
    const component = pending.shift()!;
    if (!component || component === ".") continue;
    if (component === "..") {
      if (current === root) fail(`symlink target escapes extraction root: ${display(path)}`);
      current = dirname(current);
      continue;
    }
    const candidate = resolvePath(current, component);
    if (!isPathWithin(root, candidate)) fail("symlink target escapes extraction root");
    const stat = await maybeStat(context, candidate);
    if (stat?.type === "symlink") {
      if (++links > 40 || !context.fs.readlink) fail("symlink target chain cannot be safely resolved");
      const link = await operation(context, () => readlinkFusePath(context.fs, candidate, { signal: context.signal }));
      checkPath(link, budget.limits);
      if (link.startsWith("/")) {
        if (root !== "/" && link !== root && !link.startsWith(`${root}/`)) fail("symlink target chain escapes extraction root");
        current = root;
        pending = [...safeComponents(link.slice(root === "/" ? 1 : root.length)), ...pending];
      } else pending = [...safeComponents(link), ...pending];
    } else current = candidate;
  }
}

function attributes(entry: ReadEntry, options: TarOptions, permissions: boolean | undefined): FuseAttributes {
  if (permissions === false && options.metadata.permissions === true) fail("filesystem does not support restoring archive permissions");
  const nanoseconds = (seconds: number) => {
    const [whole, fraction = ""] = Math.abs(seconds).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 9 }).split(".");
    return (BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"))) * (seconds < 0 ? -1n : 1n);
  };
  return {
    ...(entry.type === "2" || permissions === false ? {} : { mode: entry.mode & (options.metadata.permissions === true ? 0o7777 : options.metadata.permissions === false ? 0o755 : 0o777) }),
    ...(options.metadata.touch ? {} : {
      ...(entry.atime === undefined && (entry.atimeDeleted || entry.mtime === undefined) ? {} : { atimeNs: nanoseconds(entry.atime ?? entry.mtime!) }),
      ...(entry.mtime === undefined ? {} : { mtimeNs: nanoseconds(entry.mtime) }),
    }),
  };
}

async function metadata(context: CommandContext, ancestors: FuseAncestorBinding[], entry: ReadEntry, options: TarOptions): Promise<void> {
  const { fs, signal } = context;
  if (!fs.setattr) fail("extraction requires conditional metadata");
  const ino = ancestors.at(-1)?.ino ?? fs.root;
  const expected = await fs.getattr(ino, undefined, { signal });
  if (!expected.revision) fail("extraction requires conditional metadata");
  await fs.setattr(ino, { ...attributes(entry, options, expected.permissions),
    ...(options.metadata.sameOwner && entry.uid !== undefined && entry.uid !== expected.uid ? { uid: entry.uid } : {}),
    ...(options.metadata.sameOwner && entry.gid !== undefined && entry.gid !== expected.gid ? { gid: entry.gid } : {}),
  }, undefined, { signal, expected: expected.revision, ancestors });
}

async function stageEntry(context: CommandContext, path: string, source: ByteSource, existing: FuseStat | undefined, entry: ReadEntry, options: TarOptions, budget: Budget, ancestors: FuseAncestorBinding[], protectedEntries: readonly FuseEntry[]): Promise<FuseEntry> {
  const { fs, signal } = context;
  if (existing && !existing.revision) fail("extraction requires destination revision");
  const parent = ancestors.at(-1)?.ino ?? fs.root;
  const name = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1));
  const parentStat = await fs.getattr(parent, undefined, { signal });
  const current = options.backup && existing ? await resolveFusePath(fs, path, { signal, followFinal: false }) : undefined;
  if (current && current.attr.revision !== existing?.revision) {
    // Revision receipts are opaque: validate the retained destination before preparing its backup.
    await fs.getattr(current.ino, undefined, { signal, expected: existing!.revision! });
  }
  const backup = current ? await prepareCopyBackup(context, path, current, options.backup!,
    (ctx, directory) => readDirectory(ctx.fs, directory, { signal, ...(ctx.memoryBudget ? { memoryBudget: ctx.memoryBudget } : {}), ...(Number.isFinite(budget.limits.maxMembers) ? { maxEntries: budget.limits.maxMembers } : {}) }), protectedEntries) : undefined;
  const settings = { ...(backup?.options ?? {}), signal, expected: existing?.revision ?? null, ancestors, ...attributes(entry, options, parentStat.permissions), maxBytes: budget.limits.maxEntryBytes };
  if (entry.type === "2") {
    if (!fs.publishSymlink) fail("filesystem does not support atomic symlink publication");
    const published = await fs.publishSymlink(parent, name, new TextEncoder().encode(entry.linkname), settings);
    if (options.metadata.sameOwner) await metadata(context, [...ancestors, { parent, name, ino: published.ino }], entry, options);
    return published;
  }
  if (!fs.publish) fail("filesystem does not support atomic file publication");
  const counted = async function* (): ByteSource {
    for await (const bytes of source) {
      await writeFileOutput(context, bytes, async () => {});
      yield bytes;
    }
  };
  const published = await fs.publish(parent, name, counted(), settings);
  if (options.metadata.sameOwner) await metadata(context, [...ancestors, { parent, name, ino: published.ino }], entry, options);
  return published;
}

export interface ArchiveVisitor {
  readonly mutation?: boolean;
  trailing?(start: number, end: number): Promise<void>;
  member(entry: ReadEntry, reader: Reader, selected: boolean, root: string, start: number): Promise<void>;
}

interface PendingHardlink {
  path: string;
  target: string;
  root: string;
  existing: FuseStat | undefined;
  ancestors: FuseAncestorBinding[];
}

export async function readArchive(context: CommandContext, source: ByteSource, options: TarOptions, budget: Budget, visitor?: ArchiveVisitor): Promise<void> {
  const zone = options.verbose ? new TimeZone(options.utc ? "UTC" : ownEnvironment(context, "TZ") ?? "UTC") : undefined;
  // GNU tar retains the combined owner/size byte width of displayed rows.
  let ownerSizeWidth = 18;
  let timestampWidth = 0;
  function verbose(entry: ReadEntry): string {
    const type = entry.type === "5" || entry.type === "D" ? "d" : entry.type === "2" ? "l" : entry.type === "1" ? "h" : entry.type === "6" ? "p" : entry.type === "3" ? "c" : entry.type === "4" ? "b" : entry.type === "V" ? "V" : "-";
    let permissions = "";
    for (const bit of [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001]) permissions += entry.mode & bit ? (bit & 0o444 ? "r" : bit & 0o222 ? "w" : "x") : "-";
    for (const [offset, special, execute, lower, upper] of [[2, 0o4000, 0o100, "s", "S"], [5, 0o2000, 0o010, "s", "S"], [8, 0o1000, 0o001, "t", "T"]] as const) {
      if (entry.mode & special) permissions = permissions.slice(0, offset) + (entry.mode & execute ? lower : upper) + permissions.slice(offset + 1);
    }
    const suffix = entry.type === "2" ? ` -> ${quoteName(entry.linkname, options.quotingStyle, context.env)}` : entry.type === "1" ? ` link to ${quoteName(entry.linkname, options.quotingStyle, context.env)}` : entry.type === "V" ? "--Volume Header--" : "";
    let timestamp = "-";
    if (entry.mtime !== undefined) {
      const fields = zone!.fields(BigInt(Math.floor(entry.mtime)) * 1_000_000_000n);
      const pad = (value: number) => String(value).padStart(2, "0");
      timestamp = `${String(fields.year).padStart(4, "0")}-${pad(fields.month)}-${pad(fields.day)} ${pad(fields.hour)}:${pad(fields.minute)}`;
      if (options.metadata.fullTime) {
        timestamp += `:${pad(fields.second)}`;
        let fraction = entry.mtime.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 9 }).split(".")[1] ?? "";
        if (entry.mtime < 0 && fraction) fraction = String(10n ** BigInt(fraction.length) - BigInt(fraction)).padStart(fraction.length, "0");
        while (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
        if (fraction) timestamp += `.${fraction}`;
      }
    }
    const owner = `${!options.metadata.numericOwner && entry.uname ? entry.uname : entry.uid ?? "-"}/${!options.metadata.numericOwner && entry.gname ? entry.gname : entry.gid ?? "-"}`;
    const displaySize = entry.device ? `${entry.device.major},${entry.device.minor}` : entry.sparse?.size ?? entry.size;
    const ownerBytes = byteLength(owner);
    const sizeText = String(displaySize);
    ownerSizeWidth = Math.max(ownerSizeWidth, ownerBytes + sizeText.length);
    const size = sizeText.padStart(ownerSizeWidth - ownerBytes);
    timestampWidth = Math.max(timestampWidth, timestamp.length);
    return `${type}${permissions} ${owner} ${size} ${timestamp.padEnd(timestampWidth)} ${quoteName(entry.name, options.quotingStyle, context.env)}${suffix}\n`;
  }
  const reader = new Reader(source, context.signal);
  const exclusions = new Exclusions(options.excludes, budget.limits.maxPatternSteps);
  const transformedNames = new TransformedNames(context, options.transforms, budget.limits);
  const global = new Map<string, string>();
  let local = new Map<string, string>();
  let pending = false;
  let memberStart = 0;
  let longName: string | undefined;
  let longLink: string | undefined;
  let warnedAbsolute = false;
  let keptExisting = false;
  const matched = new Set<number>();
  const occurrences = new Map<number, number>();
  const selectionWork = { remaining: budget.limits.maxPatternSteps };
  const selectors = options.operands.map(operand => {
    let name = operand.name;
    while (name.startsWith("/")) name = name.slice(1);
    while (name.endsWith("/")) name = name.slice(0, -1);
    while (name.startsWith("./")) name = name.slice(2);
    return new Exclusions([{ ...operand, name }], selectionWork);
  });
  const published = new Map<string, FuseEntry>();
  const hardlinks = new Map<string, PendingHardlink>();
  const waiting = new Map<string, Set<string>>();
  const directories = new Map<string, { ancestors: FuseAncestorBinding[]; entry: ReadEntry }>();
  // The command scope owns these lookup references until all members and pending directory modes settle.
  const retainedDirectories = new Map<string, FuseInode>();
  const retainedRoots: ResolvedFusePath[] = [];
  let archivePath: string | undefined;
  let archiveStat: ResolvedFusePath | undefined;
  const archiveInputs = new Map<string, ResolvedFusePath>();
  let failed = false;
  const link = async ({ path, target, root, existing, ancestors }: PendingHardlink): Promise<boolean> => {
    const sourceAncestors = await parents(context, root, target, retainedDirectories, false, true);
    let source;
    try { source = await resolveFusePath(context.fs, target, { signal: context.signal, followFinal: false, maxSymlinks: 0 }); }
    catch (error) {
      if (isFsError(error) && error.code === "ENOENT" && !published.has(target)) return false;
      throw error;
    }
    try {
      if (published.has(target) && published.get(target)!.ino !== source.ino) fail("hardlink target changed");
      if (source.attr.type !== "file" && source.attr.type !== "symlink") fail("hardlink target is not a regular file or symbolic link");
      if (source.attr.type === "symlink") {
        const value = text(await context.fs.readlink!(source.ino, { signal: context.signal }));
        checkPath(value, budget.limits);
        await checkSymlinkTarget(context, root, path, value, budget);
      }
      if (!source.attr.revision) fail("extraction requires hardlink target revision");
      if (existing && !existing.revision) fail("extraction requires destination revision");
      const bindings = [...ancestors, ...sourceAncestors, ...source.ancestors];
      const parent = ancestors.at(-1)?.ino ?? context.fs.root;
      if (existing && existing.type !== "file") await removeExisting(context, path, existing, parent, bindings);
      const name = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1));
      const current = options.backup && existing ? await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: false }) : undefined;
      const backup = current ? await prepareCopyBackup(context, path, current, options.backup!,
        (ctx, directory) => readDirectory(ctx.fs, directory, { signal: context.signal, ...(ctx.memoryBudget ? { memoryBudget: ctx.memoryBudget } : {}), ...(Number.isFinite(budget.limits.maxMembers) ? { maxEntries: budget.limits.maxMembers } : {}) }), [source, ...archiveInputs.values()]) : undefined;
      published.set(path, await context.fs.link!(source.ino, parent, name, {
        ...(backup?.options ?? {}), signal: context.signal, expected: existing?.type === "file" ? existing.revision! : null, ancestors: bindings,
        entries: [{ parent: sourceAncestors.at(-1)?.ino ?? context.fs.root, name: new TextEncoder().encode(target.slice(target.lastIndexOf("/") + 1)), expected: source.attr.revision }],
      }));
      return true;
    } finally { await source.forget(); }
  };
  try {
    if (options.mode === "x" && !options.toStdout) {
      if (!visitor && !context.fs.publish) fail("filesystem does not support atomic file publication");
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      for (const root of new Set([options.cwd, ...options.operands.map(operand => operand.cwd)])) {
        const directory = await resolveFusePath(context.fs, root, { signal: context.signal, followFinal: false, maxSymlinks: 0 })
          .catch(error => {
            if (isFsError(error) && (error.code === "ELOOP" || error.code === "ENOTDIR")) fail(`extraction root has a non-directory or symlink ancestor: ${display(root)}`);
            throw error;
          });
        retainedRoots.push(directory);
        if (directory.attr.type !== "directory") fail(`extraction root has a non-directory or symlink ancestor: ${display(root)}`);
        let prefix = "";
        for (const binding of directory.ancestors) {
          prefix += `/${decoder.decode(binding.name)}`;
          const held = retainedDirectories.get(prefix);
          if (held && held !== binding.ino) fail(`extraction directory changed: ${display(prefix)}`);
          retainedDirectories.set(prefix, binding.ino);
        }
        if (!visitor && directory.attr.atomicPublication !== true) fail("filesystem does not support atomic file publication");
        if (!visitor && directory.attr.permissions === false && options.metadata.permissions === true) fail("filesystem does not support restoring archive permissions");
      }
    }
    if (options.mode === "x" && !options.toStdout && options.archive !== "-") {
      archivePath = await operation(context, () => realpathFusePath(context.fs, vfsPath(context.cwd, options.archive), { signal: context.signal }));
      archiveStat = await resolveFusePath(context.fs, archivePath!, { signal: context.signal });
      archiveInputs.set(archivePath, archiveStat);
      for (const volume of options.volumes?.slice(1) ?? []) {
        try {
          const path = await realpathFusePath(context.fs, vfsPath(context.cwd, volume), { signal: context.signal });
          archiveInputs.set(path, await resolveFusePath(context.fs, path, { signal: context.signal }));
        } catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
      }
    }
    while (true) {
      let block: Uint8Array;
      if (options.ignoreZeros || !visitor?.mutation) {
        const start = reader.position;
        block = new Uint8Array(512);
        let length = 0;
        while (length < block.length) {
          const bytes = await reader.take(block.length - length);
          if (!bytes) break;
          block.set(bytes, length);
          length += bytes.length;
        }
        if (length < block.length) {
          // GNU tar accepts EOF in the next header after a complete member.
          // Mutation still requires full records, and pending metadata is not a member.
          if (start === 0 || (visitor?.mutation && length !== 0)) fail("truncated archive");
          if (pending) fail("orphan extended header at end of archive");
          break;
        }
      } else block = await reader.exact(512);
      if (block.every(byte => byte === 0)) {
        if (options.ignoreZeros) {
          if (!pending) memberStart = reader.position;
          continue;
        }
        const end = reader.position - 512;
        const first = await reader.take(1);
        if (!first) {
          if (visitor?.mutation) fail("truncated archive");
          await budget.output(`tar: A lone zero block at ${reader.position / 512}\n`, true);
        } else {
          const rest = await reader.exact(511);
          if (first[0] !== 0 || rest.some(byte => byte !== 0)) fail("missing second end-of-archive block");
        }
        if (pending) fail("orphan extended header at end of archive");
        await visitor?.trailing?.(memberStart, end);
        await reader.finish(visitor?.mutation);
        break;
      }
      const header = parseHeader(block);
      await budget.member();
      if (header.type === "V") {
        if (numberField(block, 124, 12) !== 0) fail("volume header has a nonzero payload size");
        // Labels describe the volume, not the next file or its pending metadata.
        if (options.mode === "t" || options.verbose) {
          const label = applyPax(header, new Map(), new Map());
          await budget.output(options.mode === "t" && options.verbose ? verbose(label)
            : `${quoteName(label.name, options.quotingStyle, context.env)}\n`, options.mode !== "t" && options.toStdout);
        }
        continue;
      }
      if (["x", "g", "L", "K"].includes(header.type)) {
        const size = numberField(block, 124, 12);
        if (size > budget.limits.maxPaxBytes) fail("extended header byte limit exceeded");
        const payload = await reader.exact(size);
        await reader.padding(size);
        if (header.type === "x" || header.type === "g") {
          const values = parsePax(payload);
          if (header.type === "g") {
            if ([...values.keys()].some(key => key.startsWith("GNU.sparse."))) fail("GNU sparse metadata requires a local PAX header");
            for (const [key, value] of values) global.set(key, value);
          } else { for (const [key, value] of values) local.set(key, value); pending = true; }
          for (const state of [global, local]) {
            if ([...state].reduce((size, [key, value]) => size + byteLength(key) + byteLength(value), 0) > budget.limits.maxPaxBytes) fail("PAX state byte limit exceeded");
          }
        } else {
          if (payload.length === 0 || payload.at(-1) !== 0) fail("invalid GNU long-name record");
          const value = text(payload.subarray(0, -1));
          checkPath(value, budget.limits);
          if (header.type === "L") longName = value;
          else longLink = value;
          pending = true;
        }
        continue;
      }
      const entry = applyPax(header, global, local, longName, longLink);
      await readSparse(header, local, entry, reader, budget.limits);
      local = new Map(); pending = false; longName = undefined; longLink = undefined;
      checkPath(entry.name, budget.limits);
      if (entry.mtime !== undefined && (!Number.isFinite(entry.mtime) || Math.abs(entry.mtime * 1000) > 8.64e15)) fail("archive timestamp is outside the supported range");
      if (entry.linkname) checkPath(entry.linkname, budget.limits);
      if (entry.type === "0" && entry.name.endsWith("/")) entry.type = "5";
      if (entry.type === "7") entry.type = "0";
      if (!["0", "1", "2", "3", "4", "5", "6", "D"].includes(entry.type)) fail(`unsupported archive entry type: ${display(entry.type)}`);
      if (entry.type !== "0" && entry.type !== "D" && entry.size !== 0) fail("non-file entry has a nonzero payload size");
      const payloadSize = Math.max(entry.size, entry.sparse?.size ?? 0);
      if (payloadSize > budget.limits.maxEntryBytes) fail("entry byte limit exceeded");
      if (payloadSize > budget.limits.maxTotalBytes - budget.totalBytes) fail("total payload byte limit exceeded");
      budget.totalBytes += payloadSize;
      let relative: string | undefined;
      const directorySuffix = (entry.type === "5" || entry.type === "D") && entry.name.endsWith("/") ? "/" : "";
      const transformName = directorySuffix ? entry.name.slice(0, -1) : entry.name;
      const effectiveEntryName = options.mode === "x" && options.transforms.length ? await transformedNames.apply(transformName) + directorySuffix : entry.name;
      if (options.mode === "x" && options.transforms.length && entry.linkname) entry.linkname = await transformedNames.apply(entry.linkname, entry.type === "1" ? "h" : "s");
      if (options.mode === "x") relative = relativeName(effectiveEntryName, options.strip);
      const name = entry.name.replace(/^\/+/u, "");
      const normalizedName = name.replace(/^(?:\.\/)+/u, "");
      let selected = options.operands.length === 0 && options.mode !== "delete";
      let root = resolvePath(options.cwd);
      for (let index = 0; index < options.operands.length; index++) {
        const operand = options.operands[index]!;
        const plainName = name.replace(/\/+$/u, "");
        const plainNormalized = normalizedName.replace(/\/+$/u, "");
        if (selectors[index]!.matches(plainName) || selectors[index]!.matches(plainNormalized)) {
          if (options.occurrence !== undefined) {
            const count = (occurrences.get(index) ?? 0) + 1;
            occurrences.set(index, count);
            if (count !== options.occurrence) continue;
          }
          if (!selected) {
            root = resolvePath(operand.cwd);
          }
          selected = true;
          matched.add(index);
        }
      }
      if (visitor) {
        await visitor.member(entry, reader, selected && !exclusions.matches(name), root, memberStart);
        await reader.padding(entry.size);
        memberStart = reader.position;
        continue;
      }
      if (!selected || exclusions.matches(name)) {
        await reader.discard(entry.size); await reader.padding(entry.size); continue;
      }
      if (options.mode === "t") {
        const shown = options.showTransformedNames ? {
          ...entry,
          name: await transformedNames.apply(transformName) + directorySuffix,
          linkname: entry.linkname ? await transformedNames.apply(entry.linkname, entry.type === "1" ? "h" : "s") : entry.linkname,
        } : entry;
        if (options.showTransformedNames && options.strip > 0) {
          shown.name = (relativeName(shown.name, options.strip) ?? "") + (entry.name.endsWith("/") ? "/" : "");
        }
        await budget.output(options.verbose ? verbose(shown) : `${quoteName(shown.name, options.quotingStyle, context.env)}\n`);
        await reader.discard(entry.size); await reader.padding(entry.size); continue;
      }
      if (["3", "4", "6"].includes(entry.type)) {
        if (options.toStdout) continue;
        fail(`filesystem does not support extracting ${entry.type === "6" ? "FIFO" : "device"} entries: ${display(entry.name)}`);
      }
      let dumpNames: Map<string, string> | undefined;
      if (entry.type === "D") {
        if (options.incremental && !options.toStdout) {
          if (entry.size > budget.limits.maxPaxBytes) fail("incremental directory byte limit exceeded");
          const payload = text(await reader.exact(entry.size));
          if (!payload.endsWith("\0") || (payload.length > 1 && !payload.endsWith("\0\0"))) fail("invalid incremental directory terminator");
          dumpNames = new Map();
          const records = payload.slice(0, -1).split("\0");
          if (records.at(-1) === "") records.pop();
          for (const record of records) {
            if (!"YND".includes(record[0] ?? "") || record.length < 2) fail("unsupported incremental directory record");
            const child = record.slice(1);
            if (child === "." || child === ".." || child.includes("/")) fail("unsafe incremental directory child");
            checkPath(child, budget.limits);
            dumpNames.set(child, record[0]!);
            if (dumpNames.size > budget.limits.maxMembers) fail("incremental directory member limit exceeded");
          }
        } else await reader.discard(entry.size);
        await reader.padding(entry.size);
        entry.type = "5"; entry.size = 0;
      }
      if (entry.name.startsWith("/") && !warnedAbsolute) {
        await budget.output("tar: removing leading '/' from member names\n", true); warnedAbsolute = true;
      }
      if (relative === undefined) { await reader.discard(entry.size); await reader.padding(entry.size); continue; }
      if (options.toStdout) {
        if (options.verbose) await budget.output(`${quoteName(entry.name, options.quotingStyle, context.env)}\n`, true);
        for await (const chunk of entryBody(reader, entry, budget.limits.chunkSize)) await writeBytes(context.stdout, chunk, context.signal);
        await reader.padding(entry.size);
        continue;
      }
      const directory = root;
      if (options.oneTopLevel !== undefined) {
        root = resolvePath(directory, options.oneTopLevel);
        checkPath(root, budget.limits);
        // Include the top-level directory itself in conditional ancestor creation.
        await parents(context, directory, `${root}/`, retainedDirectories, true);
      }
      const path = extractionPath(directory, root, relative);
      if (path === root && entry.type !== "5") fail("non-directory entry would replace extraction root");
      let hardTarget: string | undefined;
      if (entry.type === "2") {
        await parents(context, root, path, retainedDirectories, false, true);
        checkPath(entry.linkname, budget.limits);
        await checkSymlinkTarget(context, root, path, entry.linkname, budget);
        if (!context.fs.publishSymlink) fail("filesystem does not support symbolic links");
      } else if (entry.type === "1") {
        checkPath(entry.linkname, budget.limits);
        const targetName = relativeName(entry.linkname, options.strip);
        if (targetName === undefined) fail("hardlink target removed by strip-components");
        hardTarget = extractionPath(directory, root, targetName);
        if (hardTarget === path) fail("self-referential hardlink entry is unsupported");
        if (!context.fs.link) fail("filesystem does not support hardlinks");
      }
      if (options.metadata.delayDirectories === false) {
        for (const [directory, value] of [...directories].sort(([first], [second]) => second.length - first.length)) {
          if (path === directory || isPathWithin(directory, path)) continue;
          await metadata(context, value.ancestors, value.entry, options);
          directories.delete(directory);
        }
      }
      const preparedAncestors = await parents(context, root, path, retainedDirectories, true);
      const parentIno = preparedAncestors.at(-1)?.ino ?? context.fs.root;
      const basename = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1));
      let existingNode: FuseEntry | undefined;
      try { existingNode = path === root ? { ino: parentIno, attr: await context.fs.getattr(parentIno, undefined, { signal: context.signal }) } : await context.fs.lookup(parentIno, basename, { signal: context.signal }); }
      catch (error) { if (!isFsError(error) || error.code !== "ENOENT") throw error; }
      const held = retainedDirectories.get(path);
      if (held && held !== existingNode?.ino) fail(`extraction directory changed: ${display(path)}`);
      const existing = existingNode?.attr;
      if (archiveInputs.has(path) || [...archiveInputs.values()].some(input => input.ino === existingNode?.ino)) fail("entry would overwrite the input archive");
      if (existing?.type === "file" && options.overwrite === "newer") {
        if (existing.mtimeNs === undefined || entry.mtime === undefined) fail("filesystem or archive lacks mtime for --keep-newer-files");
        if (Number(existing.mtimeNs) >= entry.mtime * 1e9) {
          await budget.output(`tar: ${display(entry.name)}: Current file is newer or same age\n`, true);
          await reader.discard(entry.size); await reader.padding(entry.size); continue;
        }
      }
      if (existing && !(entry.type === "5" && existing.type === "directory") && options.overwrite !== "replace" && options.overwrite !== "newer") {
        if (options.overwrite === "keep") {
          await budget.output(`tar: ${display(entry.name)}: Cannot open: File exists\n`, true);
          keptExisting = true;
        }
        await reader.discard(entry.size); await reader.padding(entry.size);
        continue;
      }
      const superseded = hardlinks.get(path);
      if (superseded) {
        const siblings = waiting.get(superseded.target)!;
        siblings.delete(path);
        if (!siblings.size) waiting.delete(superseded.target);
        hardlinks.delete(path);
      }
      if (options.backup && existing && existing.type !== "file" && !(entry.type === "5" && existing.type === "directory")) fail("backup replacement requires an existing regular file");
      if (entry.type !== "5") retainedDirectories.delete(path);
      if (entry.type === "2") {
        const hadNonFile = Boolean(existing && existing.type !== "file");
        if (hadNonFile) await removeExisting(context, path, existing, parentIno, preparedAncestors);
        published.delete(path); directories.delete(path);
        published.set(path, await stageEntry(context, path, reader.body(0), existing?.type === "file" ? existing : undefined, entry, options, budget, preparedAncestors, [...archiveInputs.values()]));
      } else if (entry.type === "1") {
        published.delete(path); directories.delete(path);
        const pendingLink = { path, target: hardTarget!, root, existing, ancestors: preparedAncestors };
        if (!await link(pendingLink)) {
          hardlinks.set(path, pendingLink);
          const siblings = waiting.get(hardTarget!) ?? new Set<string>();
          siblings.add(path);
          waiting.set(hardTarget!, siblings);
        }
      } else if (entry.type === "5") {
        if (existing?.type !== "directory") {
          await removeExisting(context, path, existing, parentIno, preparedAncestors);
          if (!context.fs.mkdir) fail("extraction requires conditional directory creation");
          existingNode = await context.fs.mkdir(parentIno, basename, 0o700, { signal: context.signal, expected: null, ancestors: preparedAncestors });
        }
        published.delete(path);
        const ancestors = path === root ? preparedAncestors : [...preparedAncestors, { parent: parentIno, name: basename, ino: existingNode!.ino }];
        retainedDirectories.set(path, existingNode!.ino);
        directories.set(path, { ancestors, entry });
        if (dumpNames) {
          const purge = async (directory: string, bindings: FuseAncestorBinding[], keep: Map<string, string>, depth: number): Promise<boolean> => {
            if (depth > budget.limits.maxDepth) fail("incremental removal depth limit exceeded");
            let retained = false;
            for await (const child of iterateFuseDirectory(context.fs, directory, { signal: context.signal })) {
              await budget.member();
              const childName = text(child.name);
              if (!childName || childName === "." || childName === ".." || childName.includes("/")) fail("unsafe incremental removal child");
              const marker = keep.get(childName);
              if (marker === "N" || marker === "D") { retained = true; continue; }
              const childPath = resolvePath(directory, childName);
              const member = childPath.slice(root === "/" ? 1 : root.length + 1);
              if (exclusions.matches(member)) { retained = true; continue; }
              const parent = bindings.at(-1)?.ino ?? context.fs.root;
              const node = await context.fs.lookup(parent, child.name, { signal: context.signal });
              // Y replaces a non-directory member; clear an old directory first.
              if (marker === "Y" && node.attr.type !== "directory") { retained = true; continue; }
              if (archiveInputs.has(childPath) || [...archiveInputs.values()].some(input => input.ino === node.ino)) fail("incremental restore would delete its input archive");
              if (node.attr.type === "directory") {
                const chain = [...bindings, { parent, name: child.name, ino: node.ino }];
                if (await purge(childPath, chain, new Map(), depth + 1)) { retained = true; continue; }
                const stat = await context.fs.getattr(node.ino, undefined, { signal: context.signal });
                await removeExisting(context, childPath, stat, parent, bindings);
              } else await removeExisting(context, childPath, node.attr, parent, bindings);
              published.delete(childPath); directories.delete(childPath); retainedDirectories.delete(childPath);
            }
            return retained;
          };
          await purge(path, ancestors, dumpNames, 0);
        }
      } else {
        const hadNonFile = Boolean(existing && existing.type !== "file");
        if (hadNonFile) await removeExisting(context, path, existing, parentIno, preparedAncestors);
        published.delete(path); directories.delete(path);
        published.set(path, await stageEntry(context, path, entryBody(reader, entry, budget.limits.chunkSize), existing?.type === "file" ? existing : undefined, entry, options, budget, preparedAncestors, [...archiveInputs.values()]));
      }
      // Each deferred link is visited only when its target becomes available.
      // Iteration also resolves chains without recursion or repeated full scans.
      const available = hardlinks.has(path) ? [] : [path];
      for (let index = 0; index < available.length; index++) {
        const target = available[index]!;
        const siblings = waiting.get(target);
        if (!siblings) continue;
        waiting.delete(target);
        for (const destination of siblings) {
          const pendingLink = hardlinks.get(destination)!;
          if (!await link(pendingLink)) fail(`hardlink target disappeared: ${display(target)}`);
          hardlinks.delete(destination);
          available.push(destination);
        }
      }
      await reader.padding(entry.size);
      let shownExtractName = options.showTransformedNames
        ? (options.strip > 0 && relative !== undefined ? (effectiveEntryName.endsWith("/") && relative ? `${relative}/` : relative) : effectiveEntryName)
        : entry.name;
      if (options.showTransformedNames && options.oneTopLevel !== undefined) {
        shownExtractName = path.slice(directory === "/" ? 1 : directory.length + 1) + (entry.type === "5" ? "/" : "");
      }
      if (options.verbose) await budget.output(`${quoteName(shownExtractName, options.quotingStyle, context.env)}\n`);
    }
    if (hardlinks.size) fail(`hardlink target not found: ${display(hardlinks.values().next().value!.target)}`);
    for (let index = 0; index < options.operands.length; index++) if (!matched.has(index)) fail(`member not found: ${display(options.operands[index]!.name)}`);
    for (const [, value] of [...directories].sort(([first], [second]) => second.length - first.length)) {
      await metadata(context, value.ancestors, value.entry, options);
    }
    if (keptExisting) fail("Exiting with failure status due to previous errors");
    if (options.totals) await budget.output(`Total bytes read: ${reader.position}\n`, true);
  } catch (error) { failed = true; throw error; }
  finally {
    await Promise.allSettled([...Array.from(archiveInputs.values(), input => input.forget()), reader.close(), ...retainedRoots.map(root => root.forget())]).then(results => {
      const cleanup = results.find(result => result.status === "rejected");
      if (!failed && cleanup?.status === "rejected") throw cleanup.reason;
    });
  }
}
