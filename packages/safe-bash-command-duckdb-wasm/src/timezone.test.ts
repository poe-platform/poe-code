import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createDuckdbCommand } from '../dist/index.js';

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, sql: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDuckdbCommand().execute({ command: 'duckdb',
    args: ['-csv', '-noheader', ...sql.flatMap(statement => ['-c', statement])],
    fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('matches native timezone and TIMESTAMPTZ extraction results offline', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded DuckDB 1.5.4 native results, including ordinary timestamp controls.
  const cases = [
    ["CAST(timezone('America/New_York', TIMESTAMP '2024-01-15 12:00:00') AS VARCHAR)", '2024-01-15 17:00:00+00'],
    ["CAST(timezone('UTC', TIMESTAMP '2024-01-15 12:00:00') AS VARCHAR)", '2024-01-15 12:00:00+00'],
    ["date_part('year', TIMESTAMPTZ '2024-01-15 12:00:00+00')", '2024'],
    ["date_part('year', TIMESTAMP '2024-01-15 12:00:00')", '2024'],
    ["CAST(TIMESTAMPTZ '2024-01-15 12:00:00+02' AS VARCHAR)", '2024-01-15 10:00:00+00'],
  ];
  try {
    const result = await run(fs, cases.map(([expression]) => `SELECT ${expression} AS value`));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, cases.map(([, expected]) => expected + '\n').join(''));
  } finally { await fs.destroy(); }
});

test('rejects an unavailable extension and keeps timezone queries usable', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const rejected = await run(fs, ['LOAD httpfs']);
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, '');
    assert.equal(rejected.stderr, 'duckdb: Only packaged DuckDB extensions can be loaded\n');
    const result = await run(fs, ["SELECT date_part('year', TIMESTAMPTZ '2024-01-15 12:00:00+00')"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, '2024\n');
  } finally { await fs.destroy(); }
});
