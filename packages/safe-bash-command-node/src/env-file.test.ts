import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

// Recorded Node 22.24 behavior, including the tab-only export control.
for (const prefix of ['export ', 'export  ', 'export \t', 'export   \t', ' export  ', '\texport  ', '', 'export\t']) {
  test(`env-file assignment with prefix ${JSON.stringify(prefix)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/settings.env', new TextEncoder().encode(`${prefix}A=one\nB=two\n`));
      let stdout = '', stderr = '';
      const result = await createNodeCommand().execute({
        command: 'node', args: ['--env-file=settings.env', '-e', 'console.log(JSON.stringify({A:process.env.A,B:process.env.B}))'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, prefix === 'export\t' ? '{"B":"two"}\n' : '{"A":"one","B":"two"}\n');
    } finally {
      await fs.destroy();
    }
  });
}

test('spaced exports preserve quoting, comments and environment precedence', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/first.env', new TextEncoder().encode('export  KEEP=file\nexport \tVALUE=first\n'));
    await writeFuseFile(fs, '/second.env', new TextEncoder().encode(
      'export  KEEP=second\nexport \tVALUE = "second # value" # comment\nexport   SINGLE=\'single # value\'\nexport  PLAIN=plain # comment\n',
    ));
    let stdout = '', stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--env-file=first.env', '--env-file=second.env', '-e',
        'console.log(JSON.stringify([process.env.KEEP,process.env.VALUE,process.env.SINGLE,process.env.PLAIN]))'],
      fs, cwd: '/', env: { KEEP: 'inherited' }, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, '["inherited","second # value","single # value","plain"]\n');
  } finally {
    await fs.destroy();
  }
});
