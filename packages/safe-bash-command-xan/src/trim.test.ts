import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource } from 'safe-bash-contracts';
import { createXanCommand } from './index.js';

async function run(args: string[], input = '') {
  const fs = createMemoryFuseFileSystem();
  const out: Uint8Array[] = [], err: Uint8Array[] = [];
  let live = 0;
  try {
    const result = await createXanCommand().execute({
      command: 'xan', args, fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(input),
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
      stdout: { async write(bytes) { out.push(bytes.slice()); } },
      stderr: { async write(bytes) { err.push(bytes.slice()); } },
    });
    assert.equal(live, 0);
    return { ...result, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() };
  } finally { await fs.destroy(); }
}

// The first eight cases are recorded xan 0.61.0 results. Rust str::trim
// uses Unicode White_Space, which excludes U+FEFF and includes U+0085.
for (const [value, expected] of [
  ['\ufeffvalue\ufeff', '\ufeffvalue\ufeff'],
  ['\u0085value\u0085', 'value'],
  [' \ufeffvalue\ufeff ', '\ufeffvalue\ufeff'],
  ['\u00a0value\u00a0', 'value'],
  ['\u2003value\u2003', 'value'],
  ['\u200bvalue\u200b', '\u200bvalue\u200b'],
  ['a\ufeffb\u0085c', 'a\ufeffb\u0085c'],
  [' value ', 'value'],
  ['', ''],
  [' \u0085\u00a0\u2003', ''],
  ['\u0085a \u2003 b\u0085', 'a \u2003 b'],
] as const) {
  test(`literal trim uses Unicode whitespace: ${JSON.stringify(value)}`, async () => {
    assert.deepEqual(await run(['eval', `trim("${value}")`]), {
      exitCode: 0, stdout: `${expected}\n`, stderr: '',
    });
  });

  for (const [args, stdout] of [
    [['select', '-e', 'trim(value) as result'], `result\n${expected || '""'}\n`],
    [['map', 'trim(value) as result'], `value,result\n${value},${expected}\n`],
    [['transform', 'value', 'trim(value)'], `value\n${expected || '""'}\n`],
  ] as const) {
    test(`${args[0]} trims Unicode boundaries: ${JSON.stringify(value)}`, async () => {
      assert.deepEqual(await run([...args], `value\n"${value}"\n`), { exitCode: 0, stdout, stderr: '' });
    });
  }
}

test('trim recognizes the complete Unicode White_Space set', async () => {
  const whitespace = '\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000';
  assert.deepEqual(await run(['eval', `trim("${whitespace}value${whitespace}")`]), {
    exitCode: 0, stdout: 'value\n', stderr: '',
  });
});
