import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { evalSyncMmdc, mmdcCommands } from '../../src/commands/mmdc/index.js';

test('bundled mmdc resolves until dependencies through shell and sync entry points', async () => {
  const source = 'gantt\nFinish :b, 2026-01-10, 1d\nEarly :c, 2026-01-08, 1d\nPlan :a, 2026-01-01, until b c';
  const input = new TextEncoder().encode(source);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  try {
    await writeFuseFile(fs, '/source.mmd', input);
    const result = await shell.exec('mmdc -i /source.mmd -o /result.svg -q');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    const svg = new TextDecoder().decode(await readFuseFile(fs, '/result.svg'));
    assert.ok(svg.includes('2026-01-01 → 2026-01-08'));
    assert.equal(evalSyncMmdc(input, ['-i', '-', '-o', '-']), svg);
  } finally { await shell.dispose(); }
});
