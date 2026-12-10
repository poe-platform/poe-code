import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { PdfDocument } from '@poe-code/pdf-ast';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftotextCommand, extractPdfToTextBytes } from './index.js';

const sentence = 'Heavy ion collisions at the Large Hadron Collider (LHC) provide an opportunity for an unprecedented expansion';
const document = PdfDocument.load(readFileSync(new URL('../../pdf-ast/src/fixtures/pdfbox-3044-ligatures.pdf', import.meta.url)));
const page = document.getPage(0), content = new TextDecoder().decode(page.getRawContentStream());
// Keep the original operators and embedded font, but only the first body line.
page.setRawContentStream('q BT /R16 9.96264 Tf 1 0 0 1 70.92 685.9 Tm ' + content.slice(content.indexOf('(Hea)Tj'), content.indexOf('-417.103 -12 Td')) + ' ET Q');
const bytes = document.save();

for (const flags of [[], ['-layout'], ['-raw']]) {
  it(`preserves positioned word gaps in buffered and retained output (${flags.join(' ') || 'default'})`, async () => {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', bytes);
    const args = createCommandArguments([...flags, '/input.pdf', '-']);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: 'pdftotext', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    const direct = extractPdfToTextBytes(bytes, flags);
    assert.equal(direct.exitCode, 0);
    for (const output of [Buffer.concat(chunks).toString(), direct.output]) {
      const text = output.replace(/\s+/g, ' ');
      assert.equal(text.trim(), sentence);
    }
    assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
  });
}
