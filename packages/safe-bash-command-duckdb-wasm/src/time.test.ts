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

test('preserves TIME and TIMETZ text in CSV and JSON', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded DuckDB 1.5.4 native shell spelling, without a native test dependency.
  const cases = [
    ["TIME '12:34:56.123456'", '12:34:56.123456'],
    ["TIME '00:00:00'", '00:00:00'],
    ["TIME '24:00:00'", '24:00:00'],
    ["TIME '00:00:00.000001'", '00:00:00.000001'],
    ["TIME '23:59:59.120000'", '23:59:59.12'],
    ["TIMETZ '12:34:56.123456+05:30'", '12:34:56.123456+05:30'],
    ["TIMETZ '12:34:56-03:30'", '12:34:56-03:30'],
    ["TIMETZ '00:00:00+00'", '00:00:00+00'],
    ["TIMETZ '12:34:56+01:02:03'", '12:34:56+01:02:03'],
    ["TIMETZ '23:59:59.999999-15:59:59'", '23:59:59.999999-15:59:59'],
    ["TIMETZ '00:00:00+15:59:59'", '00:00:00+15:59:59'],
    ["TIMETZ '12:34:56+00:00:30'", '12:34:56+00:00:30'],
    ['NULL::TIME', null], ['NULL::TIMETZ', null],
    ['45296123456::BIGINT', '45296123456'],
    ["'12:34:56+09'::VARCHAR", '12:34:56+09'],
    ['true', true], ['false', false], ['NULL::BOOLEAN', null],
    ["'-170141183460469231731687303715884105728'::HUGEINT", '-170141183460469231731687303715884105728'],
    ['340282366920938463463374607431768211455::UHUGEINT', '340282366920938463463374607431768211455'],
    ["'01234567-89ab-cdef-0123-456789abcdef'::UUID", '01234567-89ab-cdef-0123-456789abcdef'],
    ['NULL::HUGEINT', null], ['NULL::UUID', null], ['12.340::DECIMAL(10,3)', '12.340'],
  ];
  try {
    const sql = 'select ' + cases.map(([expression], index) => `${expression} as v${index}`).join(', ');
    const expected = cases.map(([, value]) => value);
    for (const mode of ['-csv', '-list', '-json']) {
      const result = await run(fs, [mode, '-noheader', '-c', sql]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, mode === '-json'
        ? JSON.stringify([Object.fromEntries(expected.map((value, index) => [`v${index}`, value]))]) + '\n'
        : expected.join(mode === '-csv' ? ',' : '|') + '\n');
    }
  } finally { await fs.destroy(); }
});

test('preserves nested times and lossless Arrow control types', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', `select
      {'times': [TIME '00:00:00.000001', NULL], 'zoned': [TIMETZ '12:34:56+02', NULL],
       'enabled': true, 'count': -123::HUGEINT,
       'uuid': '01234567-89ab-cdef-0123-456789abcdef'::UUID} as nested,
      map(['time'], [TIMETZ '12:34:56-03:30']) as times,
      [TIMETZ '00:00:00+00', NULL]::TIMETZ[2] as fixed,
      map([TIMETZ '12:34:56+02'], [TIME '00:00:00.000001']) as keys,
      map(['yes', 'no', 'null'], [true, false, NULL]) as booleans,
      map(['signed', 'null'], [-123::HUGEINT, NULL]) as integers,
      map(['uuid'], ['01234567-89ab-cdef-0123-456789abcdef'::UUID]) as uuids,
      [union_value(t := TIMETZ '12:34:56+02')::UNION(t TIMETZ, b BOOLEAN),
       union_value(b := false), union_value(t := NULL)] as variants`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{
      nested: { times: ['00:00:00.000001', null], zoned: ['12:34:56+02', null],
        enabled: true, count: '-123', uuid: '01234567-89ab-cdef-0123-456789abcdef' },
      times: { time: '12:34:56-03:30' }, fixed: ['00:00:00+00', null],
      keys: { '12:34:56+02': '00:00:00.000001' },
      booleans: { yes: true, no: false, null: null }, integers: { signed: '-123', null: null },
      uuids: { uuid: '01234567-89ab-cdef-0123-456789abcdef' },
      variants: ['12:34:56+02', false, null],
    }]);
  } finally { await fs.destroy(); }
});

test('streams time values across Arrow batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const line = '12:34:56.123456,12:34:56.123456+05:30\n';
    const result = await run(fs, ['-csv', '-c', "select TIME '12:34:56.123456' as t, TIMETZ '12:34:56.123456+05:30' as tz from range(1000000000)"],
      { limits: { maxOutputBytes: line.length * 5000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout, line.repeat(5000));
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', "select TIMETZ '12:34:56-03:30' as value"]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '[{"value":"12:34:56-03:30"}]\n');
  } finally { await fs.destroy(); }
});
