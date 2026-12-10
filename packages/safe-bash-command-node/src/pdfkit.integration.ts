import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { pdfjs } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

const { outputFiles } = await build({
  stdin: {
    contents: `module.exports = require('pdfkit'); module.exports.registerStdFonts(require('pdfkit/standard-fonts/Helvetica'));`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', conditions: ['browser'], target: 'es2022', minify: true,
  external: [...builtinModules, 'node:*'],
});

for (const customFont of [false, true]) test(`prepared PDFKit Node entry streams a PDF with ${customFont ? 'an embedded Unicode font' : 'standard text and a PNG'}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    if (customFont) await writeFuseFile(fs, '/font.ttf', await readFile(new URL('../../pdf-ast-rust/src/fonts/DejaVuSans.ttf', import.meta.url)));
    const result = await createNodeCommand({
      libraries: [{ pdfkit: async () => ({ source: outputFiles[0]!.text, names: ['PDFDocument'] }) }, pdfjs],
      ...(customFont ? { limits: { operations: 100000 } } : {}),
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {PDFDocument} from 'pdfkit';
        const fs = require('fs'), {pipeline} = require('stream/promises');
        const document = new PDFDocument({info:{Title:'Prepared Node PDFKit'}});
        const complete = pipeline(document, fs.createWriteStream('/report.pdf'));
        ${customFont ? `document.font('/font.ttf');` : ''}
        const title = ${JSON.stringify(customFont ? 'PDFKit café Ω workflow' : 'PDFKit café workflow')};
        document.fontSize(20).text(title);
        ${customFont ? '' : `document.image(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=','base64'),100,100,{width:20,height:20});`}
        document.addPage().fontSize(14).text('Second page');
        document.end(); await complete;
        const task = require('pdfjs-dist').getDocument({data:new Uint8Array(fs.readFileSync('/report.pdf'))});
        const parsed = await task.promise;
        const first = (await (await parsed.getPage(1)).getTextContent()).items.map(item=>item.str).join('');
        const second = (await (await parsed.getPage(2)).getTextContent()).items.map(item=>item.str).join('');
        if(first !== title || second !== 'Second page') throw new Error('PDF text mismatch: '+first+' / '+second);
        await task.destroy();
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const document = await PDFDocument.load(await readFuseFile(fs, '/report.pdf'));
    assert.equal(document.getPageCount(), 2);
    assert.equal(document.getTitle(), 'Prepared Node PDFKit');
    const resources = document.getPage(0).node.Resources()!;
    const fonts = resources.lookup(PDFName.of('Font'), PDFDict);
    assert.ok(fonts.keys().length > 0);
    if (customFont) {
      const font = document.context.lookup(fonts.values()[0]!, PDFDict);
      assert.equal(font.lookup(PDFName.of('Subtype'), PDFName).toString(), '/Type0');
      assert.ok(font.lookup(PDFName.of('ToUnicode'), PDFRawStream).contents.length > 0);
    } else {
      const images = resources.lookup(PDFName.of('XObject'), PDFDict);
      const image = document.context.lookup(images.values()[0]!, PDFRawStream);
      assert.equal(image.dict.lookup(PDFName.of('Subtype'), PDFName).toString(), '/Image');
      assert.equal(image.dict.get(PDFName.of('Width'))!.toString(), '1');
      assert.equal(image.dict.get(PDFName.of('Height'))!.toString(), '1');
      assert.deepEqual(Array.from(decodePDFRawStream(image).decode()), [255]);
    }
  } finally { await fs.destroy(); }
});
