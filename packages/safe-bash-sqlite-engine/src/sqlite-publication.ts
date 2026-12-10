import {FsError, type ByteSource} from 'safe-bash-contracts';
import type {FuseFileSystem, FuseEntry} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import type {SqliteSources} from './sqlite-sources.js';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {verifySqliteSnapshot} from './sqlite-snapshot.js';
import {sqliteSourceChunks} from './sqlite-stream.js';

/** Stream the private snapshot into one guarded database/sidecar commit. */
export async function publishSqliteSnapshot(options: {
  fs: FuseFileSystem;
  snapshot: SqliteReadHandle;
  sources: SqliteSources;
  signal: AbortSignal;
  patches: readonly {offset:number; length:number; bytes:ByteSource}[];
}): Promise<FuseEntry> {
  const {fs, snapshot, sources, signal} = options;
  const {path, target} = sources;
  signal.throwIfAborted();
  if (!fs.publish) throw new FsError('ENOTSUP', {path, message:'SQLite snapshots require atomic conditional publication'});
  await sources.validate();
  const original = await snapshot.stat({ signal });
  await verifySqliteSnapshot(() => original, original, signal);
  if (original.size < 0n) throw new RangeError('Invalid SQLite snapshot size');
  // Copy metadata so callers cannot change offsets while sources are consumed.
  const patches = options.patches.map(patch => ({ ...patch })).sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const patch of patches) {
    if (!Number.isSafeInteger(patch.offset) || !Number.isSafeInteger(patch.length) || patch.offset < end ||
        patch.length < 0 || patch.offset > original.size || BigInt(patch.length) > original.size - BigInt(patch.offset)) {
      throw new RangeError('Invalid or overlapping SQLite snapshot patch');
    }
    end = patch.offset + patch.length;
  }
  const check = async (): Promise<void> => {
    signal.throwIfAborted();
    await verifySqliteSnapshot(() => snapshot.stat({ signal, expected: original.revision! }), original, signal);
  };
  async function* copy(start: bigint, stop: bigint): ByteSource {
    while (start < stop) {
      await yieldTurn(signal);
      await check();
      const requested = Number(stop - start < 16384n ? stop - start : 16384n);
      const bytes = await snapshot.read(start, requested, { signal });
      if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > requested) {
        throw new FsError('EIO', { message: 'Invalid SQLite snapshot read' });
      }
      const owned = bytes.slice();
      await check();
      yield owned;
      start += BigInt(owned.length);
    }
  }
  async function* bytes(): ByteSource {
    let position = 0n;
    for (const patch of patches) {
      yield* copy(position, BigInt(patch.offset));
      let received = 0;
      for await (const chunk of sqliteSourceChunks(patch.bytes, signal)) {
        await check();
        if (!(chunk instanceof Uint8Array)) throw new TypeError('SQLite patch source must yield bytes');
        if (chunk.length > patch.length - received) throw new RangeError('SQLite patch length exceeded');
        for (let offset = 0; offset < chunk.length; offset += 16384) {
          await yieldTurn(signal);
          await check();
          yield chunk.slice(offset, offset + 16384);
        }
        received += chunk.length;
      }
      if (received !== patch.length) throw new RangeError('SQLite patch length mismatch');
      position = BigInt(patch.offset + patch.length);
    }
    yield* copy(position, original.size);
    await check();
  }
  const result = await fs.publish(target.parent, target.name, bytes(), {
    ...sources.guards, expected: sources.database?.stat.revision ?? null,
    remove: sources.companions, mode: 0o600, signal,
  });
  return result;
}
