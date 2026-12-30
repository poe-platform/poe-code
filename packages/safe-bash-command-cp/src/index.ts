import { statFusePath, resolveFuseParent, resolveFusePath, resolveFuseIdentity, scopeFuseFileSystem, realpathFusePath, readlinkFusePath, mkdirFusePath, removeFusePath, symlinkFusePath, linkFusePath, writeFuseFile, type FuseEntry, type FuseDirectoryCreation, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { basename, dirname, FsError, isPathWithin, joinPath, readBytes, writeBytes, commandRuntimeIdentity, type CommandContext, type CommandDefinition, type FuseStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { codeOf, define, diagnostic, eachOperand, output, pathOf, UsageError, value } from "safe-bash-io-engine/internal";
import { escapeText, quoteShellOperand } from "safe-bash-contracts/escaping";
import { compareCopyIdentity, compareObservedEntries } from "safe-bash-contracts/filesystem-identity";
import { copyCheckedSource } from "safe-bash-io-engine/commands/copy-source";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { createDirectoryReader, type DirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { preflightOperands, maybeStat, needCapability, destinations, childOperand } from "safe-bash-io-engine/commands/filesystem-operands";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { builtInDirectContextExecutors, creationUmask } from "safe-bash-contracts/runtime-control";
import { prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";
import { copyOptions } from "./copy-options.js";
import { admitCopyPreservation, preserveCopyMetadata, type CopyOptions } from "./copy-preserve.js";

async function* overwriteAnswers(context: CommandContext): AsyncGenerator<number | undefined> {
  let first: number | undefined;
  for await (const chunk of readBytes(context.stdin, context.signal)) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      if (start !== end) first ??= chunk[start];
      if (end < 0) break;
      // Drain the whole reply before allowing an overwrite or the next prompt.
      yield first;
      first = undefined;
      start = end + 1;
    }
  }
  if (first !== undefined) yield first;
}

async function canonicalMissing(
  context: CommandContext, path: string, _mode: "copy" | "preflight" = "copy",
): Promise<string> {
  const suffix: string[] = [];
  let canonical: string;
  while (true) {
    try { canonical = await realpathFusePath(context.fs, path, { signal: context.signal }); break; }
    catch (error) {
      context.signal.throwIfAborted();
      if (codeOf(error) !== "ENOENT" || path === "/") throw error;
      const link = await maybeStat(context, path, false);
      if (link?.type === "symlink") throw error;
      suffix.push(basename(path));
      path = dirname(path);
    }
  }
  for (let index = suffix.length - 1; index >= 0; index--) {
    canonical = joinPath(canonical, suffix[index]!);
  }
  return canonical;
}

async function admitHardLink(context: CommandContext, source: string, target: string): Promise<void> {
  if (!context.fs.checkLink) throw new FsError("ENOTSUP", { syscall: "cp", path: source, dest: target });
  const options = { signal: context.signal };
  const plannedParent = async (path: string) => {
    for (;;) {
      try { return await resolveFuseParent(context.fs, path, options); }
      catch (error) {
        context.signal.throwIfAborted();
        if (codeOf(error) !== "ENOENT" || dirname(path) === path) throw error;
        path = dirname(path);
      }
    }
  };
  const from = await plannedParent(source);
  try {
    const to = await plannedParent(target);
    try { await context.fs.checkLink(from.ino, from.name, to.ino, to.name, options); }
    finally { await to.forget(); }
  } finally { await from.forget(); }
}

async function copy(
  context: CommandContext, source: string, target: string,
  settings: CopyOptions, readDirectory: DirectoryReader, top = true, ancestors = new Set<string>(),
  preflight = false, displaySource = source, displayTarget = target, rootStat?: FuseStat,
): Promise<number> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  let exitCode = 0;
  let copiedContents = false;
  const { flags, preserve: requestedPreserve, copiedLinks, copiedLinkIdentities, backup } = settings;
  const attributesOnly = flags.has("attributes-only");
  const linkMode = flags.has("s") || flags.has("l");
  const linkEntry = await resolveFusePath(context.fs, source, { followFinal: false, signal: context.signal });
  const retained = new Set<ResolvedFusePath>([linkEntry]);
  let failed = false;
  const preservedParents: { path: string; metadata: FuseStat; entry?: FuseDirectoryCreation }[] = [];
  try {
  const link = linkEntry.attr;
  const preserveLink = link.type === "symlink" && (flags.has("P") || flags.has("H") && !top);
  const preserve = requestedPreserve;
  const sourceEntry = preserveLink ? linkEntry : await resolveFusePath(context.fs, source, { signal: context.signal });
  retained.add(sourceEntry);
  const sourceStat = sourceEntry.attr;
  const mask = settings.umask;
  if (top && flags.has("parents")) {
    await admitFilesystemModes(context, "cp", ["parents"]);
    const parents: { path: string; metadata: FuseStat }[] = [];
    let parentSource = dirname(source), parentTarget = dirname(target);
    let parentOperand = dirname(displaySource);
    let destination = await maybeStat(context, parentTarget);
    const missingDescendant = !destination;
    // GNU cp preserves existing components too when the full parent is missing,
    // but stops at the destination directory outside the source operand.
    while (!destination || missingDescendant && preserve.size > 0 && parentOperand !== "." && parentOperand !== "/") {
      if (destination && destination.type !== "directory") throw new FsError("ENOTDIR", { path: parentTarget });
      // Dot components become traversable once their preceding directory exists.
      // Keep the spelling so source and destination symlinks resolve normally.
      if (basename(parentTarget) !== "." && basename(parentTarget) !== "..") {
        const metadata = await statFusePath(context.fs, parentSource, { signal: context.signal });
        parents.push({ path: parentTarget, metadata });
      }
      parentSource = dirname(parentSource);
      parentOperand = dirname(parentOperand);
      const next = dirname(parentTarget);
      if (next === parentTarget) throw new FsError("ENOENT", { path: target });
      parentTarget = next;
      destination = await maybeStat(context, parentTarget);
    }
    if (destination.type !== "directory") throw new FsError("ENOTDIR", { path: parentTarget });
    for (const { path, metadata } of parents.reverse()) {
      // A prior creation can also satisfy a later spelling such as tree/../tree.
      const existing = await maybeStat(context, path);
      if (existing) {
        if (existing.type !== "directory") throw new FsError("ENOTDIR", { path });
        await admitCopyPreservation(context, preserve, metadata, path, existing, existing);
        if (!preflight) preservedParents.push({ path, metadata });
        destination = existing;
        continue;
      }
      await admitCopyPreservation(context, preserve, metadata, path, destination);
      const mode = destination.permissions === true && (settings.explicitNoPreserveMode || metadata.mode !== undefined)
        ? (settings.explicitNoPreserveMode ? 0o777 : metadata.mode!) & 0o777 & ~(preserve.has("mode") ? 0 : settings.umask) : undefined;
      const temporaryMode = mode !== undefined && (mode & 0o700) !== 0o700;
      if (temporaryMode && !context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "chmod", path });
      if (!preflight) {
        const parent = await resolveFuseParent(context.fs, path, { signal: context.signal });
        try {
          const entry = await context.fs.mkdir!(parent.ino, parent.name, mode === undefined ? 0o777 : mode | 0o700, {
            ...temporaryMode ? { restoreMode: mode! } : {}, signal: context.signal,
          });
          preservedParents.push({ path, metadata, entry });
          if (temporaryMode && !entry.modeRestore) throw new FsError("ENOTSUP", { path, message: "directory creation requires owned mode restoration" });
          destination = entry.attr;
          // Ownership changes are unavailable: reject mismatches before copying contents.
          await admitCopyPreservation(context, preserve, metadata, path, destination, destination);
        } finally { await parent.forget(); }
      }
    }
  }
  rootStat ??= sourceStat;
  const removeDestination = flags.has("remove-destination") && sourceStat.type !== "directory";
  let targetEntry: ResolvedFusePath | undefined;
  try { targetEntry = await resolveFusePath(context.fs, target, { followFinal: (sourceStat.type === "directory" || !backup) && !preserveLink && !removeDestination && !linkMode, signal: context.signal }); retained.add(targetEntry); }
  catch (error) { context.signal.throwIfAborted(); if (codeOf(error) !== "ENOENT") throw error; }
  const targetStat = targetEntry?.attr;
  if ((settings.update === "none" || settings.update === "none-fail") && sourceStat.type !== "directory" && await maybeStat(context, target, false)) {
    if (settings.update === "none-fail") throw new PublicDiagnostic(`not replacing ${quoteShellOperand(displayTarget)}`);
    return 0;
  }
  if (flags.has("n") && sourceStat.type !== "directory" && await maybeStat(context, target, false)) return 0;
  const physicalSource = preserveLink
    ? joinPath(await realpathFusePath(context.fs, dirname(source), { signal: context.signal }), basename(source))
    : await realpathFusePath(context.fs, source, { signal: context.signal });
  const physicalTarget = backup && sourceStat.type !== "directory" || preserveLink || removeDestination || linkMode
    ? joinPath(preflight ? await canonicalMissing(context, dirname(target), "preflight")
      : await realpathFusePath(context.fs, dirname(target), { signal: context.signal }), basename(target))
    : await canonicalMissing(context, target, preflight ? "preflight" : "copy");
  const sameFile = () => new PublicDiagnostic(`${quoteShellOperand(displaySource)} and ${quoteShellOperand(displayTarget)} are the same file`);
  const comparison = await compareCopyIdentity(context.fs, sourceEntry, targetEntry, { signal: context.signal });
  // Force + backup permits a regular file to be copied onto its own name.
  // Publish an independent backup while retaining the working inode and its links.
  const sameFileBackup = flags.has("f") && backup !== undefined && !linkMode && !attributesOnly
    && link.type === "file" && sourceStat.type === "file" && targetStat?.type === "file"
    && physicalSource === physicalTarget;
  if (!sameFileBackup && (physicalSource === physicalTarget || comparison === "same")) {
    throw sameFile();
  }
  // Copying the link must not replace its own referent (including hard-link aliases).
  // Backups preserve that referent, and -l links the source inode instead.
  if (preserveLink && targetStat?.type === "file" && !backup && !flags.has("l")) {
    let referent: ResolvedFusePath | undefined;
    try {
      referent = await resolveFusePath(context.fs, source, { signal: context.signal });
      retained.add(referent);
    } catch (error) {
      context.signal.throwIfAborted();
      // Dangling and looping links can still be copied without dereferencing.
      if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "")) throw error;
    }
    if (referent) {
      const identity = await compareCopyIdentity(context.fs, referent, targetEntry, { signal: context.signal });
      if (identity === "same") throw sameFile();
      if (identity === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "copy requires authoritative distinctness" });
    }
  }
  if (targetEntry && comparison === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "copy requires authoritative distinctness" });
  const links = preserve.has("links") && sourceStat.type !== "directory" ? copiedLinks : undefined;
  // Private provider identities join aliases across view tokens; stat fields are display-only.
  const identity = links ? await resolveFuseIdentity(context.fs, sourceEntry.ino, { signal: context.signal }) : undefined;
  let previous = identity ? copiedLinkIdentities.get(identity.domain)?.get(identity.node) : links?.get(sourceEntry.ino);
  if (previous && identity && await compareCopyIdentity(context.fs, previous.source, sourceEntry, { signal: context.signal }) !== "same") previous = undefined;
  if (links && !previous && sourceStat.nlink !== 1n) {
    // Providers without private identities still need the authoritative comparison fallback.
    const groups = identity ? [links] : [links, ...copiedLinkIdentities.values()];
    candidates: for (const group of groups) for (const candidate of group.values()) {
      context.checkBudget?.();
      if (candidate.source.attr.nlink !== 1n && await compareCopyIdentity(context.fs, candidate.source, sourceEntry, { signal: context.signal }) === "same") {
        previous = candidate;
        break candidates;
      }
    }
  }
  // Preserving a previously copied hard link takes precedence over timestamps.
  if (!previous && settings.update === "older" && sourceStat.type !== "directory" && targetStat && targetStat.type !== "directory"
    && sourceStat.mtimeNs !== undefined && targetStat.mtimeNs !== undefined && sourceStat.mtimeNs <= targetStat.mtimeNs) return 0;
  if (!preflight && !sameFileBackup && !preserveLink && targetStat && await compareObservedEntries(context.fs, source, context.fs, target, { followFinal: !backup && !removeDestination && !linkMode, signal: context.signal }) === "same") {
    throw sameFile();
  }
  if (!preflight && sourceStat.type !== "directory" && targetStat && targetStat.type !== "directory"
    && settings.confirmOverwrite && !await settings.confirmOverwrite(displayTarget)) return 0;
  const metadata = settings.sourceMetadata.get(physicalSource) ?? sourceStat;
  if (preserve.has("timestamps") && !settings.sourceMetadata.has(physicalSource)) {
    // Include the map slot, stat fields, release callback and UTF-16 path storage.
    const release = context.memoryBudget?.reserve(512 + 2 * physicalSource.length);
    if (release) settings.memory.metadata.push(release);
    settings.sourceMetadata.set(physicalSource, metadata);
  }
  let destinationMetadata = targetStat;
  let directory = dirname(target);
  while (!destinationMetadata) {
    destinationMetadata = await maybeStat(context, directory);
    if (!destinationMetadata && directory === "/") throw new FsError("ENOENT", { path: target });
    directory = dirname(directory);
  }
  const creationMode = destinationMetadata.permissions === true
    ? (settings.explicitNoPreserveMode ? sourceStat.type === "directory" ? 0o777 : 0o666 : sourceStat.mode ?? 0o666)
      & 0o777 & ~(preserve.has("mode") ? 0 : mask)
    : undefined;
  await admitCopyPreservation(context, preserve, sourceStat, target, destinationMetadata, targetStat);
  const previousSource = settings.copiedTargets.get(physicalTarget);
  if (previousSource && backup?.mode !== "numbered" && await compareCopyIdentity(context.fs, previousSource, sourceEntry, { signal: context.signal }) !== "same") {
    throw new PublicDiagnostic(`will not overwrite just-created '${displayTarget}' with '${displaySource}'`);
  }
  let displacement: Awaited<ReturnType<typeof prepareCopyBackup>> | undefined;
  const prepareBackup = async (operation: "backup" | "backup-link" | "backup-symlink") => {
    if (!backup || !targetEntry) throw new FsError("EAGAIN", { path: target });
    await admitFilesystemModes(context, "cp", [operation]);
    return prepareCopyBackup(context, target, targetEntry, backup, readDirectory, [linkEntry, sourceEntry], sameFileBackup);
  };
  const installLink = async (input: string, hardSource?: FuseEntry) => {
    if (!displacement) {
      if (hardSource) await linkFusePath(context.fs, input, target, { signal: context.signal });
      else await symlinkFusePath(context.fs, input, target, { signal: context.signal });
      return;
    }
    const { parent, name, options } = displacement;
    if (hardSource ? !context.fs.link : !context.fs.publishSymlink) throw new FsError("ENOTSUP", { path: target });
    const entry = hardSource ? await context.fs.link!(hardSource.ino, parent, name, options)
      : await context.fs.publishSymlink!(parent, name, new TextEncoder().encode(input), options);
    await context.fs.forget(entry.ino, 1);
  };
  if (previous) {
    await admitFilesystemModes(context, "cp", ["hardlink"]);
    needCapability(context, "link");
    if (preflight) await admitHardLink(context, previous.path, target);
    const existing = await maybeStat(context, target, false);
    if (existing?.type === "directory") throw new FsError("EISDIR", { path: target });
    if (!preflight) {
      const prior = await resolveFusePath(context.fs, previous.path, { followFinal: false, signal: context.signal });
      retained.add(prior);
      if (await compareCopyIdentity(context.fs, previous.entry, prior, { signal: context.signal }) !== "same") {
        throw new FsError("ENOTSUP", { syscall: "cp", path: previous.path, message: "copied hard-link source changed" });
      }
      if (existing) {
        const current = await resolveFusePath(context.fs, target, { followFinal: false, signal: context.signal });
        retained.add(current);
        if (await compareCopyIdentity(context.fs, previous.entry, current, { signal: context.signal }) === "same") return 0;
      }
    }
    if (existing) {
      if (!backup) await admitFilesystemModes(context, "cp", ["replace"]);
      if (await compareCopyIdentity(context.fs, linkEntry, targetEntry, { signal: context.signal }) !== "distinct" || await compareCopyIdentity(context.fs, sourceEntry, targetEntry, { signal: context.signal }) !== "distinct") {
        throw new FsError("ENOTSUP", { path: target, message: "hard-link copy unlink lacks authoritative distinctness" });
      }
      if (backup) displacement = await prepareBackup("backup-link");
      else if (!preflight) await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
    }
    if (!preflight) await installLink(previous.path, previous.entry!);
  } else if (sourceStat.type === "directory") {
    if (!flags.has("r") && !flags.has("R")) throw new FsError("EISDIR", { path: source, message: "omitting directory (use -R)" });
    if (isPathWithin(physicalSource, physicalTarget)) throw new FsError("EINVAL", { path: target, message: "cannot copy a directory into itself" });
    if (top) {
      for (let parent = dirname(target);; parent = dirname(parent)) {
        let entry;
        try { entry = await resolveFusePath(context.fs, parent, { signal: context.signal }); }
        catch (error) { context.signal.throwIfAborted(); if (codeOf(error) !== "ENOENT") throw error; }
        if (entry) {
          try {
            const identity = await compareCopyIdentity(context.fs, sourceEntry, entry, { signal: context.signal });
            if (identity === "same") throw new FsError("EINVAL", { path: target, message: "cannot copy a directory into itself" });
            if (identity === "unknown") throw new FsError("ENOTSUP", { path: target, message: "copy destination ancestry lacks native identity authority" });
          } finally { await entry.forget(); }
        }
        if (parent === "/") break;
      }
    }
    if (ancestors.has(physicalSource)) throw new FsError("ELOOP", { path: source });
    if (targetStat && targetStat.type !== "directory") throw new FsError("ENOTDIR", { path: target });
    context.signal.throwIfAborted();
    if (ancestors.size > (settings.maxRecursiveDirectoryDepth ?? Infinity)) {
      throw new FsError("ELOOP", { path: source, message: `cp directory depth limit exceeded (${settings.maxRecursiveDirectoryDepth})` });
    }
    await admitFilesystemModes(context, "cp", [attributesOnly ? "attributes-recursive" : "recursive"]);
    const directoryMode = sourceStat.mode === undefined && !settings.explicitNoPreserveMode ? undefined : creationMode;
    const temporaryMode = !targetStat && directoryMode !== undefined && (directoryMode & 0o700) !== 0o700;
    if (temporaryMode && !context.fs.setattr) throw new FsError("ENOTSUP", { syscall: "chmod", path: target });
    let createdDirectory: FuseDirectoryCreation | undefined;
    let directoryParent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
    ancestors.add(physicalSource);
    try {
      if (!targetStat && !preflight) {
        if (temporaryMode) {
          directoryParent = await resolveFuseParent(context.fs, target, { signal: context.signal });
          createdDirectory = await context.fs.mkdir!(directoryParent.ino, directoryParent.name, directoryMode! | 0o700, {
            restoreMode: directoryMode!, signal: context.signal,
          });
          if (!createdDirectory.modeRestore) throw new FsError("ENOTSUP", { path: target, message: "directory creation requires owned mode restoration" });
        } else {
          await mkdirFusePath(context.fs, target, {
            ...(directoryMode === undefined ? {} : { mode: directoryMode }), signal: context.signal,
          });
        }
      }
      // Unknown identity must not turn into an asserted filesystem boundary.
      const crossDevice = flags.has("x") && !top
        && rootStat.dev !== undefined && sourceStat.dev !== undefined && rootStat.dev !== sourceStat.dev;
      using entries = crossDevice ? undefined : await readDirectory(context, source, true);
      for (const entry of entries ?? []) {
        try {
          const childExitCode = await copy(context, joinPath(source, entry.name), joinPath(target, entry.name), settings, readDirectory, false, ancestors, preflight,
            childOperand(displaySource, entry.name), childOperand(displayTarget, entry.name), rootStat);
          if (childExitCode !== 0) exitCode = 1;
        } catch (error) {
          if (preflight) throw error;
          await diagnostic(context, error);
          exitCode = 1;
        }
      }
    } finally {
      ancestors.delete(physicalSource);
      try { await createdDirectory?.modeRestore?.restore(); }
      finally {
        const released = await Promise.allSettled([
          ...(createdDirectory ? [context.fs.forget(createdDirectory.ino, 1)] : []),
          ...(directoryParent ? [directoryParent.forget()] : []),
        ]);
        context.signal.throwIfAborted();
        const failure = released.find(result => result.status === "rejected");
        if (failure?.status === "rejected") await Promise.reject(failure.reason);
      }
    }
  } else if (linkMode) {
    const symbolic = flags.has("s");
    await admitFilesystemModes(context, "cp", [symbolic ? "symlink" : "hardlink"]);
    needCapability(context, symbolic ? "symlink" : "link");
    if (!symbolic && preflight) await admitHardLink(context, preserveLink ? source : physicalSource, target);
    if (symbolic && !displaySource.startsWith("/")
      && dirname(physicalTarget) !== await realpathFusePath(context.fs, context.cwd, { signal: context.signal })) {
      throw new PublicDiagnostic("can make relative symbolic links only in current directory");
    }
    if (targetStat) {
      if (targetStat.type === "directory") throw new FsError("EISDIR", { path: target });
      // Interactive approval permits replacing hard links, but symlinks still
      // require force, explicit removal, or a backup of the destination.
      if (!backup && !flags.has("f") && !removeDestination && (symbolic || !flags.has("i"))) {
        throw new FsError("EEXIST", { syscall: symbolic ? "symlink" : "link", path: target });
      }
      if (!backup) await admitFilesystemModes(context, "cp", ["replace"]);
      if (await compareCopyIdentity(context.fs, linkEntry, targetEntry, { signal: context.signal }) !== "distinct" || await compareCopyIdentity(context.fs, sourceEntry, targetEntry, { signal: context.signal }) !== "distinct") {
        throw new FsError("ENOTSUP", { path: target, message: "link copy unlink lacks authoritative distinctness" });
      }
      if (backup) displacement = await prepareBackup(symbolic ? "backup-symlink" : "backup-link");
      else if (!preflight) await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
    }
    if (!preflight) {
      if (symbolic) await installLink(displaySource);
      else await installLink(preserveLink ? source : physicalSource, sourceEntry);
    }
  } else if (preserveLink) {
    await admitFilesystemModes(context, "cp", ["symlink"]);
    needCapability(context, "symlink"); needCapability(context, "readlink");
    const linkTarget = await readlinkFusePath(context.fs, source, { signal: context.signal });
    const existing = await maybeStat(context, target, false);
    if (existing) {
      if (attributesOnly && !backup && !removeDestination) throw new FsError("EEXIST", { syscall: "symlink", path: target });
      if (!backup) await admitFilesystemModes(context, "cp", ["replace"]);
      if (existing.type === "directory") throw new FsError("EISDIR", { path: target });
      const identity = await compareCopyIdentity(context.fs, linkEntry, targetEntry, { signal: context.signal });
      if (identity === "same") throw sameFile();
      if (identity === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "symbolic link copy unlink lacks authoritative distinctness" });
      context.signal.throwIfAborted();
      if (backup) displacement = await prepareBackup("backup-symlink");
      else if (!preflight) await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
    }
    if (!preflight) await installLink(linkTarget);
  } else if (attributesOnly) {
    if (!backup || !targetStat) await admitFilesystemModes(context, "cp", [targetStat && !backup && !removeDestination ? "attributes" : "attributes-create", ...removeDestination ? ["replace"] : []]);
    if (targetStat?.type === "directory") throw new FsError("EISDIR", { path: target });
    if (removeDestination && targetStat) {
      const identity = targetStat.type === "symlink" ? await compareCopyIdentity(context.fs, sourceEntry, targetEntry, { signal: context.signal })
        : await compareObservedEntries(context.fs, source, context.fs, target, { signal: context.signal });
      if (identity === "same") throw sameFile();
      if (identity === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "copy unlink lacks authoritative distinctness" });
    }
    if (backup && targetStat) displacement = await prepareBackup("backup");
    else if (removeDestination && targetStat && !preflight) await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
    if ((!targetStat || backup || removeDestination) && !preflight) {
      if (displacement) {
        if (!context.fs.publish) throw new FsError("ENOTSUP", { path: target });
        const entry = await context.fs.publish(displacement.parent, displacement.name, (async function* () {})(), { ...displacement.options, ...(creationMode === undefined ? {} : { mode: creationMode }) });
        await context.fs.forget(entry.ino, 1);
      } else await writeFuseFile(context.fs, target, new Uint8Array(), { flag: "wx", ...(creationMode === undefined ? {} : { mode: creationMode }), signal: context.signal });
    }
  } else {
    if (sourceStat.type !== "file" && (flags.has("R") || flags.has("r")) && !flags.has("copy-contents")) {
      throw new FsError("ENOTSUP", { syscall: "cp", path: source, message: `recreating ${sourceStat.type} files is unavailable; use --copy-contents to request supported content reads` });
    }
    if (sourceStat.type !== "file" && sourceStat.type !== "character") {
      throw new FsError("ENOTSUP", { syscall: "cp", path: source, message: `reading ${sourceStat.type} contents is unavailable` });
    }
    if (value(settings, "reflink") === "always") throw new FsError("ENOTSUP", { syscall: "cp", path: source, message: "reflink copies are unavailable" });
    if (value(settings, "sparse") === "always") throw new FsError("ENOTSUP", { syscall: "cp", path: source, message: "sparse extent creation is unavailable" });
    // Preserving links must not overwrite unrelated aliases of the old destination.
    const removeFileDestination = removeDestination || !backup && preserve.has("links") && (targetStat?.nlink ?? 0n) > 1n;
    const exclusive = !targetEntry || removeFileDestination || backup !== undefined;
    const replace = removeFileDestination || flags.has("f") && targetStat !== undefined && targetStat.type !== "character";
    if (!backup || !targetStat) await admitFilesystemModes(context, "cp", ["file", ...replace ? ["replace", "exclusive"] : exclusive ? ["exclusive"] : []]);
    if (targetStat?.type === "directory") throw new FsError("EISDIR", { path: target });
    if (removeFileDestination && targetStat) {
      const identity = targetStat.type === "symlink" ? await compareCopyIdentity(context.fs, sourceEntry, targetEntry, { signal: context.signal })
        : await compareObservedEntries(context.fs, source, context.fs, target, { signal: context.signal });
      if (identity === "same") throw sameFile();
      if (identity === "unknown") throw new FsError("ENOTSUP", { path: source, dest: target, message: "copy unlink lacks authoritative distinctness" });
    }
    if (backup && await maybeStat(context, target, false)) displacement = await prepareBackup("backup");
    if (!preflight) {
      try {
        if (removeFileDestination && targetStat && !backup) await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
        await copyCheckedSource(context, physicalSource, target, sourceEntry, exclusive, creationMode, displacement);
      }
      catch (error) {
        context.signal.throwIfAborted();
        if (!targetEntry && codeOf(error) === "EEXIST") {
          if (settings.update === "none-fail") throw new PublicDiagnostic(`not replacing ${quoteShellOperand(displayTarget)}`);
          if (flags.has("n") || settings.update === "none") return 0;
        }
        if (backup || removeFileDestination || !replace || codeOf(error) !== "EACCES") throw error;
        const existing = await maybeStat(context, target, false);
        if (existing) {
          const currentTarget = await resolveFusePath(context.fs, target, { followFinal: false, signal: context.signal });
          retained.add(currentTarget);
          if (await compareCopyIdentity(context.fs, linkEntry, currentTarget, { signal: context.signal }) === "same" || await compareCopyIdentity(context.fs, sourceEntry, currentTarget, { signal: context.signal }) === "same") throw sameFile();
          await removeFusePath(context.fs, target, { recursive: false, signal: context.signal });
        }
        await copyCheckedSource(context, physicalSource, target, sourceEntry, true, creationMode);
      }
      copiedContents = true;
    }
  }
  if (!preflight) await preserveCopyMetadata(context, preserve, metadata, sameFileBackup ? displacement!.path : target);
  context.signal.throwIfAborted();
  if ((links || !preflight && top && sourceStat.type !== "directory") && !previousSource) {
    // Retained lookup ownership includes its stat and canonical source path.
    const release = context.memoryBudget?.reserve(768 + 2 * physicalTarget.length + 3 * physicalSource.length
      + sourceEntry.ancestors.reduce((bytes, ancestor) => bytes + 128 + ancestor.name.byteLength, 0));
    if (release) settings.memory.identities.push(release);
    settings.copiedTargets.set(physicalTarget, sourceEntry);
    retained.delete(sourceEntry);
  }
  if (links && !previous) {
    const entry = preflight ? undefined : await resolveFusePath(context.fs, target, { followFinal: false, signal: context.signal });
    if (entry) retained.add(entry);
    // Include the identity index, link record and destination lookup's retained ancestor bindings.
    const release = context.memoryBudget?.reserve(1024 + 2 * target.length + (entry ? 3 * physicalTarget.length
      + entry.ancestors.reduce((bytes, ancestor) => bytes + 128 + ancestor.name.byteLength, 0) : 0));
    if (release) settings.memory.identities.push(release);
    const record = { source: previousSource ?? sourceEntry, path: target, ...entry ? { entry } : {} };
    if (identity) {
      let nodes = copiedLinkIdentities.get(identity.domain);
      if (!nodes) copiedLinkIdentities.set(identity.domain, nodes = new Map());
      nodes.set(identity.node, record);
    } else links.set(sourceEntry.ino, record);
    if (entry) retained.delete(entry);
  }
  if (!preflight && flags.has("v")) await output(context, `'${escapeText(displaySource, "display")}' -> '${escapeText(displayTarget, "display")}'\n`);
  if (!preflight && flags.has("debug") && copiedContents) await output(context, "copy offload: unsupported, reflink: unsupported, sparse detection: unsupported\n");
  return exitCode;
  } catch (error) { failed = true; throw error; }
  finally {
    let parentFailure: unknown;
    for (const parent of preservedParents.reverse()) {
      try {
        await parent.entry?.modeRestore?.restore();
        await preserveCopyMetadata(context, settings.preserve, parent.metadata, parent.path);
      } catch (error) { parentFailure ??= error; }
      finally {
        try { if (parent.entry) await context.fs.forget(parent.entry.ino, 1); }
        catch (error) { parentFailure ??= error; }
      }
    }
    const retired = await Promise.allSettled([...retained].map(entry => entry.forget()));
    const failure = retired.find(result => result.status === "rejected");
    if (!failed && parentFailure !== undefined) await Promise.reject(parentFailure);
    if (!failed && failure?.status === "rejected") await Promise.reject(failure.reason);
  }
}

export interface CpLimits {
  readonly maxDirectoryEntries: number;
  readonly maxRecursiveDirectoryDepth: number;
}
export interface CpCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<CpLimits>;
}
export function createCpCommand(configuration: CpCommandsOptions = {}): CommandDefinition {
  const maxDirectoryEntries = configuration.limits?.maxDirectoryEntries;
  const maxRecursiveDirectoryDepth = configuration.limits?.maxRecursiveDirectoryDepth ?? Infinity;
  if (maxRecursiveDirectoryDepth !== Infinity && (!Number.isSafeInteger(maxRecursiveDirectoryDepth) || maxRecursiveDirectoryDepth < 0)) {
    throw new RangeError("maxRecursiveDirectoryDepth must be a nonnegative safe integer or Infinity");
  }
  const readDirectory = createDirectoryReader(maxDirectoryEntries);
  const definition = define("cp", async originalContext => {
      const fs = scopeFuseFileSystem(originalContext.fs, () => originalContext.checkBudget?.(), originalContext.signal);
      originalContext.registerCleanup?.(() => fs.destroy());
      const context = { ...originalContext, fs };
      const memory: CopyOptions["memory"] = { metadata: [], identities: [] };
      try {
      const mask: unknown = Reflect.get(originalContext.fs, creationUmask);
      const parsed = { ...copyOptions(context), memory, maxRecursiveDirectoryDepth, umask: typeof mask === "number" ? mask : 0o022 };
      if ((parsed.values.get("t")?.length ?? 0) > 1) throw new UsageError("multiple target directories specified");
      const targetDirectory = value(parsed, "t");
      if (parsed.operands.length === 0) throw new UsageError("missing file operand");
      if (parsed.operands.length === 1 && targetDirectory === undefined) {
        throw new UsageError(`missing destination file operand after ${quoteShellOperand(parsed.operands[0]!)}`);
      }
      const destination = await destinations(context, parsed.operands, targetDirectory, parsed.flags.has("T"));
      if (parsed.flags.has("strip-trailing-slashes")) {
        destination.sources = destination.sources.map(operand => {
          while (operand.length > 1 && operand.endsWith("/")) operand = operand.slice(0, -1);
          return operand;
        });
      }
      const parents = parsed.flags.has("parents");
      if (parents && !destination.directory) throw new PublicDiagnostic("with --parents, the destination must be a directory");
      await preflightOperands(context, destination.sources, async operand => {
        const source = pathOf(context, operand);
        await copy(context, source, destination.directory ? childOperand(destination.target, parents ? operand : basename(source)) : destination.target,
          parsed, readDirectory, true, new Set(), true, operand);
      });
      const retired = await Promise.allSettled([...parsed.copiedTargets.values()].map(entry => entry.forget()));
      const failure = retired.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      parsed.copiedLinks.clear();
      parsed.copiedLinkIdentities.clear();
      parsed.copiedTargets.clear();
      while (memory.identities.length) memory.identities.pop()!();
      const answers = overwriteAnswers(context);
      const messagesLocale = context.env.LC_ALL || context.env.LC_MESSAGES || context.env.LANG || "C";
      const englishLocale = messagesLocale === "en_US.UTF-8" || messagesLocale === "en_US.utf8";
      let declined = false;
      const settings: CopyOptions = {
        ...parsed,
        ...parsed.flags.has("i") ? { confirmOverwrite: async (operand: string): Promise<boolean> => {
          await writeBytes(context.stderr, new TextEncoder().encode(`cp: overwrite ${quoteShellOperand(operand)}? `), context.signal);
          const answer = await answers.next();
          const first = answer.value;
          const accepted = first === 0x79 || first === 0x59 || englishLocale && (first === 0x2b || first === 0x31);
          if (!accepted) declined = true;
          return accepted;
        } } : {},
      };
      try {
        let copyExitCode = 0;
        const result = await eachOperand(context, destination.sources, async operand => {
          const source = pathOf(context, operand);
          const targetOperand = destination.targetOperand;
          const exitCode = await copy(context, source, destination.directory ? childOperand(destination.target, parents ? operand : basename(source)) : destination.target,
            settings, readDirectory, true, new Set(), false, operand,
            destination.directory ? childOperand(targetOperand, parents ? operand : basename(source)) : targetOperand);
          if (exitCode !== 0) copyExitCode = 1;
        });
        return { exitCode: declined || copyExitCode !== 0 ? 1 : result.exitCode };
      } finally { await answers.return(undefined); }
      } catch (error) {
        if (error instanceof UsageError) throw new PublicDiagnostic(`${error.message}\nTry 'cp --help' for more information.`);
        throw error;
      } finally {
        try { await fs.destroy(); }
        finally {
          while (memory.identities.length) memory.identities.pop()!();
          while (memory.metadata.length) memory.metadata.pop()!();
        }
      }
    });
  const command: CommandDefinition = { ...definition, runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: filesystemCommandRequirements.cp,
    async execute(originalContext) {
      const stopped = new AbortController();
      const signal = AbortSignal.any([originalContext.signal, stopped.signal]);
      let failure: { reason: unknown } | undefined;
      const context: CommandContext = { ...originalContext, signal, checkBudget() {
        signal.throwIfAborted();
        try { originalContext.checkBudget?.(); }
        catch (reason) {
          failure = { reason };
          // Preflight and operand handlers already propagate cancellation without diagnosing or continuing.
          stopped.abort(reason);
          throw reason;
        }
        signal.throwIfAborted();
      }, ...originalContext.memoryBudget ? { memoryBudget: {
        reserve(bytes: number) {
          signal.throwIfAborted();
          try { return originalContext.memoryBudget!.reserve(bytes); }
          catch (reason) {
            failure = { reason };
            stopped.abort(reason);
            throw reason;
          }
        },
      } } : {} };
      try {
        context.checkBudget!();
        return await definition.execute(context);
      } catch (error) {
        // AbortController substitutes its own reason for undefined; keep the caller's exact value.
        if (failure) throw failure.reason;
        throw error;
      }
    },
  };
  builtInDirectContextExecutors.add(command.execute);
  return command;
}
export function createCpCommands(options: CpCommandsOptions = {}): readonly CommandDefinition[] {
  return [createCpCommand(options)];
}
export function cpCommands(options: CpCommandsOptions = {}): VirtualShellPlugin {
  const commands = createCpCommands(options);
  return {
    name: "cp-commands",
    setup(host) {
      if (!options.replace) for (const command of commands) {
        if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
      }
      for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
