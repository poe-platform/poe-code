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

test('preserves interval months, days and exact time in delimited and JSON output', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded DuckDB 1.5.4 text; the native executable is not needed in tests.
  const intervals = [
    ['1 year 2 months 3 days 4 hours 5 minutes 6.123456 seconds', '1 year 2 months 3 days 04:05:06.123456'],
    ['-14 months -3 days -4 hours -5 minutes -6.123456 seconds', '-1 year -2 months -3 days -04:05:06.123456'],
    ['14 months -3 days -1 microsecond', '1 year 2 months -3 days -00:00:00.000001'],
    ['-1 month 1 day 25 hours', '-1 month 1 day 25:00:00'],
    ['1 year', '1 year'],
    ['-1 day', '-1 day'],
    ['0 seconds', '00:00:00'],
    ['0.1 seconds', '00:00:00.1'],
    ['2562047 hours 47 minutes 16.854775 seconds', '2562047:47:16.854775'],
    [null, null],
  ];
  const sql = `select v as value, v::varchar as text, 7::integer as control from (values ${intervals.map(([input]) =>
    `(${input === null ? 'NULL::INTERVAL' : `INTERVAL '${input}'`})`).join(',')}) intervals(v)`;
  try {
    for (const mode of ['-csv', '-list', '-json']) {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(intervals.map(([, value]) => ({ value, text: value, control: 7 }))) + '\n'
        : intervals.map(([, value]) => [value ?? '', value ?? '', 7].join(mode === '-csv' ? ',' : '|') + '\n').join(''));
    }
    const nested = await run(fs, ['-json', '-c', "select {'intervals': [INTERVAL '14 months 3 days 4 hours 5 minutes 6.123456 seconds', NULL]} as nested, map(['interval'], [INTERVAL '-1 microsecond']) as intervals"]);
    assert.equal(nested.exitCode, 0, nested.stderr);
    assert.deepEqual(JSON.parse(nested.stdout), [{ nested: { intervals: ['1 year 2 months 3 days 04:05:06.123456', null] }, intervals: { interval: '-00:00:00.000001' } }]);
  } finally { await fs.destroy(); }
});

test('streams intervals across Arrow batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  const row = '1 year 2 months 3 days 04:05:06.123456\n';
  try {
    const result = await run(fs, ['-csv', '-c', "select INTERVAL '14 months 3 days 4 hours 5 minutes 6.123456 seconds' as value from range(1000000000)"],
      { limits: { maxOutputBytes: row.length * 5000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout, row.repeat(5000));
    assert.equal(reserved, 0);
    const recovered = await run(fs, ['-json', '-c', "select INTERVAL '-1 microsecond' as value"]);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout, '[{"value":"-00:00:00.000001"}]\n');
  } finally { await fs.destroy(); }
});
