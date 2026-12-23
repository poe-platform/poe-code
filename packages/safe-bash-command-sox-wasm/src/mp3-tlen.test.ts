import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';
import reference from './mp3-tlen.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let reserved = 0;
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {},
    stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  assert.equal(reserved, 0);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Recorded SoX 14.4.2 output, including the untagged 2040 ms scan duration.
for (const fixture of reference.cases) {
  test(`SoXi honors ${fixture.name} in metadata and totals`, async () => {
    const fs = createMemoryFuseFileSystem();
    const audio = Buffer.from(reference.audio, 'base64');
    const input = Buffer.concat([Buffer.from(fixture.id3, 'hex'), audio]);
    try {
      await writeFuseFile(fs, '/in.mp3', input);
      await writeFuseFile(fs, '/plain.mp3', audio);
      for (const command of [createSoxiCommand(), createSoxCommand()]) {
        const prefix = command.name === 'sox' ? ['--i'] : [];
        for (const [flag, stdout] of Object.entries(fixture.outputs)) {
          assert.deepEqual(await run(command, [...prefix, ...(flag ? [flag] : []), 'in.mp3'], fs), {
            exitCode: 0, stdout: Buffer.from(stdout), stderr: ''
          });
        }
        const milliseconds = Number(fixture.name.split('/').at(-1));
        for (const [flag, expected] of [
          ['-s', ((2040 + milliseconds) * 48).toFixed(6)],
          ['-D', ((2040 + milliseconds) / 1000).toFixed(6)]
        ]) {
          assert.deepEqual(await run(command, [...prefix, '-T', flag!, 'plain.mp3', 'in.mp3'], fs), {
            exitCode: 0, stdout: Buffer.from(expected + '\n'), stderr: ''
          });
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mp3')), input);
    } finally { await fs.destroy(); }
  });
}

test('TLEN changes metadata without truncating decoded MP3 samples', async () => {
  const fs = createMemoryFuseFileSystem();
  const audio = Buffer.from(reference.audio, 'base64');
  try {
    await writeFuseFile(fs, '/plain.mp3', audio);
    await writeFuseFile(fs, '/in.mp3', Buffer.concat([Buffer.from(reference.cases[0]!.id3, 'hex'), audio]));
    const plain = await run(createSoxCommand(), ['-D', 'plain.mp3', '-t', 's16', '-'], fs);
    const tagged = await run(createSoxCommand(), ['-D', 'in.mp3', '-t', 's16', '-'], fs);
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.ok(plain.stdout.length > 96000 * 2);
    assert.equal(tagged.exitCode, plain.exitCode, tagged.stderr);
    assert.equal(tagged.stderr, plain.stderr);
    assert.equal(tagged.stdout.length, plain.stdout.length);
    assert.ok(tagged.stdout.equals(plain.stdout), 'TLEN must not change decoded PCM');
  } finally { await fs.destroy(); }
});

for (const value of ['0000', 'nope']) {
  test(`SoXi falls back to the MP3 scan for TLEN=${value}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const header = Buffer.from(reference.cases[0]!.id3, 'hex');
    header.write(value, header.length - 4, 'ascii');
    try {
      await writeFuseFile(fs, '/in.mp3', Buffer.concat([header, Buffer.from(reference.audio, 'base64')]));
      for (const [flag, stdout] of Object.entries(reference.cases[1]!.outputs)) {
        assert.deepEqual(await run(createSoxiCommand(), [...(flag ? [flag] : []), 'in.mp3'], fs), {
          exitCode: 0, stdout: Buffer.from(stdout), stderr: ''
        });
      }
    } finally { await fs.destroy(); }
  });
}

test('MP3 tag inspection releases memory and preserves cancellation during input reads', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('MP3 tag inspection cancelled');
  let reserved = 0;
  try {
    await writeFuseFile(fs, '/in.mp3', Buffer.concat([
      Buffer.from(reference.cases[0]!.id3, 'hex'), Buffer.from(reference.audio, 'base64')
    ]));
    await assert.rejects(async () => createSoxiCommand().execute({
      command: 'soxi', args: ['-s', 'in.mp3'], fs, cwd: '/', env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write() {} },
      inputBudget: { maxBytes: 32768, check() { controller.abort(reason); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
