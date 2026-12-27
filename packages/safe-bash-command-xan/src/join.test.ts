import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createXanCommand, type XanLimits } from './index.js';

async function run(flags: string[], left: string, right: string, limits: Partial<XanLimits> = {}, failOutput = false) {
  const memory = createMemoryFuseFileSystem();
  let live = 0, closed = 0, stdout = '', stderr = '';
  const failure = new Error('sink failed');
  try {
    await writeFuseFile(memory, '/left.csv', new TextEncoder().encode(left));
    await writeFuseFile(memory, '/right.csv', new TextEncoder().encode(right));
    const fs = { ...memory,
      async read(...args: Parameters<typeof memory.read>) { args[3] = Math.min(args[3], 7); return memory.read(...args); },
      async release(...args: Parameters<typeof memory.release>) { closed++; await memory.release(...args); },
    };
    const keys = flags.includes('--cross') ? [] : [flags.includes('-n') ? '0' : 'key'];
    const result = await createXanCommand({ limits }).execute({
      command: 'xan', args: ['join', ...flags, ...keys, '/left.csv', ...keys, '/right.csv'],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
      stdout: { async write(bytes) { if (failOutput && stdout) throw failure; stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.equal(live, 0);
    assert.equal(closed, 2);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/left.csv')), left);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/right.csv')), right);
    assert.equal((await readFuseDirectory(memory, '/')).length, 2);
    await memory.destroy();
  }
}

const left = 'key,left\nb,B\na,A1\na,A2\nx,X\n';
const right = 'key,right\na,R1\nb,R2\na,R3\ny,Y\n';
// Recorded upstream xan 0.61.0 output, including its default key omission.
for (const [flags, expected] of [
  [[], 'key,left,right\na,A1,R1\na,A2,R1\nb,B,R2\na,A1,R3\na,A2,R3\n'],
  [['--nulls'], 'key,left,right\na,A1,R1\na,A2,R1\nb,B,R2\na,A1,R3\na,A2,R3\n'],
  [['--right'], 'left,key,right\nA1,a,R1\nA2,a,R1\nB,b,R2\nA1,a,R3\nA2,a,R3\n,y,Y\n'],
  [['--full'], 'key,left,key,right\na,A1,a,R1\na,A2,a,R1\nb,B,b,R2\na,A1,a,R3\na,A2,a,R3\n,,y,Y\nx,X,,\n'],
  [['--left'], 'key,left,right\nb,B,R2\na,A1,R1\na,A1,R3\na,A2,R1\na,A2,R3\nx,X,\n'],
  [['--semi'], 'key,left\nb,B\na,A1\na,A2\n'],
  [['--anti'], 'key,left\nx,X\n'],
  [['--cross'], 'key,left,key,right\nb,B,a,R1\nb,B,b,R2\nb,B,a,R3\nb,B,y,Y\na,A1,a,R1\na,A1,b,R2\na,A1,a,R3\na,A1,y,Y\na,A2,a,R1\na,A2,b,R2\na,A2,a,R3\na,A2,y,Y\nx,X,a,R1\nx,X,b,R2\nx,X,a,R3\nx,X,y,Y\n'],
] as [string[], string][]) test(`join ${flags.join(' ')} matches upstream traversal`, async () => {
  assert.deepEqual(await run(flags, left, right), { exitCode: 0, stdout: expected, stderr: '' });
});

for (const mode of [[], ['--right'], ['--full']]) {
  for (const nulls of [false, true]) test(`join ${mode} preserves null-key order with nulls=${nulls}`, async () => {
    const flags = [...mode, '--drop-key', 'none', ...(nulls ? ['--nulls'] : [])];
    let expected = 'key,left,key,right\n';
    if (nulls) expected += ',L1,,R1\n,L2,,R1\n';
    else if (mode.length) expected += ',,,R1\n';
    if (mode.length) expected += ',,y,Y\n';
    expected += 'a,A,a,R2\n';
    if (nulls) expected += ',L1,,R3\n,L2,,R3\n';
    else if (mode.length) expected += ',,,R3\n';
    if (mode.includes('--full')) expected += nulls ? 'x,X,,\n' : ',L1,,\n,L2,,\nx,X,,\n';
    assert.deepEqual(await run(flags, 'key,left\n,L1\na,A\n,L2\nx,X\n', 'key,right\n,R1\ny,Y\na,R2\n,R3\n'),
      { exitCode: 0, stdout: expected, stderr: '' });
  });

  test(`join ${mode} streams the right table within a small retained-byte limit`, async () => {
    const result = await run(mode, 'key,left\na,A\n', 'key,right\n' + 'a,R\n'.repeat(1000), { maxRetainedBytes: 8000 });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.split('\n').length, 1002);
    const exceeded = await run(mode, 'key,left\n' + 'a,A\n'.repeat(1000), 'key,right\na,R\n', { maxRetainedBytes: 8000 });
    assert.equal(exceeded.exitCode, 1);
    assert.match(exceeded.stderr, /maxRetainedBytes/);
  });

  test(`join ${mode} releases both inputs after a sink failure`, async () => {
    await assert.rejects(run(mode, left, right, {}, true), /sink failed/);
  });
}

test('headerless join retains the first data row on both sides', async () => {
  assert.deepEqual(await run(['-n'], 'b,B\na,A\n', 'a,R1\nb,R2\n'),
    { exitCode: 0, stdout: 'a,A,a,R1\nb,B,b,R2\n', stderr: '' });
});
