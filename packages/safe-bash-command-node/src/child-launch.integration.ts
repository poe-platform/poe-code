import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { Shell } from '../../safe-bash/src/shell/shell.js';
import { standardCommands } from '../../safe-bash/src/commands/index.js';
import { nodeCommands } from './index.js';

// Recorded with Node 24.24.0 on Linux. Replay never invokes native child processes.
const cases: {name: string; source: string; stdout: string}[] = JSON.parse(
  await readFile(new URL('./fixtures/child-launch-node24.json', import.meta.url), 'utf8'),
);
for (const fixture of cases) test(`real Shell child launch: ${fixture.name}`, {timeout: 15000}, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, '/input', new TextEncoder().encode('content\n'));
  await writeFuseFile(fs, '/launch.cjs', new TextEncoder().encode(fixture.source));
  const result = await shell.exec('node /launch.cjs', {signal: AbortSignal.timeout(10000)});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, fixture.stdout);
});

test('real Shell spawn listeners can feed a running child before it exits', {timeout: 15000}, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, '/launch.cjs', new TextEncoder().encode(`
    const child = require('child_process').spawn('cat');
    child.on('spawn', () => child.stdin.end(Buffer.from([0, 255, 128])));
    const chunks = [];
    child.stdout.on('data', bytes => chunks.push(bytes));
    child.on('close', code => console.log(code, Buffer.concat(chunks).toString('hex')));
  `));
  const result = await shell.exec('node /launch.cjs', {signal: AbortSignal.timeout(10000)});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '0 00ff80\n');
});
