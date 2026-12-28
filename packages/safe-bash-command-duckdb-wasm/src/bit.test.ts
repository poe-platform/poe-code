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

for (const mode of ['-csv', '-list', '-json']) {
  test(`renders BIT strings with leading zeros and padding in ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    // Recorded DuckDB 1.5.4 CAST/to_json expectations, plus multi-byte values.
    const values = ['10101010', '00101', '1', '0', '00000000', '000000001', '01010101010101010', null];
    const sql = `select value, value::varchar as text, from_hex('03E5') as blob from (values
      ${values.map(value => `(${value === null ? 'NULL' : `'${value}'`}::BIT)`).join(', ')}) t(value)`;
    try {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(values.map(value => ({ value, text: value, blob: '\\x03\\xE5' }))) + '\n'
        : values.map(value => [value ?? '', value ?? '', '\\x03\\xE5'].join(mode === '-csv' ? ',' : '|') + '\n').join(''));
    } finally { await fs.destroy(); }
  });
}

test('renders nested BIT values in lists, structs, maps, arrays and unions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', `select
      {'bits': ['00101'::BIT, NULL, '10101010'::BIT]} as nested,
      map(['bit', 'null'], ['0'::BIT, NULL]) as bits,
      ['000000001'::BIT, NULL]::BIT[2] as fixed,
      union_value(bits := '1'::BIT) as variant`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ nested: { bits: ['00101', null, '10101010'] }, bits: { bit: '0', null: null }, fixed: ['000000001', null], variant: '1' }]);
  } finally { await fs.destroy(); }
});

test('streams BIT values across batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const result = await run(fs, ['-csv', '-c', `select case i % 5
      when 0 then '10101010'::BIT when 1 then '00101'::BIT when 2 then '1'::BIT when 3 then '0'::BIT
      end as value from range(1000000000) t(i)`], { limits: { maxOutputBytes: 100000 } }, {
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout.length, 100000);
    for (let offset = 0; offset < result.stdout.length; offset += 20) assert.equal(result.stdout.slice(offset, offset + 20), '10101010\n00101\n1\n0\n\n');
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', "select '00101'::BIT as value"]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '[{"value":"00101"}]\n');
  } finally { await fs.destroy(); }
});
