import { FsError, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseStat, type ByteSource } from "@poe-code/safe-fs/core";

/** A chunk producer fixture with explicit EOF, including reusable and empty chunks. */
export function chunksFromReader(source: {
  read(size: number): Promise<Uint8Array | null>;
}): ByteSource {
  return {
    async *[Symbol.asyncIterator]() {
      while (true) {
        const bytes = await source.read(65536);
        if (bytes === null) return;
        yield bytes;
      }
    }
  };
}

export function streamingFileSystem(source: {
  openRead(path: string): Promise<ByteSource>;
}): FuseFileSystem {
  const root = {} as FuseInode;
  const paths = new Map<FuseInode, string>([[root, "/"]]);
  const handles = new Map<FuseFileHandle, { ino: FuseInode; source: AsyncIterator<Uint8Array>; position: bigint; pending: Uint8Array; done: boolean }>();
  const metadata = (type: "file" | "directory"): FuseStat => ({ type, size: 0n, mode: 0o755, nlink: 1n, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n });
  const path = (ino: FuseInode): string => { const value = paths.get(ino); if (value === undefined) throw new FsError("EBADF"); return value; };
  return {
    root,
    async destroy() {
      for (const handle of handles.values()) await handle.source.return?.();
      handles.clear(); paths.clear();
    },
    async lookup(parent, name) {
      const ino = {} as FuseInode, prefix = path(parent), value = (prefix === "/" ? "" : prefix) + "/" + new TextDecoder().decode(name);
      paths.set(ino, value);
      // Generic read callbacks need no directory listing; open acquires the
      // final stream independently of these traversal-only fixture nodes.
      return { ino, attr: metadata("directory") };
    },
    async forget(ino) { if (ino !== root && ![...handles.values()].some(handle => handle.ino === ino)) paths.delete(ino); },
    async access() {},
    async getattr(ino, fh) {
      if (fh) { if (handles.get(fh)?.ino !== ino) throw new FsError("EBADF"); return metadata("file"); }
      path(ino); return metadata("directory");
    },
    async open(ino, options) {
      options?.signal?.throwIfAborted();
      const filename = path(ino);
      const input = await source.openRead(filename);
      const fh = {} as FuseFileHandle;
      handles.set(fh, { ino, source: input[Symbol.asyncIterator](), position: 0n, pending: new Uint8Array(), done: false });
      return fh;
    },
    async fileInfo() { return { seekable: false }; },
    async read(ino, fh, offset, size, options) {
      options?.signal?.throwIfAborted();
      const handle = handles.get(fh);
      if (!handle || handle.ino !== ino) throw new FsError("EBADF");
      if (offset !== handle.position) throw new FsError("ESPIPE");
      while (!handle.pending.length && !handle.done) {
        const next = await handle.source.next();
        if (next.done) handle.done = true;
        else handle.pending = next.value;
      }
      const bytes = handle.pending.slice(0, size);
      handle.pending = handle.pending.subarray(bytes.length);
      handle.position += BigInt(bytes.length);
      return bytes;
    },
    async release(ino, fh) {
      const handle = handles.get(fh);
      if (handle?.ino !== ino) throw new FsError("EBADF");
      handles.delete(fh); await handle.source.return?.();
    },
    async readlink() { throw new FsError("EINVAL"); },
    async opendir() { throw new FsError("ENOTSUP"); },
    async readdir() { throw new FsError("ENOTSUP"); },
    async releasedir() { throw new FsError("ENOTSUP"); },
  };
}
