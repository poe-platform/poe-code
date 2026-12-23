import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext, CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';
import reference from './mp3-annotations.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// SoX 14.4.2 with the Ubuntu noble MP3 plugin, LC_ALL=C. Each recorded
// ID3v2.3/v2.4 tag precedes the same 48 kHz mono MPEG audio bytes.
async function run(command: CommandDefinition, fixture: typeof reference.cases[number], args: string[], overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.concat([Buffer.from(fixture.tag, 'hex'), Buffer.from(reference.audio, 'base64')]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/in.mp3', input);
    const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: { LC_ALL: 'C' },
      stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mp3')), input);
    return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

test('MP3 annotation inspection enforces UTF-8 output limits and releases its memory', async () => {
  const fixture = reference.cases.find(item => item.name === '4/mixed')!;
  const maxOutputBytes = Buffer.byteLength(fixture.annotations);
  let live = 0;
  const memoryBudget = { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } };
  assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes } }), fixture, ['-a', 'in.mp3'], { memoryBudget }), {
    exitCode: 0, stdout: fixture.annotations, stderr: ''
  });
  assert.equal(live, 0);
  assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes: maxOutputBytes - 1 } }), fixture, ['-a', 'in.mp3'], { memoryBudget }), {
    exitCode: 1, stdout: '', stderr: 'soxi: Media output limit exceeded\n'
  });
  assert.equal(live, 0);
});

test('MP3 annotations preserve cancellation and input admission failures', async () => {
  const fixture = reference.cases.find(item => item.name === '4/mixed')!;
  const reason = new Error('MP3 inspection stopped');
  const controller = new AbortController();
  controller.abort(reason);
  for (const overrides of [
    { signal: controller.signal },
    { inputBudget: { maxBytes: 1, check() { throw reason; } } }
  ]) {
    await assert.rejects(run(createSoxiCommand(), fixture, ['-a', 'in.mp3'], overrides), error => error === reason);
  }
});

for (const fixture of reference.cases) {
  test(`soxi displays only native MP3 annotation fields: ${fixture.name}`, async () => {
    assert.deepEqual(await run(createSoxiCommand(), fixture, ['-a', 'in.mp3']), {
      exitCode: 0, stdout: fixture.annotations, stderr: ''
    });
    assert.deepEqual(await run(createSoxiCommand(), fixture, ['in.mp3']), {
      exitCode: 0, stdout: fixture.summary, stderr: ''
    });
  });
}

for (const name of ['4/TCOM', '4/mixed']) {
  test(`sox --i shares MP3 annotation filtering: ${name}`, async () => {
    const fixture = reference.cases.find(item => item.name === name)!;
    assert.deepEqual(await run(createSoxCommand(), fixture, ['--i', '-a', 'in.mp3']), {
      exitCode: 0, stdout: fixture.annotations, stderr: ''
    });
    assert.deepEqual(await run(createSoxCommand(), fixture, ['--i', 'in.mp3']), {
      exitCode: 0, stdout: fixture.summary, stderr: ''
    });
  });
}
