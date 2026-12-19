import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createPopplerCommand, createPopplerCommands, preloadPopplerWasm } from './index.js';

before(() => preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url)));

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

test('Poppler extracts text, renders pixels, and joins and separates pages', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document());
    const text = await run(createPopplerCommand('pdftotext'), ['/input.pdf', '-'], fs);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.ok(text.stdout.includes('Hello Wasm'), text.stdout);
    const render = await run(createPopplerCommand('pdftoppm'), ['-scale-to', '32', '-singlefile', '/input.pdf', '/page'], fs);
    assert.equal(render.exitCode, 0, render.stderr);
    const pixels = await readFuseFile(fs, '/page.ppm');
    assert.equal(new TextDecoder().decode(pixels.slice(0, 2)), 'P6');
    let offset = 0;
    for (let line = 0; line < 3; line++) offset = pixels.indexOf(10, offset) + 1;
    assert.ok(pixels.subarray(offset).some(value => value < 128), 'rendered text must contain dark pixels');
    const joined = await run(createPopplerCommand('pdfunite'), ['/input.pdf', '/input.pdf', '/joined.pdf'], fs);
    assert.equal(joined.exitCode, 0, joined.stderr);
    const info = await run(createPopplerCommand('pdfinfo'), ['/joined.pdf'], fs);
    assert.equal(info.exitCode, 0, info.stderr);
    assert.ok(info.stdout.includes('Pages:           2'), info.stdout);
    const split = await run(createPopplerCommand('pdfseparate'), ['/joined.pdf', '/split-%d.pdf'], fs);
    assert.equal(split.exitCode, 0, split.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/split-2.pdf')).slice(0, 5)), '%PDF-');
  } finally { await fs.destroy(); }
});

test('pdfunite trailer size covers free slots in the cross-reference table', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document());
    for (const inputs of [['/input.pdf'], ['/input.pdf', '/input.pdf']]) {
      const result = await run(createPopplerCommand('pdfunite'), [...inputs, '/joined.pdf'], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = Buffer.from(await readFuseFile(fs, '/joined.pdf')).toString('latin1');
      const xrefOffset = Number(pdf.slice(pdf.lastIndexOf('startxref') + 'startxref'.length).trim().split('\n')[0]);
      const xrefLines = pdf.slice(xrefOffset).split('\n').map(line => line.trim());
      assert.equal(xrefLines[0], 'xref');
      const [first, count] = xrefLines[1]!.trim().split(' ').map(Number);
      assert.equal(first, 0);
      assert.ok(count! > 0);
      const entries = xrefLines.slice(2, 2 + count!);
      assert.equal(entries.length, count);
      assert.ok(entries.slice(1).some(line => line.trim().endsWith('f')), 'fixture must leave unused object numbers');
      assert.ok(entries.at(-1)?.trim().endsWith('n'), 'last entry must describe the highest used object');
      const trailer = pdf.slice(pdf.lastIndexOf('trailer'));
      const size = Number(trailer.split('/Size ')[1]?.split(' ')[0]);
      assert.equal(size, count, 'Size must include free slots, not just objects written');
      const text = await run(createPopplerCommand('pdftotext'), ['/joined.pdf', '-'], fs);
      assert.equal(text.exitCode, 0, text.stderr);
      assert.equal(text.stdout.split('Hello Wasm').length - 1, inputs.length);
    }
  } finally { await fs.destroy(); }
});

test('the remaining Poppler utilities expose their upstream entrypoints', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const command of [createPopplerCommand('pdfimages'), createPopplerCommand('pdftohtml'), createPopplerCommand('pdftops'), createPopplerCommand('pdfdetach'), createPopplerCommand('pdfattach'), createPopplerCommand('pdffonts')]) {
      const result = await run(command, ['-v'], fs);
      // These two upstream utilities return 99 even for version/help output.
      assert.equal(result.exitCode, ['pdfdetach', 'pdfattach'].includes(command.name) ? 99 : 0, result.stderr);
      assert.ok(result.stderr.includes('poppler.freedesktop.org'), result.stderr);
    }
    await writeFuseFile(fs, '/bad.pdf', new TextEncoder().encode('invalid'));
    assert.notEqual((await run(createPopplerCommand('pdftotext'), ['/bad.pdf', '-'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('pdftocairo renders PNG and TIFF through the registered command', async () => {
  const command = createPopplerCommands().find(command => command.name === 'pdftocairo');
  assert.ok(command, 'pdftocairo must remain available when replacing PDF commands');
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document());
    for (const format of ['png', 'tiff']) {
      const result = await run(command, ['-' + format, '-scale-to', '32', '-singlefile', '/input.pdf', '/page'], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = await readFuseFile(fs, '/page.' + (format === 'tiff' ? 'tif' : format));
      assert.deepEqual(Array.from(bytes.subarray(0, 4)), format === 'png' ? [137, 80, 78, 71] : [73, 73, 42, 0]);
    }
  } finally { await fs.destroy(); }
});

test('pdftocairo renders base fonts rather than a blank page', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/text.pdf', document());
    await writeFuseFile(fs, '/blank.pdf', new TextEncoder().encode(new TextDecoder().decode(document()).replace('Hello Wasm', '          ')));
    for (const name of ['text', 'blank']) {
      const result = await run(createPopplerCommand('pdftocairo'), ['-png', '-r', '72', '-singlefile', '/' + name + '.pdf', '/' + name], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
    }
    assert.notDeepEqual(await readFuseFile(fs, '/text.png'), await readFuseFile(fs, '/blank.png'));
  } finally { await fs.destroy(); }
});

test('pdftocairo writes PostScript without a precreated temporary directory', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pdf', document());
    const result = await run(createPopplerCommand('pdftocairo'), ['-ps', '/input.pdf', '/output.ps'], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, '/output.ps')).startsWith('%!PS-Adobe-3.0'));
  } finally { await fs.destroy(); }
});
