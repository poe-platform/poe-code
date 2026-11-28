import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const options of [['-m', '2'], ['--mainline=2'], ['--no-commit', '-m', '2']]) {
  test(`revert ${options.join(' ')} keeps the selected merge parent through WASM`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir('/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const write = (path: string, text: string) => fs.writeFile(`/repo/${path}`, new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('base', 'Base\n');
    await ok(['add', 'base']);
    await ok(['commit', '-m', 'base']);
    await ok(['switch', '-c', 'topic']);
    await write('invoice', 'Topic\n');
    await ok(['add', 'invoice']);
    await ok(['commit', '-m', 'invoice']);
    await ok(['switch', 'main']);
    await write('shipping', 'Main\n');
    await ok(['add', 'shipping']);
    await ok(['commit', '-m', 'shipping']);
    await ok(['merge', '--no-ff', '-m', 'reconciled', 'topic']);
    const head = await ok(['rev-parse', 'HEAD']);
    const index = await fs.readFile('/repo/.git/index');
    const reflog = await fs.readFile('/repo/.git/logs/HEAD');

    for (const invalid of [[], ['-m', '3'], ['--no-commit', '--mainline=3']]) {
      const result = await run(['revert', '--no-edit', ...invalid, 'HEAD']);
      assert.notEqual(result.exitCode, 0);
      assert.equal(await ok(['rev-parse', 'HEAD']), head);
      assert.deepEqual(await fs.readFile('/repo/.git/index'), index);
      assert.deepEqual(await fs.readFile('/repo/.git/logs/HEAD'), reflog);
      assert.equal(new TextDecoder().decode(await fs.readFile('/repo/invoice')), 'Topic\n');
      assert.equal(new TextDecoder().decode(await fs.readFile('/repo/shipping')), 'Main\n');
    }

    await ok(['revert', '--no-edit', ...options, 'HEAD']);
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/invoice')), 'Topic\n');
    await assert.rejects(fs.stat('/repo/shipping'), { code: 'ENOENT' });
    assert.equal(await ok(['ls-files']), 'base\ninvoice');
    if (options.includes('--no-commit')) {
      assert.equal(await ok(['rev-parse', 'HEAD']), head);
      assert.equal(await ok(['status', '--porcelain']), 'D  shipping');
    } else {
      assert.equal(await ok(['rev-parse', 'HEAD^']), head);
      assert.equal(await ok(['ls-tree', '--name-only', 'HEAD']), 'base\ninvoice');
      assert.equal(await ok(['status', '--porcelain']), '');
    }
  });
}
