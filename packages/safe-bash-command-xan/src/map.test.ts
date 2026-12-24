import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createXanCommand, type XanLimits } from './index.js';

const input = 'name,n\na,2\nb,4\n';

async function run(args: string[], limits: Partial<XanLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/data', new TextEncoder().encode(input));
  const values = createCommandArguments(['map', ...args]);
  let stdout = '', stderr = '';
  const result = await createXanCommand({ limits }).execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    stdin: toByteSource(args.includes('data') ? 'wrong\ninput\n' : input),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

// Recorded xan 0.62.0-rc.2 (402b123) result; additional clauses follow
// upstream docs/cmd/map.md at 807eac7. No reference executable runs here.
for (const [expression, expected] of [
  ['n * 2 as double', 'name,n,double\na,2,4\nb,4,8\n'],
  ['n * 2 as double, n + 1 as next', 'name,n,double,next\na,2,4,3\nb,4,8,5\n'],
  ['n * 2 AS "double value"', 'name,n,double value\na,2,4\nb,4,8\n'],
  ['n * 2\tas\tdouble', 'name,n,double\na,2,4\nb,4,8\n'],
  ['"a, as b" as "text, as value", upper(name) as loud', 'name,n,"text, as value",loud\na,2,"a, as b",A\nb,4,"a, as b",B\n'],
  ['n * 2', 'name,n,n * 2\na,2,4\nb,4,8\n'],
] as const) {
  test(`map expression clauses: ${expression}`, async () => {
    for (const files of [[], ['-'], ['data']]) {
      const { fs: ignoredFs, ...result } = await run([expression, ...files]);
      assert.deepEqual(result, { exitCode: 0, stdout: expected, stderr: '' });
    }
  });
}

test('map treats its second operand as a file and rejects extra operands', async () => {
  for (const args of [['n * 2', 'missing'], ['n * 2 as double', 'missing'], ['n * 2 as double', 'data', 'data']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, '');
  }
});

test('map rejects malformed clauses and aliases', async () => {
  for (const expression of ['n as', 'n as ""', 'n as "open', 'n as a as b', 'n as a,', ',n as a', 'n as a b', '(n as a']) {
    const result = await run([expression]);
    assert.equal(result.exitCode, 1, expression);
    assert.equal(result.stdout, '', expression);
  }
});

test('map retains virtual output and expression budgets for multiple clauses', async () => {
  const expression = 'n * 2 as double, n + 1 as next';
  const result = await run([expression, 'data', '-o', '/result']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, '/result')), 'name,n,double,next\na,2,4,3\nb,4,8,5\n');
  for (const limits of [{ maxSelectedColumns: 1 }, { maxSelectorNodes: 1 }, { maxOutputBytes: 10 }]) {
    const limited = await run([expression], limits);
    assert.equal(limited.exitCode, 1, limited.stderr);
  }
});
