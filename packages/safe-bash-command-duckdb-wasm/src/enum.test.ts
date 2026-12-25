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

test('preserves ENUM dictionary labels and NULL in delimited and JSON output', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded DuckDB 1.5.4 native labels and NULLs; no native executable needed.
  const labels = ['happy', 'sad', 'ok', null];
  const sql = "select label::ENUM('sad','ok','happy') as value, label::VARCHAR as control from (values ('happy'),('sad'),('ok'),(NULL)) t(label)";
  try {
    for (const mode of ['-csv', '-list', '-json']) {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify(labels.map(value => ({ value, control: value }))) + '\n'
        : labels.map(value => `${value ?? ''}${mode === '-csv' ? ',' : '|'}${value ?? ''}\n`).join(''));
    }
    const nested = await run(fs, ['-json', '-c', "select {'labels': ['happy'::ENUM('sad','ok','happy'), NULL]} as nested, 'yes'::ENUM('no','yes') as other"]);
    assert.equal(nested.exitCode, 0, nested.stderr);
    assert.deepEqual(JSON.parse(nested.stdout), [{ nested: { labels: ['happy', null] }, other: 'yes' }]);
  } finally { await fs.destroy(); }
});

test('streams ENUM dictionaries across batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const result = await run(fs, ['-csv', '-c', "select (case i % 4 when 0 then 'happy' when 1 then 'sad' when 2 then 'ok' end)::ENUM('sad','ok','happy') as value from range(1000000000) t(i)"],
      { limits: { maxOutputBytes: 70000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout.length, 70000);
    for (let offset = 0; offset < result.stdout.length; offset += 14) assert.equal(result.stdout.slice(offset, offset + 14), 'happy\nsad\nok\n\n');
    assert.equal(reserved, 0);
    const recovered = await run(fs, ['-json', '-c', "select 'yes'::ENUM('no','yes') as value"]);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout, '[{"value":"yes"}]\n');
  } finally { await fs.destroy(); }
});

test('keeps enum types from earlier statements, quoted labels and returning rows', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', "create type mood as ENUM('sad','café; it''s ok'); create temp table moods(value mood); insert into moods values ('café; it''s ok'); select value from moods; -- trailing comment ;",
      '-c', "insert into moods values ('sad') returning value", '-c', 'select count(*)::integer as count from moods']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '[{"value":"café; it\'s ok"}]\n[{"value":"sad"}]\n[{"count":2}]\n');
  } finally { await fs.destroy(); }
});
