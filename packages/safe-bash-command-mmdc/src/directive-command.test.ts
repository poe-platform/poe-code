import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { runMmdc, renderMermaidSvg } from './index.js';

test('mmdc renders Gantt directives and mindmap annotations and preserves output on invalid dates', async () => {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  await writeFuseFile(fs, '/result.svg', encoder.encode('original'));
  const sources = [
    'gantt\ninclusiveEndDates\nPlan :a, 2026-01-01, 2026-01-03',
    'gantt\ndateFormat DD/MM/YYYY\naxisFormat %d %b\ntickInterval 1day\nexcludes weekends\nTask :09/01/2026, 2d',
    'mindmap\n root((Project))\n  ::icon(fa fa-book)\n  :::important\n  Child',
    'gantt\nTask :2026-01-01, 2d'
  ];
  let retained = 'original';
  for (const source of [...sources, 'gantt\ndateFormat DD/MM/YYYY\nTask :30/02/2026, 1d']) {
    const carrier = createCommandArguments(['-i', '-', '-o', '/result.svg']);
    let stdout = '', stderr = '';
    const context = {
      command: 'mmdc', args: carrier.args, argumentValues: carrier, cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { yield encoder.encode(source); })(),
      stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } },
      registerCleanup() {}
    } as unknown as CommandContext;
    const result = await runMmdc(context);
    if (sources.includes(source)) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.ok(stdout.includes('Generating single mermaid chart'));
      retained = renderMermaidSvg(source).svg;
    } else {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes('E_SYNTAX'));
    }
    assert.equal(decoder.decode(await readFuseFile(fs, '/result.svg')), retained);
  }
});
