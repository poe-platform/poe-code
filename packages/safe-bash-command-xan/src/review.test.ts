import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments, toByteSource, type FuseFileSystem } from 'safe-bash-contracts';
import { createXanCommand, type XanLimits } from './index.js';
import { evalSyncXan } from './sync.js';

async function run(args: string[], input: string | Uint8Array, right = '', limits: Partial<XanLimits> = {}) {
  const values = createCommandArguments(args);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/right.csv', new TextEncoder().encode(right));
  const chunks: Uint8Array[] = [];
  let stderr = '';
  const result = await createXanCommand({ limits }).execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return { ...result, bytes, stdout: new TextDecoder().decode(bytes), stderr };
}

for (const flag of ['-L', '--last']) test(`slice ${flag} reads the last rows from a file under default limits`, async () => {
  const result = await run(['slice', flag, '2', '/right.csv'], '', 'id,val\n1,a\n2,b\n3,c\n4,d\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'id,val\n3,c\n4,d\n');
});

test('search combines selected columns, case folding, inversion and exact matching', async () => {
  const input = 'a,b\nALPHA,alpha\nalpha,beta\nbeta,beta\n';
  const result = await run(['search', '-i', '--every-column', '-e', 'alpha'], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'a,b\nALPHA,alpha\n');
  assert.equal((await run(['search', '-i', '-v', 'alpha'], input)).stdout, 'a,b\nbeta,beta\n');
});

test('rename parses quoted replacement cells and retains headerless input as data', async () => {
  const result = await run(['rename', '-n', '"first,name",second'], 'a,b\nc,d\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '"first,name",second\na,b\nc,d\n');
});

test('reverse and frequency preserve distinct invalid UTF-8 cell bytes', async () => {
  const input = Uint8Array.of(120, 10, 255, 10, 254, 10);
  const reversed = await run(['reverse'], input);
  assert.equal(reversed.exitCode, 0, reversed.stderr);
  assert.deepEqual(reversed.bytes, Uint8Array.of(120, 10, 254, 10, 255, 10));
  const frequencies = await run(['freq'], input);
  assert.equal(frequencies.exitCode, 0, frequencies.stderr);
  assert.deepEqual(frequencies.bytes, new Uint8Array([
    ...new TextEncoder().encode('field,value,count\nx,'), 254,
    ...new TextEncoder().encode(',1\nx,'), 255, ...new TextEncoder().encode(',1\n'),
  ]));
});

test('join separates composite key boundaries and keeps all duplicate matches', async () => {
  const result = await run(['join', '--drop-key', 'none', 'a,b', '-', 'a,b', '/right.csv'],
    'a,b,v\nab,c,left1\na,bc,left2\n', 'a,b,w\na,bc,right2\nab,c,right1\nab,c,right3\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'a,b,v,a,b,w\nab,c,left1,ab,c,right1\nab,c,left1,ab,c,right3\na,bc,left2,a,bc,right2\n');
});

test('full join emits unmatched rows on both sides, with empty cells for absent records', async () => {
  const result = await run(['join', '--full', '--drop-key', 'none', 'id', '-', 'id', '/right.csv'],
    'id,v\na,left\nx,orphan\n', 'id,w\na,right\ny,orphan\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'id,v,id,w\na,left,a,right\nx,orphan,,\n,,y,orphan\n');
});

test('join rejects incompatible widths and explicit resource exhaustion', async () => {
  assert.equal((await run(['join', 'id', '-', 'id', '/right.csv'], 'id,v\na,left\n', 'id,w\na\n')).exitCode, 1);
  assert.equal((await run(['join', 'id', '-', 'id', '/right.csv'], 'id,v\na,left\n', 'id,w\na,right\n', { maxWork: 100 })).exitCode, 1);
});

test('search closes a suspended input when its limit is reached', async () => {
  const values = createCommandArguments(['search', '-l', '1', 'a', '/input.csv']);
  let closed = false;
  let reads = 0;
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/input.csv', new TextEncoder().encode('name\na\nb\n'));
  const core = memory;
  const fs: FuseFileSystem = { ...core,
    async read() { return new TextEncoder().encode(reads++ === 0 ? 'name\na\n' : 'b\n'); },
    async release(...args) { closed = true; await core.release(...args); },
  };
  const result = await createXanCommand().execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(reads, 1);
  assert.equal(closed, true);
});

test('transform propagates sink failure and closes suspended input', async () => {
  const values = createCommandArguments(['search', 'a', '/input.csv']);
  const failure = new Error('sink failure');
  let closed = false;
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/input.csv', new TextEncoder().encode('name\na\n'));
  const core = memory;
  const fs: FuseFileSystem = { ...core,
    async release(...args) { closed = true; await core.release(...args); },
  };
  await assert.rejects(async () => createXanCommand().execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() { throw failure; } }, stderr: { async write() {} },
  }), error => error === failure);
  assert.equal(closed, true);
});

test('numeric sort validates even a single data row', async () => {
  const result = await run(['sort', '-N'], 'value\ninvalid\n');
  assert.equal(result.exitCode, 1);
});

test('stats reports upstream mixed types in precedence order and zero sums for nonnumeric fields', async () => {
  const mixed = await run(['stats'], 'value\n2\n2.5\nword\n""\n');
  assert.equal(mixed.exitCode, 0, mixed.stderr);
  assert.deepEqual(mixed.stdout.trimEnd().split('\n')[1]!.split(',').slice(0, 6),
    ['value', '3', '1', 'mixed', 'string|float|int|empty', '4.5']);
  const empty = await run(['stats'], 'value\n""\n');
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.deepEqual(empty.stdout.trimEnd().split('\n')[1]!.split(',').slice(0, 6),
    ['value', '0', '1', 'empty', 'empty', '0']);
  const text = await run(['stats'], 'value\nword\n');
  assert.equal(text.exitCode, 0, text.stderr);
  assert.equal(text.stdout.trimEnd().split('\n')[1]!.split(',')[5], '0');
});

// Documented Moonblade cases from medialab/xan 807eac7, docs/moonblade/{cheatsheet,functions}.md.
for (const [args, input, output] of [
  [['filter', 'score > 2 and score < ceiling'], 'name,score,ceiling\na,3,4\nb,5,4\nc,1,4\n', 'name,score,ceiling\na,3,4\n'],
  [['filter', 'lower(name) eq "alice"'], 'name\nALICE\nbob\n', 'name\nALICE\n'],
  [['filter', 'abs(score) >= 2'], 'score\n-3\n1\n', 'score\n-3\n'],
  [['select', '-e', 'score > ceiling as over, abs(score) as magnitude'], 'score,ceiling\n-3,2\n4,2\n', 'over,magnitude\nfalse,3\ntrue,4\n'],
  [['filter', 'name in ["alice", "carol"]'], 'name\nalice\nbob\ncarol\n', 'name\nalice\ncarol\n'],
  [['select', '-e', 'split(mime, "/")[0] as kind, year(date(day)) as year'], 'mime,day\ntext/plain,2024-02-29\n', 'kind,year\ntext,2024\n'],
  [['select', '-e', 'col("name") as name'], 'name\na\n', 'name\na\n'],
  [['filter', '-n', 'col(0) > col(-1)'], '3,2\n1,2\n', '3,2\n'],
  [['slice', '-S', 'score >= 2 and name ne "skip"'], 'name,score\nskip,2\nkeep,3\nlast,1\n', 'name,score\nkeep,3\nlast,1\n'],
  [['map', 'abs(score) > 2', 'large'], 'score\n-3\n1\n', 'score,large\n-3,true\n1,false\n'],
  [['filter', 'score > 2'], 'score\n3\n1\n', 'score\n3\n'],
  [['select', '-e', 'upper(name) as name, score * 2 + 1 as score'], 'name,score\na,3\n', 'name,score\nA,7\n'],
] as const) test(`Moonblade ${args.join(' ')}`, async () => {
  const result = await run([...args], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, output);
});

for (const [expression, output] of [
  ['score == 2', 'name,score\na,02\n'],
  ['score eq "2"', 'name,score\n'],
  ['false and 1 / 0', 'name,score\n'],
  ['true or 1 / 0', 'name,score\na,02\n'],
  ['!false && (score == 2 || false)', 'name,score\na,02\n'],
  ['col("name") eq "a"', 'name,score\na,02\n'],
  ['name not in ["b", "c"]', 'name,score\na,02\n'],
  ['date("2024-02-29") < date("2024-03-01")', 'name,score\na,02\n'],
] as const) test(`Moonblade semantics: ${expression}`, async () => {
  const result = await run(['filter', expression], 'name,score\na,02\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, output);
});

for (const expression of ['abs()', 'abs(1, 2)', 'col(9)', 'col(0.5)', 'date("2023-02-29")', 'name == "a"', 'shell("echo unsafe")', 'read("/right.csv")', 'true, false']) {
  test(`Moonblade rejects invalid or unsupported expression: ${expression}`, async () => {
    const result = await run(['filter', expression], 'name\na\n');
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /xan filter:/);
  });
}

test('Moonblade enforces parsing and evaluation budgets', async () => {
  for (const limits of [{ maxSelectorDepth: 1 }, { maxSelectorNodes: 2 }, { maxRetainedBytes: 900 }, { maxWork: 100 }]) {
    const result = await run(['filter', 'contains(split(name, "/"), "a") and abs(score) > 0'], 'name,score\na/b/c,2\n', '', limits);
    assert.equal(result.exitCode, 1);
    if (result.stderr) assert.match(result.stderr, /limit exceeded/);
  }
  const result = await run(['select', '-e', 'len(split(name, "/")) as count'], 'name\n' + 'a/'.repeat(200) + '\n', '', { maxRetainedBytes: 10000 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxRetainedBytes/);
});

test('slice conditions defer from the synchronous shortcut to the shared parser', () => {
  for (const expression of ['score == "2"', 'score > 2', 'score > 2 and score < 9']) {
    assert.equal(evalSyncXan(new TextEncoder().encode('score\n02\n3\n'), ['slice', '-S', expression]), undefined);
  }
});
