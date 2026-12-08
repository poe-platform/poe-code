import { FsError, type FuseFileSystem } from 'safe-bash-contracts';
import { openFuseFile, statFusePath, removeFusePath } from '@poe-code/safe-fs/core';
import { readSqliteFile, writeSqliteFile } from './file-io.js';

export type SqliteFileSystem = FuseFileSystem;

/** Native SQLite callbacks for one connection in an exclusively owned private
 * directory. Pass a caller-confined filesystem: these callbacks do not lock or
 * modify canonical database paths. The transaction owns staging and publication.
 * Assign these async callbacks to the native engine's FacadeVFS instance. */
export function createSqliteVfs(options: {
  fs: SqliteFileSystem; directory: string; signal: AbortSignal;
  maxOpenFiles: number; maxFileBytes: number;
  /** Caller-visible database names backed only by these owned private files. */
  filenames?: readonly {path:string;name:string}[];
}) {
  const { fs, directory, signal, maxOpenFiles, maxFileBytes } = options;
  if (!fs.write || !fs.setattr || !fs.unlink || !fs.create) throw new FsError('ENOTSUP', { message: 'SQLite requires positioned native file IO' });
  if (!directory.startsWith('/') || directory === '/' || directory.split('/').slice(1).some(part => !part || part === '.' || part === '..')) throw new RangeError('Invalid SQLite private directory');
  if (!Number.isSafeInteger(maxOpenFiles) || maxOpenFiles < 1 || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 0) throw new RangeError('Invalid SQLite file limits');
  type Entry = { file: Awaited<ReturnType<typeof openFuseFile>> & { fs: FuseFileSystem }; name: string; remove: boolean };
  const handles = new Map<number, Entry>();
  const pending = new Set<Promise<number>>();
  const opening = new Map<number, string>();
  let disposal: Promise<void> | undefined;
  let failed = false, failure: unknown, disposed = false;
  const fail = (error: unknown): void => { if (!failed) { failed = true; failure = error; } };
  const admit = (): void => {
    if (disposed) throw new FsError('EBADF', { message: 'SQLite filesystem is disposed' });
    if (failed) throw failure;
    signal.throwIfAborted();
  };
  const confined = (name: string): string => {
    const prefix = directory + '/', leaf = name.slice(prefix.length);
    if (!name.startsWith(prefix) || !leaf || leaf.includes('/') || leaf.includes('\0') || leaf === '.' || leaf === '..') throw new FsError('EACCES', { path: name, message: 'SQLite file is outside its private directory' });
    return name;
  };
  const visible=new Map<string,string>(),backing=new Map<string,string>();
  for(const {path,name}of options.filenames??[]){
    confined(path);
    if(!name.startsWith('/')||name.includes('\0')||name.split('/').slice(1).some(part=>!part||part==='.'||part==='..'))throw new RangeError('Invalid SQLite visible filename');
    if(visible.has(path))throw new TypeError('Duplicate SQLite backing filename');
    visible.set(path,name);
    // Repeated attachments name the same private snapshot, just as native
    // SQLite opens the same caller file through more than one database alias.
    if(!backing.has(name))backing.set(name,path);
  }
  const shared=new Set(backing.values());
  const filename=(name:string):string=>{
    const exact=backing.get(name);if(exact)return exact;
    for(const suffix of ['-journal','-wal','-shm'])if(name.endsWith(suffix)){
      const path=backing.get(name.slice(0,-suffix.length));if(path)return confined(path+suffix);
    }
    return confined(name);
  };
  const entry = (id: number): Entry => {
    const value = handles.get(id);
    if (!value) throw new FsError('EBADF', { message: 'Unknown SQLite file handle' });
    return value;
  };
  const offset = (value: number | bigint, length = 0): bigint => {
    if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) throw new RangeError('Invalid native SQLite file range');
    const exact = BigInt(value);
    if (exact < 0n || exact + BigInt(length) > 0x7fffffffffffffffn) throw new RangeError('Invalid native SQLite file range');
    return exact;
  };
  const growth = (size: bigint): void => { if (size > BigInt(maxFileBytes)) throw new FsError('EFBIG', { message: 'SQLite private file exceeds its byte budget' }); };
  const remove = async (name: string): Promise<void> => {
    try { await removeFusePath(fs, name); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
  };
  const close = async (value: Entry): Promise<void> => {
    const errors: unknown[] = [];
    try { await value.file.release(); } catch (error) { errors.push(error); }
    if (value.remove) try { await remove(value.name); } catch (error) { errors.push(error); }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'SQLite file cleanup failed');
  };
  const execute = (operation: () => Promise<number>, errorCode = 10, releasing = false): Promise<number> => {
    const task = (async () => {
      try { if (!releasing) admit(); const result = await operation(); if (!releasing) admit(); return result; }
      catch (error) { fail(error); return errorCode; }
    })();
    pending.add(task);
    void task.finally(() => { pending.delete(task); });
    return task;
  };
  return {
    jFullPathname(name:string,out:Uint8Array):number {
      try{
        admit();filename(name);
        const value=visible.get(name)??name;
        const {read,written}=new TextEncoder().encodeInto(value,out);
        if(read!==value.length||written>=out.length)throw new FsError('ENAMETOOLONG',{path:value});
        out[written]=0;return 0;
      }catch(error){fail(error);return 10;}
    },
    async jOpen(name: string | null, id: number, flags: number, out: DataView): Promise<number> {
      return execute(async () => {
        if (handles.has(id) || opening.has(id) || handles.size + opening.size >= maxOpenFiles) throw new FsError('EMFILE', { message: 'SQLite open file limit exceeded' });
        const temporary = name === null;
        const path = filename(name ?? `${directory}/sqlite-temp-${crypto.randomUUID()}`);
        if ([...opening.values()].includes(path) || (!shared.has(path) && [...handles.values()].some(value => value.name === path))) throw new FsError('EBUSY', { path, message: 'SQLite private files require a single connection' });
        opening.set(id, path);
        try {
          const file = { ...await openFuseFile(fs, path, { access: flags & 1 ? 'read' : 'readwrite', flag: temporary || flags & 16 ? 'wx' : flags & 4 ? 'a' : 'r', noFollow: true, mode: 0o600, signal }), fs };
          const value = { file, name: path, remove: temporary || Boolean(flags & 8) };
          try {
            admit();
            if (!fs.fileInfo || !(await fs.fileInfo(file.ino, file.fh, { signal })).seekable) throw new FsError('ENOTSUP', { message: 'SQLite requires positioned native IO' });
            const stat = await fs.getattr(file.ino, file.fh, { signal });
            if (stat.type !== 'file') throw new FsError('EINVAL', { path });
            growth(offset(stat.size)); admit();
            out.setInt32(0, flags, true); handles.set(id, value); return 0;
          } catch (error) {
            try { await close(value); } catch (cleanup) { throw new AggregateError([error, cleanup], 'SQLite open and cleanup failed'); }
            throw error;
          }
        } finally { opening.delete(id); }
      }, 14);
    },
    async jClose(id: number): Promise<number> {
      return execute(async () => { const value = entry(id); handles.delete(id); await close(value); return 0; }, 10, true);
    },
    async jRead(id: number, bytes: Uint8Array, position: number | bigint): Promise<number> {
      return execute(async () => await readSqliteFile(entry(id).file, bytes, offset(position, bytes.length), signal) ? 0 : 522);
    },
    async jWrite(id: number, bytes: Uint8Array, position: number | bigint): Promise<number> {
      return execute(async () => { const start = offset(position, bytes.length); growth(start + BigInt(bytes.length)); await writeSqliteFile(entry(id).file, bytes, start, signal); return 0; });
    },
    async jTruncate(id: number, size: number | bigint): Promise<number> {
      return execute(async () => { const length = offset(size); growth(length); const file = entry(id).file; await fs.setattr!(file.ino, { size: length }, file.fh, { signal }); return 0; });
    },
    async jFileSize(id: number, out: DataView): Promise<number> {
      return execute(async () => { const file = entry(id).file, stat = await fs.getattr(file.ino, file.fh, { signal }); const size = offset(stat.size); growth(size); out.setBigInt64(0, size, true); return 0; });
    },
    async jSync(id: number, _flags: number): Promise<number> {
      return execute(async () => { const file = entry(id).file; if (!fs.fsync) throw new FsError('ENOTSUP'); await fs.fsync(file.ino, file.fh, false, { signal }); return 0; });
    },
    async jDelete(name: string, _syncDir?: number): Promise<number> {
      return execute(async () => { await removeFusePath(fs, filename(name), { signal }); return 0; });
    },
    async jAccess(name: string, _flags: number, out: DataView): Promise<number> {
      return execute(async () => {
        const path = filename(name);
        try { await statFusePath(fs, path, { signal }); out.setInt32(0, 1, true); }
        catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; out.setInt32(0, 0, true); }
        return 0;
      });
    },
    throwIfFailed(): void { if (failed) throw failure; },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      disposed = true;
      disposal = (async () => {
        await Promise.all(pending);
        const errors: unknown[] = [];
        for (const [id, value] of handles) {
          handles.delete(id);
          try { await close(value); } catch (error) { fail(error); errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'SQLite filesystem cleanup failed');
      })();
      return disposal;
    }
  };
}
