import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('xan counts blank and CR records consistently in shell pipelines', async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xanCommands());
  t.after(() => shell.dispose());
  for (const [script, stdin, stdout] of [
    ['xan count', 'a\n\n1\n', '1\n'],
    ['xan count', 'a\r1\r', '1\n'],
    ['xan select a | xan count', 'a\r\n\r\n""\r\n1\r\n', '2\n'],
  ] as const) {
    const result = await shell.exec(script, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, stdout);
  }
});
