import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const scenario of ['autosquash', 'merge topology', 'rerere']) {
  test(`git published runtime supports ${scenario}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
      return result.stdout;
    };
    const write = (path: string, text: string) => writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
    const save = async (path: string, text: string, message: string) => {
      await write(path, text);
      await ok(['add', path]);
      await ok(['commit', '-m', message]);
    };
    await ok(['init', '-b', 'main']);
    await save('base', 'base\n', 'base');
    await ok(['switch', '-c', 'topic']);
    if (scenario === 'autosquash') {
      await save('feature', 'first\n', 'feature');
      await save('other', 'other\n', 'other');
      await save('feature', 'fixed\n', 'fixup! feature');
      await ok(['config', 'sequence.editor', ':']);
      await ok(['rebase', '-i', '--autosquash', 'main']);
      assert.equal(await ok(['log', '-3', '--format=%s']), 'other\nfeature\nbase\n');
      assert.equal(await ok(['show', 'HEAD:feature']), 'fixed\n');
    } else if (scenario === 'merge topology') {
      await save('topic', 'topic\n', 'topic');
      await ok(['switch', '-c', 'side']);
      await save('side', 'side\n', 'side');
      await ok(['switch', 'topic']);
      await save('tip', 'tip\n', 'tip');
      await ok(['merge', '--no-ff', '-m', 'joined', 'side']);
      await ok(['switch', 'main']);
      await save('upstream', 'upstream\n', 'upstream');
      await ok(['switch', 'topic']);
      await ok(['rebase', '--rebase-merges', 'main']);
      assert.equal(await ok(['log', '-1', '--format=%s', 'HEAD^1']), 'tip\n');
      assert.equal(await ok(['log', '-1', '--format=%s', 'HEAD^2']), 'side\n');
      assert.equal(await ok(['show', 'HEAD:upstream']), 'upstream\n');
    } else {
      await ok(['config', 'rerere.enabled', 'true']);
      await save('base', 'topic\n', 'topic');
      await ok(['switch', 'main']);
      await save('base', 'main\n', 'main');
      for (let round = 0; round < 2; round++) {
        assert.notEqual((await run(['merge', 'topic'])).exitCode, 0);
        await ok(['rerere']);
        if (round === 0) {
          assert.equal(await ok(['rerere', 'status']), 'base\n');
          await write('base', 'resolved\n');
          await ok(['rerere']);
        } else {
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/base')), 'resolved\n');
          assert.notEqual(await ok(['ls-files', '-u']), '');
        }
        await ok(['merge', '--abort']);
      }
    }
    assert.equal(await ok(['status', '--porcelain']), '');
  });
}
