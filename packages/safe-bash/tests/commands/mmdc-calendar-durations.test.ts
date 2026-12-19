import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { mmdcCommands, evalSyncMmdc, parseMermaid } from '../../src/commands/mmdc/index.js';

test('installed mmdc renders month and year schedules through shell and sync entry points', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  try {
    for (const [start, duration, end] of [
      ['2024-01-31', '1M', '2024-02-29'],
      ['2024-02-29', '1y', '2025-02-28']
    ] as const) {
      const source = `gantt\nPlan :a, ${start}, ${duration}`;
      await writeFuseFile(fs, '/source.mmd', encoder.encode(source));
      const result = await shell.exec('mmdc -i /source.mmd -o /result.svg -q');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
      const svg = decoder.decode(await readFuseFile(fs, '/result.svg'));
      assert.ok(svg.includes(`${start} → ${end}`));
      assert.equal(evalSyncMmdc(encoder.encode(source), ['-i', '-', '-o', '-']), svg);
      assert.equal(parseMermaid(source).tasks![0]!.end, Date.parse(end));
    }
  } finally { await shell.dispose(); }
});
