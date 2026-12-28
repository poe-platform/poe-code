import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

for (const quote of ['"', "'", '`']) {
  for (const newline of ['\n', '\r\n']) {
    test(`env-file ${quote} values with ${JSON.stringify(newline)} line endings`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/settings.env', new TextEncoder().encode([
          `A=${quote}one${newline}two${quote}`,
          'B=three',
          `ESCAPED=${quote}one\\ntwo${quote}`,
          `SINGLE=${quote}single line${quote}`,
          `KEEP=${quote}file${newline}value${quote}`,
          '',
        ].join(newline)));
        let stdout = '', stderr = '';
        const result = await createNodeCommand().execute({
          command: 'node', args: ['--env-file=settings.env', '-e',
            'console.log(JSON.stringify([process.env.A,process.env.B,process.env.ESCAPED,process.env.SINGLE,process.env.KEEP]))'],
          fs, cwd: '/', env: { KEEP: 'inherited' }, signal: new AbortController().signal, stdin: toByteSource(''),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, JSON.stringify([
          'one\ntwo', 'three', quote === '"' ? 'one\ntwo' : 'one\\ntwo', 'single line', 'inherited',
        ]) + '\n');
      } finally {
        await fs.destroy();
      }
    });
  }
}
