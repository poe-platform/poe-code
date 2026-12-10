import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FuseInode, writeFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import { transactSqlite } from './sqlite-transaction.js';
import { withSqliteStatement } from './sqlite-statement.js';

const signal = new AbortController().signal;
const limits = { maxFileBytes: 1048576, maxIndexBytes: 1048576, maxOpenFiles: 8 };

test('canonical transactions persist native rows and clean private storage', async () => {
  const fs = createMemoryFuseFileSystem();
  const options = { fs: fs, path: '/embeddings.db', signal, ...limits };
  const first = await transactSqlite(options, async session => {
    await session.execute("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES ('one');");
    return 17;
  });
  assert.equal(first.value, 17);
  assert.deepEqual(first.cleanupErrors, []);
  assert.deepEqual(await statFusePath(fs, '/embeddings.db'), first.committed);
  const second = await transactSqlite(options, async session => withSqliteStatement(session.module,
    { ...session, signal, sql: 'SELECT value FROM sample' }, async statement => {
      const rows = [];
      for await (const row of statement.rows([], ['text'])) rows.push(row);
      return rows;
    }));
  assert.deepEqual(second.value, [['one']]);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
});

test('callback failure leaves the canonical database unchanged', async () => {
  const fs = createMemoryFuseFileSystem();
  const options = { fs: fs, path: '/embeddings.db', signal, ...limits };
  await transactSqlite(options, async session => session.execute('CREATE TABLE sample(value);'));
  const original = await readFuseFile(fs, '/embeddings.db');
  await assert.rejects(transactSqlite(options, async session => {
    await session.execute('INSERT INTO sample VALUES (1);');
    throw new Error('abort operation');
  }), { message: 'abort operation' });
  assert.deepEqual(await readFuseFile(fs, '/embeddings.db'), original);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
});

for (const suffix of ['', '-wal', '-journal', '-shm']) test(`concurrent canonical ${suffix || 'database'} changes reject publication`, async () => {
  const fs = createMemoryFuseFileSystem();
  const options = { fs: fs, path: '/embeddings.db', signal, ...limits };
  await transactSqlite(options, async session => session.execute('CREATE TABLE sample(value);'));
  const original = await readFuseFile(fs, '/embeddings.db');
  await assert.rejects(transactSqlite(options, async session => {
    await session.execute('INSERT INTO sample VALUES (1);');
    await writeFuseFile(fs, `/embeddings.db${suffix}`, new Uint8Array([9]));
  }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, `/embeddings.db${suffix}`), new Uint8Array([9]));
  if (suffix) assert.deepEqual(await readFuseFile(fs, '/embeddings.db'), original);
  assert.equal((await readFuseDirectory(fs, '/')).length, suffix ? 2 : 1);
});

test('cancellation before commit preserves canonical data and retires private resources', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const options = { fs: fs, path: '/embeddings.db', signal: controller.signal, ...limits };
  await assert.rejects(transactSqlite(options, async session => {
    await session.execute('CREATE TABLE sample(value);');
    controller.abort(new Error('cancel transaction'));
  }));
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('native WAL fixtures retain committed rows and WAL mode after canonical publication', async () => {
  const { default: fixture } = await import('./fixtures/sqlite-wal-records.json', { with: { type: 'json' } });
  for (const variant of fixture.variants) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/embeddings.db', Buffer.from(fixture.database, 'base64'));
    await writeFuseFile(fs, '/embeddings.db-wal', Buffer.from(variant.wal, 'base64'));
    const options = { fs: fs, path: '/embeddings.db', signal, ...limits };
    for (let pass = 0; pass < 2; pass++) {
      const result = await transactSqlite(options, async session => withSqliteStatement(session.module,
        { ...session, signal, sql: 'SELECT id, content FROM schemas ORDER BY id' }, async statement => {
          const rows = [];
          for await (const row of statement.rows([], ['text', 'text'])) rows.push(row);
          return rows;
        }));
      assert.deepEqual(result.value, variant.rows, variant.name);
      assert.deepEqual((await readFuseFile(fs, '/embeddings.db')).slice(18, 20), new Uint8Array([2, 2]));
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
    }
  }
});

test('oversized snapshots fail without changing canonical bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/embeddings.db', new Uint8Array(2048));
  await assert.rejects(transactSqlite({ fs: fs, path: '/embeddings.db', signal, ...limits, maxFileBytes: 1024 }, async () => {}), { code: 'EFBIG' });
  assert.deepEqual(await readFuseFile(fs, '/embeddings.db'), new Uint8Array(2048));
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
});

test('native hot rollback journals recover the last committed rows', async () => {
  const { withPrivateSqliteSession } = await import('./sqlite-session.js');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/private');
  let database!: Uint8Array;
  let journal!: Uint8Array;
  await withPrivateSqliteSession({ fs: fs, directory: '/private', path: '/private/database', signal, ...limits }, async session => {
    await session.execute("PRAGMA page_size=512; PRAGMA cache_size=2; CREATE TABLE sample(value); WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<100) INSERT INTO sample SELECT zeroblob(1000) FROM n;");
    await session.execute("BEGIN IMMEDIATE; UPDATE sample SET value=zeroblob(1100);");
    database = await readFuseFile(fs, '/private/database');
    journal = await readFuseFile(fs, '/private/database-journal');
    assert.deepEqual(journal.slice(0, 8), new Uint8Array([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]));
    await session.execute('ROLLBACK');
  });
  await writeFuseFile(fs, '/embeddings.db', database);
  await writeFuseFile(fs, '/embeddings.db-journal', journal);
  const result = await transactSqlite({ fs: fs, path: '/embeddings.db', signal, ...limits }, async session => withSqliteStatement(session.module,
    { ...session, signal, sql: 'SELECT COUNT(*), SUM(length(value)) FROM sample' }, async statement => {
      const rows = [];
      for await (const row of statement.rows([], ['integer', 'integer'])) rows.push(row);
      return rows;
    }));
  assert.deepEqual(result.value, [[100n, 100000n]]);
  await assert.rejects(statFusePath(fs, '/embeddings.db-journal'), { code: 'ENOENT' });
});

test('a committed receipt survives cleanup failure and late cancellation', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let committedInode: FuseInode | undefined;
  const core=fs;
  const view = new Proxy(core, {get(target,key){
    if(key==='publish')return async(...args:Parameters<NonNullable<typeof core.publish>>)=>{
      const receipt=await core.publish!(...args);committedInode=receipt.ino;
      controller.abort(new Error('cancel after commit'));return receipt;
    };
    if(key==='forget')return async(...args:Parameters<typeof core.forget>)=>{
      await core.forget(...args);if(args[0]===committedInode){committedInode=undefined;throw new Error('cleanup report failed');}
    };
    const value:unknown=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const result = await transactSqlite({ fs: view, path: '/embeddings.db', signal: controller.signal, ...limits }, async session => {
    await session.execute('CREATE TABLE sample(value);');
    return 'committed';
  });
  assert.equal(result.value, 'committed');
  assert.deepEqual(result.committed, await statFusePath(fs, '/embeddings.db'));
  assert.equal(result.cleanupErrors.length, 1);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['embeddings.db']);
});
