import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { createMemoryFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function runLibraryScript(source: string) {
  const fs = createMemoryFileSystem();
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', source], fs: fs.fuse!, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return { fs, stdout };
}

test('bundled pdf-lib creates and edits a PDF on the shared filesystem without installation', async () => {
  const fs = createMemoryFileSystem();
  let stderr = '';
  const result = await createNodeCommand().execute({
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
    fs: fs.fuse!, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  const created = await PDFDocument.load(await fs.readFile('/created.pdf'));
  assert.equal(created.getPageCount(), 1);
  assert.equal(created.getTitle(), 'Bundled document');
  const edited = await PDFDocument.load(await fs.readFile('/edited.pdf'));
  assert.equal(edited.getPageCount(), 2);
  assert.deepEqual(edited.getPage(1).getSize(), { width: 200, height: 100 });
  assert.equal(edited.getTitle(), 'Bundled document');
});

test('bundled library admission obeys the source budget even when the script catches the error', async () => {
  let stderr = '';
  const result = await createNodeCommand({ limits: { sourceBytes: 1024 } }).execute({
    command: 'node', args: ['-e', `try { require('pdf-lib'); } catch {}`],
    fs: createMemoryFileSystem().fuse!, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /source limit exceeded/);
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
  const before = readZipArchiveEntries(await fs.readFile('/original.zip'));
  const after = readZipArchiveEntries(await fs.readFile('/edited.zip'));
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
  const entries = readZipArchiveEntries(await fs.readFile('/report.docx'));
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
