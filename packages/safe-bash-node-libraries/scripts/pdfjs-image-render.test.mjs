import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { decodePNGFromStream } from 'pureimage';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from '@poe-platform/safe-bash-command-node';
import { pdfLib, pdfjs } from '../dist/index.js';

// PDF.js 6.5.438 + @napi-rs/canvas 1.2.1 reference cells (20×20) and ink boxes.
// PDF rotations run counterclockwise in page coordinates.
const cases = [
  { angle: 0, x: 20, y: 20, box: [20, 40, 79, 79], rows: [[0, 1, 2], [3, 4, 5]] },
  { angle: 90, x: 80, y: 20, box: [40, 20, 79, 79], rows: [[2, 5], [1, 4], [0, 3]] },
  { angle: 180, x: 80, y: 80, box: [20, 20, 79, 59], rows: [[5, 4, 3], [2, 1, 0]] },
  { angle: 270, x: 20, y: 80, box: [20, 20, 59, 79], rows: [[3, 0], [4, 1], [5, 2]] },
].flatMap(item => [1, 2, 10].map(resolution => ({ ...item, resolution, alpha: false })));
cases.push(...cases.filter(item => item.resolution === 1).map(item => ({ ...item, alpha: true })));

for (const { angle, x, y, resolution, alpha, box, rows } of cases) {
  test(`selected PDF.js guest renders ${angle}° at resolution ${resolution}, alpha ${alpha}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      const result = await createNodeCommand({ libraries: [pdfLib, pdfjs] }).execute({
        command: 'node', args: ['--input-type=module', '-e', `
          import { PDFDocument, degrees } from 'pdf-lib';
          import { getDocument } from 'pdfjs-dist';
          import fs from 'node:fs';
          const { createCanvas, encodePNGToStream } = require('pdfjs-dist/canvas');
          const source = await PDFDocument.create();
          const { angle, x, y, resolution, alpha } = ${JSON.stringify({ angle, x, y, resolution, alpha })};
          const image = createCanvas(3 * resolution, 2 * resolution);
          const colors = alpha
            ? [0xff000000, 0x00ff0080, 0x0000ff80, 0xffff0080, 0xff00ff80, 0x00ffffff]
            : [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffff00ff, 0xff00ffff, 0x00ffffff];
          for (let row = 0; row < image.height; row++) {
            for (let col = 0; col < image.width; col++) {
              image.setPixelRGBA(col, row, colors[Math.floor(row / resolution) * 3 + Math.floor(col / resolution)]);
            }
          }
          await encodePNGToStream(image, fs.createWriteStream('/image.png'));
          const embedded = await source.embedPng(fs.readFileSync('/image.png'));
          source.addPage([120, 100]).drawImage(embedded, { x, y, width: 60, height: 40, rotate: degrees(angle) });
          const task = getDocument({ data: await source.save(), useWasm: false });
          try {
            const document = await task.promise;
            const page = await document.getPage(1), viewport = page.getViewport({ scale: 1 });
            const { canvas, context } = document.canvasFactory.create(viewport.width, viewport.height);
            await page.render({ canvasContext: context, viewport }).promise;
            await encodePNGToStream(canvas, fs.createWriteStream('/page.png'));
          } finally { await task.destroy(); }
        `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      // Decode the PNG outside the guest and compare recorded reference pixels.
      const image = await decodePNGFromStream(Readable.from([await readFuseFile(fs, '/page.png')]));
      assert.equal(image.width, 120);
      assert.equal(image.height, 100);
      const colors = alpha
        ? [0xffffffff, 0x7fff7fff, 0x7f7fffff, 0xffff7fff, 0xff7fffff, 0x00ffffff]
        : [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffff00ff, 0xff00ffff, 0x00ffffff];
      const actualBox = [120, 100, -1, -1];
      for (let y = 0; y < 100; y++) {
        for (let x = 0; x < 120; x++) {
          const pixel = image.getPixelRGBA(x, y);
          if (pixel !== 0xffffffff) {
            actualBox[0] = Math.min(actualBox[0], x); actualBox[1] = Math.min(actualBox[1], y);
            actualBox[2] = Math.max(actualBox[2], x); actualBox[3] = Math.max(actualBox[3], y);
          }
          const cell = rows[Math.floor((y - box[1]) / 20)]?.[Math.floor((x - box[0]) / 20)];
          assert.equal(pixel, cell === undefined ? 0xffffffff : colors[cell], `${angle}°, resolution ${resolution}, alpha ${alpha}, pixel ${x},${y}`);
        }
      }
      assert.deepEqual(actualBox, box);
    } finally { await fs.destroy(); }
  });
}
