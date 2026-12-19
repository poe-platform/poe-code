import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { evalSyncMmdc, mmdcCommands } from '../../src/commands/mmdc/index.js';

test('bundled mmdc honors inclusive Gantt end dates through shell and sync entry points', async () => {
  const input = new TextEncoder().encode('gantt\ninclusiveEndDates\nPlan :a, 2026-01-01, 2026-01-03\nNext :b, after a, 1d');
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  try {
    await writeFuseFile(fs, '/source.mmd', input);
    const result = await shell.exec('mmdc -i /source.mmd -o /result.svg -q');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    const svg = new TextDecoder().decode(await readFuseFile(fs, '/result.svg'));
    assert.ok(svg.includes('2026-01-01 → 2026-01-04'));
    assert.ok(svg.includes('2026-01-04 → 2026-01-05'));
    assert.equal(evalSyncMmdc(input, ['-i', '-', '-o', '-']), svg);
  } finally { await shell.dispose(); }
});
