import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const consumerRoot = process.env.SAFE_BASH_PUBLIC_CONSUMER_ROOT;
if (!consumerRoot) throw new Error('Set SAFE_BASH_PUBLIC_CONSUMER_ROOT to the installed packages');

test('public ZIP creation and update on an immutable flat store in Node', { timeout: 15000 }, async context => {
  const alias = {};
  for (const [name, subpath, sourceName] of [['safe-bash', '.', '@poe-platform/safe-bash'], ['safe-fs', './core', '@poe-code/safe-fs/core']]) {
    const directory = resolve(consumerRoot, 'node_modules', '@poe-platform', name);
    const manifest = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'));
    const entry = manifest.exports[subpath];
    alias[sourceName] = resolve(directory, entry.import);
  }
  const bundle = await build({ entryPoints: [new URL('zip-flat-store.worker.mjs', import.meta.url).pathname], alias,
    nodePaths: [resolve(consumerRoot, 'node_modules')], bundle: true, write: false, platform: 'node',
    format: 'esm', target: 'es2022', conditions: ['node'] });
    const response = await (await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default.fetch();
    assert.equal(response.status, 200, (await response.clone().text()).slice(0, 2000));
    const result = await response.json();
    assert.deepEqual(result.created, { status: 0, stderr: '' });
    assert.deepEqual(result.updated, { status: 0, stderr: '' });
    assert.deepEqual(result.payloads, [
      { name: 'cat.png', status: 0, bytes: [255, 0, 42, 13, 10], stderr: '' },
      { name: 'dog.png', status: 0, bytes: [0, 254, 10], stderr: '' },
      { name: 'fox.png', status: 0, bytes: [137, 80, 78, 71, 0, 255, 128], stderr: '' },
    ]);
    assert.equal(result.failed, 2);
    assert.equal(result.preserved, true);
    assert.ok(result.paths.every(path => !path.includes('.zip-')));
    context.diagnostic(JSON.stringify(result));
});
