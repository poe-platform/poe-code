import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

test('Ruby positioned writes, fcntl flags, and saved directory positions retain descriptor semantics', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const values = createCommandArguments(['-e', `
require 'json'; require 'fcntl'
File.write('/file', 'abc')
results = []
File.open('/file', 'a+') do |f|
  f.seek(1)
  results << [f.pwrite('X', 0), f.pos, File.read('/file')]
  File.rename('/file', '/moved')
  f.fcntl(Fcntl::F_SETFL, (f.fcntl(Fcntl::F_GETFL) & ~Fcntl::O_APPEND) | Fcntl::O_NONBLOCK)
  results << ((f.fcntl(Fcntl::F_GETFL) & Fcntl::O_NONBLOCK) != 0)
  f.syswrite('Y')
  results << [f.pos, File.read('/moved')]
  results << [f.pwrite('Z', 0), f.pos]
  f.fcntl(Fcntl::F_SETFL, f.fcntl(Fcntl::F_GETFL) | Fcntl::O_APPEND)
  f.syswrite('!')
  results << [f.pos, File.read('/moved')]
end
Dir.mkdir('/entries'); 8.times { |i| File.write('/entries/' + i.to_s, '') }
Dir.open('/entries') do |dir|
  saved = []
  loop do
    position = dir.tell
    name = dir.read
    break if name.nil?
    saved << [position, name]
  end
  results << [1, 6, 0, 4].all? { |i| dir.seek(saved[i][0]); dir.read == saved[i][1] }
end
File.open('/moved', 'r') do |f|
  f.fcntl(Fcntl::F_SETFL, Fcntl::O_APPEND)
  begin; f.pwrite('bad', 0); rescue IOError; results << 'readonly'; end
end
puts JSON.generate(results)
`]);
  try {
    const result = await createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    // Ruby 4.0.0 / ruby.wasm 2.10.1 on Node WASI: append pwrite appends,
    // preserves the cursor, and clearing O_APPEND affects the same descriptor.
    assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), [
      [1, 1, 'abcX'], true, [2, 'aYcX'], [1, 2], [5, 'ZYcX!'], true, 'readonly',
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'ZYcX!');
  } finally { await fs.destroy(); }
});

test('append positioned writes charge the file size limit at EOF', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  const values = createCommandArguments(['-e', `File.write('/file', 'abc'); File.open('/file', 'a') { |f| f.pwrite('XY', 0) }`]);
  try {
    const result = await createRubyCommand({ limits: { fileBytes: 4 } }).execute({ command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
      stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(stderr).toString().includes('Ruby file size limit exceeded'));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'abc');
  } finally { await fs.destroy(); }
});
