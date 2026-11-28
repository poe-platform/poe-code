import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('multi-head merge retains every requested branch through the WASM bridge', async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir('/repo', { recursive: true });
  const run = runner(fs);
  const ok = async (args: string[]) => {
    const result = await run(args);
    assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  await ok(['init', '-b', 'main']);
  await ok(['config', 'user.name', 'Audit']);
  await ok(['config', 'user.email', 'audit@example.invalid']);
  await fs.writeFile('/repo/base', new TextEncoder().encode('start\n'));
  await ok(['add', 'base']);
  await ok(['commit', '-m', 'base']);
  for (const [branch, file, contents] of [['rates', 'rate', 'Rate\n'], ['fees', 'fee', 'Fee\n']] as const) {
    await ok(['switch', '-c', branch]);
    await fs.writeFile(`/repo/${file}`, new TextEncoder().encode(contents));
    await ok(['add', file]);
    await ok(['commit', '-m', branch]);
    await ok(['switch', 'main']);
  }
  const head = await ok(['rev-parse', 'HEAD']);
  const index = await fs.readFile('/repo/.git/index');
  assert.notEqual((await run(['merge', 'rates', 'missing'])).exitCode, 0);
  assert.equal(await ok(['rev-parse', 'HEAD']), head);
  assert.deepEqual(await fs.readFile('/repo/.git/index'), index);

  const rates = await ok(['rev-parse', 'rates']);
  const fees = await ok(['rev-parse', 'fees']);
  await ok(['merge', '-m', 'integrate', 'rates', 'fees']);
  assert.equal(await ok(['ls-tree', '--name-only', 'HEAD']), 'base\nfee\nrate');
  assert.equal(await ok(['show', '-s', '--format=%P', 'HEAD']), `${rates} ${fees}`);
  assert.equal(new TextDecoder().decode(await fs.readFile('/repo/rate')), 'Rate\n');
  assert.equal(new TextDecoder().decode(await fs.readFile('/repo/fee')), 'Fee\n');
  assert.equal(await ok(['status', '--porcelain']), '');
});
