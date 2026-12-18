import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import {createSqliteRuntime, FacadeVFS} from './index.js';
import {createSqliteVfs} from './safe-fs.js';
import {withSqliteDatabase} from './sqlite-native.js';

test('SafeFS keeps DELETE journaling after WAL requests and preserves committed writes', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/private');
  const {module} = await createSqliteRuntime();
  const signal = new AbortController().signal;
  const vfs = createSqliteVfs({fs, directory: '/private', signal, maxOpenFiles: 4, maxFileBytes: 1024 * 1024});
  assert.equal(module.vfs_register(Object.assign(new FacadeVFS('no-wal', module), vfs), true), 0);
  try {
    for (const sql of [
      "CREATE TABLE entries(value); INSERT INTO entries VALUES('committed'); PRAGMA journal_mode=WAL; BEGIN; INSERT INTO entries VALUES('rolled back'); ROLLBACK;",
      "CREATE TABLE verified(ok INTEGER CHECK(ok=1)); INSERT INTO verified SELECT count(*)=1 AND min(value)='committed' FROM entries;",
    ]) {
      await withSqliteDatabase(module, {path: '/private/data.db', vfs: 'no-wal', signal, check: () => vfs.throwIfFailed()}, async ({execute}) => {
        await execute(sql);
        // A CHECK makes the assertion inside SQLite without a separate callback ABI.
        await execute("CREATE TEMP TABLE mode_check(ok INTEGER CHECK(ok=1)); INSERT INTO mode_check SELECT journal_mode='delete' FROM pragma_journal_mode;");
        assert.deepEqual((await readFuseDirectory(fs, '/private')).map(entry => new TextDecoder().decode(entry.name)), ['data.db']);
      });
    }
  } finally {
    await vfs.dispose();
  }
});

test('native SQLite commits and rolls back on caller-owned files and reopens the database', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/private');
  let reads = 0, writes = 0, maxTransfer = 0, opened = 0, closed = 0;
  const core=fs, read=core.read.bind(core),write=core.write!.bind(core),release=core.release.bind(core),open=core.open.bind(core),create=core.create!.bind(core);
  core.open=async(...args)=>{opened++;return open(...args);};
  core.create=async(...args)=>{opened++;return create(...args);};
  core.read=async(ino,fh,offset,size,...rest)=>{reads++;maxTransfer=Math.max(maxTransfer,size);return read(ino,fh,offset,size,...rest);};
  core.write=async(ino,fh,offset,bytes,...rest)=>{writes++;maxTransfer=Math.max(maxTransfer,bytes.length);return write(ino,fh,offset,bytes,...rest);};
  core.release=async(...args)=>{closed++;await release(...args);};
  for (const sql of [
    'PRAGMA journal_mode=DELETE; CREATE TABLE vectors(id TEXT PRIMARY KEY, value BLOB); BEGIN; INSERT INTO vectors VALUES(\'one\', zeroblob(40001)); COMMIT; BEGIN; DELETE FROM vectors; ROLLBACK;',
    'CREATE TABLE verified(ok INTEGER CHECK(ok=1)); INSERT INTO verified SELECT count(*)=1 AND max(length(value))=40001 FROM vectors;',
  ]) {
    const {module} = await createSqliteRuntime();
    const vfs = createSqliteVfs({fs:core, directory: '/private', signal: new AbortController().signal, maxOpenFiles: 4, maxFileBytes: 1024 * 1024});
    assert.equal(module.vfs_register(Object.assign(new FacadeVFS('caller', module), vfs), true), 0);
    const open = module.cwrap('sqlite3_open_v2', 'number', ['string', 'number', 'number', 'string'], {async: true}) as (path: string, pointer: number, flags: number, vfs: string) => Promise<number>;
    const exec = module.cwrap('sqlite3_exec', 'number', ['number', 'string', 'number', 'number', 'number'], {async: true}) as (db: number, sql: string, callback: number, context: number, error: number) => Promise<number>;
    const close = module.cwrap('sqlite3_close', 'number', ['number'], {async: true}) as (db: number) => Promise<number>;
    const pointer = module._malloc(4);
    let db = 0;
    try {
      assert.equal(await open('/private/embeddings.db', pointer, 6, 'caller'), 0);
      db = new DataView(module.HEAPU8.buffer).getInt32(pointer, true);
      assert.equal(await exec(db, 'PRAGMA cache_size=-64; PRAGMA temp_store=FILE; ' + sql, 0, 0, 0), 0);
      vfs.throwIfFailed();
    } finally {
      if (db) assert.equal(await close(db), 0);
      module._free(pointer);
      await vfs.dispose();
    }
  }
  assert.ok(reads > 0 && writes > 0);
  assert.ok(maxTransfer <= 16384);
  assert.equal(opened, closed);
  assert.deepEqual((await readFuseDirectory(fs, '/private')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
});
