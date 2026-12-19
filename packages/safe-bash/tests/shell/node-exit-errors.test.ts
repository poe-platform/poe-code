import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node preserves invalid write encoding codes and destination bytes', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, '/input.txt', new TextEncoder().encode('KEEP'));
  const result = await shell.exec(`node -e 'try {
    require("node:fs").writeFileSync("/input.txt", "abc", "bogus-encoding");
  } catch(error) { console.log(error instanceof TypeError, error.code); }'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'true ERR_INVALID_ARG_VALUE\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.txt')), 'KEEP');
});

test('bundled Node preserves exit statuses and error diagnostics through the shell', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const usage = await shell.exec(`node --nonsense -e 'require("fs").writeFileSync("/unexpected", "bad")'`);
  assert.equal(usage.exitCode, 9, usage.stderr);
  assert.equal(usage.stdout, '');
  await assert.rejects(statFusePath(fs, '/unexpected'), { code: 'ENOENT' });
  const pending = await shell.exec(`node --input-type=module -e 'await new Promise(()=>{})'`);
  assert.equal(pending.exitCode, 13, pending.stderr);
  assert.match(pending.stderr, /unsettled top-level await/);
  const wrapped = await shell.exec(`node -e 'process.exitCode=257'`);
  assert.equal(wrapped.exitCode, 1, wrapped.stderr);
  assert.equal(wrapped.stderr, '');
  const thrown = await shell.exec(`node -e 'throw new TypeError("broken")'`);
  assert.equal(thrown.exitCode, 1);
  assert.match(thrown.stderr, /TypeError: broken/);
  assert.doesNotMatch(thrown.stderr, /^node: /);
  const rejectedModule = await shell.exec(`node --input-type=module -e 'await Promise.reject(42)'`);
  assert.equal(rejectedModule.exitCode, 1);
  assert.equal(rejectedModule.stderr, '42\n\nNode.js v22.0.0\n');
  const success = await shell.exec(`node -e 'console.log("ok")'`);
  assert.equal(success.exitCode, 0, success.stderr);
  assert.equal(success.stdout, 'ok\n');
});
