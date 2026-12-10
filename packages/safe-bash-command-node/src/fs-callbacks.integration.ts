import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { docx, jszip } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

test('a DOCX generator writes and reopens its document through ordinary fs callbacks', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [docx, jszip] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {Document, Packer, Paragraph} from 'docx';
        import {writeFile, readFile} from 'node:fs';
        import JSZip from 'jszip';
        const buffer = await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('Callback document café')]}]}));
        writeFile('/callback.docx', buffer, error => {
          if(error) throw error;
          readFile('/callback.docx', async (error, bytes) => {
            if(error) throw error;
            const zip = await JSZip.loadAsync(bytes);
            const xml = await zip.file('word/document.xml').async('string');
            console.log(xml.includes('Callback document café'));
          });
        });
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'true\n');
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/callback.docx'));
    assert.match(new TextDecoder().decode(entries.get('word/document.xml')), /Callback document café/);
  } finally { await fs.destroy(); }
});

test('a DOCX generator pipes its output through a Node writable with backpressure', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [docx] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {Document, Packer, Paragraph} from 'docx';
        import {Writable} from 'node:stream';
        import {pipeline} from 'node:stream/promises';
        import {writeFileSync} from 'node:fs';
        const chunks = [];
        const document = new Document({sections:[{children:[new Paragraph('Streamed document café 😀')]}]});
        await pipeline(Packer.toStream(document), new Writable({
          highWaterMark: 1,
          write(chunk, encoding, callback) { chunks.push(chunk); setImmediate(callback); },
        }));
        writeFileSync('/streamed.docx', Buffer.concat(chunks));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/streamed.docx'));
    assert.match(new TextDecoder().decode(entries.get('word/document.xml')), /Streamed document café 😀/);
  } finally { await fs.destroy(); }
});
