import type { FileSystem, FuseFileSystem, FuseInode, FuseFileHandle, FuseStat, ByteSource } from "@poe-code/safe-fs/contracts";
import { FsError } from "@poe-code/safe-fs/contracts";

/** Native read fixture. Each acquired handle owns its input; callback faults
 * and acquisition counters remain visible to the command tests. */
export function streamingFixture(filesystem: Partial<FileSystem> | FuseFileSystem): FuseFileSystem {
  if ("root" in filesystem) return filesystem;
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
    async access(ino, mask, options) { await filesystem.access?.(path(ino), mask, options); },
    async getattr(ino, fh) {
      if (fh) { if (handles.get(fh)?.ino !== ino) throw new FsError("EBADF"); return metadata("file"); }
      path(ino); return metadata("directory");
    },
    async open(ino, options) {
      options?.signal?.throwIfAborted();
      const filename = path(ino);
      const source: ByteSource = filesystem.readStream ? filesystem.readStream(filename, options) : {
        async *[Symbol.asyncIterator]() {
          if (!filesystem.readFile) throw new FsError("ENOTSUP");
          const bytes = await filesystem.readFile(filename, options);
          for (let offset = 0; offset < bytes.length; offset += 65536) yield bytes.slice(offset, offset + 65536);
        }
      };
      const fh = {} as FuseFileHandle;
      handles.set(fh, { ino, source: source[Symbol.asyncIterator](), position: 0n, pending: new Uint8Array(), done: false });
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
