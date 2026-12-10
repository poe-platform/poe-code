import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { docx } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

test('DOCX streams create, reopen, patch and save documents through the shared filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [docx] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {Document,Packer,Paragraph,TextRun,patchDocument,PatchType} from 'docx';
        import {createReadStream,createWriteStream} from 'node:fs';
        import {Readable} from 'node:stream';
        import {pipeline} from 'node:stream/promises';
        const document=new Document({sections:[{children:[new Paragraph('Hello {{name}}')]}]});
        await pipeline(Packer.toStream(document),createWriteStream('/source.docx'));
        const edited=await patchDocument({
          data:createReadStream('/source.docx',{highWaterMark:1024}),outputType:'nodebuffer',
          patches:{name:{type:PatchType.PARAGRAPH,children:[new TextRun('café 😀')]}},
        });
        await pipeline(Readable.from([edited]),createWriteStream('/edited.docx'));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const source = readZipArchiveEntries(await readFuseFile(fs, '/source.docx'));
    assert.match(new TextDecoder().decode(source.get('word/document.xml')), /Hello \{\{name\}\}/);
    const edited = readZipArchiveEntries(await readFuseFile(fs, '/edited.docx'));
    const xml = new TextDecoder().decode(edited.get('word/document.xml'));
    assert.match(xml, /café 😀/);
    assert.doesNotMatch(xml, /\{\{name\}\}/);
  } finally { await fs.destroy(); }
});
