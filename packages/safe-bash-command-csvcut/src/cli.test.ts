import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { nativeSource } from './test-filesystem.js';
import { csvcut, type CsvcutInvocation, type CsvcutCommandOptions } from './command.js';
import cases from './fixtures/cli-cases.json' with { type: 'json' };

// Recorded csvkit 2.2.0, Python 3.12, 80-column argparse help.
const help = readFileSync(new URL('./fixtures/cli-help.txt', import.meta.url), 'utf8');
const usage = help.slice(0, help.indexOf('\n\n') + 1);
const decoder = new TextDecoder();
async function invoke(args: readonly string[], input = 'a,b\nx,y\n', invocation?: CsvcutInvocation, configuration?: CsvcutCommandOptions, fs?: CommandContext['fs']) {
  const carrier = createCommandArguments(args);
  let stdout = '', stderr = '', acquired = 0;
  const context = {
    command: 'csvcut', args: carrier.args, argumentValues: carrier,
    cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { acquired++; yield new TextEncoder().encode(input); } },
    stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } },
    get fs() { return fs ?? assert.fail('these invocations must not open files'); },
  } as unknown as CommandContext;
  const { exitCode } = await csvcut(context, invocation, configuration);
  return { exitCode, stdout, stderr, acquired };
}
for (const row of cases) test(`recorded CLI: ${row.args.join(' ')}`, async () => {
  const actual = await invoke(row.args, row.input);
  assert.equal(actual.exitCode, row.exitCode);
  assert.equal(actual.stdout, row.stdout);
  assert.equal(actual.stderr, row.exitCode === 2 ? usage + 'csvcut: error: ' + row.stderr : row.stderr);
  if (row.exitCode === 2 || row.args.includes('--version')) assert.equal(actual.acquired, 0);
});

test('complete help and abbreviated exit actions precede deferred unknown arguments', async () => {
  for (const args of [['--hel'], ['--unknown', '--help'], ['--help', '--unknown']]) {
    assert.deepEqual(await invoke(args), { exitCode: 0, stdout: help, stderr: '', acquired: 0 });
  }
  assert.deepEqual(await invoke(['--vers', '-c']), { exitCode: 0, stdout: 'csvcut 2.2.0\n', stderr: '', acquired: 0 });
});

test('verbose CLI and SDK retain successful output and add runtime stack details on failure', async () => {
  for (const sdk of [false, true]) {
    const success = await invoke(sdk ? [] : ['-vc2'], undefined, sdk ? { verbose: true, include: '2' } : undefined);
    assert.deepEqual(success, { exitCode: 0, stdout: 'b\ny\n', stderr: '', acquired: 1 });
    const failure = await invoke(sdk ? [] : ['--verbose', '-nH'], undefined, sdk ? { verbose: true, names: true, headerless: true } : undefined);
    assert.equal(failure.exitCode, 1);
    assert.equal(failure.stdout, '');
    assert.equal(failure.acquired, 0);
    assert.match(failure.stderr, /RequiredHeaderError: You cannot use --no-header-row/);
    assert.match(failure.stderr, /\n\s+at /);
  }
});

test('diagnostic output and abbreviation matching keep resource limits', async () => {
  for (const args of [['--ver'], ['--verbose', '-nH'], ['--hel']]) {
    const result = await invoke(args, undefined, undefined, { limits: { outputBytes: 1 } });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(result.acquired, 0);
  }
  const result = await invoke(['--' + 'z'.repeat(100)], undefined, undefined, { limits: { work: 10 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.acquired, 0);
});

test('missing VFS files use the requested path in the file diagnostic', async () => {
  const fs = await nativeSource([], () => assert.fail('absent files cannot be opened'));
  assert.deepEqual(await invoke(['missing.csv'], '', undefined, undefined, fs), {
    exitCode: 1, stdout: '', acquired: 0,
    stderr: "FileNotFoundError: [Errno 2] No such file or directory: 'missing.csv'\n"
  });
});
