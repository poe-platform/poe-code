import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile, mkdirFusePath } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

// Ruby 4.0 startup contract: GEM_HOME/GEM_PATH select gem locations, and
// --disable-gems suppresses automatic activation without forbidding -rrubygems.
for (const env of [
  { GEM_HOME: '/home-gems', GEM_PATH: '/path-gems' },
  { GEM_HOME: '/home-gems', GEM_PATH: '' },
]) test(`Ruby preserves caller gem paths ${JSON.stringify(env)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const directory = env.GEM_PATH || env.GEM_HOME;
    await mkdirFusePath(fs, `${directory}/specifications`, { recursive: true });
    await mkdirFusePath(fs, `${directory}/gems/caller-1.0.0/lib`, { recursive: true });
    await writeFuseFile(fs, `${directory}/specifications/caller-1.0.0.gemspec`, new TextEncoder().encode(`
Gem::Specification.new do |s|
  s.name = 'caller'; s.version = '1.0.0'; s.summary = 'Caller gem'; s.authors = ['Caller']
end
`));
    await writeFuseFile(fs, `${directory}/gems/caller-1.0.0/lib/caller.rb`, new TextEncoder().encode("File.write('/loaded', 'caller gem')"));
    const values = createCommandArguments(['-e', `
require 'caller'
puts ENV['GEM_HOME'], ENV['GEM_PATH'], Gem.dir, Gem.path.join(':')
`]);
    const result = await createRubyCommand().execute({
      command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(Buffer.concat(stdout).toString().trimEnd().split('\n'), [
      env.GEM_HOME, env.GEM_PATH, env.GEM_HOME, env.GEM_PATH ? `${env.GEM_PATH}:${env.GEM_HOME}` : env.GEM_HOME,
    ]);
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/loaded')), 'caller gem');
  } finally { await fs.destroy(); }
});

for (const scenario of [
  { args: [], env: {}, enabled: true },
  { args: ['--disable-gems'], env: {}, enabled: false },
  { args: [], env: { RUBYOPT: '--disable-gems' }, enabled: false },
  { args: ['--disable-gems', '-rrubygems'], env: {}, enabled: true },
]) test(`RubyGems startup ${JSON.stringify(scenario)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments([...scenario.args, '-e', `
begin; require 'selected'; puts 'selected gem'; rescue LoadError; puts 'disabled'; end
begin; system('echo', 'child'); rescue NotImplementedError; puts 'no subprocesses'; end
File.write('/parent', 'parent')
`]);
    const result = await createRubyCommand({ libraries: [{ selected: async () => new Map([
      ['specifications/selected-1.0.0.gemspec', new TextEncoder().encode(
        "Gem::Specification.new { |s| s.name = 'selected'; s.version = '1.0.0'; s.summary = 'Selected gem'; s.authors = ['Caller'] }"
      )],
      ['gems/selected-1.0.0/lib/selected.rb', new Uint8Array()],
    ]) }] }).execute({
      command: 'ruby', args: values.args, argumentValues: values, cwd: '/', env: scenario.env, fs,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.equal(Buffer.concat(stdout).toString(), `${scenario.enabled ? 'selected gem' : 'disabled'}\nno subprocesses\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/parent')), 'parent');
  } finally { await fs.destroy(); }
});
