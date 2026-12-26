import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Compact short/porcelain references recorded with Git 2.56.1.
for (const [code, base, ours, theirs] of [
  ['UU', 'base\n', 'ours\n', 'theirs\n'],
  ['AA', null, 'ours\n', 'theirs\n'],
  ['DU', 'base\n', null, 'theirs\n'],
  ['UD', 'base\n', 'ours\n', null],
] as const) {
  test(`status reports ${code} from conflict stages and abort restores HEAD`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
        assert.equal(result.stderr, '');
        return result.stdout;
      };
      const write = (path: string, text: string) => writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('keep', 'unchanged\n');
      if (base !== null) await write('clash', base);
      await ok(['add', '.']);
      await ok(['commit', '-m', 'base']);
      await ok(['branch', 'topic']);
      for (const [branch, contents] of [['topic', theirs], ['main', ours]] as const) {
        await ok(['checkout', '-q', branch]);
        if (contents !== null) {
          await write('clash', contents);
          await ok(['add', 'clash']);
        } else {
          await ok(['rm', 'clash']);
        }
        await ok(['commit', '-m', branch]);
      }
      assert.equal(await ok(['status', '--porcelain']), '');
      assert.equal((await run(['merge', 'topic'])).exitCode, 1);
      const stages = [base, ours, theirs].flatMap((contents, index) => {
        if (contents === null) return [];
        const oid = createHash('sha1').update(`blob ${Buffer.byteLength(contents)}\0${contents}`).digest('hex');
        return [`100644 ${oid} ${index + 1}\tclash\n`];
      }).join('');
      assert.equal(await ok(['ls-files', '--unmerged']), stages);
      for (const option of ['--short', '--porcelain', '--porcelain=v1']) {
        assert.equal(await ok(['status', option]), `${code} clash\n`);
      }
      assert.equal(await ok(['ls-files', '--unmerged']), stages);
      await ok(['merge', '--abort']);
      assert.equal(await ok(['status', '--porcelain']), '');
      assert.equal(await ok(['ls-files', '--unmerged']), '');
      if (ours === null) {
        await assert.rejects(readFuseFile(fs, '/repo/clash'), { code: 'ENOENT' });
      } else {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/clash')), ours);
      }
    } finally {
      await fs.destroy();
    }
  });
}
