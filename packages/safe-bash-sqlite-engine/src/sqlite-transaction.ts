import { FsError, toByteSource } from 'safe-bash-contracts';
import {openFuseFile, type FuseFileSystem, type FuseStat} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import { acquireSqliteSources } from './sqlite-sources.js';
import { createPrivateSqliteStorage } from './sqlite-private.js';
import { withPrivateSqliteSession, type PrivateSqliteSession } from './sqlite-session.js';
import { copySqliteSnapshot } from './sqlite-copy-snapshot.js';
import { finalizeSqlite, type SqliteFinalizer } from './sqlite-finalization.js';
import { publishSqliteSnapshot } from './sqlite-publication.js';

/** Run native SQL against an owned private copy, then atomically replace the
 * acquired canonical source set. A committed receipt survives cleanup errors:
 * callers must never retry a committed operation because retirement failed. */
export async function transactSqlite<T>(options: {
  fs: FuseFileSystem; path: string; signal: AbortSignal;
  maxFileBytes: number; maxIndexBytes: number; maxOpenFiles: number;
  /** Runs after native COMMIT and connection closure, before publication.
   * Phases are serialized and failures poison publication. Indexes and constraints
   * affected by record rewrites remain the operation's responsibility. */
  finalize?: (editor: SqliteFinalizer) => Promise<void>;
}, operation: (session: PrivateSqliteSession) => Promise<T>): Promise<{
  value: T; committed: FuseStat; cleanupErrors: readonly unknown[];
}> {
  const { fs, signal, maxFileBytes, finalize } = options;
  for (const limit of [maxFileBytes, options.maxIndexBytes, options.maxOpenFiles]) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid SQLite transaction budget');
  }
  const cleanups: (() => Promise<void>)[] = [];
  let committed: FuseStat | undefined;
  let value!: T;
  let failure: unknown;
  let failed = false;
  try {
    const sources = await acquireSqliteSources(fs, options.path, signal);
    cleanups.push(() => sources.close());
    const path = sources.path;
    const directory = path.slice(0, path.lastIndexOf('/')) || '/';
    if (!fs.publish || !fs.checkEntries) throw new FsError('ENOTSUP', { path, message: 'SQLite transactions require retained source-set publication' });
    const storage = await createPrivateSqliteStorage({ fs, directory, signal, maxFiles: options.maxOpenFiles });
    cleanups.push(() => storage.close());
    const privatePath = `${storage.directory}/database`;
    const {walMode}=await copySqliteSnapshot({...options,sources,storage,path:privatePath});
    value = await withPrivateSqliteSession({ ...options, fs: storage.fs, directory: storage.directory, path: privatePath }, async session => {
      await session.execute('BEGIN IMMEDIATE');
      const result = await operation(session);
      await session.execute('COMMIT');
      session.check();
      return result;
    });
    if (finalize) await finalizeSqlite({...options,fs:storage.fs,directory:storage.directory,path:privatePath},finalize);
    signal.throwIfAborted();
    await sources.validate();
    const file = await openFuseFile(storage.fs, privatePath, {access:'read', flag:'r', signal});
    cleanups.push(() => file.release());
    const finalSnapshot: SqliteReadHandle = {
      stat: controls => storage.fs.getattr(file.ino, file.fh, controls),
      read: (position, length, controls) => storage.fs.read(file.ino, file.fh, position, Math.min(length, 16384), controls),
      close: () => file.release(),
    };
    const receipt = await publishSqliteSnapshot({ fs, signal, sources,
      snapshot: finalSnapshot,
      patches: walMode ? [{ offset: 18, length: 2, bytes: toByteSource(new Uint8Array([2, 2])) }] : [],
    });
    committed = receipt.attr;
    cleanups.push(() => fs.forget(receipt.ino, 1));
  } catch (error) { failed = true; failure = error; }
  const cleanupErrors: unknown[] = [];
  for (const cleanup of cleanups.reverse()) {
    try { await cleanup(); } catch (error) { cleanupErrors.push(error); }
  }
  if (committed) return { value, committed, cleanupErrors };
  if (cleanupErrors.length) throw new AggregateError(failed ? [failure, ...cleanupErrors] : cleanupErrors, 'SQLite transaction and cleanup failed');
  throw failure;
}
