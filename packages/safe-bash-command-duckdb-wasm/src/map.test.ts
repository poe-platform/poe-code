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

// Recorded DuckDB 1.5.4 to_json output; no native executable needed in CI.
const cases = [
  { sql: "map([{'a':1},{'a':2}],[10,20])", value: { "{'a': 1}": 10, "{'a': 2}": 20 } },
  { sql: "map([['a,b','c'],['a','b,c']],[10,20])", value: { "['a,b', c]": 10, "[a, 'b,c']": 20 } },
  { sql: "map([[1,2]::INT[2],[3,4]::INT[2]],[10,20])", value: { '[1, 2]': 10, '[3, 4]': 20 } },
  { sql: "map([{'a':NULL},{'a':'NULL'},{'a':''},{'a':chr(39)||chr(92)||','}],[10,20,30,40])",
    value: { "{'a': NULL}": 10, "{'a': 'NULL'}": 20, "{'a': ''}": 30, "{'a': '\\'\\\\,'}": 40 } },
  { sql: "map([[]::VARCHAR[],[NULL],[''],[' NULL '],['null'],['a'||chr(92)||'b'],['a'||chr(34)||'b']],[1,2,3,4,5,6,7])",
    value: { '[]': 1, '[NULL]': 2, "['']": 3, "[' NULL ']": 4, "['null']": 5, '[a\\b]': 6, "['a\"b']": 7 } },
  { sql: "map([{'d':DATE '2000-01-01','n':1.20::DECIMAL(10,2)},{'d':NULL,'n':NULL}],[10,20])",
    value: { "{'d': 2000-01-01, 'n': 1.20}": 10, "{'d': NULL, 'n': NULL}": 20 } },
  { sql: "map([map([1,2],[10,20]),map([2,1],[20,10])],[10,NULL])", value: { '{1=10, 2=20}': 10, '{2=20, 1=10}': null } },
  { sql: "map([{'a':[1,NULL]},{'a':[2,3]}],[map([['a,b','c'],['a','b,c']],[10,NULL]),NULL])",
    value: { "{'a': [1, NULL]}": { "['a,b', c]": 10, "[a, 'b,c']": null }, "{'a': [2, 3]}": null } },
  { sql: "map(['one','two'],[10,20])", value: { one: 10, two: 20 } },
  { sql: 'map([1,2],[10,20])', value: { '1': 10, '2': 20 } },
  { sql: "map(['__proto__','constructor'],[10,20])", value: { ['__proto__']: 10, constructor: 20 } },
  { sql: 'NULL::MAP(STRUCT(a INTEGER), INTEGER)', value: null },
  { sql: 'map([]::STRUCT(a INTEGER)[],[]::INTEGER[])', value: {} },
] as const;

for (const mode of ['-json', '-csv']) {
  test(`preserves structured MAP keys, nested maps and NULL in ${mode} output`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await run(fs, [mode, ...cases.flatMap(({ sql }) => ['-c', `select ${sql} as value`])]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, cases.map(({ value }) => {
        if (mode === '-json') return JSON.stringify([{ value }]) + '\n';
        const text = value === null ? '' : JSON.stringify(value);
        return (/[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text) + '\n';
      }).join(''));
    } finally { await fs.destroy(); }
  });
}

test('keeps UNION tags distinct inside structured MAP keys', async () => {
  const fs = createMemoryFuseFileSystem();
  // Native to_json emits duplicate keys here because VARCHAR drops UNION tags.
  // Retain the tag so these valid, distinct list keys cannot overwrite entries.
  try {
    const result = await run(fs, ['-json', '-c', `select map([
      [union_value(a := 'same')::UNION(a VARCHAR, b VARCHAR)],
      [union_value(b := 'same')::UNION(a VARCHAR, b VARCHAR)]
    ],[10,20]) as value`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ value: { "[{'a': same}]": 10, "[{'b': same}]": 20 } }]);
  } finally { await fs.destroy(); }
});

test('streams structured MAP keys across batches through output limits and recovers', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const row = JSON.stringify(cases[0].value) + '\n';
    const result = await run(fs, ['-list', '-c', `select ${cases[0].sql} as value from range(1000000000)`],
      { limits: { maxOutputBytes: row.length * 3000 } }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout, row.repeat(3000));
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', `select ${cases[0].sql} as value`]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, JSON.stringify([{ value: cases[0].value }]) + '\n');
  } finally { await fs.destroy(); }
});
