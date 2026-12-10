import {FsError} from 'safe-bash-contracts';
import {openFuseFile} from '@poe-code/safe-fs/core';
import type {SqliteReadHandle} from './file-io.js';
import type {SqliteSources} from './sqlite-sources.js';
import type {createPrivateSqliteStorage} from './sqlite-private.js';
import {createSqliteWalSnapshot} from './sqlite-wal.js';
import {writeSqliteFile} from './file-io.js';

/** Copy a retained source set into caller-owned private storage. Source binding
 * guards remain owned by the caller; WAL scratch handles are retired here. */
export async function copySqliteSnapshot(options:{sources:SqliteSources;storage:Awaited<ReturnType<typeof createPrivateSqliteStorage>>;path:string;signal:AbortSignal;maxFileBytes:number;maxIndexBytes:number}):Promise<{walMode:boolean}>{
 const {sources,storage,path:privatePath,signal,maxFileBytes,maxIndexBytes}=options;
 const path=sources.path,cleanups:(()=>Promise<void>)[]=[];
 const errors:unknown[]=[];let result!:{walMode:boolean};
 try{
  const copy = async (source: SqliteReadHandle, target: string): Promise<void> => {
      const stat = await source.stat({ signal });
      if (stat.size < 0n || stat.size > BigInt(maxFileBytes)) throw new FsError('EFBIG', { path: target });
      const file = { ...await openFuseFile(storage.fs, target, { access: 'readwrite', flag: 'wx', signal }), fs: storage.fs };
      try {
        for (let position = 0n; position < stat.size;) {
          const bytes = await source.read(position, Number(stat.size - position < 16384n ? stat.size - position : 16384n), { signal });
          if (!bytes.length || bytes.length > Number(stat.size - position < 16384n ? stat.size - position : 16384n)) throw new FsError('EIO', { path: target });
          await writeSqliteFile(file, bytes, position, signal);
          position += BigInt(bytes.length);
        }
      } finally { await file.release(); }
    };
    let snapshot = sources.database?.file;
    if (snapshot && sources.wal?.stat.size) {
      // Exclusive creation in private anonymous storage supplies distinct scratch.
      const index = { ...await openFuseFile(storage.fs, `${privatePath}-index`, { access: 'readwrite', flag: 'wx', signal }), fs: storage.fs };
      cleanups.push(() => index.release());
      snapshot = await createSqliteWalSnapshot(snapshot, sources.wal.file, index, { signal, maxIndexBytes });
      const overlay = snapshot;
      cleanups.push(() => overlay.close());
    }
    if (!snapshot && (sources.wal?.stat.size || sources.journal?.stat.size)) throw new FsError('EIO', { path, message: 'SQLite sidecar has no database' });
    let walMode = false;
    if (snapshot) {
      await copy(snapshot, privatePath);
      const file = { ...await openFuseFile(storage.fs, privatePath, { access: 'readwrite', flag: 'r', signal }), fs: storage.fs };
      try {
        const header = new Uint8Array(20);
        let count = 0;
        while (count < header.length) {
          const bytes = await storage.fs.read(file.ino, file.fh, BigInt(count), header.length - count, { signal });
          if (!bytes.length) break;
          header.set(bytes, count); count += bytes.length;
        }
        walMode = count === 20 && header[18] === 2 && header[19] === 2;
        if (walMode) await writeSqliteFile(file, new Uint8Array([1, 1]), 18n, signal);
      } finally { await file.release(); }
    }
    if (sources.journal?.stat.size) {
      if (walMode) throw new FsError('EIO', { path, message: 'SQLite WAL database has a rollback journal' });
      await copy(sources.journal.file, `${privatePath}-journal`);
    }
    await sources.validate();
    result={walMode};
 }catch(error){errors.push(error);}
 for(const cleanup of cleanups.reverse())try{await cleanup();}catch(error){errors.push(error);}
 if(errors.length===1)throw errors[0];
 if(errors.length)throw new AggregateError(errors,'SQLite snapshot copy and cleanup failed');
 return result;
}
