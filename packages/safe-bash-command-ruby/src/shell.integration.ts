import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { rubyCommands } from './index.js';

const shellModuleURL = process.env.SAFE_BASH_MODULE_URL;
if (!shellModuleURL) throw new Error('Set SAFE_BASH_MODULE_URL to a published Safe Bash module');

test('Ruby composes with actual shell pipes, script files and redirections', async () => {
  const { Shell } = await import(shellModuleURL);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  try {
    shell.use(rubyCommands());
    await writeFuseFile(fs, '/copy.rb', new TextEncoder().encode('STDOUT.binmode; STDOUT.write(STDIN.read)'));
    const result = await shell.exec(`ruby -e 'STDOUT.binmode; STDOUT.write([0,255,128].pack("C*"))' | ruby /copy.rb > /bytes`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, '/bytes'), Uint8Array.of(0, 255, 128));
    const status = await shell.exec(`ruby -e 'exit 7'; ruby -e 'STDOUT.write(ARGV[0])' "$?"`);
    assert.equal(status.stdout, '7');
    const fresh = await shell.exec(`ruby -e '$private_state=42'; ruby -e 'puts defined?($private_state) || "fresh"'`);
    assert.equal(fresh.stdout, 'fresh\n');
  } finally { await shell.dispose(); await fs.destroy(); }
});
