import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { mmdcCommands, renderMermaidSvg, evalSyncMmdc } from '../../src/commands/mmdc/index.js';

test('installed mmdc renders Gantt directives and mindmap annotations through shell and sync entry points', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  try {
    for (const source of [
      'gantt\ndateFormat DD/MM/YYYY\naxisFormat %d %b\ntickInterval 1day\nexcludes weekends\nWork :09/01/2026, 2d',
      'mindmap\n root((Project))\n  ::icon(fa fa-book)\n  :::important\n  Child'
    ]) {
      await writeFuseFile(fs, '/source.mmd', encoder.encode(source));
      const result = await shell.exec('mmdc -i /source.mmd -o /result.svg -q');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, '');
      const svg = decoder.decode(await readFuseFile(fs, '/result.svg'));
      assert.equal(svg, renderMermaidSvg(source).svg);
      assert.equal(evalSyncMmdc(encoder.encode(source), ['-i', '-', '-o', '-']), svg);
      assert.ok(svg.includes(source.startsWith('gantt') ? '13 Jan' : 'data-icon="fa fa-book"'));
    }
    const retained = await readFuseFile(fs, '/result.svg');
    await writeFuseFile(fs, '/source.mmd', encoder.encode('gantt\ndateFormat DD/MM/YYYY\nWork :30/02/2026, 1d'));
    const invalid = await shell.exec('mmdc -i /source.mmd -o /result.svg -q');
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes('E_SYNTAX'));
    assert.deepEqual(await readFuseFile(fs, '/result.svg'), retained);
  } finally { await shell.dispose(); }
});
