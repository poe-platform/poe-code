import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext, type CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded SoX 14.4.2: mono/192-frame and stereo/4096-frame Vorbis at 16 kHz.
// Both filename suffixes report exactly "vorbis\n", exit 0, and no diagnostic.
const mono = readFileSync(new URL('./fixtures/clip-0-1-192.ogg', import.meta.url));
const stereo = readFileSync(new URL('./fixtures/clip-0-2-4096.ogg', import.meta.url));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, context: Partial<CommandContext> = {}) {
  let stdout = '', stderr = '';
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {},
    stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...context });
  return { exitCode: result.exitCode, stdout, stderr };
}

test('soxi reports Vorbis for both suffixes and detects extensionless and piped Ogg', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const input of [mono, stereo]) {
      for (const file of ['clip.ogg', 'clip.vorbis', 'clip']) {
        await writeFuseFile(fs, '/' + file, input);
        assert.deepEqual(await run(createSoxiCommand(), ['-t', file], fs), {
          exitCode: 0, stdout: 'vorbis\n', stderr: ''
        });
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/' + file)), input);
      }
    }
    assert.deepEqual(await run(createSoxiCommand(), ['-t', '-'], fs, { stdin: toByteSource(mono) }), {
      exitCode: 0, stdout: 'vorbis\n', stderr: ''
    });
    for (const file of ['clip.ogg', 'clip.vorbis']) {
      assert.deepEqual(await run(createSoxCommand(), ['--i', '-t', file], fs), {
        exitCode: 0, stdout: 'vorbis\n', stderr: ''
      });
    }
  } finally { await fs.destroy(); }
});

test('Vorbis inspection preserves input and memory admission failures', async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error('Vorbis inspection budget exceeded');
  try {
    await writeFuseFile(fs, '/clip.ogg', mono);
    for (const context of [
      { memoryBudget: { reserve() { throw reason; } } },
      { inputBudget: { maxBytes: mono.length - 1, check(bytes: number) { if (bytes > mono.length - 1) throw reason; } } }
    ]) {
      await assert.rejects(run(createSoxiCommand(), ['-t', 'clip.ogg'], fs, context), error => error === reason);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/clip.ogg')), mono);
  } finally { await fs.destroy(); }
});

test('Vorbis support preserves FLAC detection and does not misidentify Ogg Opus', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/control.flac', readFileSync(new URL('./fixtures/control.flac', import.meta.url)));
    await writeFuseFile(fs, '/opus.ogg', readFileSync(new URL('./fixtures/opus.ogg', import.meta.url)));
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      const args = command.name === 'sox' ? ['--i', '-t'] : ['-t'];
      assert.deepEqual(await run(command, [...args, 'control.flac'], fs), {
        exitCode: 0, stdout: 'flac\n', stderr: ''
      });
      const opus = await run(command, [...args, 'opus.ogg'], fs);
      assert.equal(opus.exitCode, 1);
      assert.equal(opus.stdout, '');
      assert.ok(opus.stderr.includes('no handler for detected file type `opus\''), opus.stderr);
    }
  } finally { await fs.destroy(); }
});
