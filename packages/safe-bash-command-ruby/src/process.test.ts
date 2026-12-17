import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

test('unavailable Ruby processes cannot report a successful execution', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const values = createCommandArguments(['-e', `
require 'json'
results = {}
{
  system: -> { system('echo', 'child') },
  spawn: -> { spawn('echo', 'child') },
  backticks: -> { %x(echo child) },
  fork: -> { fork { File.write('/child', 'child') } },
  process_fork: -> { Process.fork { File.write('/child', 'child') } },
  kernel_system: -> { Kernel.system('echo', 'child') },
  process_spawn: -> { Process.spawn('echo', 'child') },
  exec: -> { exec('echo', 'child') },
  process_exec: -> { Process.exec('echo', 'child') },
  popen: -> { IO.popen('echo child', &:read) }
}.each do |name, operation|
  begin
    results[name] = operation.call
  rescue NotImplementedError
    results[name] = 'unavailable'
  end
end
File.write('/parent', 'parent')
puts JSON.generate([results, File.exist?('/child')])
`]);
  try {
    const result = await createRubyCommand().execute({
      command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      async invoke() { assert.fail('Ruby must not invoke commands through unavailable process APIs'); }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), [{
      system: 'unavailable', spawn: 'unavailable', backticks: 'unavailable', fork: 'unavailable', process_fork: 'unavailable',
      kernel_system: 'unavailable', process_spawn: 'unavailable', exec: 'unavailable', process_exec: 'unavailable', popen: 'unavailable',
    }, false]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/parent')), 'parent');

    stdout.length = 0;
    stderr.length = 0;
    const uncaught = createCommandArguments(['-e', "system('echo', 'child'); File.write('/child', 'child')"]);
    const failed = await createRubyCommand().execute({
      command: 'ruby', args: uncaught.args, argumentValues: uncaught, cwd: '/', env: {}, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(failed.exitCode, 1);
    assert.equal(Buffer.concat(stdout).toString(), '');
    assert.match(Buffer.concat(stderr).toString(), /Safe Bash Ruby does not support subprocesses \(system\).*NotImplementedError/);
    await assert.rejects(readFuseFile(fs, '/child'), { code: 'ENOENT' });
  } finally { await fs.destroy(); }
});
