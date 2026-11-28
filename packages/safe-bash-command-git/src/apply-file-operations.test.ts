import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const flag of ['', '--index', '--cached']) {
  test(`apply header-only rename, mode and empty file operations through WASM (${flag})`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir('/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    const write = (path: string, text: string) => fs.writeFile(`/repo/${path}`, new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('report', 'book\n');
    await ok(['add', 'report']);
    await write('delta.patch', 'diff --git a/report b/receipt\nold mode 100644\nnew mode 100755\nsimilarity index 100%\nrename from report\nrename to receipt\ndiff --git a/empty b/empty\nnew file mode 100644\nindex 0000000..e69de29\n');
    const flags = flag ? [flag] : [];
    await ok(['apply', ...flags, '--check', 'delta.patch']);
    await assert.rejects(fs.stat('/repo/receipt'), { code: 'ENOENT' });
    await ok(['apply', ...flags, 'delta.patch']);
    if (flag !== '--cached') {
      await assert.rejects(fs.stat('/repo/report'), { code: 'ENOENT' });
      assert.equal(new TextDecoder().decode(await fs.readFile('/repo/receipt')), 'book\n');
      assert.equal((await fs.stat('/repo/receipt')).mode & 0o777, 0o755);
      assert.equal((await fs.readFile('/repo/empty')).length, 0);
    } else {
      assert.equal(new TextDecoder().decode(await fs.readFile('/repo/report')), 'book\n');
      await assert.rejects(fs.stat('/repo/receipt'), { code: 'ENOENT' });
    }
    if (flag) {
      assert.equal(await ok(['show', ':receipt']), 'book\n');
      assert.match(await ok(['ls-files', '--stage']), /100755 .*\treceipt/);
    }
    await ok(['apply', ...flags, '-R', 'delta.patch']);
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/report')), 'book\n');
    await assert.rejects(fs.stat('/repo/receipt'), { code: 'ENOENT' });
    await assert.rejects(fs.stat('/repo/empty'), { code: 'ENOENT' });
  });
}
