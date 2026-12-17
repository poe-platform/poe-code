import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

test('Ruby glob with an open directory follows rename and ignores its replacement', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments(['-e', `
require 'json'
Dir.mkdir('/old'); Dir.mkdir('/old/nested')
File.write('/old/nested/original.txt', 'original')
Dir.open('/old') do |directory|
  puts JSON.generate(Dir.glob('nested/*.txt', base: directory))
  File.rename('/old', '/moved')
  Dir.mkdir('/old'); Dir.mkdir('/old/nested')
  File.write('/old/nested/decoy.txt', 'decoy')
  puts JSON.generate(Dir.glob('nested/*.txt', base: directory))
  puts JSON.generate(Dir.glob('nested/*.txt', base: '/old'))
end
`]);
    const result = await createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values,
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.equal(Buffer.concat(stdout).toString(), '["nested/original.txt"]\n["nested/original.txt"]\n["nested/decoy.txt"]\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved/nested/original.txt')), 'original');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/old/nested/decoy.txt')), 'decoy');
  } finally { await fs.destroy(); }
});
