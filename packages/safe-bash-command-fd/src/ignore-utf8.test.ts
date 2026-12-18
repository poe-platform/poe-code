import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

const encoder = new TextEncoder();
const replacement = new Uint8Array([0xef, 0xbf, 0xbd]);
const character = new TextDecoder('utf-8', { fatal: true }).decode(replacement);

for (const chunkSize of [1, Infinity]) {
  for (const ending of ['\n', '', '\nplain.txt']) {
    test(`ignore rules preserve valid U+FFFD and skip malformed lines (${chunkSize}, ${JSON.stringify(ending)})`, async t => {
      const core = createMemoryFuseFileSystem();
      t.after(() => core.destroy());
      await mkdirFusePath(core, '/work');
      for (const name of [`${character}.txt`, `keep-${character}.txt`, `bad-${character}.txt`, 'skip.txt', 'plain.txt']) {
        await writeFuseFile(core, '/work/' + name, new Uint8Array());
      }
      await writeFuseFile(core, '/work/.ignore', new Uint8Array([
        ...replacement, ...encoder.encode('.txt\n'),
        ...encoder.encode('keep-'), ...replacement, ...encoder.encode('.txt\n'),
        ...encoder.encode('bad-'), 0xff, ...encoder.encode('.txt\n'),
        ...encoder.encode('!keep-'), ...replacement, ...encoder.encode('.txt\n'),
        ...encoder.encode('plain.txt'), 0xe2, 0x82, 10,
        ...encoder.encode('skip.txt' + ending),
        ...(ending === '\nplain.txt' ? [0xe2, 0x82] : []),
      ]));
      const fs = { ...core, async read(...args: Parameters<typeof core.read>) {
        args[3] = Math.min(args[3], chunkSize);
        return core.read(...args);
      } };
      let stdout = '', stderr = '';
      const result = await createFdCommand().execute({
        command: 'fd', args: ['--no-ignore-parent', '--no-ignore-vcs'], cwd: '/work', env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: `bad-${character}.txt\nkeep-${character}.txt\nplain.txt\n`, stderr: '',
      });
    });
  }
}
