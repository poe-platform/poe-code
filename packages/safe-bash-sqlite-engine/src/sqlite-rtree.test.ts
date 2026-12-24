import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem, readFuseDirectory} from '@poe-code/safe-fs/core';
import {transactSqlite, withSqliteQueryRecords} from './storage.js';
import reference from './fixtures/sqlite-rtree.json' with {type: 'json'};

const limits = {maxFileBytes: 1024 * 1024, maxIndexBytes: 1024 * 1024, maxOpenFiles: 16};

test('upstream RTree creates, persists, and spatially queries caller-owned storage', async () => {
  const fs = createMemoryFuseFileSystem();
  const options = {fs, path: '/spatial.db', signal: new AbortController().signal, ...limits};
  await transactSqlite(options, session => session.execute(reference.setup));
  const rows: string[][] = [];
  await withSqliteQueryRecords({...options, directory: '/', sql: reference.query}, async records => {
    for await (const row of records) {
      assert.equal(typeof row[0], 'bigint');
      rows.push([String(row[0])]);
    }
  });
  assert.deepEqual(rows, reference.rows);
  await transactSqlite(options, async session => {
    await session.execute('INSERT INTO t VALUES(2,3,4,3,4)');
  });
  const ids: unknown[] = [];
  await withSqliteQueryRecords({...options, directory: '/', sql: reference.query}, async records => {
    for await (const row of records) ids.push(row[0]);
  });
  assert.deepEqual(ids, [1n]);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['spatial.db']);
});
