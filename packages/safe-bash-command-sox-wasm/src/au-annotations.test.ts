import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';
import reference from './au-annotations.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded SoX 14.4.2 under LC_ALL=C. Both AU inputs contain 800 silent PCM16
// mono samples at 8000 Hz, following these headers and NUL-padded annotations.
async function run(command: CommandDefinition, args: string[], header: string) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.concat([Buffer.from(header, 'hex'), Buffer.alloc(1600)]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/clip.au', input);
    const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: { LC_ALL: 'C' },
      stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/clip.au')), input);
    return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

for (const { input, args, ...expected } of reference.cases) {
  test(`soxi preserves ${input} AU annotations in ${args.join(' ')} reports`, async () => {
    assert.deepEqual(await run(createSoxiCommand(), args, reference.headers[input as keyof typeof reference.headers]), expected);
  });
}

for (const create of [createSoxiCommand, createSoxCommand]) {
  test(`${create().name} admits the complete ten-byte UTF-8 annotation and rejects nine bytes without output`, async () => {
    const prefix = create().name === 'sox' ? ['--i'] : [];
    const args = [...prefix, '-a', 'clip.au'];
    const success = await run(create({ limits: { maxOutputBytes: 10 } }), args, reference.headers.utf8);
    assert.deepEqual(success, { exitCode: 0, stdout: 'Café 星\n', stderr: '' });
    assert.equal(Buffer.from(success.stdout).toString('hex'), '436166c3a920e6989f0a');
    assert.deepEqual(await run(create({ limits: { maxOutputBytes: 9 } }), args, reference.headers.utf8), {
      exitCode: 1, stdout: '', stderr: `${create().name}: Media output limit exceeded\n`
    });
  });
}

test('sox --i shares the UTF-8 full report', async () => {
  const { input, args, ...expected } = reference.cases.find(item => item.input === 'utf8' && item.args.length === 1)!;
  assert.deepEqual(await run(createSoxCommand(), ['--i', ...args], reference.headers[input as keyof typeof reference.headers]), expected);
});

test('soxi keeps an admitted report when the next annotation exceeds the output limit', async () => {
  assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes: 10 } }),
    ['-a', 'clip.au', 'clip.au'], reference.headers.utf8), {
    exitCode: 1, stdout: 'Café 星\n', stderr: 'soxi: Media output limit exceeded\n'
  });
});

test('soxi admits a complete UTF-8 full report at its byte limit', async () => {
  const { args, stdout } = reference.cases.find(item => item.input === 'utf8' && item.args.length === 1)!;
  const maxOutputBytes = Buffer.byteLength(stdout);
  assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes } }), args, reference.headers.utf8), {
    exitCode: 0, stdout, stderr: ''
  });
  assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes: maxOutputBytes - 1 } }), args, reference.headers.utf8), {
    exitCode: 1, stdout: '', stderr: 'soxi: Media output limit exceeded\n'
  });
});
