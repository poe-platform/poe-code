import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

// Recorded with SoX 14.4.2: the last inspection selector wins, and the
// ignored-total warning has no newline and is emitted even at verbosity zero.
const warning = 'soxi: ignoring -T; n/a with other given option';
const cases: [string[], string, string][] = [
  ...['t', 'r', 'c', 's', 'd', 'D', 'b', 'B', 'p', 'e', 'a', 'T', 'V0', 'V1', 'V2', 'V', '-']
    .map(flag => [[`-${flag}`], '', ''] as [string[], string, string]),
  [['-Ts'], '0.000000\n', ''],
  [['-TD'], '0.000000\n', ''],
  [['-Td'], '00:00:00.00\n', ''],
  [['-Tr'], '', warning],
  [['-V0', '-Tc'], '', warning],
  [['-T', '-r', '-s'], '0.000000\n', ''],
  [['-T', '-s', '-r'], '', warning],
  [['-V0', '-r', '--'], '', ''],
  [['-rc', '-V+2'], '', '']
];

async function run(args: string[], command = createSoxiCommand(), overrides: Partial<CommandContext> = {}) {
  let stdout = '', stderr = '';
  const context = {
    command: command.name, args, cwd: '/', env: {}, signal: new AbortController().signal,
    get fs(): never { throw new Error('Empty inspection must not access files'); },
    get stdin(): never { throw new Error('Empty inspection must not open stdin'); },
    get memoryBudget(): never { throw new Error('Empty inspection must not allocate audio buffers'); },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides
  } satisfies CommandContext;
  return { ...await command.execute(context), stdout, stderr };
}

for (const [args, stdout, stderr] of cases) {
  test(`empty soxi inspection: ${args.join(' ')}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr });
  });
}

for (const alias of ['--i', '--info']) {
  test(`${alias} shares empty inspection handling`, async () => {
    assert.deepEqual(await run([alias, '-a'], createSoxCommand()), { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(await run([alias, '-Td'], createSoxCommand()), { exitCode: 0, stdout: '00:00:00.00\n', stderr: '' });
  });
}

test('empty totals retain output admission', async () => {
  assert.deepEqual(await run(['-Ts'], createSoxiCommand({ limits: { maxOutputBytes: 8 } })), {
    exitCode: 1, stdout: '', stderr: 'soxi: Media output limit exceeded\n'
  });
  assert.deepEqual(await run(['-Ts'], createSoxiCommand({ limits: { maxOutputBytes: 9 } })), {
    exitCode: 0, stdout: '0.000000\n', stderr: ''
  });
  assert.deepEqual(await run(['-V0', '-Tr'], createSoxiCommand({ limits: { maxOutputBytes: warning.length - 1 } })), {
    exitCode: 1, stdout: '', stderr: 'soxi: Media output limit exceeded\n'
  });
});

test('empty inspection preserves cancellation and caller failures', async () => {
  const failure = new Error('Caller refused inspection');
  const command = createSoxiCommand();
  const cases: [string[], Partial<CommandContext>][] = [
    [['-Ts'], { signal: AbortSignal.abort(failure) }],
    [['-Ts'], { checkBudget() { throw failure; } }],
    [['-Ts'], { stdout: { async write() { throw failure; } } }],
    [['-Tr'], { stderr: { async write() { throw failure; } } }]
  ];
  for (const [args, overrides] of cases) {
    await assert.rejects(() => run(args, command, overrides), error => error === failure);
  }
});

test('bare usage, invalid options and file operands retain upstream handling', async () => {
  await preloadSoxWasm(new URL('../dist/runtime/', import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    const context = { fs, stdin: (async function* () {})(), memoryBudget: { reserve() { return () => {}; } } };
    const usage = await run([]);
    assert.equal(usage.exitCode, 0);
    assert.ok(usage.stdout.startsWith('Usage: soxi'));
    for (const args of [['-z'], ['-Vx'], ['-V-1'], ['-r', 'missing.wav'], ['--', '-r']]) {
      const result = await run(args, createSoxiCommand(), context);
      assert.equal(result.exitCode, 1, args.join(' '));
      assert.notEqual(result.stderr, '', args.join(' '));
    }
    assert.deepEqual(await run(['-V0', 'missing.wav'], createSoxiCommand(), context), { exitCode: 1, stdout: '', stderr: '' });
  } finally { await fs.destroy(); }
});
