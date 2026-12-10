import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { docx } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

test('an unreturned DOCX generation chain reports a failed output write', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [docx] }).execute({
      command: 'node', args: ['-e', `
        const {Document, Packer, Paragraph} = require('docx');
        const document = new Document({sections:[{children:[new Paragraph('Unreturned generation')]}]});
        Packer.toBuffer(document).then(bytes => require('fs').writeFileSync('/missing/report.docx', bytes));
        console.log('generation started');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /ENOENT/);
  } finally { await fs.destroy(); }
});
