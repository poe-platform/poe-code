import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from '../../src/contracts/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { encodeWav } from '../../src/audio-ast.js';
import { createSoxCommand } from '../../src/commands/sox/index.js';
import { createSoxiCommand } from '../../src/commands/soxi/index.js';

for (const command of [createSoxCommand(), createSoxiCommand()]) test(`${command.name} metadata uses the bundled owner execution budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  const audio = encodeWav({ sampleRate: 8000, channels: [new Float64Array(64)] });
  const reason = new Error('owner refused metadata');
  try {
    await writeFuseFile(fs, '/in.wav', audio);
    for (const [flags, expected] of [
      [['-s', 'in.wav'], '64\n'],
      [['-s', 'in.wav', 'in.wav'], '64\n64\n'],
      [['-Ts', 'in.wav', 'in.wav'], '128.000000\n'],
    ] as const) {
      for (const stop of ['entry', 'after input', 'allow']) {
        let inputRead = false, checks = 0, stdout = '', stderr = '';
        const execution = command.execute({ command: command.name,
          args: [...(command.name === 'sox' ? ['--i'] : []), ...flags],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(2000),
          inputBudget: { maxBytes: 1024, check() { inputRead = true; } },
          checkBudget() {
            checks++;
            if (stop === 'entry' || stop === 'after input' && inputRead) throw reason;
          },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (stop === 'allow') {
          assert.equal((await execution).exitCode, 0);
          assert.equal(stdout, expected);
          assert.ok(checks > 1);
        } else {
          await assert.rejects(async () => execution, error => error === reason);
          assert.equal(stdout, '');
          assert.equal(inputRead, stop === 'after input');
        }
        assert.equal(stderr, '');
        assert.deepEqual(await readFuseFile(fs, '/in.wav'), audio);
      }
    }
  } finally { await fs.destroy(); }
});
