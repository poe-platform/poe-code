import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/digits.png', import.meta.url));

test('virtual config and dictionary files reach recognition, with -c taking precedence', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/scan.png', image);
    await writeFuseFile(fs, '/settings', new TextEncoder().encode('tessedit_char_blacklist 2\nload_system_dawg 0\n'));
    await writeFuseFile(fs, '/words', new TextEncoder().encode('2345\n'));
    await writeFuseFile(fs, '/patterns', new TextEncoder().encode(String.raw`\d\d\d\d`));
    let stderr = '';
    const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['scan.png', 'result', '--psm', '6', '--oem', '3', '--user-words', 'words', '--user-patterns', 'patterns', '-c', 'tessedit_char_blacklist=1', 'settings'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('expected virtual output'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')).trim(), '2345');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/words')), '2345\n');
  } finally { await fs.destroy(); }
});

test('missing, unsafe, and oversized customization fail without creating output', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/scan.png', image);
    await writeFuseFile(fs, '/oversized', new Uint8Array(65537));
    await writeFuseFile(fs, '/unsafe', new TextEncoder().encode('user_words_file /etc/passwd'));
    for (const flags of [['--user-words', '/etc/passwd'], ['--user-patterns', 'oversized'], ['unsafe'], ['--oem', '0'], ['-c', 'debug_file=/denied']]) {
      let stderr = '', stdout = '';
      const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['scan.png', 'result', ...flags], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 1, flags.join(' '));
      assert.ok(stderr.length > 0);
      assert.equal(stdout, '');
      await assert.rejects(statFusePath(fs, '/result.txt'));
    }
  } finally { await fs.destroy(); }
});
