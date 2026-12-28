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

const large = '12345678901234567890123456789012345678901234567890';

test('renders BIGNUM as exact decimal integers with NULL, HUGEINT and BLOB controls', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded DuckDB 1.5.4 CAST(value AS VARCHAR) expectations. JSON follows
  // the command's exact-integer string policy, including small BIGNUM values.
  const values = ['0', '123', '-123', large, '-' + large, '255', '256', '-255', '-256', null];
  const sql = `select value, value::VARCHAR as control,
    '-170141183460469231731687303715884105728'::HUGEINT as huge,
    from_hex('8000017B') as blob
    from (values ${values.map(value => `(${value === null ? 'NULL' : `'${value}'`}::BIGNUM)`).join(',')}) t(value)`;
  try {
    for (const mode of ['-csv', '-json']) {
      const result = await run(fs, [mode, '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      const huge = '-170141183460469231731687303715884105728', blob = '\\x80\\x00\\x01{';
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(values.map(value => ({ value, control: value, huge, blob }))) + '\n'
        : values.map(value => `${value ?? ''},${value ?? ''},${huge},${blob}\n`).join(''));
    }
  } finally { await fs.destroy(); }
});

test('preserves nested BIGNUM signs, digits and NULL values', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', `select
      {'numbers': ['${large}'::BIGNUM, '-123'::BIGNUM, NULL]} as nested,
      map(['negative', 'null'], ['-${large}'::BIGNUM, NULL]) as numbers,
      ['0'::BIGNUM, NULL]::BIGNUM[2] as fixed`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ nested: { numbers: [large, '-123', null] }, numbers: { negative: '-' + large, null: null }, fixed: ['0', null] }]);
  } finally { await fs.destroy(); }
});

test('streams repeated BIGNUM values across batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  const cycle = `0\n123\n-123\n${large}\n-${large}\n\n`;
  const maxOutputBytes = cycle.length * 2000;
  try {
    const result = await run(fs, ['-csv', '-c', `select (case i % 6
      when 0 then '0' when 1 then '123' when 2 then '-123'
      when 3 then '${large}' when 4 then '-${large}' end)::BIGNUM as value
      from range(1000000000) t(i)`], { limits: { maxOutputBytes } }, {
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout.length, maxOutputBytes);
    for (let offset = 0; offset < result.stdout.length; offset += cycle.length) assert.equal(result.stdout.slice(offset, offset + cycle.length), cycle);
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', `select '-${large}'::BIGNUM as value`]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, JSON.stringify([{ value: '-' + large }]) + '\n');
  } finally { await fs.destroy(); }
});
