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

function document() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length 41 >>\nstream\nBT /F1 12 Tf 10 50 Td (Hello Wasm) Tj ET\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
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
