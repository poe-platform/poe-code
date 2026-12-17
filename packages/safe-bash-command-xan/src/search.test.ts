import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createXanCommand } from './index.js';

// Recorded contract: medialab/xan 807eac7, docs/cmd/search.md.
async function run(args: string[], input: string | Uint8Array, files: Record<string, string> = {}, limits = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const values = createCommandArguments(['search', ...args]);
  let stdout = '', stderr = '';
  const result = await createXanCommand({ limits }).execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}
const csv = 'name,note\nAlice,banana\nBob,\nCarol,bandana\n';
for (const [args, expected] of [
  [['-s', 'name', 'Ali'], 'name,note\nAlice,banana\n'],
  [['-es', 'name', 'Ali'], 'name,note\n'],
  [['-ris', 'name', '^a.*e$'], 'name,note\nAlice,banana\n'],
  [['-Es', 'note'], 'name,note\nBob,\n'],
  [['-Ns', 'note'], 'name,note\nAlice,banana\nCarol,bandana\n'],
  [['-s', 'name', 'Alice', '-P', 'Bob', '-P', 'Carol'], csv],
  [['-s', 'name', '-L', '1', 'Alic'], 'name,note\nAlice,banana\n'],
  [['-s', 'name', '-D', '1', 'Ailce'], 'name,note\nAlice,banana\n'],
  [['-s', 'note', 'ana', '-c', 'matches', '-k'], 'name,note,matches\nAlice,banana,1\nBob,,0\nCarol,bandana,1\n'],
  [['-s', 'note', 'ana', '-c', 'matches', '--overlapping'], 'name,note,matches\nAlice,banana,2\nCarol,bandana,1\n'],
  [['-s', 'note', 'ana', '-f', 'found'], 'name,note,found\nAlice,banana,true\nBob,,false\nCarol,bandana,true\n'],
  [['-s', 'note', 'ana', '-R', 'X', '-k'], 'name,note\nAlice,bXna\nBob,\nCarol,bandX\n'],
  [['-s', 'note', 'ana', '-H', '--highlight-tag', 'mark'], 'name,note\nAlice,b<mark>ana</mark>na\nCarol,band<mark>ana</mark>\n'],
  [['-rs', 'name', '(?P<first>A)(lice)', '-R', '${first}-$2-$$'], 'name,note\nA-lice-$,banana\n'],
  [['-s', 'name', 'Bob', '-B', '1', '-A', '1'], csv],
  [['-s', 'name', 'Bob', '-B', '1', '-A', '1', '-l', '1'], 'name,note\nAlice,banana\nBob,\n'],
] as [string[], string][]) test(`search ${args.join(' ')}`, async () => {
  const { fs: ignoredFs, ...actual } = await run(args, csv);
  assert.deepEqual(actual, { exitCode: 0, stdout: expected, stderr: '' });
});

test('pattern text, CSV, stdin and verbose regex files', async () => {
  const files = { '/patterns.txt': 'Alice\r\nCarol\n', '/patterns.csv': 'query,replacement,label\nAlice,A,person\nCarol,C,person\n', '/verbose.txt': '^ A # first letter\n .* e $' };
  for (const args of [['--patterns', '/patterns.txt'], ['--patterns', '/patterns.csv', '--pattern-column', 'query'], ['-rx', '/verbose.txt']]) {
    const result = await run([...args, '-s', 'name'], csv, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, args.includes('-rx') ? 'name,note\nAlice,banana\n' : 'name,note\nAlice,banana\nCarol,bandana\n');
  }
  const stdin = await run(['--patterns', '-', '/data.csv'], 'Alice\n', { '/data.csv': csv });
  assert.equal(stdin.stdout, 'name,note\nAlice,banana\n');
  const replace = await run(['-e', '--patterns', '/patterns.csv', '--pattern-column', 'query', '--replacement-column', 'replacement', '-k'], csv, files);
  assert.equal(replace.stdout, 'name,note\nA,banana\nBob,\nC,bandana\n');
  const breakdown = await run(['--patterns', '/patterns.csv', '--pattern-column', 'query', '--name-column', 'label', '-bk'], csv, files);
  assert.equal(breakdown.stdout, 'name,note,person\nAlice,banana,1\nBob,,0\nCarol,bandana,1\n');
  const unique = await run(['--patterns', '/patterns.txt', '-U', 'matches', '--sep', '|', '-k'], csv, files);
  assert.equal(unique.stdout, 'name,note,matches\nAlice,banana,Alice\nBob,,\nCarol,bandana,Carol\n');
});

test('URL prefixes respect host and path boundaries', async () => {
  const result = await run(['-u', 'example.com/news'], 'url\nhttps://www.example.com/news/item\nhttp://blog.example.com/news\nhttps://example.com/newspaper\nhttps://notexample.com/news\n');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'url\nhttps://www.example.com/news/item\nhttp://blog.example.com/news\n', '']);
});

test('context windows merge and no-header selection preserves the first row', async () => {
  assert.equal((await run(['-r', '^hit', '-B', '1', '-A', '1'], 'v\na\nhit1\nb\nhit2\nc\nd\n')).stdout, 'v\na\nhit1\nb\nhit2\nc\n');
  assert.equal((await run(['-n', '-s', '1', '-E'], 'a,\nb,x\n')).stdout, 'a,\n');
});

test('invalid modes fail before truncating output', async () => {
  for (const args of [['-r', '['], ['-re', 'a'], ['-L', '6', 'a'], ['a', '-c', 'n', '-v'], ['a', '-c', 'n', '-B', '1'], ['--patterns', '-']]) {
    const result = await run([...args, '-o', '/out.csv'], csv, { '/out.csv': 'keep\n' });
    assert.equal(result.exitCode, 1, args.join(' '));
    assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, '/out.csv')), 'keep\n');
  }
});

test('search processing and retained context obey caller budgets', async () => {
  for (const [args, limits] of [
    [['-r', '(a+)+b'], { maxWork: 5000 }],
    [['-L', '2', 'b'.repeat(200)], { maxWork: 5000 }],
    [['z', '-B', '4'], { maxLastRows: 2 }],
    [['--patterns', '/patterns.txt'], { maxInputBytes: 20 }],
  ] as [string[], Record<string, number>][]) {
    const result = await run(args, 'v\n' + 'a'.repeat(200) + '\n', { '/patterns.txt': 'a'.repeat(30) }, limits);
    assert.equal(result.exitCode, 1, args.join(' '));
    assert.ok(result.stderr === '' || result.stderr.includes('limit exceeded'), result.stderr);
  }
});

test('Unicode case folding keeps byte offsets through replacements and highlights', async () => {
  for (const args of [['-i', 'É', '-R', 'x'], ['-ri', 'é', '-R', 'x']]) {
    const result = await run(args, 'v\nÉté\n');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'v\nxtx\n', '']);
  }
  const literal = await run(['-i', 'a.b'], 'v\nA.B\naxb\n');
  assert.equal(literal.stdout, 'v\nA.B\n');
  const marked = await run(['-H', 'a', '--highlight-tag', 'é'], 'v\na\n');
  assert.equal(marked.stdout, 'v\n<é>a</é>\n');
});

test('regex syntax errors and pattern/output aliases preserve files', async () => {
  for (const args of [['-r', '['], ['-r', '(a)\\1']]) {
    const result = await run([...args, '/data.csv', '-o', '/result.csv'], '', { '/data.csv': csv, '/result.csv': 'keep\n' });
    assert.equal(result.exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, '/result.csv')), 'keep\n');
    assert.notEqual(result.stderr, '');
  }
  const result = await run(['--patterns', '/queries.txt', '/data.csv', '-o', '/queries.txt'], '', { '/data.csv': csv, '/queries.txt': 'Alice\n' });
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, '/queries.txt')), 'Alice\n');
});

test('empty regex matches advance without repeating adjacent matches', async () => {
  const result = await run(['-r', 'a*', '-c', 'n', '-k'], 'v\na\nb\n""\n');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'v,n\na,1\nb,2\n,1\n', '']);
});

test('multi-query regex overlaps and fuzzy counts include each matching query', async () => {
  const files = { '/queries.txt': 'ana\nna\n' };
  const regex = await run(['-r', '--patterns', '/queries.txt', '-c', 'n', '--overlapping'], 'v\nbanana\n', files);
  assert.equal(regex.stdout, 'v,n\nbanana,4\n');
  const fuzzy = await run(['-L', '1', 'cat', '-P', 'cut', '-c', 'n'], 'v\ncat\n');
  assert.equal(fuzzy.stdout, 'v,n\ncat,2\n');
  const compatibility = await run(['ignored', '--patterns', '/queries.txt', '/data.csv'], '', { ...files, '/data.csv': 'v\nbanana\nfoo\n' });
  assert.equal(compatibility.stdout, 'v\nbanana\n');
});

test('literal and regex searches preserve malformed bytes outside matches', async () => {
  const input = new Uint8Array([118, 10, 255, 97, 97, 10]);
  for (const args of [['aa'], ['-r', 'a+'], ['-ri', 'A+'], ['aa', '-R', 'b']]) {
    const result = await run(args, input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, args.includes('-R') ? 'v\n\ufffdb\n' : 'v\n\ufffdaa\n');
  }
});

test('output limits apply to expanded replacements and counts keep aligned rows', async () => {
  const result = await run(['a', '-R', 'x'.repeat(50)], 'v\naaaa\n', {}, { maxOutputBytes: 80 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, 'v\n');
  const malformed = await run(['-E', '-c', 'n', '-k'], 'a,b\nx\n');
  assert.equal(malformed.exitCode, 1);
  assert.match(malformed.stderr, /inconsistent field count/);
});

test('unique-match reports leave unmatched rows empty and reject zero match limits', async () => {
  const result = await run(['a', '-U', 'matches', '-k'], 'v\na\nb\n');
  assert.equal(result.stdout, 'v,matches\na,"[""a""]"\nb,\n');
  const zero = await run(['a', '-l', '0'], 'v\na\n');
  assert.equal(zero.exitCode, 1);
  assert.equal(zero.stdout, '');
});
