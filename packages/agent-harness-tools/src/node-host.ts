import { registerFuseIdentity } from "@poe-platform/safe-fs/runtime-core";
import * as fs from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { Dirent, BigIntStats } from "node:fs";
import {
  FsError, toFsError, type FuseDirectoryHandle, type FuseFileHandle,
  type FuseFileSystem, type FuseInode, type FuseStat
} from "@poe-platform/safe-fs/contracts";

function fail(error: unknown): never {
  throw toFsError(error);
}

function fileType(stat: BigIntStats | Dirent): FuseStat["type"] {
  return stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "directory" : "file";
}

function attributes(stat: BigIntStats): FuseStat {
  return {
    type: fileType(stat), size: stat.size, mode: Number(stat.mode),
    mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs
  };
}

// Only for trusted host configuration paths, never sandboxed agent files.
export function createNodeHost(homeDir: string): FuseFileSystem {
  const paths = process.platform === "win32" ? win32 : posix;
  const rootDirectory = process.platform === "win32" ? homeDir : "/";
  const root = {} as FuseInode;
  const nodes = new WeakMap<FuseInode, { path: string; dev: bigint; ino: bigint }>();
  const inodes = new Map<string, FuseInode>();
  const files = new Map<FuseFileHandle, fs.FileHandle>();
  const directories = new WeakMap<FuseDirectoryHandle, Dirent[]>();

  function path(ino: FuseInode) {
    if (ino === root) return rootDirectory;
    const value = nodes.get(ino);
    if (!value) throw new FsError("EBADF");
    return value.path;
  }

  function child(parent: FuseInode, bytes: Uint8Array) {
    const name = Buffer.from(bytes).toString();
    // SafeFS splits on '/', so Windows drives and UNC paths can be one name.
    if (parent === root && paths.isAbsolute(name)) return name;
    if (paths === win32 && parent === root && name.length === 2 && name.endsWith(":")) return name + "\\";
    return paths.join(path(parent), name);
  }

  function entry(name: string, stat: BigIntStats) {
    const previous = inodes.get(name);
    const identity = previous && nodes.get(previous);
    const ino = identity?.dev === stat.dev && identity.ino === stat.ino
      ? previous!
      : {} as FuseInode;
    nodes.set(ino, { path: name, dev: stat.dev, ino: stat.ino });
    inodes.set(name, ino);
    return { ino, attr: attributes(stat) };
  }

  function retain(file: fs.FileHandle) {
    const fh = {} as FuseFileHandle;
    files.set(fh, file);
    return fh;
  }

  function handle(fh: FuseFileHandle) {
    const file = files.get(fh);
    if (!file) throw new FsError("EBADF");
    return file;
  }

  const host: FuseFileSystem = {
    root,
    async destroy() {
      const pending = Array.from(files.values(), file => file.close());
      files.clear();
      inodes.clear();
      await Promise.all(pending);
    },
    async lookup(parent, bytes) {
      const name = child(parent, bytes);
      return entry(name, await fs.lstat(name, { bigint: true }).catch(fail));
    },
    async forget() {},
    async access(ino, mask) {
      await fs.access(path(ino), mask).catch(fail);
    },
    async getattr(ino, fh, options) {
      if (options?.expected) throw new FsError("ENOTSUP");
      const stat = fh ? handle(fh).stat({ bigint: true }) : fs.lstat(path(ino), { bigint: true });
      return attributes(await stat.catch(fail));
    },
    async readlink(ino) {
      return Buffer.from(await fs.readlink(path(ino)).catch(fail));
    },
    async mkdir(parent, bytes, mode, options) {
      const name = child(parent, bytes);
      const recursive = options && "recursive" in options && options.recursive === true;
      await fs.mkdir(name, { mode, recursive }).catch(fail);
      return entry(name, await fs.lstat(name, { bigint: true }).catch(fail));
    },
    async open(ino, options) {
      const flags = options?.writeOperation === "append" ? "a+" :
        options?.access === "write" || options?.access === "readwrite" ? "r+" : "r";
      return retain(await fs.open(path(ino), flags).catch(fail));
    },
    async create(parent, bytes, options) {
      const name = child(parent, bytes);
      const file = await fs.open(name, options.flag, options.mode).catch(fail);
      try {
        return { ...entry(name, await file.stat({ bigint: true })), fh: retain(file), creation: "created" };
      } catch (error) {
        await file.close();
        fail(error);
      }
    },
    async fileInfo() {
      return { seekable: true };
    },
    async read(_ino, fh, offset, size) {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle(fh).read(buffer, 0, size, Number(offset)).catch(fail);
      return buffer.subarray(0, bytesRead);
    },
    async write(_ino, fh, offset, bytes) {
      return (await handle(fh).write(bytes, 0, bytes.length, Number(offset)).catch(fail)).bytesWritten;
    },
    async append(_ino, fh, bytes) {
      return { count: (await handle(fh).write(bytes).catch(fail)).bytesWritten };
    },
    async release(_ino, fh) {
      const file = handle(fh);
      files.delete(fh);
      await file.close().catch(fail);
    },
    async setattr(ino, changes, fh) {
      if (changes.size !== undefined) {
        const size = Number(changes.size);
        await (fh ? handle(fh).truncate(size) : fs.truncate(path(ino), size)).catch(fail);
      }
      if (changes.mode !== undefined) await fs.chmod(path(ino), changes.mode).catch(fail);
      return this.getattr(ino, fh);
    },
    async rename(parent, name, destination, newName) {
      await fs.rename(child(parent, name), child(destination, newName)).catch(fail);
    },
    async unlink(parent, name) {
      await fs.unlink(child(parent, name)).catch(fail);
    },
    async rmdir(parent, name) {
      await fs.rmdir(child(parent, name)).catch(fail);
    },
    async opendir(ino) {
      const dh = {} as FuseDirectoryHandle;
      directories.set(dh, await fs.readdir(path(ino), { withFileTypes: true }).catch(fail));
      return dh;
    },
    async readdir(_ino, dh, offset, maxEntries) {
      const list = directories.get(dh);
      if (!list) throw new FsError("EBADF");
      const start = Number(offset);
      const entries = list.slice(start, start + maxEntries).map((item, index) => ({
        name: Buffer.from(item.name), type: fileType(item), nextOffset: BigInt(start + index + 1)
      }));
      return { entries, eof: start + entries.length >= list.length };
    },
    async releasedir(_ino, dh) {
      directories.delete(dh);
    }
  };
  registerFuseIdentity(host, async ino => {
    const stat = await fs.lstat(path(ino), { bigint: true }).catch(fail);
    const previous = nodes.get(ino);
    if (previous && (previous.dev !== stat.dev || previous.ino !== stat.ino)) throw new FsError("ESTALE");
    return { domain: host, node: `${stat.dev}:${stat.ino}` };
  });
  return host;
}
