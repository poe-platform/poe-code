import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import { baseline } from '@poe-platform/safe-bash-node-libraries';

async function runLibraryScript(source: string, inputType?: 'module') {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  const result = await createNodeCommand({ libraries: baseline }).execute({
    command: 'node', args: [...(inputType ? ['--input-type=' + inputType] : []), '-e', source], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return { fs, stdout, stderr };
}

test('bundled pdf-lib creates and edits a PDF on the shared filesystem without installation', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  const result = await createNodeCommand({ libraries: baseline }).execute({
    command: 'node', args: ['-e', `
      const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
      if (PDFDocument !== require('pdf-lib').PDFDocument) throw new Error('Package cache lost module identity');
      const fs = require('fs');
      (async () => {
        const document = await PDFDocument.create();
        document.setTitle('Bundled document');
        const font = await document.embedFont(StandardFonts.Helvetica);
        document.addPage([400, 300]).drawText('Hello from safe-bash', {
          x: 30, y: 240, size: 18, font, color: rgb(0.1, 0.2, 0.3),
        });
        fs.writeFileSync('/created.pdf', await document.save({ objectsPerTick: 1 }));
        const reopened = await PDFDocument.load(fs.readFileSync('/created.pdf'));
        reopened.addPage([200, 100]);
        fs.writeFileSync('/edited.pdf', await reopened.save());
      })()
    `],
    fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  const created = await PDFDocument.load(await readFuseFile(fs, '/created.pdf'));
  assert.equal(created.getPageCount(), 1);
  assert.equal(created.getTitle(), 'Bundled document');
  const edited = await PDFDocument.load(await readFuseFile(fs, '/edited.pdf'));
  assert.equal(edited.getPageCount(), 2);
  assert.deepEqual(edited.getPage(1).getSize(), { width: 200, height: 100 });
  assert.equal(edited.getTitle(), 'Bundled document');
});

test('bundled library admission obeys the source budget even when the script catches the error', async () => {
  let stderr = '';
  const result = await createNodeCommand({ libraries: baseline, limits: { sourceBytes: 1024 } }).execute({
    command: 'node', args: ['-e', `try { require('pdf-lib'); } catch {}`],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /source limit exceeded/);
});

test('pdf-lib edits PDF forms, preserves attachments and flattens values readable by PDF.js', async () => {
  const { fs, stdout } = await runLibraryScript(`
    const { PDFDocument } = require('pdf-lib');
    const fs = require('fs');
    const document = await PDFDocument.create();
    const page = document.addPage([600, 400]);
    const form = document.getForm();
    const name = form.createTextField('customer.name');
    name.setText('Initial customer');
    name.addToPage(page, { x: 40, y: 320, width: 250, height: 30 });
    const approved = form.createCheckBox('approved');
    approved.addToPage(page, { x: 40, y: 270, width: 20, height: 20 });
    const region = form.createDropdown('region');
    region.addOptions(['North', 'South']);
    region.select('South');
    region.addToPage(page, { x: 40, y: 210, width: 200, height: 30 });
    await document.attach(new Uint8Array([0, 128, 255, 42]), '日本語.bin', {
      mimeType: 'application/octet-stream', description: 'Binary attachment',
    });
    fs.writeFileSync('/template.pdf', await document.save());
    const edited = await PDFDocument.load(fs.readFileSync('/template.pdf'));
    const editedForm = edited.getForm();
    editedForm.getTextField('customer.name').setText('Café customer');
    editedForm.getCheckBox('approved').check();
    editedForm.getDropdown('region').select('North');
    fs.writeFileSync('/filled.pdf', await edited.save());
    editedForm.flatten();
    fs.writeFileSync('/flattened.pdf', await edited.save());
    const pdfjs = require('pdfjs-dist');
    const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync('/flattened.pdf')), verbosity: 0 });
    try {
      const reopened = await task.promise;
      const page = await reopened.getPage(1);
      const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
      const attachments = [];
      for (const [id, item] of await reopened.getAttachments()) {
        attachments.push({ filename: item.filename, content: Array.from(await reopened.getAttachmentContent(id)) });
      }
      console.log(JSON.stringify({ text, annotations: (await page.getAnnotations()).length, attachments }));
    } finally { await task.destroy(); }
  `, 'module');
  try {
    const template = await PDFDocument.load(await readFuseFile(fs, '/template.pdf'));
    assert.equal(template.getForm().getTextField('customer.name').getText(), 'Initial customer');
    assert.equal(template.getForm().getCheckBox('approved').isChecked(), false);
    const filled = await PDFDocument.load(await readFuseFile(fs, '/filled.pdf'));
    assert.equal(filled.getForm().getTextField('customer.name').getText(), 'Café customer');
    assert.equal(filled.getForm().getCheckBox('approved').isChecked(), true);
    assert.deepEqual(filled.getForm().getDropdown('region').getSelected(), ['North']);
    const flattened = await PDFDocument.load(await readFuseFile(fs, '/flattened.pdf'));
    assert.equal(flattened.getForm().getFields().length, 0);
    const result = JSON.parse(stdout);
    assert.match(result.text, /Café customer/);
    assert.match(result.text, /North/);
    assert.equal(result.annotations, 0);
    assert.deepEqual(result.attachments, [{ filename: '日本語.bin', content: [0, 128, 255, 42] }]);
  } finally { await fs.destroy(); }
});

test('bundled JSZip edits a compressed archive and preserves unrelated binary members', async () => {
  const { fs, stdout } = await runLibraryScript(`
    const JSZip = require('jszip');
    const fs = require('fs');
    (async () => {
      const zip = new JSZip();
      zip.file('ppt/theme/theme1.xml', '<theme>old</theme>');
      zip.file('ppt/media/image.bin', Buffer.from([0, 128, 255, 42]));
      zip.file('notes/日本語.txt', 'Résumé — 日本語');
      fs.writeFileSync('/original.zip', await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
      const reopened = await JSZip.loadAsync(fs.readFileSync('/original.zip'));
      reopened.file('ppt/theme/theme1.xml', '<theme>new</theme>');
      console.log(await reopened.file('notes/日本語.txt').async('string'));
      fs.writeFileSync('/edited.zip', await reopened.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    })()
  `);
  assert.equal(stdout, 'Résumé — 日本語\n');
  const before = readZipArchiveEntries(await readFuseFile(fs, '/original.zip'));
  const after = readZipArchiveEntries(await readFuseFile(fs, '/edited.zip'));
  assert.equal(new TextDecoder().decode(after.get('ppt/theme/theme1.xml')), '<theme>new</theme>');
  assert.deepEqual(after.get('ppt/media/image.bin'), new Uint8Array([0, 128, 255, 42]));
  assert.deepEqual(after.get('notes/日本語.txt'), before.get('notes/日本語.txt'));
});

test('bundled docx generates formatted paragraphs, a table, and a header', async () => {
  const { fs } = await runLibraryScript(`
    const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, Header } = require('docx');
    const fs = require('fs');
    (async () => {
      const document = new Document({
        creator: 'safe-bash', title: 'Bundled Word document',
        sections: [{
          headers: { default: new Header({ children: [new Paragraph('Report header')] }) },
          children: [
            new Paragraph({ children: [new TextRun({ text: 'Bold report', bold: true }), new TextRun(' — 日本語')] }),
            new Table({ rows: [new TableRow({ children: [
              new TableCell({ children: [new Paragraph('Cell A')] }),
              new TableCell({ children: [new Paragraph('Cell B')] }),
            ] })] }),
          ],
        }],
      });
      fs.writeFileSync('/report.docx', await Packer.toBuffer(document));
    })()
  `);
  const entries = readZipArchiveEntries(await readFuseFile(fs, '/report.docx'));
  const xml = new TextDecoder().decode(entries.get('word/document.xml'));
  assert.match(xml, /Bold report/);
  assert.match(xml, /日本語/);
  assert.match(xml, /<w:b\/>/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /Cell A/);
  assert.match(xml, /Cell B/);
  const header = [...entries].find(([name]) => name.startsWith('word/header') && name.endsWith('.xml'));
  assert.ok(header);
  assert.match(new TextDecoder().decode(header[1]), /Report header/);
});

test('JSZip rejects malformed input and does not retain archives across invocations', async () => {
  for (let i = 0; i < 2; i++) {
    const { stdout } = await runLibraryScript(`
      const JSZip = require('jszip');
      if (JSZip.modified) throw new Error('Package state escaped its invocation');
      JSZip.modified = true;
      (async () => {
        try { await JSZip.loadAsync(Buffer.from([0, 255, 1])); }
        catch (error) { console.log(error.message.includes('zip')); }
      })()
    `);
    assert.equal(stdout, 'true\n');
  }
});

test('React icons render SVG with the shared IconContext and React server renderer', async () => {
  const { fs } = await runLibraryScript(`
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { IconContext } = require('react-icons');
    const { FaCheckCircle } = require('react-icons/fa');
    const { FiActivity } = require('react-icons/fi');
    for (const [name, Icon] of [['check', FaCheckCircle], ['activity', FiActivity]]) {
      const svg = renderToStaticMarkup(React.createElement(IconContext.Provider,
        { value: { color: '#247a42', size: '48px' } }, React.createElement(Icon, { title: 'Ready & verified' })));
      require('fs').writeFileSync('/' + name + '.svg', svg);
    }
  `);
  for (const name of ['check', 'activity']) {
    const svg = new TextDecoder().decode(await readFuseFile(fs, '/' + name + '.svg'));
    assert.match(svg, /^<svg /);
    assert.match(svg, /height="48px"/);
    assert.match(svg, /color:#247a42/);
    assert.match(svg, /<title>Ready &amp; verified<\/title>/);
    assert.match(svg, /<(path|polyline) /);
  }
});

for (const catalog of ['gi', 'si', 'pi', 'tb']) {
  test(`the large react-icons/${catalog} catalog renders within default limits`, async () => {
    const { stdout } = await runLibraryScript(`
      const React = require('react');
      const { renderToStaticMarkup } = require('react-dom/server');
      const icons = require('react-icons/${catalog}');
      const Icon = icons[Object.keys(icons)[0]];
      const svg = renderToStaticMarkup(React.createElement(Icon, { size: 32 }));
      console.log(svg.startsWith('<svg '), svg.includes('viewBox='), svg.endsWith('</svg>'));
    `);
    assert.equal(stdout, 'true true true\n');
  });
}

test('PptxGenJS writes slides with text, shapes, table, and a virtual PNG asset', async () => {
  const { fs, stdout } = await runLibraryScript(`
    const pptxgen = require('pptxgenjs');
    const fs = require('fs');
    (async () => {
      fs.writeFileSync('/pixel.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64'));
      const pptx = new pptxgen();
      pptx.layout = 'LAYOUT_WIDE';
      pptx.author = 'safe-bash';
      pptx.title = 'Bundled presentation';
      const slide = pptx.addSlide();
      slide.addText('Quarterly report — 日本語', { x: 0.5, y: 0.5, w: 10, h: 0.5, fontSize: 24, bold: true });
      slide.addShape(pptx.ShapeType.rect, { x: 1, y: 1.5, w: 2, h: 1, fill: { color: '247A42' } });
      slide.addTable([['Metric', 'Value'], ['Complete', '42']], { x: 4, y: 1.5, w: 5, h: 2 });
      slide.addImage({ path: '/pixel.png', x: 1, y: 3, w: 1, h: 1 });
      pptx.addSlide().addText('Second slide', { x: 1, y: 1, w: 5, h: 1 });
      console.log(await pptx.writeFile({ fileName: '/report.pptx', compression: true }));
    })()
  `);
  assert.equal(stdout, '/report.pptx\n');
  const entries = readZipArchiveEntries(await readFuseFile(fs, '/report.pptx'));
  const slide = new TextDecoder().decode(entries.get('ppt/slides/slide1.xml'));
  assert.match(slide, /Quarterly report — 日本語/);
  assert.match(slide, /<a:tbl>/);
  assert.match(slide, /247A42/);
  assert.match(slide, /Complete/);
  assert.ok(entries.has('ppt/slides/slide2.xml'));
  const image = [...entries].find(([name]) => name.startsWith('ppt/media/') && name.endsWith('.png'));
  assert.ok(image);
  assert.deepEqual(image[1], await readFuseFile(fs, '/pixel.png'));
});

test('ES module imports generate PDFs and share package identity with require', async () => {
  const { fs, stdout } = await runLibraryScript(`
    import { PDFDocument } from 'pdf-lib';
    import fs from 'node:fs';
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { FiCheck } from 'react-icons/fi';
    console.log(PDFDocument === require('pdf-lib').PDFDocument, React === require('react'));
    for (const name of ['react', 'react-dom/server', 'react-icons', 'docx', 'pptxgenjs', 'jszip']) {
      const imported = await import(name);
      const common = require(name);
      const keys = Object.keys(imported).filter(key => key !== 'default').sort();
      if (JSON.stringify(keys) !== JSON.stringify(Object.keys(common).filter(key => key !== 'default').sort())) throw new Error('Different module exports: ' + name);
      for (const key of keys) if (imported[key] !== common[key]) throw new Error('Different module identity: ' + name + '/' + key);
    }
    const document = await PDFDocument.create();
    document.addPage([200, 100]);
    fs.writeFileSync('/module.pdf', await document.save());
    fs.writeFileSync('/module.svg', renderToStaticMarkup(React.createElement(FiCheck)));
  `, 'module');
  assert.equal(stdout, 'true true\n');
  assert.equal((await PDFDocument.load(await readFuseFile(fs, '/module.pdf'))).getPageCount(), 1);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/module.svg')), /^<svg /);
});

test('PDF.js reads the actual PDF bytes generated in the guest and extracts text', async () => {
  const { fs, stdout, stderr } = await runLibraryScript(`
    const { PDFDocument } = require('pdf-lib');
    const pdfjs = require('pdfjs-dist');
    (async () => {
      const source = await PDFDocument.create();
      source.addPage([300, 200]).drawText('Embedded PDF.js verification', { x: 20, y: 100, size: 14 });
      const bytes = await source.save();
      const task = pdfjs.getDocument({ data: bytes });
      const document = await task.promise;
      const page = await document.getPage(1);
      console.log(document.numPages, page.getViewport({ scale: 1 }).width);
      console.log((await page.getTextContent()).items.map(item => item.str).join(' '));
      await task.destroy();
    })()
  `);
  try {
    assert.match(stdout, /1 300\n/);
    assert.match(stdout, /Embedded PDF.js verification\n/);
    assert.doesNotMatch(stderr, /Cannot access the `require` function/);
  } finally {await fs.destroy();}
});

test('PDF.js rejects malformed bytes, cleans up, and reads a later multipage document', async () => {
  const { stdout } = await runLibraryScript(`
    const { PDFDocument } = require('pdf-lib');
    const pdfjs = require('pdfjs-dist');
    (async () => {
      const malformed = pdfjs.getDocument({ data: new Uint8Array([0, 255, 42]), verbosity: 0 });
      try { await malformed.promise; throw new Error('Invalid bytes were accepted'); }
      catch (error) { console.log(error.name); }
      finally { await malformed.destroy(); }
      const source = await PDFDocument.create();
      source.setTitle('Multipage document');
      for (let i = 1; i <= 10; i++) source.addPage([300, 200]).drawText('Page ' + i, { x: 20, y: 100 });
      const task = pdfjs.getDocument({ data: await source.save(), verbosity: 0 });
      const document = await task.promise;
      const page = await document.getPage(7);
      console.log(document.numPages, (await document.getMetadata()).info.Title);
      console.log((await page.getTextContent()).items.map(item => item.str).join(' '));
      await task.destroy();
    })()
  `);
  assert.equal(stdout, 'InvalidPDFException\n10 Multipage document\nPage 7\n');
});
