import assert from 'node:assert/strict';
import test from 'node:test';
import { hexdumpCommands } from '../../src/commands/hexdump/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { Shell } from '../../src/shell/index.js';

test('bundled hexdump admits cumulative custom fields before raw allocation and padding', async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(hexdumpCommands({ limits: { maxOutputBytes: 10 } }));
  t.after(() => shell.dispose());
  const raw = t.mock.method(String, 'fromCharCode');
  const padding = t.mock.method(String.prototype, 'padStart');
  for (const conversion of ['1/32 "%s"', '1/1 "%8x"']) {
    const result = await shell.exec(`hexdump -e '"12345678" ${conversion}'`, {
      stdin: new Uint8Array(32).fill(65), env: { LC_ALL: 'C' },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'hexdump: output bytes limit exceeded\n');
  }
  assert.equal(raw.mock.calls.filter(call => call.arguments.length === 32 && call.arguments.every(byte => byte === 65)).length, 0);
  assert.equal(padding.mock.calls.filter(call => call.arguments[0] === 8 && call.this === '41').length, 0);
});
