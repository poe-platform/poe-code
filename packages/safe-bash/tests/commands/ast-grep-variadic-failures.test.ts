import test from 'node:test';
import assert from 'node:assert/strict';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep prunes failed variadic continuations before capturing again', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands({ maxMatches: 1 }));
  try {
    const encode = t.mock.method(TextEncoder.prototype, 'encode');
    const result = await shell.exec("ast-grep --stdin -l ts -p 'f($$$A,$$$B,$$$C,$$$D,stop);' --json=stream", {
      stdin: 'f(a,a,a,a,a,a,a,a);'
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.ok(encode.mock.calls.filter(call => call.arguments[0] === '(a,a,a,a,a,a,a,a)').length <= 40);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
