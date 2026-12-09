import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseStat } from "../../src/contracts/fuse.js";
import { FsError } from "../../src/contracts/errors.js";
import { toByteSource } from "../../src/contracts/io.js";
import { openFuseFile } from "../../src/fs/fuse-runtime.js";

type Payload = { size: number; nonzero: number };

/** Native metadata-only simulator: generated 7-prefix/zero-tail, no payload spool. */
export function boundedFileSystem() {
  const metadata = createMemoryFuseFileSystem();
  const records = new Map<FuseInode, Payload>();
  const handles = new Map<FuseFileHandle, { ino: FuseInode; snapshot: Payload }>();
  const metrics = { maxRead: 0, maxWrite: 0, openHandles: 0, reads: 0, writes: 0, payloadStored: 0 };
  let failWrite: (() => void) | undefined;
  let revision = 0n;
  const stat = (ino: FuseInode, value: FuseStat): FuseStat => ({ ...value, size: BigInt(records.get(ino)?.size ?? Number(value.size)) });
  function append(record: Payload, chunk: Uint8Array): void {
    failWrite?.();
    metrics.writes++; metrics.maxWrite = Math.max(metrics.maxWrite, chunk.byteLength);
    for (const byte of chunk) {
      if (byte !== 0 && byte !== 7) throw new Error("unexpected byte");
      if (byte === 7 && record.size !== record.nonzero) throw new Error("nonzero after zero tail");
      if (byte === 7) record.nonzero++;
      record.size++;
    }
  }
  const fs: FuseFileSystem = {
    ...metadata,
    async lookup(...args) { const entry = await metadata.lookup(...args); return { ...entry, attr: stat(entry.ino, entry.attr) }; },
    async getattr(ino, fh, options) { return stat(ino, await metadata.getattr(ino, fh, options)); },
    async create(...args) {
      const entry = await metadata.create!(...args);
      if (!records.has(entry.ino)) await metadata.lookup(args[0], args[1]);
      if (entry.creation !== "opened") records.set(entry.ino, { size: 0, nonzero: 0 });
      handles.set(entry.fh, { ino: entry.ino, snapshot: { ...records.get(entry.ino)! } }); metrics.openHandles++;
      return { ...entry, attr: stat(entry.ino, entry.attr) };
    },
    async open(ino, options) {
      const fh = await metadata.open(ino, options);
      handles.set(fh, { ino, snapshot: { ...records.get(ino)! } }); metrics.openHandles++;
      return fh;
    },
    async read(ino, fh, offset, size, options) {
      options?.signal?.throwIfAborted();
      const held = handles.get(fh);
      if (!held || held.ino !== ino) throw new FsError("EBADF");
      metrics.reads++; metrics.maxRead = Math.max(metrics.maxRead, size);
      const position = Number(offset), retained = held.snapshot;
      const chunk = new Uint8Array(Math.max(0, Math.min(size, retained.size - position)));
      chunk.fill(7, 0, Math.max(0, Math.min(chunk.length, retained.nonzero - position)));
      return chunk;
    },
    async write(ino, fh, offset, chunk, options) {
      options?.signal?.throwIfAborted();
      const held = handles.get(fh), record = records.get(ino);
      if (!held || held.ino !== ino || !record) throw new FsError("EBADF");
      if (offset !== BigInt(record.size)) throw new Error("simulator only writes sequentially");
      await Promise.resolve(); append(record, chunk);
      await metadata.setattr!(ino, { mtimeNs: ++revision }, fh, options);
      return chunk.byteLength;
    },
    async append(ino, fh, chunk, options) {
      const record = records.get(ino);
      if (!record) throw new FsError("EBADF");
      const count = await fs.write!(ino, fh, BigInt(record.size), chunk, options);
      return { count, position: BigInt(record.size) };
    },
    async setattr(ino, changes, fh, options) {
      const { size, ...attributes } = changes;
      const result = await metadata.setattr!(ino, { ...attributes, ...(size === undefined ? {} : { mtimeNs: ++revision }) }, fh, options);
      if (size !== undefined) {
        const record = records.get(ino)!; record.size = Number(size); record.nonzero = Math.min(record.nonzero, record.size);
      }
      return stat(ino, result);
    },
    async publish(parent, name, source, options) {
      const record = { size: 0, nonzero: 0 };
      for await (const chunk of source) {
        options.signal?.throwIfAborted(); await Promise.resolve(); append(record, chunk);
        if (options.maxBytes !== undefined && record.size > options.maxBytes) throw new FsError("EFBIG");
      }
      options.signal?.throwIfAborted();
      const entry = await metadata.publish!(parent, name, toByteSource(new Uint8Array()), options);
      if (!records.has(entry.ino)) await metadata.lookup(parent, name);
      records.set(entry.ino, record);
      return { ...entry, attr: stat(entry.ino, entry.attr) };
    },
    async release(ino, fh) {
      await metadata.release(ino, fh);
      if (handles.delete(fh)) metrics.openHandles--;
    },
    async destroy() { for (const ino of records.keys()) await metadata.forget(ino, 1); await metadata.destroy(); records.clear(); handles.clear(); metrics.openHandles = 0; }
  };
  return {
    fs, metrics, records,
    injectWrite(callback: () => void) { failWrite = callback; },
    async seed(path: string, size: number) {
      const file = await openFuseFile(fs, path, { flag: "wx", access: "write" });
      records.set(file.ino, { size, nonzero: size });
      await file.release();
    }
  };
}
