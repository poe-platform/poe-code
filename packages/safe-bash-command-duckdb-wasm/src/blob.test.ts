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

test('renders BLOB bytes as escaped text in delimited and JSON output', async () => {
  const fs = createMemoryFuseFileSystem();
  // DuckDB 1.5.4 native BLOB spelling, also defined by Blob::ToString.
  // Keep NULL distinct from the empty BLOB and do not decode non-UTF8 bytes.
  const values = ['hello', '\\x00\\xFF', '', null, '\\x1F !\\x22\\x27,\\x5C~\\x7F\\x80\\xC3\\xA9'];
  const sql = `select value, 'control' as control from (values
    ('hello'::BLOB), (from_hex('00FF')), (''::BLOB), (NULL::BLOB),
    (from_hex('1F202122272C5C7E7F80C3A9'))) t(value)`;
  try {
    for (const mode of ['-csv', '-list', '-json']) {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(values.map(value => ({ value, control: 'control' }))) + '\n'
        : values.map(value => `${mode === '-csv' && value?.includes(',') ? '"' + value + '"' : value ?? ''}${mode === '-csv' ? ',' : '|'}control\n`).join(''));
    }
    const nested = await run(fs, ['-json', '-c', `select
      {'bytes': [from_hex('00FF'), ''::BLOB, NULL]} as nested,
      map(['blob'], ['hello'::BLOB]) as blobs,
      [from_hex('5C'), NULL]::BLOB[2] as fixed`]);
    assert.equal(nested.exitCode, 0, nested.stderr);
    assert.deepEqual(JSON.parse(nested.stdout), [{ nested: { bytes: ['\\x00\\xFF', '', null] }, blobs: { blob: 'hello' }, fixed: ['\\x5C', null] }]);
  } finally { await fs.destroy(); }
});

test('streams BLOB values across batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const result = await run(fs, ['-csv', '-c', "select case i % 4 when 0 then 'hello'::BLOB when 1 then from_hex('00FF') when 2 then ''::BLOB end as value from range(1000000000) t(i)"],
      { limits: { maxOutputBytes: 85000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout.length, 85000);
    for (let offset = 0; offset < result.stdout.length; offset += 17) assert.equal(result.stdout.slice(offset, offset + 17), 'hello\n\\x00\\xFF\n\n\n');
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', "select from_hex('00FF') as value"]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '[{"value":"\\\\x00\\\\xFF"}]\n');
  } finally { await fs.destroy(); }
});
