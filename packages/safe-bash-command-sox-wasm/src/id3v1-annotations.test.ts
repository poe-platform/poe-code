import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';
import reference from './id3v1-annotations.json' with { type: 'json' };

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded SoX 14.4.2 with the Ubuntu noble MP3 plugin, LC_ALL=C.
// ID3v1 trailers follow the same MPEG audio, including the populated control.
for (const fixture of reference.cases) {
  test(`ID3v1 reports omit absent fields and retain populated ones: ${fixture.name}`, async () => {
    const input = Buffer.concat([Buffer.from(reference.audio, 'base64'), Buffer.from(fixture.tag, 'hex')]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mp3', input);
      for (const command of [createSoxiCommand(), createSoxCommand()]) {
        for (const [flags, expected] of [[['-a'], fixture.annotations], [[], fixture.summary]] as const) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          let live = 0;
          const result = await command.execute({
            command: command.name,
            args: [...(command.name === 'sox' ? ['--i'] : []), ...flags, 'in.mp3'],
            fs, cwd: '/', env: { LC_ALL: 'C' }, signal: new AbortController().signal,
            stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
            exitCode: 0, stdout: expected, stderr: ''
          });
          assert.equal(live, 0);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mp3')), input);
    } finally { await fs.destroy(); }
  });
}
