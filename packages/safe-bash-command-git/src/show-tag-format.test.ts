import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine shows annotated tags in the selected pretty format', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    const commit = '1d44b211b94a46986e71ab317ee3cd2a0c985c12';
    const identity = 'Audit User <audit@example.invalid>';
    const date = 'Sat Jan 1 00:00:01 2000 +0000';
    const message = 'Version one\n\nDetails line one\nDetails line two\n';
    // Native-recorded objects and output; no host Git process is used by this test.
    for (const [type, body, ref] of [
      ['commit', `tree 84825162924c725d8e571ecdf7d2b7fdf3738a14\nparent 4e7386e3ea098b02ea094e946e455cd121e1bc59\nauthor ${identity} 946684801 +0000\ncommitter ${identity} 946684801 +0000\n\nsecond subject\n`, 'heads/main'],
      ['tag', `object ${commit}\ntype commit\ntag v1\ntagger ${identity} 946684801 +0000\n\n${message}`, 'tags/v1'],
    ]) {
      await writeFuseFile(fs, '/repo/object', new TextEncoder().encode(body));
      const oid = await ok(['hash-object', '-w', '-t', type, 'object']);
      await writeFuseFile(fs, `/repo/.git/refs/${ref}`, new TextEncoder().encode(oid));
    }
    const paths = ['HEAD', 'refs/heads/main', 'refs/tags/v1'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    for (const [format, expected] of [
      ['%H|%s', `tag v1\nTagger: ${identity}\n\n${message}${commit}|second subject\n`],
      ['oneline', `tag v1\n\n${message}${commit} second subject\n`],
      ['short', `tag v1\nTagger: ${identity}\n\n${message}\ncommit ${commit}\nAuthor: ${identity}\n\n    second subject\n`],
      ['full', `tag v1\nTagger: ${identity}\n\n${message}\ncommit ${commit}\nAuthor: ${identity}\nCommit: ${identity}\n\n    second subject\n`],
      ['medium', `tag v1\nTagger: ${identity}\nDate:   ${date}\n\n${message}\ncommit ${commit}\nAuthor: ${identity}\nDate:   ${date}\n\n    second subject\n`],
    ]) {
      assert.equal(await ok(['show', '--no-patch', `--format=${format}`, 'v1']), expected, format);
    }
    assert.equal(await ok(['rev-parse', 'v1^{}']), `${commit}\n`);
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
