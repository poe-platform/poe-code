import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createQpdfCommand, preloadQpdfWasm } from './index.js';

before(() => preloadQpdfWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, stdin = '') {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

function document(objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length 41 >>\nstream\nBT /F1 12 Tf 10 50 Td (Hello Wasm) Tj ET\nendstream',
  ]) {
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

test('QPDF checks, linearizes and encrypts virtual PDFs', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document());
    for (const args of [
      ['--check', '/input.pdf'],
      ['/input.pdf', '--linearize', '/linear.pdf'],
      ['--check-linearization', '/linear.pdf'],
      ['/linear.pdf', '--encrypt', 'reader', 'owner', '256', '--', '/encrypted.pdf'],
      ['--password=reader', '--decrypt', '/encrypted.pdf', '/plain.pdf'],
      ['--check', '/plain.pdf'],
    ]) {
      const result = await run(createQpdfCommand(), args, fs);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/plain.pdf')).slice(0, 5)), '%PDF-');
    assert.equal((await run(createQpdfCommand(), ['--show-npages', '/plain.pdf'], fs)).stdout.trim(), '1');
  } finally { await fs.destroy(); }
});

test('QPDF rejects malformed input with a nonzero status', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/bad.pdf', new TextEncoder().encode('not a PDF'));
    assert.equal((await run(createQpdfCommand(), ['--check', '/bad.pdf'], fs)).exitCode, 2);
  } finally { await fs.destroy(); }
});

test('duplicated PDF pages retain their own popup and reply annotation relationships', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R /Annots [7 0 R 6 0 R 5 0 R] >>',
      '<< /Length 0 >>\nstream\nendstream',
      '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /P 3 0 R /NM (root) /Popup 6 0 R >>',
      '<< /Type /Annot /Subtype /Popup /Rect [10 10 20 20] /P 3 0 R /Parent 5 0 R >>',
      '<< /Type /Annot /Subtype /Text /Rect [20 20 30 30] /P 3 0 R /NM (reply) /IRT 5 0 R >>',
    ]));
    const copy = await run(createQpdfCommand(), ['/input.pdf', '--pages', '.', '1,1', '--', '/output.pdf'], fs);
    assert.equal(copy.exitCode, 0, copy.stderr);
    const inspected = await run(createQpdfCommand(), ['--json', '/output.pdf'], fs);
    assert.equal(inspected.exitCode, 0, inspected.stderr);
    const output = JSON.parse(inspected.stdout);
    assert.equal(output.pages.length, 2);
    const identities = new Set<string>();
    for (const page of output.pages) {
      const annotations: string[] = output.qpdf[1]['obj:' + page.object].value['/Annots'];
      assert.equal(annotations.length, 3);
      let relationships = 0;
      for (const reference of annotations) {
        assert.ok(!identities.has(reference)); identities.add(reference);
        const annotation = output.qpdf[1]['obj:' + reference].value;
        assert.equal(annotation['/P'], page.object);
        for (const key of ['/Popup', '/Parent', '/IRT']) if (annotation[key]) {
          assert.ok(annotations.includes(annotation[key]), key + ' must reference this page’s annotation');
          relationships++;
        }
      }
      assert.equal(relationships, 3);
    }
  } finally { await fs.destroy(); }
});
