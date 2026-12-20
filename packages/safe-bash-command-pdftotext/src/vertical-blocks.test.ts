import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, extractPdfToTextBytes } from './index.js';

const fixtures = new URL('../../pdf-ast/src/fixtures/', import.meta.url);
// Recorded Poppler 24.02 reports, including every word/line box and flow number.
for (const name of ['case', 'neighbor', 'arabic']) for (const retained of [false, true]) {
  for (const flag of name === 'arabic' ? ['-bbox-layout', '-tsv'] : ['-bbox-layout']) {
    it(`preserves vertical blocks: ${name} ${flag} (retained=${retained})`, async () => {
      const input = readFileSync(new URL(name === 'arabic' ? 'pdfjs-ArabicCIDTrueType.pdf' : `vertical-blocks/${name}.pdf`, fixtures));
      const expected = readFileSync(new URL(`vertical-blocks/${name}.${flag === '-tsv' ? 'tsv' : 'xhtml'}`, fixtures), 'utf8');
      let output: string;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, '/input.pdf', input);
        await writeFuseFile(fs, '/output.txt', new TextEncoder().encode('KEEP'));
        const args = createCommandArguments([flag, '/input.pdf', '/output.txt']);
        const result = await createPdftotextCommand().execute({
          command: 'pdftotext', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() { assert.fail('named output must not write stdout'); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        output = new TextDecoder().decode(await readFuseFile(fs, '/output.txt'));
        assert.deepEqual(await readFuseFile(fs, '/input.pdf'), new Uint8Array(input));
        assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
      } else {
        const result = extractPdfToTextBytes(input, [flag]);
        assert.equal(result.exitCode, 0, result.stderr);
        output = result.output;
      }
      if (flag === '-bbox-layout') output = output.slice(output.indexOf('  <page '), output.indexOf('  </page>') + '  </page>\n'.length);
      assert.equal(output, expected);
    });
  }
}
