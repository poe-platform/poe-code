import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createDuckdbCommand } from '../dist/index.js';

// Recorded with native DuckDB 1.5.4. Each SQL string uses a fresh connection
// to the same database; DML Count values use the command's exact BIGINT text.
const cases = [
  ['insert', [
    ['CREATE TABLE t(v INTEGER); INSERT INTO t VALUES (1); SELECT * FROM t', [{ v: 1 }]],
    ['INSERT INTO t VALUES (2)', [{ Count: '1' }]],
    ['SELECT * FROM t ORDER BY v', [{ v: 1 }, { v: 2 }]],
  ]],
  ['insert followed by select', [
    ['CREATE TABLE t(v INTEGER); INSERT INTO t VALUES (1); SELECT * FROM t', [{ v: 1 }]],
    ['INSERT INTO t VALUES (2); SELECT * FROM t ORDER BY v', [{ v: 1 }, { v: 2 }]],
    ['SELECT * FROM t ORDER BY v', [{ v: 1 }, { v: 2 }]],
  ]],
  ['create table', [
    ['CREATE TABLE t(v INTEGER)', []],
    ['CREATE TABLE u(v INTEGER)', []],
    ['SELECT table_name FROM information_schema.tables ORDER BY table_name', [{ table_name: 't' }, { table_name: 'u' }]],
  ]],
  ['update', [
    ['CREATE TABLE t AS SELECT 1 AS v', [{ Count: '1' }]],
    ['UPDATE t SET v=2', [{ Count: '1' }]],
    ['SELECT * FROM t', [{ v: 2 }]],
  ]],
  ['delete', [
    ['CREATE TABLE t AS SELECT 1 AS v', [{ Count: '1' }]],
    ['DELETE FROM t', [{ Count: '1' }]],
    ['SELECT * FROM t', []],
  ]],
  ['initial writes', [
    ['CREATE TABLE t(v INTEGER); INSERT INTO t VALUES (1); INSERT INTO t VALUES (2); SELECT * FROM t ORDER BY v', [{ v: 1 }, { v: 2 }]],
    ['SELECT * FROM t ORDER BY v', [{ v: 1 }, { v: 2 }]],
  ]],
  ['repeated reads', [
    ['CREATE TABLE t AS SELECT 42 AS v', [{ Count: '1' }]],
    ['SELECT * FROM t', [{ v: 42 }]],
    ['SELECT * FROM t', [{ v: 42 }]],
  ]],
] as const;

for (const [name, steps] of cases) {
  test(`persists ${name} across DuckDB invocations`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [sql, expected] of steps) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createDuckdbCommand().execute({
          command: 'duckdb', args: ['-json', '/db.duckdb', '-c', sql],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, 0, `${sql}: ${Buffer.concat(stderr).toString()}`);
        assert.equal(Buffer.concat(stderr).toString(), '', sql);
        assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), expected, sql);
      }
    } finally { await fs.destroy(); }
  });
}
