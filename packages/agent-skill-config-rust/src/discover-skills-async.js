import {FsError, isFsError, toFsError, posixPath as path, resolveFusePath, readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import {native} from './native.js';

export async function discoverSkillsAsync(directories, options) {
  const fs = options.fs, signal = options.signal;
  const machine = new native.SkillDiscoveryMachine(), skills = [];
  for (const directory of directories) {
    signal?.throwIfAborted();
    let request = machine.start(path.resolve(options.cwd, directory)), folder;
    let retainedRoot, child, entry, entryFailed = false, failed = false;
    const forgetChild = async () => {
      const file = entry, directory = child, fileFailed = entryFailed;
      entry = child = undefined;
      entryFailed = false;
      let failed = false;
      try {
        await finishCleanup(() => file ? fs.forget(file.ino, 1) : undefined, fileFailed);
      } catch (error) { failed = true; throw error; }
      finally {
        await finishCleanup(() => directory ? fs.forget(directory.ino, 1) : undefined, failed);
      }
    };
    try {
      while (true) {
        if (Object.hasOwn(request, 'error')) throw new Error(request.error);
        const operation = request.kind;
        if (operation === 'child' || operation === 'root' || operation === 'done') await forgetChild();
        if (operation === 'root' || operation === 'done') {
          const previous = retainedRoot;
          retainedRoot = undefined;
          await previous?.forget();
        }
        if (operation === 'done') break;
        try {
          switch (operation) {
            case 'root': {
              signal?.throwIfAborted();
              retainedRoot = await resolveFusePath(fs, request.path, {signal, followFinal: false});
              request = machine.root(retainedRoot.attr.type === 'symlink');
              break;
            }
            case 'names': {
              const entries = await readFuseDirectory(fs, '/', {root: retainedRoot.ino, signal});
              request = machine.names(entries.map(entry => new TextDecoder().decode(entry.name)));
              break;
            }
            case 'child': {
              signal?.throwIfAborted();
              folder = path.join(request.root, request.name);
              child = await lookupSkillEntry(fs, retainedRoot.ino, request.name, folder, signal);
              signal?.throwIfAborted();
              request = machine.directory(child.attr.type === 'directory');
              break;
            }
            case 'filePath': request = machine.file(path.join(folder, 'SKILL.md')); break;
            case 'file': {
              entry = await lookupSkillEntry(fs, child.ino, 'SKILL.md', request.path, signal);
              signal?.throwIfAborted();
              request = machine.regular(entry.attr.type === 'file');
              break;
            }
            case 'read': {
              const content = await readSkillFile(fs, entry.ino, request.file, signal);
              signal?.throwIfAborted();
              skills.push({name: request.name, file: request.file, content});
              request = machine.loaded();
              break;
            }
            default: throw new Error(`Unknown native skill discovery request ${operation}`);
          }
        } catch (error) {
          if ((operation === 'root' || operation === 'names' || operation === 'file' || operation === 'read') &&
              error instanceof Error && Object.hasOwn(error, 'code') && error.code === 'ENOENT') {
            entryFailed = operation === 'file' || operation === 'read';
            request = machine.missing();
          } else throw error;
        }
      }
    } catch (error) { failed = true; throw error; }
    finally {
      await finishCleanup(async () => {
        let cleanupFailed = false;
        try { await forgetChild(); }
        catch (error) { cleanupFailed = true; throw error; }
        finally { await finishCleanup(() => retainedRoot?.forget(), cleanupFailed); }
      }, failed);
      if (!failed) signal?.throwIfAborted();
    }
  }
  return skills;
}

async function lookupSkillEntry(
  fs, parent, name, file, signal
) {
  try {
    const lookup = fs.lookup;
    signal?.throwIfAborted();
    return await lookup.call(fs, parent, new TextEncoder().encode(name), signal === undefined ? {} : { signal });
  } catch (error) {
    if (isFsError(error)) {
      signal?.throwIfAborted();
      if (error.path === undefined) {
        const annotated = toFsError(error, { path: file });
        annotated.message = `${error.message} '${file}'`;
        throw annotated;
      }
    }
    throw error;
  }
}

const arrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength").get;

/** Read the admitted inode, keeping snapshot and bounded whole-file semantics. */
async function readSkillFile(fs, ino, file, signal) {
  const controls = signal === undefined ? {} : { signal };
  let fh;
  let failed = false;
  try {
    signal?.throwIfAborted();
    const openSnapshot = fs.openSnapshot;
    signal?.throwIfAborted();
    if (openSnapshot) {
      try { fh = await openSnapshot.call(fs, ino, controls); }
      catch (error) {
        if (!isFsError(error, "ENOTSUP")) throw error;
        signal?.throwIfAborted();
      }
    }
    if (fh === undefined) {
      const open = fs.open;
      signal?.throwIfAborted();
      fh = await open.call(fs, ino, { access: "read", ...controls });
    }
    signal?.throwIfAborted();
    const getattr = fs.getattr;
    signal?.throwIfAborted();
    const attr = await getattr.call(fs, ino, fh, controls);
    signal?.throwIfAborted();
    let info;
    try {
      const fileInfo = fs.fileInfo;
      signal?.throwIfAborted();
      info = await fileInfo?.call(fs, ino, fh, controls);
    } catch (error) {
      signal?.throwIfAborted();
      if (!isFsError(error, "ENOTSUP")) throw error;
    }
    signal?.throwIfAborted();
    const bounded = attr.type === "file" && (info?.seekable === true || info?.wholeFile === true);
    const decoder = new TextDecoder();
    let content = "", offset = 0n;
    while (offset < BigInt(Number.MAX_SAFE_INTEGER)) {
      signal?.throwIfAborted();
      const size = Math.min(bounded ? 65536 : 1, Number(BigInt(Number.MAX_SAFE_INTEGER) - offset));
      const read = fs.read;
      signal?.throwIfAborted();
      const bytes = await read.call(fs, ino, fh, offset, size, controls);
      signal?.throwIfAborted();
      if (arrayType.call(bytes) !== "Uint8Array") throw new FsError("EIO", { syscall: "read" });
      const length = byteLength.call(bytes);
      if (length > size) throw new FsError("EIO", { syscall: "read" });
      if (!length) break;
      if (!bounded) throw new FsError("EFBIG", { syscall: "readFile", path: file,
        message: "whole-stream input requires a finite maxBytes; use readFuseFileStream for streaming input" });
      content += decoder.decode(bytes, { stream: true });
      offset += BigInt(length);
    }
    return content + decoder.decode();
  } catch (error) { failed = true; throw error; }
  finally {
    await finishCleanup(() => fh === undefined ? undefined : fs.release(ino, fh), failed);
  }
}

async function finishCleanup(cleanup, failed) {
  try { await cleanup(); }
  catch (error) { if (!failed) throw error; }
}
