import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';
import reference from './mp3-title-spaces.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

for (const fixture of reference.cases) {
  test(`preserves recorded MP3 title whitespace: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mp3', Buffer.concat([
        Buffer.from(fixture.tag, 'hex'), Buffer.from(reference.audio, 'base64')
      ]));
      for (const command of [createSoxiCommand(), createSoxCommand()]) {
        for (const [flag, expected] of Object.entries(fixture.outputs)) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          let live = 0;
          const result = await command.execute({
            command: command.name,
            args: [...(command.name === 'sox' ? ['--i'] : []), ...(flag ? [flag] : []), 'in.mp3'],
            fs, cwd: '/', env: { LC_ALL: 'C' }, signal: AbortSignal.timeout(5000),
            stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(),
            stderr: Buffer.concat(stderr).toString() }, { exitCode: 0, stdout: expected, stderr: '' });
          assert.equal(live, 0);
        }
      }
    } finally { await fs.destroy(); }
  });
}
