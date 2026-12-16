import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { mmdcCommands, renderMermaidSvg, evalSyncMmdc } from '../../src/commands/mmdc/index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('mmdc applies family config through the installed shell command', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const source = 'sequenceDiagram\nA->>B: Hello';
  const config = { sequence: { mirrorActors: false, showSequenceNumbers: true, actorMargin: 120 } };
  try {
    await writeFuseFile(fs, '/source.mmd', encoder.encode(source));
    await writeFuseFile(fs, '/config.json', encoder.encode(JSON.stringify(config)));
    const result = await shell.exec('mmdc -i /source.mmd -c /config.json -o /result.svg -q');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    const svg = decoder.decode(await readFuseFile(fs, '/result.svg'));
    assert.equal(svg, renderMermaidSvg(source, { mermaidConfig: config }).svg);
    assert.ok(svg.includes('1: Hello'));
    assert.ok(!svg.includes('__footer'));
  } finally { await shell.dispose(); }
});

test('mmdc synchronous rendering retains the whole config and its theme precedence', () => {
  const source = 'flowchart TD\nA-->B';
  const config = { theme: 'forest', flowchart: { rankSpacing: 120 }, themeVariables: { primaryColor: '#abcdef' } };
  const expected = renderMermaidSvg(source, { theme: 'dark', mermaidConfig: config }).svg;
  const actual = evalSyncMmdc(encoder.encode(source), ['-i', '-', '-o', '-', '-c', '/config.json', '-t', 'dark'],
    () => encoder.encode(JSON.stringify(config)));
  assert.equal(actual, expected);
});
