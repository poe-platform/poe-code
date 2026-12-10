import { createMemoryFuseFileSystem, mkdirFusePath, statFusePath } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import type {FuseFileSystem} from 'safe-bash-contracts';
import {withPrivateSqliteSession} from './sqlite-session.js';
import {withSqliteStatement} from './sqlite-statement.js';

test('runs native queries using only caller-owned private files and closes descriptors', async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/private');
  let opened = 0, closed = 0;
  const core=memory,fs:FuseFileSystem={...core,
    async open(...args){opened++;return core.open(...args);},
    async create(...args){opened++;return core.create!(...args);},
    async release(...args){closed++;await core.release(...args);},
  };
  const signal = new AbortController().signal;
  const result = await withPrivateSqliteSession({fs, directory: '/private', path: '/private/embeddings.db', signal, maxFileBytes: 1024 * 1024, maxOpenFiles: 8}, async session => {
    await session.execute('CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES (\'hello\');');
    return withSqliteStatement(session.module, {...session, sql: 'SELECT value FROM sample', signal}, async statement => {
      const rows = [];
      for await (const row of statement.rows([], ['text'])) rows.push(row);
      return rows;
    });
  });
  assert.deepEqual(result, [['hello']]);
  assert.ok(opened > 0);
  assert.equal(closed, opened);
  assert.ok((await statFusePath(memory, '/private/embeddings.db')).size > 0);
});

test('closes caller descriptors after an operation failure and preserves the error', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/private');
  const failure = new Error('transaction failed');
  await assert.rejects(withPrivateSqliteSession({fs:fs, directory: '/private', path: '/private/embeddings.db', signal: new AbortController().signal, maxFileBytes: 1048576, maxOpenFiles: 8}, async session => {
    await session.execute('CREATE TABLE sample(value); BEGIN; INSERT INTO sample VALUES (1);');
    throw failure;
  }), error => error === failure);
  await assert.rejects(statFusePath(fs, '/private/embeddings.db-journal'), {code: 'ENOENT'});
});

test('rejects a canonical path outside private storage before invoking the operation', async () => {
  const fs = createMemoryFuseFileSystem();
  await assert.rejects(withPrivateSqliteSession({fs:fs, directory: '/private', path: '/embeddings.db', signal: new AbortController().signal, maxFileBytes: 1048576, maxOpenFiles: 8}, async () => assert.fail('unexpected operation')), {code: 'EACCES'});
});

test('rejects pre-cancelled sessions before acquiring caller resources', async () => {
  const controller = new AbortController(), reason = new Error('cancelled');
  controller.abort(reason);
  const fs = new Proxy(createMemoryFuseFileSystem(), {get() {assert.fail('filesystem accessed after cancellation');}});
  await assert.rejects(withPrivateSqliteSession({fs, directory: '/private', path: '/private/embeddings.db', signal: controller.signal, maxFileBytes: 1048576, maxOpenFiles: 8}, async () => assert.fail('unexpected operation')), error => error === reason);
});
