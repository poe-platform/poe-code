import {FsError} from 'safe-bash-contracts';
import {resolveFusePath, resolveFuseParent, resolveFusePublicationTarget, type FuseFileSystem, type FuseStat, type FuseEntryBinding, type FuseMutationOptions, type FusePublicationTarget} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import {verifySqliteSnapshot} from './sqlite-snapshot.js';

export interface SqliteSource {
  /** Metadata of the selected retained handle. */
  readonly stat: FuseStat;
  readonly file: SqliteReadHandle;
}
export interface SqliteSources {
  readonly path: string;
  readonly target: FusePublicationTarget;
  readonly guards: FuseMutationOptions;
  readonly companions: readonly FuseEntryBinding[];
  readonly database: SqliteSource | null;
  readonly wal: SqliteSource | null;
  readonly journal: SqliteSource | null;
  readonly shm: SqliteSource | null;
  validate(): Promise<void>;
  close(): Promise<void>;
}

/** Retain the database and its recovery files, guarding the complete namespace
 * set before and after every read. Backend guards compare absent entries and
 * revisions atomically; retained inode handles remain the read authority. */
export async function acquireSqliteSources(fs: FuseFileSystem, path: string, signal: AbortSignal,
  options: {followFinalSymlink?: boolean} = {}): Promise<SqliteSources> {
  signal.throwIfAborted();
  if (!fs.checkEntries) throw new FsError('ENOTSUP', {path, message:'SQLite requires atomic source-set validation'});
  const targets: FusePublicationTarget[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    const errors: unknown[] = [];
    for (const cleanup of cleanups.reverse()) try { await cleanup(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'SQLite source cleanup failed');
  })();
  const guards: {ancestors: NonNullable<FuseMutationOptions['ancestors']>[number][]; entries: FuseEntryBinding[]} = {ancestors:[], entries:[]};
  const validate = async (): Promise<void> => {
    if (closing) throw new FsError('EBADF', {path, message:'SQLite source set is closed'});
    signal.throwIfAborted();
    await fs.checkEntries!({...guards, signal});
    signal.throwIfAborted();
  };
  const resolve = async (name: string, followFinal = false) => {
    const target = await resolveFusePublicationTarget(fs, name, {signal, followFinal});
    targets.push(target); cleanups.push(() => target.forget());
    if (target.entry && (target.entry.attr.type !== 'file' || !target.entry.attr.revision)) {
      throw new FsError('ENOTSUP', {path:name, message:'SQLite sources require retained regular-file revisions'});
    }
    guards.ancestors.push(...target.ancestors);
    guards.entries.push({parent:target.parent, name:target.name, expected:target.entry?.attr.revision ?? null});
    return target;
  };
  try {
    const database = await resolve(path, options.followFinalSymlink === true);
    let canonical: string;
    if (database.entry) {
      const resolved = await resolveFusePath(fs, path, {signal, followFinal:options.followFinalSymlink === true});
      try {
        if (resolved.ino !== database.entry.ino) throw new FsError('EAGAIN', {path});
        canonical = new TextDecoder('utf-8', {fatal:true}).decode(resolved.canonicalPath.bytes());
      } finally { await resolved.forget(); }
    } else {
      const parent = await resolveFuseParent(fs, path, {signal});
      try {
        const directory = new TextDecoder('utf-8', {fatal:true}).decode(parent.canonicalPath.bytes());
        canonical = (directory === '/' ? '' : directory) + '/' + new TextDecoder('utf-8', {fatal:true}).decode(database.name);
      }
      finally { await parent.forget(); }
    }
    for (const suffix of ['wal', 'journal', 'shm']) await resolve(`${canonical}-${suffix}`);
    await validate();
    const sources: (SqliteSource | null)[] = [];
    for (const target of targets) {
      if (!target.entry) { sources.push(null); continue; }
      const {ino} = target.entry;
      const fh = await fs.open(ino, {access:'read', signal});
      cleanups.push(() => fs.release(ino, fh));
      if (!fs.fileInfo || !(await fs.fileInfo(ino, fh, {signal})).seekable) throw new FsError('ENOTSUP', {path:canonical, message:'SQLite source requires positioned reads'});
      const expected = Object.freeze({...await fs.getattr(ino, fh, {signal})});
      signal.throwIfAborted();
      if (expected.type !== 'file' || !expected.revision) {
        throw new FsError('ENOTSUP', {path:canonical, message:'SQLite sources require retained regular-file revisions'});
      }
      await verifySqliteSnapshot(() => fs.getattr(ino, fh, {signal, expected:expected.revision!}), expected, signal);
      const controls = (operationSignal?:AbortSignal) => ({signal: operationSignal ? AbortSignal.any([signal, operationSignal]) : signal});
      const file: SqliteReadHandle = {
        async stat(options) {
          await validate(); const operation = controls(options?.signal); operation.signal.throwIfAborted();
          if (options?.expected !== undefined) await fs.getattr(ino, fh, {...operation, expected:options.expected});
          const current = await verifySqliteSnapshot(() => fs.getattr(ino, fh, {...operation, expected:expected.revision!}), expected, operation.signal);
          await validate(); return current;
        },
        async read(position, maxBytes, options) {
          await validate();
          if (position < 0n || !Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid SQLite source read');
          const operation = controls(options?.signal), count = Math.min(maxBytes, 16384); operation.signal.throwIfAborted();
          await verifySqliteSnapshot(() => fs.getattr(ino, fh, {...operation, expected:expected.revision!}), expected, operation.signal);
          const bytes = await fs.read(ino, fh, position, count, operation); operation.signal.throwIfAborted();
          if (!(bytes instanceof Uint8Array) || bytes.length > count) throw new FsError('EIO', {path:canonical, message:'Invalid SQLite source read'});
          const owned = bytes.slice(); await verifySqliteSnapshot(() => fs.getattr(ino, fh, {...operation, expected:expected.revision!}), expected, operation.signal);
          await validate(); return owned;
        }, close,
      };
      sources.push({stat:expected, file});
    }
    await validate();
    return {path:canonical, target:database, guards, companions:guards.entries.slice(1), database:sources[0]!, wal:sources[1]!, journal:sources[2]!, shm:sources[3]!, validate, close};
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'SQLite source acquisition and cleanup failed'); }
    throw error;
  }
}
