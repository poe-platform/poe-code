import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { createMemoryFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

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
