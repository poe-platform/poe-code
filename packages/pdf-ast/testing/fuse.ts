import {
  FsError,
  type FuseFileSystem,
  type FuseInode,
  type FuseFileHandle,
  type FuseRevision
} from "@poe-code/safe-fs/contracts";

export function trackAnonymousFiles(fs: FuseFileSystem): Set<FuseFileHandle> {
  const live = new Set<FuseFileHandle>();
  const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
  fs.createAnonymous = async (...args) => {
    const file = await create(...args);
    live.add(file.fh);
    return file;
  };
  fs.release = async (ino, fh) => {
    await release(ino, fh);
    live.delete(fh);
  };
  return live;
}

/** Native anonymous handles backed by scalar test oracles, never a payload spool. */
export function anonymousFileSystem<State>(oracle: {
  create(): State;
  size(state: State): number;
  read(state: State, offset: number, length: number): Promise<Uint8Array>;
  write(state: State, offset: number, bytes: Uint8Array): Promise<void>;
  release(state: State): Promise<void>;
}): FuseFileSystem {
  const root = {} as FuseInode;
  const files = new Map<FuseInode, { state: State; fh: FuseFileHandle; revision: FuseRevision }>();
  const rootStat = { type: "directory" as const, size: 0n, mode: 0o700, uid: 0, gid: 0, nlink: 1n };
  const get = (ino: FuseInode, fh?: FuseFileHandle) => {
    const file = files.get(ino);
    if (!file || (fh !== undefined && file.fh !== fh)) throw new FsError("EBADF");
    return file;
  };
  const attr = (ino: FuseInode) => ino === root ? rootStat : {
    ...rootStat, type: "file" as const, size: BigInt(oracle.size(get(ino).state)), revision: get(ino).revision
  };
  return {
    root,
    async lookup(parent) {
      if (parent !== root) throw new FsError("ENOTDIR");
      return { ino: root, attr: rootStat };
    },
    async forget() {},
    async getattr(ino) { return attr(ino); },
    async access() {},
    async readlink() { throw new FsError("EINVAL"); },
    async createAnonymous() {
      const ino = {} as FuseInode, fh = {} as FuseFileHandle;
      files.set(ino, { state: oracle.create(), fh, revision: {} as FuseRevision });
      return { ino, fh, attr: attr(ino), creation: "created" };
    },
    async open() { throw new Error("Anonymous inode must not be reopened"); },
    async read(ino, fh, offset, length, options) {
      options?.signal?.throwIfAborted();
      return oracle.read(get(ino, fh).state, Number(offset), length);
    },
    async write(ino, fh, offset, bytes, options) {
      options?.signal?.throwIfAborted();
      const file = get(ino, fh);
      await oracle.write(file.state, Number(offset), bytes);
      file.revision = {} as FuseRevision;
      return bytes.length;
    },
    async release(ino, fh) {
      const file = get(ino, fh);
      files.delete(ino);
      await oracle.release(file.state);
    },
    async opendir() { throw new FsError("ENOTSUP"); },
    async readdir() { throw new FsError("ENOTSUP"); },
    async releasedir() {},
    async destroy() { throw new Error("Borrowed generated filesystem destroyed"); }
  };
}

/** Generated ranges keep large-file tests independent of resident payload size. */
export function rangeFileSystem(
  size: () => number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  release: () => Promise<void>
): FuseFileSystem {
  const root = {} as FuseInode, ino = {} as FuseInode;
  const handles = new Set<FuseFileHandle>();
  const attr = (node: FuseInode) => ({
    type: node === root ? "directory" as const : "file" as const,
    size: node === root ? 0n : BigInt(size()), mode: 0o600, uid: 0, gid: 0, nlink: 1n,
    atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n
  });
  return {
    root,
    async lookup(parent) {
      if (parent !== root) throw new FsError("ENOTDIR");
      return { ino, attr: attr(ino) };
    },
    async forget() {},
    async getattr(node) { return attr(node); },
    async access() {},
    async open(node) {
      if (node !== ino) throw new FsError("EISDIR");
      const fh = {} as FuseFileHandle;
      handles.add(fh);
      return fh;
    },
    async read(node, fh, offset, length, options) {
      options?.signal?.throwIfAborted();
      if (node !== ino || !handles.has(fh)) throw new FsError("EBADF");
      return read(Number(offset), length);
    },
    async release(node, fh) {
      if (node !== ino || !handles.delete(fh)) throw new FsError("EBADF");
      await release();
    },
    async readlink() { throw new FsError("EINVAL"); },
    async opendir() { throw new FsError("ENOTSUP"); },
    async readdir() { throw new FsError("ENOTSUP"); },
    async releasedir() {},
    async destroy() { throw new Error("Borrowed generated filesystem destroyed"); }
  };
}
