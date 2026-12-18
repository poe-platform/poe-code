import { FsError, readBytes, writeBytes, type ByteSource, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { commandRuntimeIdentity, isDefaultCommandOptions } from "safe-bash-contracts/command";
import { scopeFuseFileSystem, resolveFusePath, statFusePath, accessFusePath, mkdirFusePath,
  renameFusePath, removeFusePath, setattrFusePath, readFuseFileStream, iterateFuseDirectory,
  type FusePath, type FuseStat, type FuseInode, type ResolvedFusePath, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";
import { openCommandFile, type CommandFileDescriptor } from "safe-bash-contracts/filesystem-descriptor";
import { yieldTurn } from "safe-bash-contracts/yield";
import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";
import { codeOf, concatenate } from "safe-bash-io-engine/internal";
import { pathOf, basename, dirname } from "./path.js";
import { helpText, parseArguments, type InstallArguments } from "./arguments.js";
import { parseMode, type InstallMode } from "./mode.js";
import { InstallError, quote, type InstallCommandsOptions, type InstallModeRequest } from "./options.js";
export type { InstallCommandsOptions, InstallLimits, InstallContextRequest, InstallModeRequest } from "./options.js";


const errorMessages: Readonly<Record<string, string>> = {
  ENOENT: "No such file or directory", EACCES: "Permission denied", EPERM: "Operation not permitted", EEXIST: "File exists",
  EISDIR: "Is a directory", ENOTDIR: "Not a directory", EROFS: "Read-only file system", ENOSPC: "No space left on device",
  ENOTSUP: "Operation not supported", EOPNOTSUPP: "Operation not supported", ELOOP: "Too many levels of symbolic links",
  EFBIG: "File too large", EIO: "Input/output error", EINVAL: "Invalid argument", ENOTEMPTY: "Directory not empty",
};

function failure(message: string, error: unknown): InstallError {
  const code = codeOf(error);
  return new InstallError(`${message}: ${code && errorMessages[code] || (error instanceof Error ? error.message : String(error))}`);
}

async function maybeStat(context: CommandContext, path: FusePath, follow = false): Promise<FuseStat | undefined> {
  try {
    const stat = await statFusePath(context.fs, path, { followFinal: follow, signal: context.signal });
    context.signal.throwIfAborted();
    return stat;
  } catch (error) {
    context.signal.throwIfAborted();
    const code = codeOf(error);
    if (
      code === "ENOENT"
      || (follow && (code === "ELOOP" || code === "ENOTDIR") && await statFusePath(context.fs, path, { followFinal: false, signal: context.signal }).then(stat => stat.type === "symlink", () => false))
    ) {
      return undefined;
    }
    throw error;
  }
}

async function account(context: CommandContext, text: string | undefined, kind: "user" | "group", settings: InstallCommandsOptions): Promise<number | undefined> {
  if (text === undefined) return undefined;
  const resolver = kind === "user" ? settings.resolveUser : settings.resolveGroup;
  let id = await resolver?.(text, context);
  context.signal.throwIfAborted();
  if (id === undefined) {
    let digits = text, base = 10;
    while (digits && " \t\n\r\v\f".includes(digits[0]!)) digits = digits.slice(1);
    if (digits.startsWith("+")) digits = digits.slice(1);
    if (digits.startsWith("0x") || digits.startsWith("0X")) { base = 16; digits = digits.slice(2); }
    else if (digits.startsWith("0") && digits.length > 1) { base = 8; digits = digits.slice(1); }
    if (!digits || !Array.from(digits).every(character => "0123456789abcdef".indexOf(character.toLowerCase()) >= 0 && "0123456789abcdef".indexOf(character.toLowerCase()) < base)) {
      if (!resolver && text && !"+-0123456789".includes(text[0]!)) throw new InstallError(`cannot resolve ${kind} ${quote(text)}: Operation not supported (account database unavailable)`);
      throw new InstallError(`invalid ${kind} ${quote(text)}`);
    }
    id = Number.parseInt(digits, base);
  }
  if (!Number.isSafeInteger(id) || id < 0 || id > 4294967295) throw new InstallError(`invalid ${kind} ${quote(text)}`);
  return id === 4294967295 ? undefined : id;
}

interface Operation {
  readonly context: CommandContext;
  readonly args: InstallArguments;
  readonly settings: InstallCommandsOptions;
  readonly modes: InstallMode;
  readonly uid: number | undefined;
  readonly gid: number | undefined;
  readonly maxFileBytes: number;
}

async function setPermissions(operation: Operation, path: FusePath, display: Uint8Array, mode: number, kind: InstallModeRequest["kind"], change: boolean, descriptor?: CommandFileDescriptor): Promise<void> {
  const { context, settings } = operation, fsOptions = { signal: context.signal };
  let directorySearchable = false;
  if (kind !== "file" && (mode & 0o2000) !== 0 && !settings.setMode) {
    try { await accessFusePath(context.fs, path, 1, fsOptions); directorySearchable = true; }
    catch (error) { context.signal.throwIfAborted(); if (!["EACCES", "EPERM", "ENOTSUP", "EOPNOTSUPP"].includes(codeOf(error) ?? "")) throw error; }
  }
  try {
    if (change) {
      if (settings.setMode) await settings.setMode({ path, mode, kind }, context);
      else if (descriptor) await descriptor.setattr({ mode }, fsOptions);
      else await setattrFusePath(context.fs, path, { mode }, fsOptions);
    }
    context.signal.throwIfAborted();
  }
  catch (error) { throw failure(`cannot change permissions of ${quote(display)}`, error); }
  const actual = descriptor ? await descriptor.getattr(fsOptions) : await statFusePath(context.fs, path, fsOptions);
  if (actual.mode === undefined) throw new InstallError(`cannot verify permissions of ${quote(display)}: Operation not supported`);
  const actualMode = actual.mode & 0o7777;
  const mayClearSetgid = kind !== "file" && (directorySearchable || settings.setMode !== undefined);
  if (actualMode !== mode && !(mayClearSetgid && actualMode === (mode & ~0o2000))) throw new InstallError(`cannot change permissions of ${quote(display)}: Operation not supported (backend did not retain requested mode)`);
}

async function attributes(operation: Operation, path: FusePath, display: Uint8Array, mode: number, source?: FusePath, directoryStat?: FuseStat, createdDirectory = false, descriptor?: CommandFileDescriptor): Promise<void> {
  const { context, settings, uid, gid } = operation;
  if (directoryStat && directoryStat.mode === undefined) throw new FsError("ENOTSUP");
  const ownershipChanges = uid !== undefined && uid !== directoryStat?.uid || gid !== undefined && gid !== directoryStat?.gid;
  if (ownershipChanges) {
    try {
      if (settings.chown) await settings.chown(path, uid, gid, context);
      else {
        const changes = { ...(uid === undefined ? {} : { uid }), ...(gid === undefined ? {} : { gid }) };
        const fsOptions = { signal: context.signal };
        if (descriptor) await descriptor.setattr(changes, fsOptions);
        else await setattrFusePath(context.fs, path, changes, fsOptions);
        const actual = descriptor ? await descriptor.getattr(fsOptions) : await statFusePath(context.fs, path, fsOptions);
        if (uid !== undefined && actual.uid !== uid || gid !== undefined && actual.gid !== gid) throw new FsError("ENOTSUP");
      }
      context.signal.throwIfAborted();
    }
    catch (error) { throw failure(`cannot change ownership of ${quote(display)}`, error); }
  }
  const change = !directoryStat || (directoryStat.mode! & 0o7777) !== mode || ownershipChanges && (directoryStat.mode! & 0o6111) !== 0;
  await setPermissions(operation, path, display, mode, directoryStat ? createdDirectory ? "new-directory" : "existing-directory" : "file", change, descriptor);
  await applyContext(operation, path, display, source);
}

async function applyContext(operation: Operation, path: FusePath, display: Uint8Array, source?: FusePath): Promise<void> {
  const { context, args, settings } = operation;
  if (settings.securityContext?.enabled && (args.contextMode !== "preserve" || source !== undefined)) {
    if (!settings.securityContext.apply) throw new InstallError(`cannot set context of ${quote(display)}: Operation not supported`);
    await settings.securityContext.apply({ path, mode: args.contextMode ?? "default", ...(source === undefined ? {} : { source }), ...(args.contextLabel === undefined ? {} : { label: args.contextLabel }) }, context);
    context.signal.throwIfAborted();
  }
}

async function directories(operation: Operation, display: Uint8Array, final: boolean): Promise<void> {
  const { context, args, modes, uid, gid } = operation;
  if (!display.length) throw failure(`cannot create directory ${quote(display)}`, new FsError("ENOENT"));
  const components: Uint8Array[] = [];
  let start = 0;
  for (let end = 0; end <= display.length; end++) {
    if (end !== display.length && display[end] !== 47) continue;
    if (end > start) components.push(display.slice(start, end));
    start = end + 1;
  }
  let current: Uint8Array = display[0] === 47 ? Uint8Array.of(47) : new Uint8Array();
  if (!components.length) components.push(Uint8Array.of(46));
  for (let index = 0; index < components.length; index++) {
    current = concatenate([current, ...(current.length && current.at(-1) !== 47 ? [Uint8Array.of(47)] : []), components[index]!]);
    const path = pathOf(context, current), last = index === components.length - 1;
    try {
      const before = await maybeStat(context, path, true);
      if (before && before.type !== "directory") throw new FsError("ENOTDIR");
      if (!before) {
        let creationMode = final && last ? modes.directory : 0o755;
        if (final && last) {
          if (uid !== undefined || gid !== undefined) creationMode &= ~0o077;
          else if ((modes.directoryMask & 0o6000) !== 0 || (modes.directory & 0o1000) !== 0) creationMode &= ~0o022;
        }
        await mkdirFusePath(context.fs, path, { mode: creationMode, signal: context.signal });
        if (args.verbose) await writeBytes(context.stdout, new TextEncoder().encode(`install: creating directory ${quote(current)}\n`), context.signal);
        if (!(final && last)) {
          const created = await statFusePath(context.fs, path, { signal: context.signal });
          if (created.mode === undefined) throw new FsError("ENOTSUP");
          await setPermissions(operation, path, current, 0o755, "new-directory", (created.mode & 0o7777) !== 0o755);
          await applyContext(operation, path, current);
        }
      }
      if (final && last) {
        const currentStat = before ?? await statFusePath(context.fs, path, { signal: context.signal });
        if (currentStat.mode === undefined) throw new FsError("ENOTSUP");
        await attributes(operation, path, display, currentStat.mode & 0o7777 & ~modes.directoryMask | modes.directory, undefined, currentStat, !before);
      }
      context.signal.throwIfAborted();
    } catch (error) { if (error instanceof InstallError) throw error; throw failure(`cannot create directory ${quote(current)}`, error); }
  }
}

async function backup(operation: Operation, display: Uint8Array, source: ResolvedFusePath, sourceDisplay: Uint8Array): Promise<Uint8Array> {
  const { context, args, settings } = operation;
  let numbered = args.backup === "numbered", highest = 0n;
  if (args.backup === "numbered" || args.backup === "existing") {
    const prefix = concatenate([basename(display), Uint8Array.of(46, 126)]);
    let untilYield = 65536;
    for await (const entry of iterateFuseDirectory(context.fs, pathOf(context, dirname(display)), { signal: context.signal })) {
      const name = entry.name;
      untilYield -= Math.max(64, name.byteLength);
      if (untilYield <= 0) { await yieldTurn(context.signal); untilYield = 65536; }
      if (name.length <= prefix.length || !prefix.every((byte, index) => name[index] === byte) || name.at(-1) !== 126) continue;
      const digits = name.slice(prefix.length, -1);
      if (!digits.length || digits[0] === 48 || !digits.every(byte => byte >= 48 && byte <= 57)) continue;
      const version = BigInt(new TextDecoder().decode(digits));
      if (version > highest) highest = version;
    }
    numbered ||= highest > 0n;
  }
  const suffix = numbered ? new TextEncoder().encode(`.~${highest + 1n}~`) : args.suffix;
  const targetDisplay = concatenate([display, suffix]), target = pathOf(context, targetDisplay);
  const sourceConflict = () => new InstallError(`backing up ${quote(display)} might destroy source;  ${quote(sourceDisplay)} not copied`);
  if (await maybeStat(context, target)) {
    const previous = await resolveFusePath(context.fs, target, { followFinal: false, signal: context.signal });
    const left = previous.canonicalPath.bytes(), right = source.canonicalPath.bytes();
    if (previous.ino === source.ino && left.length === right.length && left.every((byte, index) => byte === right[index])) throw sourceConflict();
  }
  try {
    if (numbered && settings.renameExclusive) await settings.renameExclusive(pathOf(context, display), target, context);
    else await renameFusePath(context.fs, pathOf(context, display), target, { signal: context.signal, noReplace: numbered });
  } catch (error) { throw failure(`cannot backup ${quote(display)}`, error); }
  return targetDisplay;
}

async function sameContent(operation: Operation, source: FusePath, sourceStat: FuseStat, destination: FusePath, destinationStat: FuseStat): Promise<boolean> {
  const { context, settings, modes, uid, gid, args, maxFileBytes } = operation;
  if (sourceStat.type !== "file" || destinationStat.type !== "file" || sourceStat.mode === undefined || destinationStat.mode === undefined || ((sourceStat.mode | destinationStat.mode | modes.file) & 0o7000)
    || sourceStat.size !== destinationStat.size || (destinationStat.mode & 0o7777) !== modes.file) return false;
  const owner = uid ?? settings.identity?.uid, group = gid ?? settings.identity?.gid;
  if (owner === undefined || group === undefined || destinationStat.uid === undefined || destinationStat.gid === undefined) return false;
  if (owner !== destinationStat.uid || group !== destinationStat.gid) return false;
  if (settings.securityContext?.enabled && args.contextMode === "preserve") {
    if (!settings.securityContext.matches) throw new InstallError("cannot compare security contexts: Operation not supported");
    if (!await settings.securityContext.matches(source, destination, context)) return false;
  }
  try {
    const left = readFuseFileStream(context.fs, source, { signal: context.signal, maxBytes: maxFileBytes, chunkSize: 65536 });
    const right = readFuseFileStream(context.fs, destination, { signal: context.signal, maxBytes: maxFileBytes, chunkSize: 65536 });
    let failed = false;
    try {
      let a: Uint8Array = new Uint8Array(), b: Uint8Array = new Uint8Array(), ai = 0, bi = 0;
      let aDone = false, bDone = false, untilYield = 65536;
      while (true) {
        if (ai === a.length && !aDone) {
          const next = await left.next(); aDone = next.done === true;
          a = next.done ? new Uint8Array() : next.value; ai = 0;
        }
        if (bi === b.length && !bDone) {
          const next = await right.next(); bDone = next.done === true;
          b = next.done ? new Uint8Array() : next.value; bi = 0;
        }
        if (aDone && bDone) return true;
        if (aDone && bi < b.length || bDone && ai < a.length) return false;
        if (ai === a.length || bi === b.length) continue;
        const count = Math.min(a.length - ai, b.length - bi);
        for (let i = 0; i < count; i++) if (a[ai + i] !== b[bi + i]) return false;
        ai += count; bi += count;
        untilYield -= Math.max(64, count);
        if (untilYield <= 0) { await yieldTurn(context.signal); untilYield = 65536; }
      }
    } catch (error) { failed = true; throw error; }
    finally {
      await (async () => {
        const closed = await Promise.allSettled([left.return(undefined), right.return(undefined)]);
        if (!failed) for (const result of closed) if (result.status === "rejected") throw result.reason;
      })();
    }
  } catch (error) { context.signal.throwIfAborted(); if (codeOf(error) === "EFBIG") throw error; return false; }
}

async function installFile(operation: Operation, sourceDisplay: Uint8Array, destinationDisplay: Uint8Array): Promise<void> {
  const { context, args, modes, settings, maxFileBytes } = operation;
  const fsOptions = { signal: context.signal };
  if (args.parents) await directories(operation, dirname(destinationDisplay), false);
  let source: FusePath, destination: FusePath;
  let sourceEntry: ResolvedFusePath;
  try { source = pathOf(context, sourceDisplay); sourceEntry = await resolveFusePath(context.fs, source, fsOptions); }
  catch (error) { throw failure(`cannot stat ${quote(sourceDisplay)}`, error); }
  const sourceStat = sourceEntry.attr;
  if (sourceStat.type === "directory") throw new InstallError(`omitting directory ${quote(sourceDisplay)}`);
  if (!destinationDisplay.length) throw new InstallError(`cannot overwrite directory ${quote(destinationDisplay)} with non-directory ${quote(sourceDisplay)}`);
  try { destination = pathOf(context, destinationDisplay); }
  catch (error) { throw failure(`cannot create regular file ${quote(destinationDisplay)}`, error); }
  if (sourceStat.type === "file" && maxFileBytes !== Infinity && sourceStat.size > BigInt(maxFileBytes)) throw failure(`cannot copy ${quote(sourceDisplay)}`, new FsError("EFBIG"));
  let target: FuseStat | undefined;
  try {
    target = await maybeStat(context, destination);
    if (target?.type === "directory") throw new InstallError(`cannot overwrite directory ${quote(destinationDisplay)} with non-directory ${quote(sourceDisplay)}`);
    if (args.compare && target && await sameContent(operation, source, sourceStat, destination, target)) return;
    if (target?.type === "file") {
      const entry = await resolveFusePath(context.fs, destination, fsOptions);
      const left = entry.canonicalPath.bytes(), right = sourceEntry.canonicalPath.bytes();
      if (entry.ino === sourceEntry.ino && left.length === right.length && left.every((byte, index) => byte === right[index])) throw new InstallError(`${quote(sourceDisplay)} and ${quote(destinationDisplay)} are the same file`);
    }
    if (!context.fs.create || !context.fs.write || !context.fs.setattr || target && !context.fs.unlink) throw new FsError("ENOTSUP");
    if (args.strip && (await statFusePath(context.fs, pathOf(context, dirname(destinationDisplay)), fsOptions)).treeCleanup !== true) throw new FsError("ENOTSUP");
  } catch (error) {
    if (error instanceof InstallError || codeOf(error) === "ENOTSUP" || codeOf(error) === "EROFS") throw error;
    throw failure(`cannot create regular file ${quote(destinationDisplay)}`, error);
  }
  let backupDisplay: Uint8Array | undefined;
  if (target) {
    if (args.backup !== "none") backupDisplay = await backup(operation, destinationDisplay, sourceEntry, sourceDisplay);
    else {
      try { await removeFusePath(context.fs, destination, fsOptions); }
      catch (error) { throw failure(`cannot remove ${quote(destinationDisplay)}`, error); }
      if (args.verbose) await writeBytes(context.stdout, new TextEncoder().encode(`removed ${quote(destinationDisplay)}\n`), context.signal);
    }
  }
  if (args.verbose) await writeBytes(context.stdout, new TextEncoder().encode(`${quote(sourceDisplay)} -> ${quote(destinationDisplay)}${backupDisplay === undefined ? "" : ` (backup: ${quote(backupDisplay)})`}\n`), context.signal);
  let closed = false, createdOutput = false, completion: Promise<void> | undefined, cleanupFailure: { reason: unknown } | undefined;
  let opening: Promise<FuseFileHandle> | undefined, descriptorClose: Promise<void> | undefined, timestampStat = sourceStat;
  let iterator: AsyncIterator<Uint8Array> | undefined, returned: Promise<IteratorResult<Uint8Array>> | undefined;
  const closeDescriptor = (): Promise<void> => descriptorClose ??= (async () => {
    let descriptor: FuseFileHandle | undefined;
    try { descriptor = await opening; } catch { return; }
    if (descriptor) await context.fs.release(sourceEntry.ino, descriptor);
  })();
  const returnSource = (): Promise<IteratorResult<Uint8Array>> => returned ??= Promise.resolve().then(() => iterator?.return ? iterator.return() : { done: true as const, value: undefined });
  const sourceBytes = (async function* () {
    if (closed) throw new FsError("EBADF");
    opening = context.fs.open(sourceEntry.ino, { ...fsOptions, access: "read", ...(sourceStat.type === "character" ? { special: sourceStat.type } : {}) });
    const descriptor = await opening;
    context.signal.throwIfAborted();
    if (closed) throw new FsError("EBADF");
    let openedStat: FuseStat;
    try { openedStat = await context.fs.getattr(sourceEntry.ino, descriptor, fsOptions); }
    catch (error) { throw failure(`cannot fstat ${quote(sourceDisplay)}`, error); }
    if (args.preserve && !args.strip && sourceStat.type === "file") timestampStat = openedStat;
    const chunks = (async function* () {
      let offset = 0n;
      while (true) {
        context.signal.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        const bytes = await context.fs.read(sourceEntry.ino, descriptor, offset, 65536, fsOptions);
        if (!(bytes instanceof Uint8Array) || bytes.length > 65536) throw new FsError("EIO");
        if (!bytes.length) return;
        offset += BigInt(bytes.length);
        yield bytes;
      }
    })();
    iterator = chunks[Symbol.asyncIterator]();
    let size = 0, untilYield = 65536;
    const guarded: ByteSource = { [Symbol.asyncIterator]: () => ({ next: () => iterator!.next(), return: returnSource }) };
    for await (const bytes of readBytes(guarded, context.signal)) {
      context.signal.throwIfAborted();
      if (closed) throw new FsError("EBADF");
      size += bytes.byteLength;
      if (size > maxFileBytes) throw new FsError("EFBIG");
      const owned = new Uint8Array(bytes);
      untilYield -= Math.max(64, owned.byteLength);
      if (untilYield <= 0) { await yieldTurn(context.signal); untilYield = 65536; }
      yield owned;
    }
  })();
  const close = (): Promise<void> => {
    closed = true;
    return completion ??= (async () => {
      let failure: { reason: unknown } | undefined;
      try { await closeDescriptor(); } catch (reason) { failure = { reason }; }
      try { if (iterator) await returnSource(); } catch (reason) { failure ??= { reason }; }
      try { await sourceBytes.return(undefined); } catch (reason) { failure ??= { reason }; }
      if (failure) throw failure.reason;
    })();
  };
  context.registerCleanup?.(close);
  try {
    if (closed) throw new FsError("EBADF");
    let first: IteratorResult<Uint8Array>;
    try { first = await sourceBytes.next(); }
    catch (error) { if (error instanceof InstallError) throw error; throw failure(`cannot open ${quote(sourceDisplay)} for reading`, error); }
    if (closed) throw new FsError("EBADF");
    const contentStream: ByteSource = (async function* () {
      if (!first.done) yield first.value;
      yield* sourceBytes;
    })();
    const targetOutput = await openFileOutput(context, destination, { flag: "wx", mode: 0o600, ...(args.strip ? { ownCleanup: true } : {}) });
    createdOutput = true;
    const targetCleanup = targetOutput.descriptor.cleanup;
    let outputFailed = false;
    let strippedOutput: CommandFileDescriptor | undefined;
    try {
      if (args.strip && !targetCleanup) throw new FsError("ENOTSUP");
      for await (const bytes of contentStream) await targetOutput.sink.write(bytes);
      try { await close(); }
      catch (reason) { cleanupFailure = { reason }; throw reason; }
      if (args.debug) await writeBytes(context.stdout, new TextEncoder().encode("copy offload: unsupported, reflink: unsupported, sparse detection: no\n"), context.signal);
      if (args.strip) {
        await targetOutput.finish();
        try {
          let status: number;
          try { status = await settings.strip!(destination, args.stripProgram, context); context.signal.throwIfAborted(); }
          catch (error) { throw failure(`cannot run ${quote(args.stripProgram)}`, error); }
          context.signal.throwIfAborted();
          if (status !== 0) throw new InstallError("strip process terminated abnormally");
        }
        catch (error) {
          await targetCleanup!.remove().catch(() => {});
          throw error;
        }
        await targetCleanup!.close();
        strippedOutput = await openCommandFile(context, destination, { flag: "r", access: "write", noFollow: true });
      }
      const descriptor = strippedOutput ?? targetOutput.descriptor;
      if (args.preserve) {
        if (timestampStat.atimeNs === undefined || timestampStat.mtimeNs === undefined) throw new InstallError("cannot preserve timestamps: Operation not supported");
        try { await descriptor.setattr({ atimeNs: timestampStat.atimeNs, mtimeNs: timestampStat.mtimeNs }, fsOptions); }
        catch (error) { throw failure(`preserving times for ${quote(destinationDisplay)}`, error); }
      }
      await attributes(operation, destination, destinationDisplay, modes.file, source, undefined, false, descriptor);
      await targetOutput.finish();
      await strippedOutput?.release();
    } catch (error) {
      outputFailed = true;
      try { await strippedOutput?.release(); } catch { /* Preserve the primary failure. */ }
      try { await targetOutput.abort(error); } catch { /* Preserve the primary failure. */ }
      throw error;
    } finally {
      await targetCleanup?.close().catch(error => { if (!outputFailed) throw error; });
    }
    context.signal.throwIfAborted();
  } catch (error) {
    context.signal.throwIfAborted();
    if (cleanupFailure) throw cleanupFailure.reason;
    if (!createdOutput && backupDisplay !== undefined && !await maybeStat(context, destination)) {
      const backupPath = pathOf(context, backupDisplay);
      if (settings.renameExclusive) await settings.renameExclusive(backupPath, destination, context);
      else await renameFusePath(context.fs, backupPath, destination, { ...fsOptions, noReplace: true });
      if (args.verbose) await writeBytes(context.stdout, new TextEncoder().encode(`${quote(backupDisplay)} -> ${quote(destinationDisplay)} (unbackup)\n`), context.signal);
    }
    if (error instanceof InstallError) throw error;
    throw failure(["ENOSPC", "EFBIG"].includes(codeOf(error) ?? "") ? `error writing ${quote(destinationDisplay)}` : `cannot create regular file ${quote(destinationDisplay)}`, error);
  } finally {
    try { await close(); }
    catch (reason) { cleanupFailure = { reason }; }
  }
  context.signal.throwIfAborted();
  if (cleanupFailure) throw cleanupFailure.reason;
}


export function createInstallCommand(options: InstallCommandsOptions = {}): CommandDefinition {
  const settings = { ...options }, maxFileBytes = Math.min(settings.maxFileBytes ?? Infinity, settings.limits?.maxFileBytes ?? Infinity);
  if (maxFileBytes !== Infinity && (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 0)) throw new TypeError("maxFileBytes must be a nonnegative safe integer or Infinity");
  const def: CommandDefinition = { name: "install", runtimeIdentity: commandRuntimeIdentity, filesystemRequirements: [
    { id: "file", description: "Install file contents with modes", operations: ["open","read","release","getattr","write","create","setattr"], mutates: true },
    { id: "directory", description: "Create installation directories", operations: ["getattr","mkdir","setattr"], mutates: true },
    { id: "timestamps", description: "Preserve installation timestamps", operations: ["setattr"], mutates: true },
  ], async execute(context) {
    context.signal.throwIfAborted();
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    const close = () => fs.destroy();
    context.registerCleanup?.(close);
    context = { ...context, fs };
    const report = async (error: unknown) => {
      context.signal.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      await writeBytes(context.stderr, new TextEncoder().encode(`install: ${message}\n${error instanceof InstallError && error.usage ? "Try 'install --help' for more information.\n" : ""}`), context.signal);
    };
    try {
      const args = await parseArguments(context, settings, report);
      if (args.display) { await writeBytes(context.stdout, new TextEncoder().encode(args.display === "help" ? helpText : "install (safe-bash; GNU coreutils 9.7 target)\n"), context.signal); return { exitCode: 0 }; }
      let targetDirectory = args.target;
      if (targetDirectory !== undefined) {
        try {
          const target = await maybeStat(context, pathOf(context, targetDirectory), true);
          if (target?.type !== "directory" && !(target === undefined && args.parents)) throw new FsError(target ? "ENOTDIR" : "ENOENT");
        } catch (error) { throw failure(`failed to access ${quote(targetDirectory)}`, error); }
      } else if (!args.directory && !args.noTarget) {
        const last = args.files.at(-1)!;
        const target = last.length ? await maybeStat(context, pathOf(context, last), true).catch(error => {
          context.signal.throwIfAborted();
          if (codeOf(error) === "ENOTDIR" || codeOf(error) === "ELOOP") return undefined;
          throw error;
        }) : undefined;
        if (target?.type === "directory") { targetDirectory = last; args.files.pop(); }
        else if (args.files.length > 2) throw failure(`target ${quote(last)}`, new FsError(target ? "ENOTDIR" : "ENOENT"));
      }
      const modes = parseMode(args.mode, args.modeBytes);
      if (args.stripProgramSpecified && !args.strip) await report("WARNING: ignoring --strip-program option as -s option was not specified");
      if (args.compare && args.preserve) throw new InstallError("options --compare (-C) and --preserve-timestamps are mutually exclusive", true);
      if (args.compare && args.strip) throw new InstallError("options --compare (-C) and --strip are mutually exclusive", true);
      if (args.compare && (modes.file & 0o7000)) await report("the --compare (-C) option is ignored when you specify a mode with non-permission bits");
      const uid = await account(context, args.owner, "user", settings), gid = await account(context, args.group, "group", settings);
      if (!context.fs.setattr && !settings.setMode) throw new InstallError("cannot set installation modes: Operation not supported");
      if (args.strip && !settings.strip) throw new InstallError("cannot strip files: Operation not supported (trusted strip hook unavailable)");
      if (args.preserve && !args.directory && !context.fs.setattr) throw new InstallError("cannot preserve timestamps: Operation not supported");
      if (args.contextMode && !settings.securityContext) throw new InstallError("cannot apply security context: Operation not supported (host profile unavailable)");
      if (settings.securityContext?.enabled && !settings.securityContext.apply) throw new InstallError("cannot apply security context: Operation not supported (context capability unavailable)");
      const operation: Operation = { context, args, settings, uid, gid, modes, maxFileBytes };
      let exitCode = 0;
      if (args.directory) {
        for (const directory of args.files) {
          try { await directories(operation, directory, true); }
          catch (error) { await report(error); exitCode = 1; }
        }
      } else {
        if (args.parents && targetDirectory !== undefined) await directories(operation, targetDirectory, false);
        const sources = targetDirectory === undefined ? args.files.slice(0, 1) : args.files;
        const installed = new Map<string, FuseInode>();
        for (const source of sources) {
          const destination = targetDirectory === undefined ? args.files[1]! : concatenate([targetDirectory, ...(targetDirectory.at(-1) === 47 ? [] : [Uint8Array.of(47)]), basename(source)]);
          try {
            const path = destination.length ? pathOf(context, destination) : "", key = destination.join(","), previous = installed.get(key);
            if (previous && args.backup !== "numbered") {
              const current = await maybeStat(context, path);
              if (current && (await resolveFusePath(context.fs, path, { followFinal: false, signal: context.signal })).ino === previous) throw new InstallError(`will not overwrite just-created ${quote(destination)} with ${quote(source)}`);
            }
            await installFile(operation, source, destination);
            const stat = await maybeStat(context, path);
            if (stat) installed.set(key, (await resolveFusePath(context.fs, path, { followFinal: false, signal: context.signal })).ino);
          }
          catch (error) { await report(error); exitCode = 1; }
        }
      }
      context.signal.throwIfAborted();
      return { exitCode };
    } catch (error) { await report(error); return { exitCode: 1 }; }
    finally { await close(); }
  } };
  if (isDefaultCommandOptions(options)) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function createInstallCommands(options: InstallCommandsOptions = {}): readonly CommandDefinition[] { return [createInstallCommand(options)]; }

export function installCommands(options: InstallCommandsOptions = {}): VirtualShellPlugin {
  const commands = createInstallCommands(options), replace = options.replace ?? false;
  return { name: "install-commands", setup(host) {
    if (!replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, { replace });
  } };
}
