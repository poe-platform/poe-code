import { FsError, scopeFuseFileSystem, resolveFusePath, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { CsvkitBlocked } from "../errors.js";
import type { ByteSource } from "../contracts.js";

export interface ReplayFile {
  write(bytes: Uint8Array): Promise<void>;
  seal(): Promise<void>;
  read(): ByteSource;
  close(): Promise<void>;
}

/** Caller storage owns the anonymous inode and its retained handle. */
async function createRetainedReplayFile(core: FuseFileSystem, directory: string, signal: AbortSignal, retain: (bytes: number) => void): Promise<ReplayFile> {
  const fs = scopeFuseFileSystem(core, () => {}, signal);
  let file;
  try {
    if (!fs.createAnonymous || !fs.write) throw new CsvkitBlocked("replay requires caller anonymous storage");
    const parent = await resolveFusePath(fs, directory, { signal });
    file = await fs.createAnonymous(parent.ino, 0o600, { signal });
  } catch (error) { await fs.destroy().catch(() => {}); throw error; }
  const { ino, fh } = file;
  let size = 0n;
  let expected: FuseStat | undefined;
  const verify = async (): Promise<void> => {
    const stat = expected!;
    let actual: FuseStat;
    try { actual = await fs.getattr(ino, fh, stat.revision === undefined ? { signal } : { signal, expected: stat.revision }); }
    catch (error) {
      signal.throwIfAborted();
      if (stat.revision !== undefined && error instanceof FsError && error.code === "EAGAIN") throw new CsvkitBlocked("replay storage changed");
      throw error;
    }
    if (actual.type !== "file" || (actual.revision === undefined) !== (stat.revision === undefined) || actual.size !== stat.size || actual.mtimeNs !== stat.mtimeNs
      || actual.ctimeNs !== stat.ctimeNs) throw new CsvkitBlocked("replay storage changed");
  };
  let sealing: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(new CsvkitBlocked("replay storage closed"));
    const result = pending.then(async () => { signal.throwIfAborted(); return work(); });
    pending = result.catch(() => {});
    return result;
  };
  return {
    write(bytes) {
      if (sealing) return Promise.reject(new CsvkitBlocked("replay storage sealed"));
      return serialize(async () => {
        for (let offset = 0; offset < bytes.length;) {
          const chunk = bytes.subarray(offset, offset + 16384);
          const count = await fs.write!(ino, fh, size, chunk, { signal });
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new CsvkitBlocked("invalid replay write");
          size += BigInt(count); offset += count;
        }
      });
    },
    seal() {
      return sealing ??= serialize(async () => {
        expected = await fs.getattr(ino, fh, { signal });
        if (expected.size !== size) throw new CsvkitBlocked("replay size mismatch");
      });
    },
    async *read() {
      if (!expected) throw new CsvkitBlocked("replay storage not sealed");
      for (let position = 0n; position < size;) {
        const bytes = await serialize(async () => {
          await verify();
          const count = Number(size - position > 16384n ? 16384n : size - position);
          const bytes = await fs.read(ino, fh, position, count, { signal });
          if (!bytes.length || bytes.length > count) throw new CsvkitBlocked("invalid replay range");
          retain(bytes.length);
          const owned = new Uint8Array(bytes);
          await verify();
          return owned;
        });
        position += BigInt(bytes.length);
        yield bytes;
      }
    },
    close() { return closing ??= (async () => { await pending; await fs.destroy(); })(); }
  };
}

/** A fixed 64 KiB cache avoids filesystem acquisition for tiny tables. It never
 * grows into a RAM spool: overflow migrates to the caller's retained backend. */
export async function createReplayFile(fs: FuseFileSystem, directory: string, signal: AbortSignal, retain: (bytes: number) => void): Promise<ReplayFile> {
  const pages: Uint8Array[] = [];
  let size = 0, sealed = false, closed = false;
  let backing: ReplayFile | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | undefined;
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(new CsvkitBlocked("replay storage closed"));
    const result = pending.then(async () => { signal.throwIfAborted(); return work(); });
    pending = result.catch(() => {});
    return result;
  };
  return {
    write(bytes) {
      return serialize(async () => {
        if (sealed) throw new CsvkitBlocked("replay storage sealed");
        if (!backing && size + bytes.length > 65536) {
          backing = await createRetainedReplayFile(fs, directory, signal, retain);
          for (let index = 0; index < pages.length; index++) await backing.write(pages[index]!.subarray(0, Math.min(16384, size - index * 16384)));
          pages.length = 0;
        }
        if (backing) { await backing.write(bytes); return; }
        let offset = 0;
        while (offset < bytes.length) {
          const index = Math.floor(size / 16384), position = size % 16384;
          if (!pages[index]) {
            retain(16384);
            pages[index] = new Uint8Array(16384);
          }
          const count = Math.min(16384 - position, bytes.length - offset);
          pages[index]!.set(bytes.subarray(offset, offset + count), position);
          size += count; offset += count;
        }
      });
    },
    seal() { return serialize(async () => { await backing?.seal(); sealed = true; }); },
    async *read() {
      signal.throwIfAborted();
      if (closed || !sealed) throw new CsvkitBlocked("replay storage not readable");
      if (backing) { yield* backing.read(); return; }
      for (let index = 0; index < pages.length; index++) {
        signal.throwIfAborted();
        if (closed) throw new CsvkitBlocked("replay storage closed");
        const count = Math.min(16384, size - index * 16384);
        retain(count);
        yield new Uint8Array(pages[index]!.subarray(0, count));
      }
    },
    close() {
      closed = true;
      return closing ??= (async () => { await pending; pages.length = 0; await backing?.close(); })();
    }
  };
}
