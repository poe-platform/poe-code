import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { BytePath, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createPopplerCommand, preloadPopplerWasm } from './index.js';

before(() => preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded PDFs contain UTF-16BE /UF names, except plain.txt uses PDFDocEncoding /F.
// Expected names come from decoding the PDF strings, since native Poppler also
// incorrectly encodes surrogate halves separately. The compressed payload is binary.
for (const [fixture, name] of [
  ['fox', 'fox🦊.dat'], ['music', 'music𝄞.dat'], ['han', 'han𠀀.dat'],
  ['face', 'face😀.dat'], ['caf', 'café.txt'], ['plain', 'plain.txt'],
] as const) {
  for (const action of ['list', 'list-utf8', 'number', 'name', 'all'] as const) {
    test(`pdfdetach ${action} preserves ${name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/input.pdf', await readFile(new URL(`./fixtures/attachment-${fixture}.pdf`, import.meta.url)));
        await mkdirFusePath(fs, '/out');
        const args = action === 'list' ? ['-list']
          : action === 'list-utf8' ? ['-list', '-enc', 'UTF-8']
          : action === 'number' ? ['-save', '1', '-o', '/out/selected.bin']
          : action === 'name' ? ['-savefile', name, '-o', '/out/selected.bin']
          : ['-saveall', '-o', '/out'];
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createPopplerCommand('pdfdetach').execute({
          command: 'pdfdetach', args: [...args, '/input.pdf'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000),
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).length, 0);
        const listing = action === 'list' || action === 'list-utf8';
        assert.deepEqual(Buffer.concat(stdout), Buffer.from(listing ? `1 embedded files\n1: ${name}\n` : ''));
        const entries = await readFuseDirectory(fs, '/out');
        assert.deepEqual(entries.map(entry => Buffer.from(entry.name)), listing ? [] : [Buffer.from(action === 'all' ? name : 'selected.bin')]);
        for (const entry of entries) {
          const path = new BytePath(Buffer.concat([Buffer.from('/out/'), Buffer.from(entry.name)]));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from('attachment\x00\xff\r\n', 'latin1'));
        }
      } finally { await fs.destroy(); }
    });
  }
}
