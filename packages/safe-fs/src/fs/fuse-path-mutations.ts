import { finishCleanup } from "../contracts/cleanup.js";
import { FsError, isFsError, toFsError } from "../contracts/errors.js";
import type { MkdirOptions } from "../contracts/filesystem.js";
import type { FuseAttributes, FuseDirectoryCreation, FuseDirectoryHandle, FuseFileSystem, FuseInode, FusePath, FuseRemoveOptions, FuseStat, ResolveFusePathOptions, ResolvedFusePath } from "../contracts/fuse.js";
import { BytePath } from "../contracts/object.js";
import { resolveFusePath, walkFusePath } from "./fuse-runtime.js";
import { budgetKey } from "../platform/transport-budget.js";

function mutationPathBytes(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions): Uint8Array {
  let bytes: Uint8Array;
  if (typeof path === "string") {
    bytes = new TextEncoder().encode(path);
    if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== path) throw new FsError("EINVAL");
  } else bytes = BytePath.prototype.bytes.call(path);
  if (!bytes.length) throw new FsError("ENOENT");
  if (bytes.includes(0)) throw new FsError("EINVAL");
  let components = 0, inComponent = false;
  for (const byte of bytes) {
    if (byte === 47) inComponent = false;
    else if (!inComponent) { components++; inComponent = true; }
  }
  for (const limits of [fs.pathLimits, options.pathLimits]) {
    if (bytes.length > (limits?.maxPathBytes ?? Infinity)
      || components > (limits?.maxPathComponents ?? Infinity)) throw new FsError("ENAMETOOLONG");
  }
  return bytes;
}

function splitPath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions): { parent: BytePath; name: Uint8Array; trailingSlash: boolean } {
  const bytes = mutationPathBytes(fs, path, options);
  const trailingSlash = bytes[bytes.length - 1] === 47;
  let end = bytes.length;
  while (end && bytes[end - 1] === 47) end--;
  if (!end) throw new FsError("EBUSY");
  let start = end;
  while (start && bytes[start - 1] !== 47) start--;
  const name = bytes.slice(start, end);
  return { parent: new BytePath(start ? bytes.slice(0, start) : new Uint8Array([46])), name, trailingSlash };
}

/** Own the traversal to a mutation's parent; never derive authority from an
 * observed canonical pathname. The caller releases the parent with forget(). */
export async function resolveFuseParent(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<ResolvedFusePath & { readonly name: Uint8Array; readonly trailingSlash: boolean }> {
  options.signal?.throwIfAborted();
  const { parent, name, trailingSlash } = splitPath(fs, path, options);
  const entry = await resolveFusePath(fs, parent, { ...options, followFinal: true });
  if (entry.attr.type !== "directory") {
    await finishCleanup(entry.forget, true);
    throw new FsError("ENOTDIR");
  }
  if (name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)) {
    await finishCleanup(entry.forget, true);
    throw new FsError("EINVAL");
  }
  return { ...entry, name, trailingSlash };
}

export async function mkdirFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions & MkdirOptions = {}): Promise<BytePath | undefined> {
  options.signal?.throwIfAborted();
  if (!fs.mkdir) throw new FsError("ENOTSUP");
  let firstCreated: BytePath | undefined;
  if (options.recursive) {
    let existing = await walkFusePath(fs, path, options, "mkdir");
    if (isFsError(existing)) {
      let split;
      try { split = splitPath(fs, path, options); }
      catch (error) { if (isFsError(error, "EBUSY")) throw existing; throw error; }
      const { parent, name } = split;
      if (name.length === 1 && name[0] === 46 && parent.bytes().length === 1 && parent.bytes()[0] === 46) throw existing;
      firstCreated = await mkdirFusePath(fs, parent, options);
      if (name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)) {
        const entry = await resolveFusePath(fs, path, options);
        let failed = false;
        try { if (entry.attr.type !== "directory") throw new FsError("ENOTDIR"); }
        catch (error) { failed = true; throw error; }
        finally { await finishCleanup(entry.forget, failed); }
        return firstCreated;
      }
      // Creating a missing prefix can make a later component reachable through "..".
      if (firstCreated !== undefined) existing = await walkFusePath(fs, path, options, "optional");
    }
    if (!isFsError(existing)) {
      let failed = false;
      try {
        if (existing.attr.type !== "directory") throw new FsError("EEXIST");
        if (existing.attr.implicitDirectory) {
          const controls = { ...(options.signal === undefined ? {} : { signal: options.signal }),
            ...(options.pathLimits === undefined ? {} : { pathLimits: options.pathLimits }),
            ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey) };
          for (const binding of existing.ancestors) {
            const attr = binding.ino === existing.ino ? existing.attr : await fs.getattr(binding.ino, undefined, controls);
            if (attr.type !== "directory" || !attr.implicitDirectory) continue;
            const materialized = await fs.mkdir(binding.parent, binding.name, (attr.mode ?? 0o777) & 0o7777, { ...options, materialize: true });
            await fs.forget(materialized.ino, 1);
          }
        }
      }
      catch (error) { failed = true; throw error; }
      finally { await finishCleanup(existing.forget, failed); }
      return firstCreated;
    }
  } else {
    const { name } = splitPath(fs, path, options);
    if (name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)) {
      // Dot operands name existing directories only after the full traversal
      // succeeds, including search permission and confinement checks.
      const existing = await resolveFusePath(fs, path, options);
      await finishCleanup(existing.forget, true);
      throw new FsError("EEXIST");
    }
  }
  const parent = await resolveFuseParent(fs, path, options);
  let failed = false;
  try {
    let entry: FuseDirectoryCreation;
    try {
      entry = await fs.mkdir(parent.ino, parent.name, options.mode,
        options.exactMode ? { ...options, restoreMode: options.mode ?? 0o777 } : options);
      if (options.recursive && firstCreated === undefined) {
        // This is a result spelling, never authority for a later mutation.
        const spelling = typeof path === "string" ? new TextEncoder().encode(path) : path.bytes();
        let end = spelling.length;
        while (end > 1 && spelling[end - 1] === 47) end--;
        firstCreated = new BytePath(spelling.slice(0, end));
      }
    }
    catch (error) {
      options.signal?.throwIfAborted();
      if (!options.recursive || !isFsError(error, "EEXIST")) throw error;
      // Like Node's recursive mkdir, follow an existing entry before accepting
      // a directory or reporting the failed lookup of a dangling symlink.
      const existing = await resolveFusePath(fs, path, options);
      const failed = existing.attr.type !== "directory";
      await finishCleanup(existing.forget, failed);
      if (failed) throw error;
      return firstCreated;
    }
    let restorationFailed = false;
    try { await entry.modeRestore?.restore(); }
    catch (error) { restorationFailed = true; throw error; }
    finally { await finishCleanup(() => fs.forget(entry.ino, 1), restorationFailed); }
    return firstCreated;
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(parent.forget, failed); }
}

export async function rmdirFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions & FuseRemoveOptions = {}): Promise<void> {
  let parent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
  let failed = false;
  try {
    options.signal?.throwIfAborted();
    const rmdir = fs.rmdir;
    options.signal?.throwIfAborted();
    if (!rmdir) throw new FsError("ENOTSUP");
    const { name } = splitPath(fs, path, options);
    if (name.length === 2 && name[0] === 46 && name[1] === 46) {
      // Resolve before refusing so traversal and confinement errors take precedence.
      // The parent named by ".." contains the directory traversed to reach it.
      const entry = await resolveFusePath(fs, path, options);
      await finishCleanup(entry.forget, true);
      throw new FsError("ENOTEMPTY");
    }
    parent = await resolveFuseParent(fs, path, options);
    await rmdir.call(fs, parent.ino, parent.name, options);
  } catch (error) {
    failed = true;
    options.signal?.throwIfAborted();
    if (isFsError(error) && (error.syscall === undefined || typeof path === "string" && error.path === undefined)) {
      const annotated = toFsError(error, {
        syscall: error.syscall ?? "rmdir",
        ...(typeof path === "string" && error.path === undefined ? { path } : {}),
      });
      annotated.message = error.message;
      throw annotated;
    }
    throw error;
  } finally { if (parent) await finishCleanup(parent.forget, failed); }
}

/** POSIX removal only. Trash is an explicit, separate operation. */
export async function removeFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions & FuseRemoveOptions & { readonly recursive?: boolean; readonly force?: boolean } = {}): Promise<void> {
  options.signal?.throwIfAborted();
  let active = true;
  options = { ...options, removal: Object.freeze({ get active() { return active; } }) };
  let parent: Awaited<ReturnType<typeof resolveFuseParent>> | undefined;
  let failed = false;
  try {
    const { parent: spelling, name, trailingSlash } = splitPath(fs, path, options);
    const resolved = options.force
      ? await walkFusePath(fs, spelling, { ...options, followFinal: true }, "optional")
      : await resolveFusePath(fs, spelling, { ...options, followFinal: true });
    if (isFsError(resolved)) {
      if (options.force) return;
      throw resolved;
    }
    parent = { ...resolved, name, trailingSlash };
    if (parent.attr.type !== "directory") throw new FsError("ENOTDIR");
    if (name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)) {
      throw new FsError(options.recursive ? "EINVAL" : "EISDIR");
    }
    if (options.recursive && options.expected !== undefined) {
      if (!fs.removeTree) throw new FsError("ENOTSUP");
      try { await fs.removeTree(parent.ino, parent.name, { ...options, expected: options.expected }); }
      catch (error) { absent(error, options.force === true); }
      return;
    }
    await removeFuseEntry(fs, parent.ino, parent.name, options, parent.trailingSlash);
  } catch (error) {
    failed = true;
    options.signal?.throwIfAborted();
    throw error;
  } finally {
    try { if (parent) await finishCleanup(parent.forget, failed); }
    finally { active = false; }
  }

  function absent(error: unknown, allowed: boolean): void {
    options.signal?.throwIfAborted();
    if (!allowed || !isFsError(error, "ENOENT")) throw error;
  }

}

/** Remove a retained parent's child without restarting pathname traversal or the removal context. */
export async function removeFuseEntry(fs: FuseFileSystem, directory: FuseInode, name: Uint8Array,
  options: ResolveFusePathOptions & FuseRemoveOptions & { readonly recursive?: boolean; readonly force?: boolean }, trailingSlash = false): Promise<void> {
  function absent(error: unknown, allowed: boolean): void {
    options.signal?.throwIfAborted();
    if (!allowed || !isFsError(error, "ENOENT")) throw error;
  }

  let entry;
  try { entry = await fs.lookup(directory, name, options); }
  catch (error) { absent(error, options.force === true); }
  if (!entry) return;
  let failed = false;
  try {
    if (trailingSlash && entry.attr.type !== "directory") throw new FsError("ENOTDIR");
    if (entry.attr.type !== "directory") {
      if (!fs.unlink) throw new FsError("ENOTSUP");
      try { await fs.unlink(directory, name, options); }
      catch (error) { absent(error, options.force === true); }
      return;
    }
    if (!options.recursive) throw new FsError("EISDIR");
    if (entry.attr.recursiveRemoval) {
      if (!fs.removeRecursive) throw new FsError("ENOTSUP");
      try { await fs.removeRecursive(directory, name, options); }
      catch (error) { absent(error, options.force === true); }
      return;
    }
    if (!fs.rmdir) throw new FsError("ENOTSUP");
    try {
      await fs.rmdir(directory, name, options);
      return;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!isFsError(error, "ENOTEMPTY")) { absent(error, options.force === true); return; }
    }
    for (;;) {
      options.signal?.throwIfAborted();
      let dh: FuseDirectoryHandle | undefined;
      try { dh = await fs.opendir(entry.ino, options); }
      catch (error) { absent(error, options.force === true); }
      if (dh === undefined) return;
      let page;
      let readFailed = false;
      try {
        try { page = await fs.readdir(entry.ino, dh, 0n, 64, options); }
        catch (error) { absent(error, options.force === true); }
        if (page !== undefined && (!Array.isArray(page.entries) || typeof page.eof !== "boolean"
          || page.entries.length > 64 || page.entries.length === 0 && !page.eof)) throw new FsError("EIO");
      }
      catch (error) { readFailed = true; throw error; }
      finally { await finishCleanup(() => fs.releasedir(entry.ino, dh), readFailed); }
      if (page === undefined) return;
      if (!page.entries.length) break;
      for (const child of page.entries) {
        await removeFuseEntry(fs, entry.ino, child.name, { ...options, force: true });
      }
    }
    try { await fs.rmdir(directory, name, options); }
    catch (error) { absent(error, options.force === true); }
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(() => fs.forget(entry.ino, 1), failed); }
}

export async function renameFusePath(fs: FuseFileSystem, source: FusePath, destination: FusePath, options: ResolveFusePathOptions & { readonly noReplace?: boolean } = {}): Promise<void> {
  options.signal?.throwIfAborted();
  const context = { syscall: "rename", ...(typeof source === "string" ? { path: source } : {}),
    ...(typeof destination === "string" ? { dest: destination } : {}) };
  if (!fs.rename) throw new FsError("ENOTSUP", context);
  const operand = (path: FusePath) => {
    const bytes = mutationPathBytes(fs, path, options);
    let end = bytes.length;
    while (end && bytes[end - 1] === 47) end--;
    const trimmed = end ? bytes.subarray(0, end) : bytes;
    const name = trimmed.subarray(trimmed.lastIndexOf(47) + 1);
    return { bytes: trimmed, trailingSlash: end > 0 && end < bytes.length,
      protected: !name.length || name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46) };
  };
  const controls = { ...options, followFinal: false };
  const sourcePath = operand(source);
  const from = await walkFusePath(fs, sourcePath.bytes, controls);
  let failed = false;
  try {
    const directory = from.attr.type === "directory";
    if (sourcePath.trailingSlash) {
      if (!directory) throw new FsError("ENOTDIR", context);
      await fs.access(from.ino, 1, options);
    }
    const targetPath = operand(destination);
    const to = await walkFusePath(fs, targetPath.bytes, controls, "target");
    try {
      if (targetPath.trailingSlash) {
        if (to.entry) {
          if (to.entry.attr.type !== "directory") throw new FsError("ENOTDIR", context);
          await fs.access(to.entry.ino, 1, options);
        } else if (!directory) throw new FsError("ENOTDIR", context);
      }
      const binding = from.ancestors.at(-1);
      if (sourcePath.protected || targetPath.protected || !binding) throw new FsError("EBUSY", context);
      await fs.rename(binding.parent, binding.name, to.parent, to.name, options);
    } catch (error) { failed = true; throw error; }
    finally { await finishCleanup(to.forget, failed); }
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(from.forget, failed); }
}

async function resolveFuseLinkParent(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions) {
  options.signal?.throwIfAborted();
  const { name } = splitPath(fs, path, options);
  if (name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)) {
    // Resolve dots before rejecting the existing destination so traversal errors
    // and confinement checks retain their precedence.
    const existing = await resolveFusePath(fs, path, options);
    await finishCleanup(existing.forget, true);
    throw new FsError("EEXIST");
  }
  const parent = await resolveFuseParent(fs, path, options);
  try {
    if (parent.trailingSlash) {
      const entry = await fs.lookup(parent.ino, parent.name, options);
      await finishCleanup(() => fs.forget(entry.ino, 1), true);
      throw new FsError("EEXIST");
    }
    return parent;
  } catch (error) {
    await finishCleanup(parent.forget, true);
    throw error;
  }
}

export async function linkFusePath(fs: FuseFileSystem, source: FusePath, destination: FusePath, options: ResolveFusePathOptions = {}): Promise<void> {
  if (!fs.link) throw new FsError("ENOTSUP");
  const from = await resolveFusePath(fs, source, { ...options, followFinal: options.followFinal ?? false });
  let failed = false;
  try {
    const to = await resolveFuseLinkParent(fs, destination, options);
    try {
      const entry = await fs.link(from.ino, to.ino, to.name, options);
      await fs.forget(entry.ino, 1);
    } catch (error) { failed = true; throw error; }
    finally { await finishCleanup(to.forget, failed); }
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(from.forget, failed); }
}

export async function symlinkFusePath(fs: FuseFileSystem, target: Uint8Array | string, path: FusePath, options: ResolveFusePathOptions = {}): Promise<void> {
  if (!fs.symlink) throw new FsError("ENOTSUP");
  const bytes = typeof target === "string" ? new TextEncoder().encode(target) : target;
  if (typeof target === "string" && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== target) throw new FsError("EINVAL");
  const parent = await resolveFuseLinkParent(fs, path, options);
  let failed = false;
  try {
    const entry = await fs.symlink(parent.ino, parent.name, bytes, options);
    await fs.forget(entry.ino, 1);
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(parent.forget, failed); }
}

export async function setattrFusePath(fs: FuseFileSystem, path: FusePath, changes: FuseAttributes, options: ResolveFusePathOptions = {}): Promise<FuseStat> {
  if (!fs.setattr) throw new FsError("ENOTSUP");
  const entry = await resolveFusePath(fs, path, options);
  let failed = false;
  try { return await fs.setattr(entry.ino, changes, undefined, options); }
  catch (error) { failed = true; throw error; }
  finally { await finishCleanup(entry.forget, failed); }
}
