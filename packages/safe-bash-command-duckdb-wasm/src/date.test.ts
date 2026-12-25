import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createDuckdbCommand, type DuckdbCommandsOptions } from '../dist/index.js';

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options: DuckdbCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDuckdbCommand(options).execute({ command: 'duckdb', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('formats DATE values as calendar dates in delimited and JSON output', async () => {
  const fs = createMemoryFuseFileSystem();
  // DuckDB 1.5.4 native shell expectations; no native executable is needed.
  const dates = ['2024-02-29', '1969-12-31', '1970-01-01', '1900-03-01',
    '2000-02-29', '0001-01-01', '0001-02-29 (BC)', '0002-12-31 (BC)',
    '5000000-12-31', '5000000-01-01 (BC)', 'infinity', '-infinity', null];
  const sql = `select d as value, 7::integer as control from (values ${dates.map(date =>
    `(${date === null ? 'NULL::DATE' : `DATE '${date}'`})`).join(',')}) dates(d)`;
  try {
    for (const mode of ['-csv', '-list', '-json']) {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(dates.map(value => ({ value, control: 7 }))) + '\n'
        : dates.map(value => `${value ?? ''}${mode === '-csv' ? ',' : '|'}7\n`).join(''));
    }
    const nested = await run(fs, ['-json', '-c', "select {'dates': [DATE '2024-02-29', NULL, DATE '-infinity']} as nested, map(['date'], [DATE '0001-01-01 (BC)']) as dates"]);
    assert.equal(nested.exitCode, 0, nested.stderr);
    assert.deepEqual(JSON.parse(nested.stdout), [{ nested: { dates: ['2024-02-29', null, '-infinity'] }, dates: { date: '0001-01-01 (BC)' } }]);
  } finally { await fs.destroy(); }
});

test('streams DATE results across Arrow batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const result = await run(fs, ['-csv', '-c', "select DATE '2024-02-29' + (i % 2)::integer as value from range(1000000000) t(i)"],
      { limits: { maxOutputBytes: 55000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout, '2024-02-29\n2024-03-01\n'.repeat(2500));
    assert.equal(reserved, 0);
    const recovered = await run(fs, ['-json', '-c', "select DATE '1969-12-31' as value"]);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout, '[{"value":"1969-12-31"}]\n');
  } finally { await fs.destroy(); }
});
