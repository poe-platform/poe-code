import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../src/shell/index.js';
import { pdftotextCommands } from '../src/commands/pdftotext/index.js';
import { PdfDocument } from '@poe-code/pdf-ast';

const fixtures = new URL('../../pdf-ast/src/fixtures/', import.meta.url);
test('bundled PDF extraction preserves vertical blocks and the Poppler report', async () => {
  const input = readFileSync(new URL('vertical-blocks/case.pdf', fixtures));
  assert.deepEqual(PdfDocument.load(input).getPage(0).extractPage({ mode: 'logical' }).blocks.map(block => [block.flowIndex, block.lines.map(line => line.text)]), [
    [0, ['L1', 'L2']], [0, ['L3', 'L4']],
  ]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdftotextCommands());
  try {
    await writeFuseFile(fs, '/input.pdf', input);
    const result = await shell.exec('pdftotext -bbox-layout /input.pdf -');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.slice(result.stdout.indexOf('  <page '), result.stdout.indexOf('  </page>') + '  </page>\n'.length), readFileSync(new URL('vertical-blocks/case.xhtml', fixtures), 'utf8'));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
