import test from 'node:test';
import assert from 'node:assert/strict';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep stops capture construction at match overflow', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands({ maxMatches: 1 }));
  try {
    const encode = t.mock.method(TextEncoder.prototype, 'encode');
    const result = await shell.exec("ast-grep --stdin -l ts -p 'f($X);' --json=stream", { stdin: 'f(a);'.repeat(16) });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, 'ast-grep: match limit exceeded\n');
    assert.equal(JSON.parse(result.stdout).metaVariables.single.X.text, 'a');
    assert.equal(encode.mock.calls.filter(call => call.arguments[0] === 'a').length, 2);
    const single = await shell.exec("sg --stdin -l ts -p 'f($X);' --json=stream", { stdin: 'f(a);' });
    assert.equal(single.exitCode, 0, single.stderr);
    assert.equal(single.stderr, '');
    assert.equal(JSON.parse(single.stdout).text, 'f(a)');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
