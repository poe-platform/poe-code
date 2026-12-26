import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { decodePNGFromStream } from 'pureimage';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { pdfLib, pdfjs } from '../dist/index.js';
import { createNodeCommand } from '@poe-platform/safe-bash-command-node';

test('canvas initialization returns transparent RGBA bytes inside the guest', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout = [];
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [pdfjs] }).execute({
      command: 'node', args: ['-e', `
        const { createCanvas } = require('pdfjs-dist/canvas');
        process.stdout.write(Buffer.from(createCanvas(512, 512).data));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(Buffer.concat(stdout), Buffer.alloc(512 * 512 * 4));
  } finally { await fs.destroy(); }
});

test('PDF.js renders a page to PNG inside the guest and still extracts its text', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const require = createRequire(import.meta.url);
    const font = await readFile(join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts/LiberationSans-Regular.ttf'));
    await mkdirFusePath(fs, '/fonts');
    await writeFuseFile(fs, '/fonts/LiberationSans-Regular.ttf', font);
    const result = await createNodeCommand({ libraries: [pdfLib, pdfjs] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import { PDFDocument, rgb } from 'pdf-lib';
        import { getDocument } from 'pdfjs-dist';
        import fs from 'node:fs';
        const { createCanvas, encodePNGToStream } = require('pdfjs-dist/canvas');
        const blue = createCanvas(2, 2);
        blue.getContext('2d').fillStyle = '#0000ff';
        blue.getContext('2d').fillRect(0, 0, 2, 2);
        await encodePNGToStream(blue, fs.createWriteStream('/blue.png'));
        const source = await PDFDocument.create();
        const image = await source.embedPng(fs.readFileSync('/blue.png'));
        const page = source.addPage([64, 48]);
        page.drawRectangle({ x: 8, y: 8, width: 16, height: 16, color: rgb(1, 0, 0) });
        page.drawImage(image, { x: 32, y: 8, width: 16, height: 16 });
        page.drawText('PDF', { x: 28, y: 30, size: 10 });
        const task = getDocument({ data: await source.save(), useWasm: false, standardFontDataUrl: '/fonts/' });
        try {
          const document = await task.promise, page = await document.getPage(1);
          const viewport = page.getViewport({ scale: 1 });
          const { canvas } = document.canvasFactory.create(viewport.width, viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          const pixels = canvas.getContext('2d');
          const text = pixels.getImageData(28, 5, 28, 15).data;
          if (!text.some((value, index) => index % 4 !== 3 && value < 100)) throw new Error('Text outlines were not rendered');
          console.log(JSON.stringify(Array.from(pixels.getImageData(12, 28, 1, 1).data)));
          console.log(JSON.stringify(Array.from(pixels.getImageData(0, 0, 1, 1).data)));
          console.log((await page.getTextContent()).items.map(item => item.str).join(' '));
          await require('pdfjs-dist/canvas').encodePNGToStream(canvas, fs.createWriteStream('/page.png'));
        } finally { await task.destroy(); }
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, '[255,0,0,255]\n[255,255,255,255]\nPDF\n');
    assert.doesNotMatch(stderr, /Warning:|Error:/);
    const png = await readFuseFile(fs, '/page.png');
    const image = await decodePNGFromStream(Readable.from([png]));
    assert.equal(image.width, 64);
    assert.equal(image.height, 48);
    assert.equal(image.getPixelRGBA(12, 28), 0xff0000ff);
    assert.equal(image.getPixelRGBA(0, 0), 0xffffffff);
    assert.equal(image.getPixelRGBA(36, 28), 0x0000ffff);
  } finally { await fs.destroy(); }
});

for (const [name, limits, dimensions, error] of [
  ['memory', {}, '10000, 10000', /out of memory|allocation|memory limit/i],
  ['CPU', { cpuTimeMs: 100 }, '2000, 2000', /active execution|CPU|cpu/i],
]) {
  test(`canvas rendering retains the guest ${name} limit`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      const result = await createNodeCommand({ libraries: [pdfjs], limits }).execute({
        command: 'node', args: ['-e', `
          require('pdfjs-dist/canvas').createCanvas(${dimensions});
          require('fs').writeFileSync('/escaped', 'unbounded canvas');
        `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, error);
      await assert.rejects(readFuseFile(fs, '/escaped'), { code: 'ENOENT' });
    } finally { await fs.destroy(); }
  });
}

test('unsupported dashed PDF strokes fail instead of producing a solid-line PNG', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [pdfLib, pdfjs] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const { PDFDocument } = require('pdf-lib'), { getDocument } = require('pdfjs-dist');
        const source = await PDFDocument.create();
        source.addPage([32, 32]).drawLine({ start: {x:4,y:4}, end: {x:28,y:28}, dashArray: [2,2] });
        const task = getDocument({data: await source.save(), useWasm: false});
        try {
          const document = await task.promise, page = await document.getPage(1);
          const viewport = page.getViewport({scale:1}), {canvas,context} = document.canvasFactory.create(32,32);
          await page.render({canvasContext:context,viewport}).promise;
          await require('pdfjs-dist/canvas').encodePNGToStream(canvas, require('fs').createWriteStream('/incorrect.png'));
        } finally { await task.destroy(); }
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /Dashed strokes are unsupported/);
    await assert.rejects(readFuseFile(fs, '/incorrect.png'), { code: 'ENOENT' });
  } finally { await fs.destroy(); }
});
