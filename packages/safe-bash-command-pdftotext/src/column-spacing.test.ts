import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, extractPdfToTextBytes } from './index.js';

const fixture = new URL('../../pdf-ast/src/fixtures/column-spacing/', import.meta.url);
const pdf = readFileSync(new URL('input.pdf', fixture));

// Recorded Poppler 24.02: Courier 12 at x=20/80, y=150. Column spacing
// changes block membership, retaining both lines and every word coordinate.
for (const [flags, expectedFile] of [
  [[], 'default.xhtml'],
  [['-colspacing', '0.3'], 'default.xhtml'],
  [['-colspacing', '3.0'], 'wide.xhtml'],
] as const) {
  for (const retained of [false, true]) it(`preserves bbox lines with ${flags.join(' ') || 'default spacing'} (retained=${retained})`, async () => {
    const expected = readFileSync(new URL(expectedFile, fixture), 'utf8');
    let output: string;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, '/input.pdf', pdf);
      const args = createCommandArguments(['-bbox-layout', ...flags, '/input.pdf', '-']);
      const chunks: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: 'pdftotext', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
      output = Buffer.concat(chunks).toString();
    } else {
      const result = extractPdfToTextBytes(pdf, ['-bbox-layout', ...flags]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, '');
      output = result.output;
    }
    assert.equal(output.slice(output.indexOf('  <page '), output.indexOf('  </page>') + '  </page>\n'.length), expected);
  });
}
