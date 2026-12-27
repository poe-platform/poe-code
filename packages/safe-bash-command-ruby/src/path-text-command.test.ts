import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand } from './index.js';

for (const cwd of ['/', '/work']) {
  for (const name of ['\uFEFFmarked', '\uFEFF\uFEFFmarked', 'in\uFEFFterior', 'café-漢-😀', './\uFEFFmarked']) {
    test(`Ruby preserves ${JSON.stringify(name)} and its filesystem effects from ${cwd}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const path = (file: string) => (cwd === '/' ? '/' : cwd + '/') + file.replace(/^\.\//, '');
      const actualName = name.replace(/^\.\//, '');
      const decoys = ['marked', '\uFEFFmarked'].filter(file => file !== actualName);
      try {
        if (cwd !== '/') await mkdirFusePath(fs, cwd);
        for (const file of decoys) await writeFuseFile(fs, path(file), new TextEncoder().encode('UNMARKED'));
        await writeFuseFile(fs, path(name), new TextEncoder().encode('MARKED-contents'));
        await writeFuseFile(fs, path('content'), new TextEncoder().encode('\uFEFFpayload'));
        const values = createCommandArguments(['-e', `
require 'json'
name = ARGV.fetch(0)
result = [File.binread(name), File.size(name)]
File.link(name, 'hard')
File.symlink(name, 'soft')
result << File.readlink('soft').bytes << File.binread('soft')
File.rename(name, 'renamed')
result << Dir.children('.').sort
File.rename('renamed', name)
File.unlink(name)
result << Dir.children('.').sort
result << File.binread('content').bytes << File.open('content', 'r:bom|utf-8', &:read)
puts JSON.generate(result)
`, name]);
        const result = await createRubyCommand().execute({ command: 'ruby', args: values.args, argumentValues: values,
          fs, cwd, env: {}, stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), '');
        assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), [
          'MARKED-contents', 15, [...new TextEncoder().encode(name)], 'MARKED-contents',
          [...decoys, 'content', 'hard', 'renamed', 'soft'].sort(), [...decoys, 'content', 'hard', 'soft'].sort(),
          [...new TextEncoder().encode('\uFEFFpayload')], 'payload',
        ]);
        assert.equal(await readlinkFusePath(fs, path('soft')), name);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, path('hard'))), 'MARKED-contents');
        for (const file of decoys) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path(file))), 'UNMARKED');
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        assert.deepEqual((await readFuseDirectory(fs, cwd)).map(entry => decoder.decode(entry.name)).sort(), [...decoys, 'content', 'hard', 'soft'].sort());
      } finally { await fs.destroy(); }
    });
  }
}
