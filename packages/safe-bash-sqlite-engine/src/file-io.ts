import type { FuseGetattrOptions } from '@poe-code/safe-fs/contracts';
import { FsError, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseStat, type FsOptions } from 'safe-bash-contracts';
import { yieldTurn } from 'safe-bash-contracts/yield';

export interface SqliteFile { readonly fs: FuseFileSystem; readonly ino: FuseInode; readonly fh: FuseFileHandle }
export interface SqliteReadHandle {
  /** Validate expected against this retained snapshot, or reject with ENOTSUP. */
  stat(options?: FuseGetattrOptions): Promise<FuseStat>;
  read(position: bigint, count: number, options?: FsOptions): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Read into a native SQLite view without lending WASM memory to the filesystem.
 * False means EOF: SQLite requires the unread suffix to be zero-filled. The
 * transaction owns the descriptor and must discard its snapshot on failure. */
export async function readSqliteFile(file: SqliteFile, target: Uint8Array, position: bigint, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  if (typeof position !== 'bigint' || position < 0n || position + BigInt(target.length) > 0x7fffffffffffffffn) {
    throw new RangeError('Invalid SQLite file range');
  }
  let done = 0;
  while (done < target.length) {
    await yieldTurn(signal);
    const requested = Math.min(16384, target.length - done);
    const bytes = await file.fs.read(file.ino, file.fh, position + BigInt(done), requested, { signal });
    signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || bytes.length > requested) {
      throw new FsError('EIO', { message: 'Invalid SQLite file read result' });
    }
    if (bytes.length === 0) { target.fill(0, done); return false; }
    target.set(bytes, done);
    done += bytes.length;
  }
  return true;
}

/** Complete a native SQLite write with bounded owned chunks and short-write
 * retries. A zero-progress or invalid backend result is an I/O failure. */
export async function writeSqliteFile(file: SqliteFile, source: Uint8Array, position: bigint, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (typeof position !== 'bigint' || position < 0n || position + BigInt(source.length) > 0x7fffffffffffffffn) {
    throw new RangeError('Invalid SQLite file range');
  }
  if (!file.fs.write) throw new FsError('ENOTSUP');
  let done = 0;
  while (done < source.length) {
    await yieldTurn(signal);
    const bytes = source.slice(done, Math.min(source.length, done + 16384));
    const count = await file.fs.write(file.ino, file.fh, position + BigInt(done), bytes, { signal });
    signal.throwIfAborted();
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length) {
      throw new FsError('EIO', { message: 'Invalid SQLite file write result' });
    }
    done += count;
  }
}
